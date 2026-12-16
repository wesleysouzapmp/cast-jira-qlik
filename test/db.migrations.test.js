import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { openDb } from '../src/db/index.js';
import { MIGRATIONS } from '../src/db/migrations.js';

const TABELAS = [
  'users', 'user_secrets', 'sessions', 'invites', 'rules', 'rule_done', 'rule_log',
  'user_settings', 'favorites', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'audit',
  'ust_catalog', 'ust_catalog_meta', 'workflow_edges', 'schema_version',
];

test('openDb(): cria todas as tabelas e índices', () => {
  const db = openDb();
  const nomes = (tipo) => db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(tipo).map((r) => r.name);
  const tabelas = nomes('table');
  for (const t of TABELAS) assert.ok(tabelas.includes(t), `falta a tabela ${t}`);
  const indices = nomes('index');
  for (const i of ['idx_rules_user', 'idx_rule_log_user_at', 'idx_favorites_user_key', 'idx_oauth_tokens_user']) {
    assert.ok(indices.includes(i), `falta o índice ${i}`);
  }
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  db.close();
});

const versoes = (db) => db.prepare('SELECT version FROM schema_version').all().map((r) => r.version);

test('openDb(): reabrir o mesmo arquivo não reaplica migrações', () => {
  const file = join(tmpdir(), `cast-db-${process.pid}-${Date.now()}.sqlite`);
  let db;
  try {
    db = openDb(file);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.deepEqual(versoes(db), [MIGRATIONS.length]);
    db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1','a@b.c','A','h',1)").run();
    db.close();
    db = openDb(file);
    assert.deepEqual(versoes(db), [MIGRATIONS.length]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  } finally {
    try { db?.close(); } catch {}
    for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
  }
});

test('FK: apagar usuário apaga regras, favoritos e dependentes', () => {
  const db = openDb();
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1','a@b.c','A','h','t')").run();
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2','d@e.f','D','h','t')").run();
  db.prepare("INSERT INTO rules (id, user_id, key, start, minutes) VALUES ('ba2f553f','u1','ABC-1','09:00',60)").run();
  db.prepare("INSERT INTO rules (id, user_id, key, start, minutes) VALUES ('0000aaaa','u2','ABC-2','09:00',60)").run();
  db.prepare("INSERT INTO rule_done (rule_id, date, status, at) VALUES ('ba2f553f','2026-11-25','ok','t')").run();
  db.prepare("INSERT INTO favorites (user_id, key) VALUES ('u1','ABC-1')").run();
  db.prepare("INSERT INTO favorites (user_id, key) VALUES ('u2','ABC-1')").run();
  db.prepare("INSERT INTO user_settings (user_id) VALUES ('u1')").run();
  db.prepare("INSERT INTO user_secrets (user_id, jira_account_id) VALUES ('u1','acc')").run();
  db.prepare("DELETE FROM users WHERE id = 'u1'").run();
  const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.equal(n('rules'), 1);
  assert.equal(n('rule_done'), 0);
  assert.equal(n('favorites'), 1);
  assert.equal(n('user_settings'), 0);
  assert.equal(n('user_secrets'), 0);
  db.close();
});

test('constraints: e-mail único sem diferenciar maiúsculas; favorito único; FK exige usuário', () => {
  const db = openDb();
  const ins = db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, 'N', 'h', 't')");
  ins.run('u1', 'a@b.c');
  assert.throws(() => ins.run('u2', 'A@B.C'), /UNIQUE/);
  db.prepare("INSERT INTO favorites (user_id, key) VALUES ('u1','K-1')").run();
  assert.throws(() => db.prepare("INSERT INTO favorites (user_id, key) VALUES ('u1','K-1')").run(), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO favorites (user_id, key) VALUES ('nope','K-1')").run(), /FOREIGN/);
  assert.throws(() => db.prepare("INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES ('u3','x@y.z','N','root','h','t')").run(), /CHECK/);
  db.close();
});

test('openDb(): arquivo abre com busy_timeout de 5000 ms; escrita após o COMMIT de outra conexão passa', () => {
  const file = join(tmpdir(), `busy-${process.pid}-${Date.now()}.db`);
  const a = openDb(file);
  const b = openDb(file);
  try {
    assert.equal(Object.values(b.prepare('PRAGMA busy_timeout').get())[0], 5000);
    a.exec('BEGIN IMMEDIATE');
    a.prepare("INSERT INTO schema_version (version) VALUES (999)").run();
    a.exec('COMMIT');
    b.exec('BEGIN IMMEDIATE');
    b.prepare('DELETE FROM schema_version WHERE version = 999').run();
    b.exec('COMMIT');
    assert.equal(a.prepare('SELECT COUNT(*) AS n FROM schema_version WHERE version = 999').get().n, 0);
  } finally {
    a.close(); b.close();
    for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
  }
});

test('openDb(): se a migração falhar, fecha a conexão e repassa o erro', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const file = join(tmpdir(), `migfail-${process.pid}-${Date.now()}.db`);
  const raw = new DatabaseSync(file);
  raw.exec('CREATE TABLE users (x INTEGER)'); // conflita com a 1ª migração
  raw.close();
  const closed = [];
  const orig = DatabaseSync.prototype.close;
  DatabaseSync.prototype.close = function () { closed.push(true); return orig.call(this); };
  try {
    assert.throws(() => openDb(file), /users/);
    assert.equal(closed.length, 1, 'a conexão deveria ter sido fechada');
  } finally {
    DatabaseSync.prototype.close = orig;
    for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
  }
});

