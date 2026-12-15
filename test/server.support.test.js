// Rotas das Tarefas de apoio: CRUD de rascunhos (só o admin cria, altera e exclui; visibilidade) e o wizard da tarefa agrupadora (ações, situação da
// agrupadora, prévia e criação com auditoria support.group).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestApp } from './helpers/app.js';
import { quickSetup } from './helpers/quick.js';
import { createCatalogRepo } from '../src/db/catalog.js';
import { createTemplateRepo } from '../src/db/templates.js';

const CATALOG = [
  { cat: 'CAT-105', size: 'P', ust: 1, task: 'Realizar diagnóstico' },
  { cat: 'CAT-105', size: 'M', ust: 2, task: 'Realizar diagnóstico' },
  { cat: 'CAT-166', size: 'P', ust: 8, task: 'Manter script' },
  { cat: 'CAT-200', size: 'G', ust: 5, task: 'Revisar painel' },
];

async function setup(opts) {
  const q = quickSetup(opts);
  const t = await makeTestApp({ services: q.ctx });
  createCatalogRepo(t.db).replaceAll(CATALOG, null);
  const bia = t.login({ email: 'bia@x.com', name: 'Bia' });
  const caio = t.login({ email: 'caio@x.com', name: 'Caio' });
  return { ...t, jira: q.jira, bia, caio };
}

const act = (text = 'o script SQL e o documento', action = 'Analisar') => ({ action, text });
const sub = (o = {}) => ({ cat: 'CAT-105', size: 'M', activities: [act()], ...o });
const body = (o = {}) => ({ name: 'Meu rascunho', public: false, subtasks: [sub()], ...o });
const audits = (db) => db.prepare('SELECT action, detail FROM audit ORDER BY id').all().map((r) => [r.action, JSON.parse(r.detail)]);

// ---------- rascunhos ----------
test('GET templates: Padrão (rascunho) visível para todos, com subtarefas, canEdit e último usado', async () => {
  const t = await setup();
  const r = await (await t.caio.json('GET', '/api/support/templates')).json();
  assert.equal(r.canEdit, false);
  assert.equal(r.lastUsedId, 'padrao');
  assert.deepEqual(r.templates.map((x) => [x.id, x.name, x.public, x.system, x.canEdit]), [['padrao', 'Padrão', true, true, false]]);
  assert.deepEqual(r.templates[0].subtasks.map((x) => [x.cat, x.size, x.activities.map((a) => a.action)]), [['CAT-105', 'M', ['Analisar']], ['CAT-166', 'P', ['Desenvolver']]]);
  assert.equal(r.templates[0].activities, undefined);
  const admin = await (await t.json('GET', '/api/support/templates')).json();
  assert.equal(admin.canEdit, true);
  assert.equal(admin.templates[0].canEdit, true);
});

test('criar rascunho: só o admin; usuário comum recebe 403 com a mensagem; auditoria sem textos', async () => {
  const t = await setup();
  for (const who of [t.caio, t.bia]) {
    const no = await who.json('POST', '/api/support/templates', body());
    assert.equal(no.status, 403);
    assert.equal((await no.json()).error, 'Só o administrador cria rascunhos.');
  }
  const res = await t.json('POST', '/api/support/templates', body());
  assert.equal(res.status, 200);
  const { template } = await res.json();
  assert.equal(template.ownerName, 'Ana');
  assert.equal(template.canEdit, true);
  assert.deepEqual(template.subtasks, [sub()]);
  assert.equal((await t.json('POST', '/api/support/templates', body({ name: 'Do admin', public: true }))).status, 200);
  const two = body({ name: 'Duas', subtasks: [sub(), sub({ cat: 'CAT-166', size: 'P', activities: [act(), act('a carga nova do painel', 'Desenvolver')] })] });
  const res2 = await t.json('POST', '/api/support/templates', two);
  assert.equal(res2.status, 200);
  assert.deepEqual((await res2.json()).template.subtasks, two.subtasks);
  assert.deepEqual(audits(t.db).map(([a, d]) => [a, d.name, d.subtasks, d.activities]), [
    ['support.template.create', 'Meu rascunho', 1, 1], ['support.template.create', 'Do admin', 1, 1], ['support.template.create', 'Duas', 2, 3],
  ]);
});

