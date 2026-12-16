// Migrações do SQLite. Cada item de MIGRATIONS é um script SQL (ou uma função (db) => {} quando
// precisa transformar dados) aplicado uma única vez, em ordem, dentro de uma transação; `schema_version` guarda o número de migrações já aplicadas.
//
// Convenções:
//  - Timestamps (created_at, at, expires_at, ...): inteiros em epoch milissegundos (INTEGER).
//    Datas de calendário (rule_done.date, rule_log.date, since, until): 'AAAA-MM-DD' (TEXT).
//  - users.email: UNIQUE com COLLATE NOCASE (a unicidade ignora maiúsculas); a camada
//    de repositório grava sempre em minúsculas.
//  - Tudo que pertence a um usuário referencia users(id) com ON DELETE CASCADE.
//  - Ids de usuário/regra são TEXT (rules.id preserva os ids hex de 8 caracteres existentes).
//  - Segredos/tokens: só hash ou texto criptografado (*_hash, *_enc); nunca texto claro.
//  - Booleanos: INTEGER 0/1.

export const MIGRATIONS = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    active        INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE user_secrets (
    user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    jira_email        TEXT,
    jira_account_id   TEXT,
    jira_token_enc    TEXT,
    anthropic_key_enc TEXT,
    token_status      TEXT NOT NULL DEFAULT 'missing' CHECK (token_status IN ('ok','invalid','missing')),
    checked_at        INTEGER
  );

  CREATE TABLE sessions (
    id_hash    TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    role       TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
    created_by TEXT REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    used_by    TEXT REFERENCES users(id) ON DELETE CASCADE,
    used_at    INTEGER,
    kind       TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite','reset'))
  );

  CREATE TABLE rules (
    id      TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT NOT NULL,
    summary TEXT,
    start   TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    comment TEXT,
    since   TEXT,
    until   TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX idx_rules_user ON rules(user_id);

  CREATE TABLE rule_done (
    rule_id TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
    date    TEXT NOT NULL,
    status  TEXT NOT NULL,
    at      INTEGER NOT NULL,
    PRIMARY KEY (rule_id, date)
  );

  CREATE TABLE rule_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rule_id    TEXT,
    at         INTEGER NOT NULL,
    key        TEXT,
    date       TEXT,
    start      TEXT,
    minutes    INTEGER,
    status     TEXT NOT NULL,
    message    TEXT,
    worklog_id TEXT
  );
  CREATE INDEX idx_rule_log_user_at ON rule_log(user_id, at);

  CREATE TABLE user_settings (
    user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    auto_paused INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_favorites_user_key ON favorites(user_id, key);

  CREATE TABLE oauth_clients (
    client_id          TEXT PRIMARY KEY,
    client_secret_hash TEXT,
    redirect_uris      TEXT NOT NULL,
    name               TEXT,
    created_at         INTEGER NOT NULL
  );

  CREATE TABLE oauth_codes (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_challenge TEXT NOT NULL,
    redirect_uri   TEXT NOT NULL,
    scopes         TEXT,
    expires_at     INTEGER NOT NULL
  );

  CREATE TABLE oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('access','refresh')),
    client_id  TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scopes     TEXT,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  CREATE INDEX idx_oauth_tokens_user ON oauth_tokens(user_id);

  CREATE TABLE audit (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    at      INTEGER NOT NULL,
    via     TEXT NOT NULL CHECK (via IN ('web','mcp','auto')),
    action  TEXT NOT NULL,
    detail  TEXT
  );
  CREATE INDEX idx_audit_user_at ON audit(user_id, at);
  `,
  // Convites do tipo 'reset' apontam para o usuário cuja senha será redefinida.
  `
  ALTER TABLE invites ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
  `,
  // OAuth do MCP: metadados completos do cliente (SDK), resource do código e emissão do token.
  `
  ALTER TABLE oauth_clients ADD COLUMN metadata TEXT;
  ALTER TABLE oauth_codes ADD COLUMN resource TEXT;
  ALTER TABLE oauth_tokens ADD COLUMN created_at INTEGER;
  `,
  // Catálogo de UST (global, mantido pelo admin): CAT + tamanho → UST; meta guarda a última alteração.
  `
  CREATE TABLE ust_catalog (
    cat         TEXT NOT NULL,
    size        TEXT NOT NULL CHECK (size IN ('P','M','G','Hora')),
    ust         REAL NOT NULL CHECK (ust >= 0),
    task        TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (cat, size)
  );
  CREATE TABLE ust_catalog_meta (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    updated_at INTEGER NOT NULL,
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  `,
  // Modelos de tarefas de apoio: lista ordenada de { CAT, tamanho, título, descrição }.
  // owner_id NULL = modelo do sistema (só o admin edita; usuário apagado deixa os modelos dele assim). users.can_create_templates: o admin
  // habilita usuários comuns a criar modelos. user_settings.last_template_id: último modelo usado.
  // O "Padrão" repete os textos de src/support/models.js (Análise CAT-105 M e Implementação CAT-166 P).
  `
  CREATE TABLE support_templates (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    is_public  INTEGER NOT NULL DEFAULT 0,
    owner_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX idx_support_templates_owner ON support_templates(owner_id);
  CREATE TABLE support_template_items (
    template_id TEXT NOT NULL REFERENCES support_templates(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    cat         TEXT NOT NULL,
    size        TEXT NOT NULL CHECK (size IN ('P','M','G','Hora')),
    summary     TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (template_id, position)
  );
  ALTER TABLE users ADD COLUMN can_create_templates INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE user_settings ADD COLUMN last_template_id TEXT REFERENCES support_templates(id) ON DELETE SET NULL;
  INSERT INTO support_templates (id, name, is_public, owner_id, created_at, updated_at)
    VALUES ('padrao', 'Padrão', 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
  INSERT INTO support_template_items (template_id, position, cat, size, summary, description) VALUES
    ('padrao', 0, 'CAT-105', 'M', 'Analise da demanda {EPICO}', 'Analise da demanda {EPICO}. Levantamento das necessidades para execução.'),
    ('padrao', 1, 'CAT-166', 'P', 'Implementação da demanda {EPICO}', 'Desenvolvimento e Testes da Demanda {EPICO}. Criação de scripts Python, AQL e desenvolvimento de telas para atender a necessidade do usuário chave.');
  `,
  // Espaço (projeto do Jira, id) usado na última criação de épico pelo calendário: vira o padrão.
  `
  ALTER TABLE user_settings ADD COLUMN epic_project_id TEXT;
  `,
  // Parte 3: modelos viram rascunhos (nome + atividades Ação + Atividade) e a fase das subtarefas
  // criadas pelo app. Os itens antigos (CAT, tamanho, título) ficam em support_template_items sem
  // uso: cada um vira uma atividade, "Analisar" para CAT-105 e "Desenvolver" para os demais, com o
  // título sem {EPICO}. support_subtasks: fase de cada subtarefa criada (chave do Jira).
  (db) => {
    db.exec(`
    CREATE TABLE support_draft_activities (
      template_id TEXT NOT NULL REFERENCES support_templates(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      action      TEXT NOT NULL,
      activity    TEXT NOT NULL,
      PRIMARY KEY (template_id, position)
    );
    CREATE TABLE support_subtasks (
      key        TEXT PRIMARY KEY,
      phase      TEXT NOT NULL CHECK (phase IN ('analise','execucao','testes','producao')),
      epic_key   TEXT NOT NULL,
      user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_support_subtasks_epic ON support_subtasks(epic_key);
    `);
    const add = db.prepare('INSERT INTO support_draft_activities (template_id, position, action, activity) VALUES (?, ?, ?, ?)');
    for (const r of db.prepare('SELECT template_id, position, cat, summary FROM support_template_items ORDER BY template_id, position').all()) {
      add.run(r.template_id, r.position, r.cat === 'CAT-105' ? 'Analisar' : 'Desenvolver', draftActivityFromTitle(r.summary));
    }
  },
  // Rascunho vira uma lista ordenada de subtarefas (CAT e tamanho opcionais) com as atividades de
  // cada uma. support_draft_activities.position continua sendo a ordem geral das atividades no
  // rascunho; subtask = position da subtarefa dona. Conversão: cada atividade existente vira uma
  // subtarefa própria, sem CAT nem tamanho.
  (db) => {
    db.exec(`
    ALTER TABLE support_draft_activities ADD COLUMN subtask INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE support_draft_subtasks (
      template_id TEXT NOT NULL REFERENCES support_templates(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      cat         TEXT,
      size        TEXT CHECK (size IS NULL OR size IN ('P','M','G','Hora')),
      PRIMARY KEY (template_id, position)
    );
    INSERT INTO support_draft_subtasks (template_id, position, cat, size)
      SELECT template_id, position, NULL, NULL FROM support_draft_activities;
    UPDATE support_draft_activities SET subtask = position;
    `);
  },
  // Complemento da 8: a subtarefa convertida de um item de modelo antigo (o "Padrão" e os demais)
  // recebe o CAT e o tamanho do item, só onde estão vazios. Vale só se a subtarefa ainda é a que a
  // conversão criou (uma atividade, com a ação e o texto vindos daquele item) e se o item tem CAT
  // no formato CAT-nnn (CAT-87, da agrupadora, fica de fora). O tamanho só entra se o CAT da
  // subtarefa ficar igual ao do item.
  (db) => {
    const rows = db.prepare(`SELECT s.template_id, s.position, s.cat, s.size, i.cat AS item_cat, i.size AS item_size, i.summary
      FROM support_draft_subtasks s
      JOIN support_template_items i ON i.template_id = s.template_id AND i.position = s.position
      WHERE s.cat IS NULL OR s.size IS NULL`).all();
    const acts = db.prepare('SELECT action, activity FROM support_draft_activities WHERE template_id = ? AND subtask = ?');
    const set = db.prepare('UPDATE support_draft_subtasks SET cat = ?, size = ? WHERE template_id = ? AND position = ?');
    for (const r of rows) {
      const cat = String(r.item_cat ?? '').trim().toUpperCase();
      if (!/^CAT-\d{1,6}$/.test(cat) || cat === 'CAT-87' || !['P', 'M', 'G', 'Hora'].includes(r.item_size)) continue;
      const list = acts.all(r.template_id, r.position);
      const action = r.item_cat === 'CAT-105' ? 'Analisar' : 'Desenvolver';
      if (list.length !== 1 || list[0].action !== action || list[0].activity !== draftActivityFromTitle(r.summary)) continue;
      const newCat = r.cat ?? cat;
      const newSize = r.size ?? (newCat === cat ? r.item_size : null);
      set.run(newCat, newSize, r.template_id, r.position);
    }
  },
  // Tela "Mudar status": mapa das transições já vistas no Jira, por projeto e tipo de item (o Jira
  // só mostra as transições do status atual sem permissão de administrador). Comum a todos.
  `CREATE TABLE workflow_edges (
    project     TEXT NOT NULL,
    type_id     TEXT NOT NULL,
    from_status TEXT NOT NULL,
    to_status   TEXT NOT NULL,
    seen_at     INTEGER NOT NULL,
    PRIMARY KEY (project, type_id, from_status, to_status)
  );`,
];

// Título de um item de modelo antigo → texto da atividade: sem {EPICO} e sem separador sobrando.
// Texto curto (abaixo dos 10 caracteres da validação) ganha " da demanda"; cortado em 300.
export function draftActivityFromTitle(summary) {
  const text = String(summary ?? '').replaceAll('{EPICO}', ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[\s\-–—:·|]+|[\s\-–—:·|]+$/g, '').trim() || 'Atividade';
  return (text.length < 10 ? `${text} da demanda` : text).slice(0, 300);
}

export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  const atual = row?.v ?? 0;
  for (let i = atual; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      const m = MIGRATIONS[i];
      if (typeof m === 'function') m(db);
      else db.exec(m);
      db.exec('DELETE FROM schema_version');
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(i + 1);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