test('migração 6: user_settings.epic_project_id (texto, nulo) e o padrão por usuário', async () => {
  const { epicSpaceFor } = await import('../src/db/userData.js');
  const db = openDb();
  const col = db.prepare('PRAGMA table_info(user_settings)').all().find((c) => c.name === 'epic_project_id');
  assert.ok(col, 'falta user_settings.epic_project_id');
  assert.equal(col.type, 'TEXT');
  assert.equal(col.notnull, 0);
  assert.ok(MIGRATIONS.length >= 6);
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1','a@b.c','A','h',1)").run();
  db.prepare("INSERT INTO user_settings (user_id, auto_paused) VALUES ('u1', 1)").run();
  const s = epicSpaceFor(db, 'u1');
  assert.equal(s.get(), null);
  s.set('300');
  assert.equal(s.get(), '300');
  s.set('100');
  assert.equal(s.get(), '100');
  // Não apaga as outras configurações da linha.
  assert.equal(db.prepare("SELECT auto_paused FROM user_settings WHERE user_id = 'u1'").get().auto_paused, 1);
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2','b@b.c','B','h',1)").run();
  epicSpaceFor(db, 'u2').set('7');
  assert.equal(epicSpaceFor(db, 'u2').get(), '7');
  db.close();
});

test('migração 7: modelos viram rascunhos (Analisar para CAT-105, Desenvolver para o resto, título sem {EPICO})', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate, draftActivityFromTitle } = await import('../src/db/migrations.js');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  for (const m of MIGRATIONS.slice(0, 6)) db.exec(m);
  db.prepare('INSERT INTO schema_version (version) VALUES (6)').run();
  db.prepare("INSERT INTO support_templates (id, name, is_public, owner_id, created_at, updated_at) VALUES ('t1', 'Meu', 0, NULL, 1, 1)").run();
  const add = db.prepare('INSERT INTO support_template_items (template_id, position, cat, size, summary, description) VALUES (?, ?, ?, ?, ?, ?)');
  add.run('t1', 0, 'CAT-105', 'M', 'Diagnóstico da demanda {EPICO}', '');
  add.run('t1', 1, 'CAT-200', 'G', '{EPICO} - Revisar o painel publicado', 'x');
  migrate(db);
  assert.equal(db.prepare('SELECT version FROM schema_version').get().version, MIGRATIONS.length);
  const rows = db.prepare("SELECT position, action, activity FROM support_draft_activities WHERE template_id = 't1' ORDER BY position").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { position: 0, action: 'Analisar', activity: 'Diagnóstico da demanda' },
    { position: 1, action: 'Desenvolver', activity: 'Revisar o painel publicado' },
  ]);
  // CAT e tamanho continuam lá (sem uso).
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_template_items WHERE template_id = 't1'").get().n, 2);
  assert.deepEqual(db.prepare('PRAGMA table_info(support_subtasks)').all().map((c) => c.name), ['key', 'phase', 'epic_key', 'user_id', 'created_at']);
  // Fix round 1: o texto da atividade nunca fica abaixo de 10 caracteres (o mínimo da validação).
  assert.equal(draftActivityFromTitle('{EPICO}'), 'Atividade da demanda');
  assert.equal(draftActivityFromTitle('Análise {EPICO}'), 'Análise da demanda');
  assert.ok(draftActivityFromTitle('x').length >= 10);
  db.close();
});

