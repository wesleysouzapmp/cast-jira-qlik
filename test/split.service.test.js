// Quebra de atividade: busca de subtarefas, prévia e gravação (conversão em Tarefa de apoio, pai
// épico, CAT-87, subtarefas novas em Em Execução e apontamentos movidos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSplitService, parseSplitInput, parseSplitQuery } from '../src/split/service.js';

const ME = 'acc-me';
const CATF = 'customfield_10104';
const SIZEF = 'customfield_20000';
const cat = (n) => ({ value: 'Serviços', child: { id: String(n), value: `CAT-${n} - Item ${n}` } });
const SUB = { id: '10003', name: 'Subtarefa', subtask: true, hierarchyLevel: -1 };
const TASK = { id: '10002', name: 'Tarefa de apoio', subtask: false, hierarchyLevel: 0 };
let ids = 2000;
const issue = (key, type, { parent, hours = 0, catN = 164, status = 'Concluído', assignee = ME, size = 'M' } = {}) => ({
  key, id: String(ids++),
  fields: { summary: `Item ${key}`, status: { name: status }, issuetype: type, project: { key: key.split('-')[0] }, assignee: assignee ? { accountId: assignee } : null,
    timespent: hours * 3600, [CATF]: cat(catN), [SIZEF]: { value: size }, ...(parent ? { parent: { key: parent } } : {}) },
});
const base = () => [
  issue('BI-2985', { id: '10000', name: 'Épico', hierarchyLevel: 1 }, { catN: 1 }),
  issue('QSENSE-4186', TASK, { parent: 'BI-2985', catN: 87 }),
  issue('QSENSE-4188', SUB, { parent: 'QSENSE-4186', hours: 20 }),
];
const wlog = (id, started, minutes, author = ME, text = `c${id}`) => ({ id: String(id), started, timeSpentSeconds: minutes * 60, author: { accountId: author },
  comment: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } });
const WLS = () => ({ 'QSENSE-4188': [wlog(1, '2026-12-01T08:00:00.000-0300', 120), wlog(2, '2026-12-02T08:00:00.000-0300', 120), wlog(3, '2026-12-03T08:00:00.000-0300', 120), wlog(4, '2026-12-04T08:00:00.000-0300', 120), wlog(9, '2026-12-04T10:00:00.000-0300', 60, 'outra')] });