test('usuário comum: vê os públicos só para leitura (canEdit false) e não altera nem exclui nem os próprios antigos', async () => {
  const t = await setup();
  const repo = createTemplateRepo(t.db);
  // Rascunho antigo de um usuário comum (de quando ele podia criar): continua dele, mas só o admin mexe.
  const own = repo.create({ name: 'Antigo da Bia', public: false, subtasks: [sub()] }, t.bia.user.id);
  const { template: pub } = await (await t.json('POST', '/api/support/templates', body({ name: 'Público', public: true }))).json();
  const { template: priv } = await (await t.json('POST', '/api/support/templates', body({ name: 'Privado do admin' }))).json();
  const list = async (who) => (await (await who.json('GET', '/api/support/templates')).json());
  const bia = await list(t.bia);
  assert.equal(bia.canEdit, false);
  assert.deepEqual(bia.templates.map((x) => [x.name, x.canEdit, x.usable]), [['Padrão', false, true], ['Antigo da Bia', false, true], ['Público', false, true]]);
  assert.deepEqual((await list(t.caio)).templates.map((x) => x.name), ['Padrão', 'Público']);
  assert.deepEqual((await list(t)).templates.map((x) => x.name), ['Padrão', 'Antigo da Bia', 'Privado do admin', 'Público']);
  for (const id of [own.id, pub.id, 'padrao']) {
    const put = await t.bia.json('PUT', `/api/support/templates/${id}`, body());
    assert.equal(put.status, 403, id);
    assert.equal((await put.json()).error, 'Só o administrador cria rascunhos.');
    assert.equal((await t.bia.json('DELETE', `/api/support/templates/${id}`)).status, 403, id);
  }
  assert.equal((await t.caio.json('PUT', `/api/support/templates/${priv.id}`, body())).status, 404);
  assert.equal(repo.get(own.id).name, 'Antigo da Bia');
});

test('editar/excluir: o admin edita e exclui qualquer um; o rascunho do sistema não se exclui', async () => {
  const t = await setup();
  const own = createTemplateRepo(t.db).create({ name: 'Antigo da Bia', public: false, subtasks: [sub()] }, t.bia.user.id);
  const put = await t.json('PUT', `/api/support/templates/${own.id}`, body({ name: 'Renomeado', public: true }));
  assert.equal(put.status, 200);
  assert.equal((await put.json()).template.name, 'Renomeado');
  assert.equal((await t.json('DELETE', `/api/support/templates/${own.id}`)).status, 200);
  assert.equal((await t.json('DELETE', `/api/support/templates/${own.id}`)).status, 404);
  const del = await t.json('DELETE', '/api/support/templates/padrao');
  assert.equal(del.status, 403);
  assert.match((await del.json()).error, /Padrão.*não pode ser excluído/);
  assert.equal((await t.json('PUT', '/api/support/templates/padrao', body({ name: 'Padrão', public: true }))).status, 200);
});

test('validação do rascunho no servidor (400 com mensagem)', async () => {
  const t = await setup();
  const cases = [
    [body({ name: '' }), /nome/i],
    [body({ name: 'x'.repeat(81) }), /80/],
    [body({ subtasks: [] }), /1 a 20 subtarefas/],
    [body({ subtasks: Array.from({ length: 21 }, () => sub()) }), /1 a 20 subtarefas/],
    [body({ subtasks: [sub({ activities: Array.from({ length: 51 }, () => act()) })] }), /50 atividades/],
    [body({ subtasks: [sub({ activities: [] })] }), /Subtarefa 1/],
    [body({ subtasks: [sub({ activities: [act('o script', 'Dançar')] })] }), /ação/],
    [body({ subtasks: [sub({ activities: [act('curta')] })] }), /10 a 300/],
    [body({ subtasks: [sub({ cat: 'CAT-999' })] }), /CAT-999 não está no catálogo/],
    [body({ subtasks: [sub({ cat: 'CAT-166', size: 'G' })] }), /CAT-166 não tem tamanho G/],
    [{ name: 'Antigo', public: false, activities: [act()] }, /subtarefas/],
    [body({ public: 'sim' }), /público/i],
  ];
  for (const [b, re] of cases) {
    const res = await t.json('POST', '/api/support/templates', b);
    assert.equal(res.status, 400, JSON.stringify(b).slice(0, 80));
    assert.match((await res.json()).error, re);
  }
  assert.equal(audits(t.db).length, 0);
});