test('migração 8: rascunho vira lista de subtarefas; cada atividade existente vira uma subtarefa sem CAT/tamanho', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrations.js');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  for (const m of MIGRATIONS.slice(0, 7)) (typeof m === 'function' ? m(db) : db.exec(m));
  db.prepare('INSERT INTO schema_version (version) VALUES (7)').run();
  db.prepare("INSERT INTO support_templates (id, name, is_public, owner_id, created_at, updated_at) VALUES ('t1', 'Meu', 0, NULL, 1, 1)").run();
  db.prepare("INSERT INTO support_templates (id, name, is_public, owner_id, created_at, updated_at) VALUES ('t2', 'Vazio', 1, NULL, 1, 1)").run();
  const add = db.prepare('INSERT INTO support_draft_activities (template_id, position, action, activity) VALUES (?, ?, ?, ?)');
  add.run('t1', 0, 'Analisar', 'o script SQL atual');
  add.run('t1', 1, 'Desenvolver', 'a carga nova do painel');
  add.run('t1', 2, 'Testar', 'a carga com dados reais');
  migrate(db);
  assert.equal(db.prepare('SELECT version FROM schema_version').get().version, MIGRATIONS.length);
  assert.ok(MIGRATIONS.length >= 8);
  const subs = db.prepare("SELECT position, cat, size FROM support_draft_subtasks WHERE template_id = 't1' ORDER BY position").all().map((r) => ({ ...r }));
  assert.deepEqual(subs, [{ position: 0, cat: null, size: null }, { position: 1, cat: null, size: null }, { position: 2, cat: null, size: null }]);
  const acts = db.prepare("SELECT position, subtask, action, activity FROM support_draft_activities WHERE template_id = 't1' ORDER BY position").all().map((r) => ({ ...r }));
  assert.deepEqual(acts, [
    { position: 0, subtask: 0, action: 'Analisar', activity: 'o script SQL atual' },
    { position: 1, subtask: 1, action: 'Desenvolver', activity: 'a carga nova do painel' },
    { position: 2, subtask: 2, action: 'Testar', activity: 'a carga com dados reais' },
  ]);
  // "Padrão" (sistema) também convertido; rascunho sem atividade fica sem subtarefa.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_draft_subtasks WHERE template_id = 'padrao'").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_draft_subtasks WHERE template_id = 't2'").get().n, 0);
  // Tamanho fora da lista é recusado; excluir o rascunho leva as subtarefas.
  assert.throws(() => db.prepare("INSERT INTO support_draft_subtasks (template_id, position, cat, size) VALUES ('t1', 9, 'CAT-1', 'XG')").run(), /CHECK/);
  db.prepare("DELETE FROM support_templates WHERE id = 't1'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM support_draft_subtasks WHERE template_id = 't1'").get().n, 0);
  db.close();
});