function setup({ issues = base(), worklogs = WLS(), failSubtaskAt = 0, failDelete = [], failMove = false, failParent = false } = {}) {
  const byKey = new Map(issues.map((i) => [i.key, structuredClone(i)]));
  const byId = () => new Map([...byKey.values()].map((i) => [i.id, i]));
  const wls = structuredClone(worklogs);
  const calls = [];
  const tasks = new Map();
  let nextWl = 500;
  const ok = (data, status = 200) => ({ ok: true, status, data });
  const client = {
    async call(req) {
      calls.push(req);
      const { method = 'GET', path, body } = req;
      let m;
      if (path === '/rest/api/3/myself') return ok({ accountId: ME });
      if (path === '/rest/api/3/search/jql') return ok({ issues: [...byKey.values()].filter((i) => i.fields.assignee?.accountId === ME && i.fields.issuetype.subtask), isLast: true });
      if (path === '/rest/api/3/issue/bulkfetch') return ok({ issues: body.issueIdsOrKeys.map((k) => byKey.get(k)).filter(Boolean) });
      if (path === '/rest/api/3/bulk/issues/move' && method === 'POST') {
        const [[target, src]] = Object.entries(body.targetToSourcesMapping);
        if (failMove) return { ok: false, status: 400, data: { errors: [{ message: 'Movimentação recusada (simulado)' }] } };
        const id = String(500000 + tasks.size);
        const moved = src.issueIdsOrKeys.map((k) => byKey.get(k));
        for (const i of moved) { i.fields.issuetype = target === 'QSENSE,10002' ? TASK : i.fields.issuetype; delete i.fields.parent; }
        tasks.set(id, { status: 'COMPLETE', processedAccessibleIssues: moved.map((i) => Number(i.id)), failedAccessibleIssues: {} });
        return ok({ taskId: id }, 201);
      }
      if ((m = path.match(/^\/rest\/api\/3\/bulk\/queue\/(\d+)$/))) return ok(tasks.get(m[1]));
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/worklog$/))) {
        if (method === 'GET') return ok({ worklogs: wls[m[1]] ?? [], total: (wls[m[1]] ?? []).length });
        const w = { id: String(nextWl++), started: body.started, timeSpentSeconds: body.timeSpentSeconds, comment: body.comment, author: { accountId: ME } };
        (wls[m[1]] ??= []).push(w);
        return ok(w, 201);
      }
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/worklog\/(\d+)$/)) && method === 'DELETE') {
        if (failDelete.includes(m[2])) return { ok: false, status: 403, data: { errorMessages: ['sem permissão (simulado)'] } };
        wls[m[1]] = wls[m[1]].filter((w) => w.id !== m[2]);
        return ok('', 204);
      }
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/))) {
        const i = byKey.get(m[1]);
        if (method === 'GET') return ok(i);
        if (method === 'PUT') {
          if (body.fields.parent && failParent) return { ok: false, status: 400, data: { errorMessages: ['pai recusado (simulado)'] } };
          Object.assign(i.fields, body.fields);
          return ok('', 204);
        }
      }
      return { ok: false, status: 404, data: { errorMessages: [`não simulado: ${method} ${path}`] } };
    },
  };
  const created = [];
  const supportService = {
    async prepareGroup() { return { groupCat: { value: { id: '1', child: { id: '87' } } }, size: { id: SIZEF }, acc: ME }; },
    async createSubtask(prep, { groupKey, epic, task: t }) {
      if (failSubtaskAt && created.length + 1 === failSubtaskAt) { created.push(null); return { status: 'error', error: 'CAT recusado (simulado)' }; }
      const key = `QSENSE-${100 + created.length}`;
      created.push({ key, groupKey, epic, ...t, parentType: byKey.get(groupKey).fields.issuetype.id });
      byKey.set(key, issue(key, SUB, { parent: groupKey, status: 'Aberto' }));
      return { status: 'created', key, url: `https://x/browse/${key}` };
    },
  };
  const changes = [];
  const statusService = { async change(i) { changes.push(i); return { results: i.keys.map((key) => ({ key, status: 'moved', from: 'Aberto', path: [i.target] })) }; } };
  const svc = createSplitService({ client, baseUrl: 'https://x', supportService, statusService, sleep: async () => {} });
  return { svc, byKey, wls, calls, created, changes };
}
const writes = (calls) => calls.filter((c) => c.method && c.method !== 'GET' && c.path !== '/rest/api/3/search/jql' && c.path !== '/rest/api/3/issue/bulkfetch');

test('busca: subtarefas com horas suficientes, com a agrupadora e o épico', async () => {
  const s = setup({ issues: [...base(), issue('QSENSE-4189', SUB, { parent: 'QSENSE-4186', hours: 5 }), issue('QSENSE-4190', SUB, { parent: 'QSENSE-4186', hours: 60, catN: 166, size: 'G' })] });
  const r = await s.svc.candidates({ minHours: 13 });
  assert.deepEqual(r.items.map((i) => i.key), ['QSENSE-4190', 'QSENSE-4188']);
  const i = r.items[1];
  assert.deepEqual([i.cat, i.size, i.timeSpentMin, i.parent, i.epic], ['CAT-164', 'M', 1200, 'QSENSE-4186', 'BI-2985']);
});