test('rotas de rascunho recusam Origin externo', async () => {
  const t = await setup();
  const evil = { Origin: 'https://evil.example' };
  assert.equal((await t.json('POST', '/api/support/templates', body(), evil)).status, 403);
  assert.equal((await t.json('PUT', '/api/support/templates/padrao', body(), evil)).status, 403);
  assert.equal((await t.json('DELETE', '/api/support/templates/padrao', undefined, evil)).status, 403);
  assert.equal(audits(t.db).length, 0);
});

test('a chave "Pode criar modelos" não existe mais: rota removida e usuário sem o campo', async () => {
  const t = await setup();
  const id = t.caio.user.id;
  assert.equal((await t.json('PUT', `/api/admin/usuarios/${id}/modelos`, { pode: true })).status, 404);
  assert.equal((await t.caio.json('PUT', `/api/admin/usuarios/${id}/modelos`, { pode: true })).status, 403);
  const list = await (await t.json('GET', '/api/admin/usuarios')).json();
  assert.ok(list.users.every((u) => !('canCreateTemplates' in u)));
  assert.equal((await (await t.caio.json('GET', '/api/support/templates')).json()).canEdit, false);
  assert.equal(audits(t.db).length, 0);
});

// ---------- wizard da agrupadora ----------
const acts = [act('a parte 1 do painel de vendas'), act('a parte 2 do painel de vendas', 'Desenvolver'), act('a parte 3 do painel de vendas', 'Testar')];
const groupBody = (o = {}) => ({
  epicKey: 'BI-1', group: { summary: 'Apoio da demanda {EPICO}' }, activities: acts, totalMinutes: 480,
  subtasks: [
    { activities: [0, 1], cat: 'CAT-105', size: 'M', summary: 'Título secreto 1', description: 'Descrição secreta', minutes: 240 },
    { activities: [2], cat: 'CAT-200', size: 'G', summary: 'Título secreto 2', description: '', minutes: 240 },
  ],
  mode: 'percent', percents: { analise: 10, execucao: 50, testes: 30, producao: 10 },
  startDate: '2026-11-30', startTime: '08:00', dailyLimit: 480, ...o,
});
const grid = [
  { sub: 0, date: '2026-11-30', start: '08:00', minutes: 240, comment: 'Comentário secreto' },
  { sub: 1, date: '2026-11-30', start: '12:00', minutes: 240, comment: '' },
];

test('GET /actions: lista fixa de ações e fases, sem exigir token', async () => {
  const t = await setup();
  const r = await (await t.json('GET', '/api/support/actions')).json();
  assert.equal(r.actions.length, 15);
  assert.deepEqual(r.phases.map((p) => p.id), ['analise', 'execucao', 'testes', 'producao']);
  assert.deepEqual(r.defaultPercent, { analise: 10, execucao: 50, testes: 30, producao: 10 });
  assert.equal(r.limits.subtaskMax, 450);
});

test('GET /group: situação da agrupadora; chave inválida 400; épico alheio 400', async () => {
  const t = await setup();
  const r = await t.json('GET', '/api/support/group?epic=BI-1');
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).group, { status: 'new' });
  assert.equal((await t.json('GET', '/api/support/group?epic=x')).status, 400);
  assert.equal((await t.json('GET', '/api/support/group?epic=BI-77')).status, 400);
});

test('POST /group/preview: valida (400), propõe a grade e não grava', async () => {
  const t = await setup();
  const bad = await t.json('POST', '/api/support/group/preview', groupBody({ totalMinutes: 2400 }));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, '40h exigem 6 subtarefas; você descreveu 3 atividades. Detalhe mais 3 atividades.');
  const res = await t.json('POST', '/api/support/group/preview', groupBody());
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out.subtasks.map((s) => s.phase), ['analise', 'testes']);
  assert.deepEqual(out.worklogs.map((w) => [w.sub, w.date, w.start, w.minutes]), [[0, '2026-11-30', '08:00', 240], [1, '2026-11-30', '12:00', 240]]);
  assert.equal(t.jira.calls.filter((c) => c.method === 'POST' && (c.path === '/rest/api/3/issue' || /\/worklog$/.test(c.path))).length, 0);
  assert.equal(audits(t.db).length, 0);
});