test('migração 8: falha no meio desfaz tudo (roda na transação da migração)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrations.js');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  for (const m of MIGRATIONS.slice(0, 7)) (typeof m === 'function' ? m(db) : db.exec(m));
  db.prepare('INSERT INTO schema_version (version) VALUES (7)').run();
  // Tabela com o nome que a migração 8 cria: a migração falha e nada dela fica.
  db.exec('CREATE TABLE support_draft_subtasks (x INTEGER)');
  assert.throws(() => migrate(db));
  assert.equal(db.prepare('SELECT version FROM schema_version').get().version, 7);
  assert.deepEqual(db.prepare('PRAGMA table_info(support_draft_activities)').all().map((c) => c.name), ['template_id', 'position', 'action', 'activity']);
  db.close();
});

test('migração 9: subtarefas convertidas dos itens antigos recebem o CAT e o tamanho do item (só onde estão vazios)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../src/db/migrations.js');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  for (const m of MIGRATIONS.slice(0, 6)) (typeof m === 'function' ? m(db) : db.exec(m));
  db.prepare('INSERT INTO schema_version (version) VALUES (6)').run();
  const tpl = (id) => db.prepare("INSERT INTO support_templates (id, name, is_public, owner_id, created_at, updated_at) VALUES (?, ?, 0, NULL, 1, 1)").run(id, id);
  const item = db.prepare('INSERT INTO support_template_items (template_id, position, cat, size, summary, description) VALUES (?, ?, ?, ?, ?, ?)');
  tpl('t1'); // convertido e intocado
  item.run('t1', 0, 'CAT-105', 'G', 'Diagnóstico da demanda {EPICO}', '');
  item.run('t1', 1, 'CAT-200', 'Hora', 'Revisar o painel publicado {EPICO}', '');
  tpl('t2'); // convertido e depois editado (atividade trocada): não recebe nada
  item.run('t2', 0, 'CAT-166', 'P', 'Script de carga {EPICO}', '');
  tpl('t3'); // item com CAT-87 (agrupadora) ou fora do padrão: não recebe
  item.run('t3', 0, 'CAT-87', 'P', 'Agrupadora antiga {EPICO}', '');
  item.run('t3', 1, 'xyz', 'M', 'Algo estranho {EPICO}', '');
  // Roda até a 8 e simula as edições feitas depois dela.
  const { MIGRATIONS: all } = await import('../src/db/migrations.js');
  for (const m of all.slice(6, 8)) m(db);
  db.prepare('UPDATE schema_version SET version = 8').run();
  db.prepare("UPDATE support_draft_activities SET activity = 'outra atividade qualquer' WHERE template_id = 't2'").run();
  db.prepare("UPDATE support_draft_subtasks SET cat = 'CAT-105' WHERE template_id = 't1' AND position = 1").run(); // já preenchido: fica
  migrate(db);
  assert.equal(db.prepare('SELECT version FROM schema_version').get().version, all.length); // roda a 9 e as seguintes
  const subs = (id) => db.prepare('SELECT position, cat, size FROM support_draft_subtasks WHERE template_id = ? ORDER BY position').all(id).map((r) => ({ ...r }));
  assert.deepEqual(subs('padrao'), [{ position: 0, cat: 'CAT-105', size: 'M' }, { position: 1, cat: 'CAT-166', size: 'P' }]);
  assert.deepEqual(subs('t1'), [{ position: 0, cat: 'CAT-105', size: 'G' }, { position: 1, cat: 'CAT-105', size: null }]);
  assert.deepEqual(subs('t2'), [{ position: 0, cat: null, size: null }]);
  assert.deepEqual(subs('t3'), [{ position: 0, cat: null, size: null }, { position: 1, cat: null, size: null }]);
  db.close();
});
