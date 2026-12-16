// Tela "Mudar status": árvore, prévia do caminho e mudança passo a passo pelo fluxo do Jira.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStatusService, parseStatusInput } from '../src/status/service.js';
import { shortestPath, pickStep } from '../src/status/path.js';
import { createMemoryWorkflow } from '../src/db/workflow.js';

const ME = 'acc-me';
const CAT = { Aberto: 'new', 'Aguardando Execução': 'new', 'Em Execução': 'indeterminate', 'Em Homologação': 'indeterminate', Concluído: 'done', Priorizado: 'new' };
const st = (name) => ({ name, statusCategory: { key: CAT[name] } });
const TYPES = { epic: { id: '10000', name: 'Épico', hierarchyLevel: 1 }, task: { id: '10002', name: 'Tarefa', hierarchyLevel: 0 }, sub: { id: '10003', name: 'Subtarefa', hierarchyLevel: -1 } };
const issue = (key, type, status, { parent, assignee = ME, project = key.split('-')[0] } = {}) => ({ key, fields: {
  summary: `Item ${key}`, issuetype: TYPES[type], status: st(status), project: { key: project }, assignee: assignee ? { accountId: assignee } : null, ...(parent ? { parent: { key: parent } } : {}),
} });
// Fluxo por tipo: status atual → [destinos]; required: destinos que pedem campo obrigatório.
const FLOW = {
  '10002': { Aberto: ['Aguardando Execução'], 'Aguardando Execução': ['Em Execução', 'Aberto'], 'Em Execução': ['Em Homologação', 'Concluído'], 'Em Homologação': ['Concluído'] },
  '10003': { Aberto: ['Aguardando Execução', 'Concluído'], 'Aguardando Execução': ['Em Execução'], 'Em Execução': ['Concluído'] },
  '10000': { Aberto: ['Priorizado'], Priorizado: ['Em Execução'], 'Em Execução': ['Concluído'] },
};

function fakeJira(list, { required = [], failTo = [] } = {}) {
  const issues = new Map(list.map((i) => [i.key, structuredClone(i)]));
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200, data });
  const client = {
    async call(req) {
      calls.push(req);
      const { method = 'GET', path, body } = req;
      let m;
      if (path === '/rest/api/3/myself') return ok({ accountId: ME });
      if (path === '/rest/api/3/search/jql') {
        const parents = body.jql.match(/^parent in \(([^)]*)\)/)?.[1].split(',').map((x) => x.trim());
        if (parents) return ok({ issues: [...issues.values()].filter((i) => parents.includes(i.fields.parent?.key)), isLast: true });
        return ok({ issues: [...issues.values()].filter((i) => i.fields.assignee?.accountId === ME), isLast: true });
      }
      if (path === '/rest/api/3/issue/bulkfetch') return ok({ issues: body.issueIdsOrKeys.map((k) => issues.get(k)).filter(Boolean) });
      if ((m = path.match(/^\/rest\/api\/3\/project\/([^/]+)\/statuses$/))) {
        return ok(Object.entries(FLOW).map(([id, flow]) => ({ id, statuses: [...new Set([...Object.keys(flow), ...Object.values(flow).flat()])].map(st) })));
      }
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/))) {
        const i = issues.get(m[1]);
        const names = FLOW[i.fields.issuetype.id][i.fields.status.name] ?? [];
        const ts = names.map((name, n) => ({ id: String(700 + n), to: st(name), fields: required.includes(name) ? { resolution: { required: true, hasDefaultValue: false } } : {} }));
        if (method === 'GET') return ok({ transitions: ts });
        const t = ts.find((x) => x.id === body.transition.id);
        if (failTo.includes(t.to.name)) return { ok: false, status: 400, data: { errorMessages: ['recusado (simulado)'] } };
        i.fields.status = st(t.to.name);
        return { ok: true, status: 204, data: '' };
      }
      return { ok: false, status: 404, data: { errorMessages: [`não simulado: ${method} ${path}`] } };
    },
  };
  return { client, issues, calls };
}

function setup(list = [
  issue('BI-1', 'epic', 'Aberto', { assignee: 'outra' }),
  issue('QSENSE-10', 'task', 'Aberto', { parent: 'BI-1' }),
  issue('QSENSE-11', 'sub', 'Aberto', { parent: 'QSENSE-10' }),
  issue('BI-2', 'epic', 'Priorizado'),
  issue('QSENSE-20', 'task', 'Concluído', { parent: 'BI-2' }),
], opts) {
  const jira = fakeJira(list, opts);
  const workflow = createMemoryWorkflow();
  return { jira, workflow, svc: createStatusService({ client: jira.client, baseUrl: 'https://x.atlassian.net', workflow }) };
}
const statusOf = (q, k) => q.jira.issues.get(k).fields.status.name;