test('prévia: épico, partes, minutos de outras pessoas e erro de quantidade', async () => {
  const s = setup();
  const r = await s.svc.preview({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  const p = r.items[0];
  assert.deepEqual([p.cat, p.size, p.parent, p.epic, p.mineMin, p.othersMin], ['CAT-164', 'M', 'QSENSE-4186', 'BI-2985', 480, 60]);
  assert.deepEqual(p.parts.map((x) => [x.summary, x.minutes, x.count, x.from, x.to]), [
    ['Item QSENSE-4188 - parte 1/2', 240, 2, '2026-12-01', '2026-12-02'],
    ['Item QSENSE-4188 - parte 2/2', 240, 2, '2026-12-03', '2026-12-04'],
  ]);
  assert.match((await s.svc.preview({ items: [{ key: 'QSENSE-4188', parts: 5 }] })).items[0].error, /até 4 subtarefas/);
  assert.equal(writes(s.calls).length, 0);
});

test('prévia recusa o que não é subtarefa', async () => {
  const s = setup();
  assert.match((await s.svc.preview({ items: [{ key: 'QSENSE-4186', parts: 2 }] })).items[0].error, /não é uma subtarefa/);
});

test('gravação: converte, põe o épico, vira agrupadora, cria em Em Execução e move os apontamentos', async () => {
  const s = setup();
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2, size: 'G' }] });
  const out = r.results[0];
  assert.equal(out.status, 'done', out.errors.join(' | '));
  const move = s.calls.find((c) => c.path === '/rest/api/3/bulk/issues/move');
  assert.deepEqual(move.body, { sendBulkNotification: true, targetToSourcesMapping: { 'QSENSE,10002': { issueIdsOrKeys: ['QSENSE-4188'], inferFieldDefaults: true, inferStatusDefaults: true, inferSubtaskTypeDefault: true } } });
  const t = s.byKey.get('QSENSE-4188').fields;
  assert.deepEqual([t.issuetype.id, t.parent?.key, t[CATF]], ['10002', 'BI-2985', { id: '1', child: { id: '87' } }]);
  assert.deepEqual(s.created.map((c) => [c.groupKey, c.parentType, c.cat, c.size, c.summary]), [
    ['QSENSE-4188', '10002', 'CAT-164', 'G', 'Item QSENSE-4188 - parte 1/2'], ['QSENSE-4188', '10002', 'CAT-164', 'G', 'Item QSENSE-4188 - parte 2/2'],
  ]);
  assert.deepEqual(s.changes, [{ keys: ['QSENSE-100', 'QSENSE-101'], target: 'Em Execução' }]);
  assert.equal(out.moved, 4);
  assert.deepEqual(s.wls['QSENSE-4188'].map((w) => w.id), ['9']);
  assert.deepEqual(s.wls['QSENSE-100'].map((w) => [w.started, w.timeSpentSeconds]), [['2026-12-01T08:00:00.000-0300', 7200], ['2026-12-02T08:00:00.000-0300', 7200]]);
  assert.equal(s.wls['QSENSE-101'][0].comment.content[0].content[0].text, 'c3');
});

test('conversão recusada: nada mais muda', async () => {
  const s = setup({ failMove: true });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  assert.equal(r.results[0].status, 'error');
  assert.match(r.results[0].errors.join(' '), /Movimentação recusada/);
  assert.equal(writes(s.calls).filter((c) => c.path !== '/rest/api/3/bulk/issues/move').length, 0);
  assert.equal(s.created.length, 0);
});

test('pai recusado: segue e avisa', async () => {
  const s = setup({ failParent: true });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  assert.equal(r.results[0].status, 'partial');
  assert.match(r.results[0].errors.join(' '), /BI-2985/);
  assert.equal(r.results[0].moved, 4);
});

test('falha ao criar subtarefa: convertida, mas nenhum apontamento movido', async () => {
  const s = setup({ failSubtaskAt: 2 });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  assert.equal(r.results[0].status, 'partial');
  assert.match(r.results[0].errors.join(' '), /CAT recusado/);
  assert.equal(s.wls['QSENSE-4188'].length, 5);
  assert.equal(s.changes.length, 0);
});

test('apontamento copiado mas não apagado: parcial, com aviso', async () => {
  const s = setup({ failDelete: ['2'] });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  assert.equal(r.results[0].status, 'partial');
  assert.deepEqual(r.results[0].duplicated, ['2']);
  assert.equal(r.results[0].moved, 3);
});

test('entrada: limites', () => {
  assert.deepEqual(parseSplitQuery({ minHours: '13' }), { minHours: 13 });
  assert.throws(() => parseSplitQuery({ minHours: '0' }), RangeError);
  assert.throws(() => parseSplitQuery({ minHours: '1.1' }), RangeError);
  assert.deepEqual(parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 2, cat: 'cat-105', size: 'g' }] }), { items: [{ key: 'QSENSE-5', parts: 2, cat: 'CAT-105', size: 'G' }] });
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 1 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 21 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'x', parts: 2 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: Array.from({ length: 51 }, (_, i) => ({ key: `QSENSE-${i + 1}`, parts: 2 })) }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 2, size: 'XL' }] }), RangeError);
});