test('POST /group: exige a grade; cria tudo, guarda o rascunho usado e audita sem textos', async () => {
  const t = await setup();
  assert.equal((await t.json('POST', '/api/support/group', groupBody())).status, 400);
  const res = await t.json('POST', '/api/support/group', groupBody({ worklogs: grid, templateId: 'padrao' }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.group.status, 'created');
  assert.deepEqual(out.subtasks.map((s) => s.status), ['created', 'created']);
  assert.deepEqual(out.worklogs.map((s) => s.status), ['created', 'created']);
  const [[action, d]] = audits(t.db);
  assert.equal(action, 'support.group');
  assert.deepEqual(d, {
    epic: 'BI-1', group: 'QSENSE-900', groupCreated: true, groupStatus: 'created',
    subtasks: [
      { cat: 'CAT-105', size: 'M', minutes: 240, phase: 'analise', key: 'QSENSE-901', status: 'created' },
      { cat: 'CAT-200', size: 'G', minutes: 240, phase: 'testes', key: 'QSENSE-902', status: 'created' },
    ],
    totalMinutes: 480, logHours: true, worklogs: 2, worklogsCreated: 2,
  });
  assert.doesNotMatch(JSON.stringify(d), /secret/);
});

test('POST /group: Origin externo 403; sobreposição com o Jira 409 sem gravar', async () => {
  const t = await setup();
  assert.equal((await t.json('POST', '/api/support/group', groupBody({ worklogs: grid }), { Origin: 'https://evil.example' })).status, 403);
  t.jira.worklogs['QSENSE-1'] = [{ id: '9', author: { accountId: 'acc-me' }, started: '2026-11-30T09:00:00.000-0300', timeSpentSeconds: 1800 }];
  const res = await t.json('POST', '/api/support/group', groupBody({ worklogs: grid }));
  assert.equal(res.status, 409);
  assert.equal(t.jira.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue').length, 0);
  assert.equal(audits(t.db).length, 0);
});

test('POST /group sem apontar (logHours false): sem grade, só agrupadora e subtarefas; auditoria marca', async () => {
  const t = await setup();
  const res = await t.json('POST', '/api/support/group', groupBody({ logHours: false }));
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.group.status, 'created');
  assert.deepEqual(out.subtasks.map((s) => s.status), ['created', 'created']);
  assert.deepEqual(out.worklogs, []);
  const [[, d]] = audits(t.db);
  assert.deepEqual([d.logHours, d.worklogs, d.worklogsCreated], [false, 0, 0]);
});

// ---------- concluir tarefas de apoio ----------
test('concluir: prévia não grava; POST valida (400), conclui e audita', async () => {
  const t = await setup({ workflow: { Aberto: ['Concluído'] } });
  const pv = await t.json('GET', '/api/support/complete?epic=BI-1');
  assert.equal(pv.status, 200);
  assert.deepEqual((await pv.json()).tasks.map((x) => [x.key, x.done]), [['QSENSE-1', false]]);
  assert.equal((await t.json('GET', '/api/support/complete?epic=nada')).status, 400);
  assert.equal(t.jira.calls.filter((c) => c.method === 'POST' && /transitions/.test(c.path)).length, 0);
  const bad = await t.json('POST', '/api/support/complete', { epicKey: 'BI-1', keys: ['x'] });
  assert.equal(bad.status, 400);
  const res = await t.json('POST', '/api/support/complete', { epicKey: 'BI-1', keys: ['QSENSE-1'] });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).transitions.map((x) => [x.key, x.status]), [['QSENSE-1', 'moved']]);
  assert.equal(t.jira.issues.get('QSENSE-1').fields.status.name, 'Concluído');
  assert.deepEqual(audits(t.db).at(-1), ['support.complete', { epic: 'BI-1', keys: ['QSENSE-1'], moved: ['QSENSE-1'], errors: [] }]);
});