test('caminho: menor caminho conhecido; null quando o mapa não liga', () => {
  const edges = [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }, { from: 'A', to: 'C' }, { from: 'C', to: 'D' }];
  assert.deepEqual(shortestPath(edges, 'A', 'D'), ['C', 'D']);
  assert.deepEqual(shortestPath(edges, 'A', 'A'), []);
  assert.equal(shortestPath(edges, 'D', 'A'), null);
});

test('passo: direto > caminho conhecido > ordem conhecida > categoria; nunca volta', () => {
  const opts = [{ id: '1', to: 'Aguardando Execução', cat: 'new' }, { id: '2', to: 'Cancelado', cat: 'done' }];
  const base = { at: 'Aberto', atCat: 'new', target: 'Concluído', targetCat: 'done', edges: [], visited: new Set(['Aberto']) };
  assert.equal(pickStep({ ...base, options: opts }).to, 'Aguardando Execução'); // ordem conhecida antes da categoria
  assert.equal(pickStep({ ...base, target: 'X', targetCat: 'done', options: opts }).to, 'Cancelado'); // só a categoria avança
  assert.equal(pickStep({ ...base, target: 'X', targetCat: 'new', options: opts }), null);
  assert.equal(pickStep({ ...base, visited: new Set(['Aberto', 'Aguardando Execução']), options: [opts[0]] }), null);
});

test('árvore: épico → tarefa → subtarefa, em qualquer status; pai de outra pessoa entra como contexto', async () => {
  const q = setup();
  const t = await q.svc.tree();
  assert.deepEqual(t.items.map((n) => [n.key, n.mine, n.editable]), [['BI-1', false, false], ['BI-2', true, true]]);
  assert.deepEqual(t.items[0].children.map((n) => [n.key, n.editable]), [['QSENSE-10', true]]);
  assert.deepEqual(t.items[0].children[0].children.map((n) => [n.key, n.type, n.status]), [['QSENSE-11', 'Subtarefa', 'Aberto']]);
  assert.deepEqual(t.items[1].children.map((n) => [n.key, n.status]), [['QSENSE-20', 'Concluído']]);
  assert.ok(t.statuses['QSENSE:10002'].some((s) => s.name === 'Em Homologação'));
});

test('árvore: épico e tarefa concluídos trazem a subtarefa aberta de outra pessoa, que pode mudar', async () => {
  const q = setup([
    issue('BI-2985', 'epic', 'Concluído'),
    issue('QSENSE-4186', 'task', 'Concluído', { parent: 'BI-2985', assignee: 'outra' }),
    issue('QSENSE-4190', 'sub', 'Aguardando Execução', { parent: 'QSENSE-4186', assignee: 'outra' }),
    issue('QSENSE-4191', 'sub', 'Aberto', { parent: 'QSENSE-4186', assignee: null }),
  ]);
  const t = await q.svc.tree();
  const task = t.items[0].children[0];
  assert.deepEqual([t.items[0].key, task.key, task.editable], ['BI-2985', 'QSENSE-4186', true]);
  assert.deepEqual(task.children.map((n) => [n.key, n.status, n.mine, n.editable]), [['QSENSE-4190', 'Aguardando Execução', false, true], ['QSENSE-4191', 'Aberto', false, true]]);
  const r = await q.svc.change({ keys: ['QSENSE-4190'], target: 'Concluído' });
  assert.deepEqual(r.results.map((x) => [x.key, x.status, x.path]), [['QSENSE-4190', 'moved', ['Em Execução', 'Concluído']]]);
});

test('mudar: passa pelos status intermediários e aprende o caminho para a próxima prévia', async () => {
  const q = setup();
  const before = await q.svc.preview({ keys: ['QSENSE-10'], target: 'Concluído' });
  assert.equal(before.items[0].path, null); // ainda não conhecido
  const r = await q.svc.change({ keys: ['QSENSE-10'], target: 'Concluído' });
  assert.deepEqual(r.results, [{ key: 'QSENSE-10', status: 'moved', from: 'Aberto', path: ['Aguardando Execução', 'Em Execução', 'Concluído'] }]);
  assert.equal(statusOf(q, 'QSENSE-10'), 'Concluído');
  q.jira.issues.get('QSENSE-10').fields.status = st('Aberto');
  const after = await q.svc.preview({ keys: ['QSENSE-10'], target: 'Concluído' });
  assert.deepEqual(after.items[0].path, ['Aguardando Execução', 'Em Execução', 'Concluído']);
});

test('mudar vários: subtarefa direto, épico pelo caminho; item de outra pessoa e status fora do fluxo = erro', async () => {
  const q = setup();
  const r = await q.svc.change({ keys: ['QSENSE-11', 'BI-2', 'BI-1'], target: 'Concluído' });
  assert.deepEqual(r.results.map((x) => [x.key, x.status, x.path ?? x.error]), [
    ['QSENSE-11', 'moved', ['Concluído']],
    ['BI-2', 'moved', ['Em Execução', 'Concluído']],
    ['BI-1', 'error', 'Item não está atribuído a você nem abaixo de um item seu.'],
  ]);
  assert.equal(statusOf(q, 'BI-1'), 'Aberto');
  const bad = await q.svc.preview({ keys: ['QSENSE-11'], target: 'Em Homologação' });
  assert.match(bad.items[0].error, /não existe no fluxo de Subtarefa/);
});

test('mudar: já no destino = sem mudança; campo obrigatório e recusa param com o caminho feito', async () => {
  const q = setup(undefined, { required: ['Concluído'] });
  const same = await q.svc.change({ keys: ['QSENSE-10'], target: 'Aberto' });
  assert.deepEqual(same.results, [{ key: 'QSENSE-10', status: 'unchanged', from: 'Aberto' }]);
  const r = await q.svc.change({ keys: ['QSENSE-10'], target: 'Concluído' });
  assert.equal(r.results[0].status, 'error');
  assert.match(r.results[0].error, /parou em "Em Execução".*campos obrigatórios/);
  assert.deepEqual(r.results[0].path, ['Aguardando Execução', 'Em Execução']);
  const q2 = setup(undefined, { failTo: ['Em Execução'] });
  const r2 = await q2.svc.change({ keys: ['QSENSE-10'], target: 'Concluído' });
  assert.match(r2.results[0].error, /parou em "Aguardando Execução": HTTP 400 recusado/);
});

test('mudar: sem caminho que avance = erro sem andar para trás', async () => {
  const q = setup();
  q.jira.issues.get('QSENSE-10').fields.status = st('Em Homologação');
  const r = await q.svc.change({ keys: ['QSENSE-10'], target: 'Aguardando Execução' });
  assert.equal(r.results[0].status, 'error');
  assert.match(r.results[0].error, /não há transição de "Em Homologação"/);
  assert.equal(statusOf(q, 'QSENSE-10'), 'Em Homologação');
});

test('validação do pedido', () => {
  assert.deepEqual(parseStatusInput({ keys: ['AB-1', 'AB-1'], target: ' Concluído ' }), { keys: ['AB-1'], target: 'Concluído' });
  assert.throws(() => parseStatusInput({ keys: [], target: 'X' }), /Escolha ao menos/);
  assert.throws(() => parseStatusInput({ keys: ['x'], target: 'X' }), /inválida/);
  assert.throws(() => parseStatusInput({ keys: ['AB-1'], target: '' }), /destino/);
});

test('mudar: filhos antes do pai (subtarefa, tarefa, épico), qualquer que seja a ordem pedida', async () => {
  const q = setup([
    issue('BI-5', 'epic', 'Priorizado'),
    issue('QSENSE-50', 'task', 'Em Execução', { parent: 'BI-5' }),
    issue('QSENSE-51', 'sub', 'Aberto', { parent: 'QSENSE-50' }),
  ]);
  const r = await q.svc.change({ keys: ['BI-5', 'QSENSE-50', 'QSENSE-51'], target: 'Concluído' });
  assert.deepEqual(r.results.map((x) => [x.key, x.status]), [['QSENSE-51', 'moved'], ['QSENSE-50', 'moved'], ['BI-5', 'moved']]);
  const posts = q.jira.calls.filter((c) => c.method === 'POST' && /transitions/.test(c.path)).map((c) => c.path.split('/')[5]);
  assert.equal(posts[0], 'QSENSE-51');
  assert.equal(posts.at(-1), 'BI-5');
  const p = await q.svc.preview({ keys: ['BI-5', 'QSENSE-51'], target: 'Aberto' });
  assert.deepEqual(p.items.map((x) => x.key), ['QSENSE-51', 'BI-5']);
});
