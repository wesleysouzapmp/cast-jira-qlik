// Quebra de atividade: busca, prévia e gravação (subtarefas, apontamentos movidos, CAT-87, status).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSplitService, parseSplitInput, parseSplitQuery } from '../src/split/service.js';

const ME = 'acc-me';
const CATF = 'customfield_10104';
const SIZEF = 'customfield_20000';
const cat = (n) => ({ value: 'Serviços', child: { id: String(n), value: `CAT-${n} - Item ${n}` } });
const task = (key, { hours = 50, catN = 105, status = 'Concluído', type = '10002', assignee = ME, size = 'M' } = {}) => ({
  key, id: String(1000 + Number(key.split('-')[1])),
  fields: { summary: `Tarefa ${key}`, status: { name: status }, issuetype: { id: type, name: 'Tarefa de apoio', subtask: false, hierarchyLevel: 0 },
    project: { key: key.split('-')[0] }, assignee: { accountId: assignee }, timespent: hours * 3600, [CATF]: cat(catN), [SIZEF]: { value: size } },
});
const wlog = (id, started, minutes, author = ME, text = `c${id}`) => ({ id: String(id), started, timeSpentSeconds: minutes * 60, author: { accountId: author },
  comment: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } });

function setup({ issues = [task('QSENSE-5')], worklogs = { 'QSENSE-5': [wlog(1, '2026-12-01T08:00:00.000-0300', 120), wlog(2, '2026-12-02T08:00:00.000-0300', 120), wlog(3, '2026-12-03T08:00:00.000-0300', 120), wlog(4, '2026-12-04T08:00:00.000-0300', 120), wlog(9, '2026-12-04T10:00:00.000-0300', 60, 'outra')] }, failSubtaskAt = 0, failDelete = [] } = {}) {
  const byKey = new Map(issues.map((i) => [i.key, structuredClone(i)]));
  const wls = structuredClone(worklogs);
  const calls = [];
  let nextWl = 500;
  const ok = (data, status = 200) => ({ ok: true, status, data });
  const client = {
    async call(req) {
      calls.push(req);
      const { method = 'GET', path, body } = req;
      let m;
      if (path === '/rest/api/3/myself') return ok({ accountId: ME });
      if (path === '/rest/api/3/search/jql') return ok({ issues: [...byKey.values()].filter((i) => i.fields.assignee?.accountId === ME && i.fields.issuetype.id === '10002'), isLast: true });
      if (path === '/rest/api/3/issue/bulkfetch') return ok({ issues: body.issueIdsOrKeys.map((k) => byKey.get(k)).filter(Boolean) });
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
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/)) && method === 'PUT') {
        Object.assign(byKey.get(m[1]).fields, body.fields);
        return ok('', 204);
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
      created.push({ key, groupKey, epic, ...t });
      byKey.set(key, { key, fields: { summary: t.summary, status: { name: 'Aberto' }, issuetype: { id: '10003', subtask: true }, project: { key: 'QSENSE' }, assignee: { accountId: ME }, parent: { key: groupKey } } });
      return { status: 'created', key, url: `https://x/browse/${key}` };
    },
  };
  const changes = [];
  const statusService = { async change(i) { changes.push(i); return { results: i.keys.map((key) => ({ key, status: 'moved', from: 'Aberto', path: [i.target] })) }; } };
  const svc = createSplitService({ client, baseUrl: 'https://x', supportService, statusService });
  return { svc, byKey, wls, calls, created, changes };
}
const writes = (calls) => calls.filter((c) => c.method && c.method !== 'GET' && c.path !== '/rest/api/3/search/jql' && c.path !== '/rest/api/3/issue/bulkfetch');

test('busca: tarefas com horas suficientes, sem agrupadoras', async () => {
  const s = setup({ issues: [task('QSENSE-5', { hours: 50 }), task('QSENSE-6', { hours: 10 }), task('QSENSE-7', { hours: 80, catN: 87 }), task('QSENSE-8', { hours: 60 })] });
  const r = await s.svc.candidates({ minHours: 40 });
  assert.deepEqual(r.items.map((i) => i.key), ['QSENSE-8', 'QSENSE-5']);
  assert.equal(r.items[1].cat, 'CAT-105');
  assert.equal(r.items[1].size, 'M');
  assert.equal(r.items[1].timeSpentMin, 3000);
});

test('prévia: partes, minutos de outras pessoas e erro de quantidade', async () => {
  const s = setup();
  const r = await s.svc.preview({ items: [{ key: 'QSENSE-5', parts: 2 }] });
  const p = r.items[0];
  assert.equal(p.cat, 'CAT-105');
  assert.equal(p.mineMin, 480);
  assert.equal(p.othersMin, 60);
  assert.deepEqual(p.parts.map((x) => [x.summary, x.minutes, x.count, x.from, x.to]), [
    ['Tarefa QSENSE-5 - parte 1/2', 240, 2, '2026-12-01', '2026-12-02'],
    ['Tarefa QSENSE-5 - parte 2/2', 240, 2, '2026-12-03', '2026-12-04'],
  ]);
  const many = await s.svc.preview({ items: [{ key: 'QSENSE-5', parts: 5 }] });
  assert.match(many.items[0].error, /até 4 subtarefas/);
  assert.equal(writes(s.calls).length, 0);
});

test('gravação: cria subtarefas, move os apontamentos, vira agrupadora e ajusta o status', async () => {
  const s = setup();
  const r = await s.svc.run({ items: [{ key: 'QSENSE-5', parts: 2, size: 'G' }] });
  const out = r.results[0];
  assert.equal(out.status, 'done');
  assert.deepEqual(out.subtasks.map((x) => x.key), ['QSENSE-100', 'QSENSE-101']);
  assert.deepEqual(s.created.map((c) => [c.groupKey, c.cat, c.size, c.summary]), [
    ['QSENSE-5', 'CAT-105', 'G', 'Tarefa QSENSE-5 - parte 1/2'], ['QSENSE-5', 'CAT-105', 'G', 'Tarefa QSENSE-5 - parte 2/2'],
  ]);
  assert.equal(out.moved, 4);
  assert.deepEqual(s.wls['QSENSE-5'].map((w) => w.id), ['9']); // o de outra pessoa fica
  assert.deepEqual(s.wls['QSENSE-100'].map((w) => [w.started, w.timeSpentSeconds]), [['2026-12-01T08:00:00.000-0300', 7200], ['2026-12-02T08:00:00.000-0300', 7200]]);
  assert.equal(s.wls['QSENSE-101'][0].comment.content[0].content[0].text, 'c3');
  assert.deepEqual(s.byKey.get('QSENSE-5').fields[CATF], { id: '1', child: { id: '87' } });
  assert.deepEqual(s.changes, [{ keys: ['QSENSE-100', 'QSENSE-101'], target: 'Concluído' }]);
});

test('gravação recusa tarefa que já virou agrupadora', async () => {
  const s = setup({ issues: [task('QSENSE-5', { catN: 87 })] });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-5', parts: 2 }] });
  assert.equal(r.results[0].status, 'error');
  assert.match(r.results[0].errors[0], /agrupadora/);
  assert.equal(writes(s.calls).length, 0);
});

test('falha ao criar subtarefa: nada é movido e o CAT fica', async () => {
  const s = setup({ failSubtaskAt: 2 });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-5', parts: 2 }] });
  assert.equal(r.results[0].status, 'error');
  assert.match(r.results[0].errors.join(' '), /CAT recusado/);
  assert.equal(s.wls['QSENSE-5'].length, 5);
  assert.equal(s.byKey.get('QSENSE-5').fields[CATF].child.id, '105');
  assert.equal(s.changes.length, 0);
});

test('apontamento copiado mas não apagado: parcial, com aviso', async () => {
  const s = setup({ failDelete: ['2'] });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-5', parts: 2 }] });
  assert.equal(r.results[0].status, 'partial');
  assert.deepEqual(r.results[0].duplicated, ['2']);
  assert.equal(r.results[0].moved, 3);
});

test('entrada: limites', () => {
  assert.deepEqual(parseSplitQuery({ minHours: '40' }), { minHours: 40 });
  assert.throws(() => parseSplitQuery({ minHours: '0' }), RangeError);
  assert.throws(() => parseSplitQuery({ minHours: '1.1' }), RangeError);
  assert.deepEqual(parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 2, cat: 'cat-105', size: 'g' }] }), { items: [{ key: 'QSENSE-5', parts: 2, cat: 'CAT-105', size: 'G' }] });
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 1 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 21 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'x', parts: 2 }] }), RangeError);
  assert.throws(() => parseSplitInput({ items: Array.from({ length: 51 }, (_, i) => ({ key: `QSENSE-${i + 1}`, parts: 2 })) }), RangeError);
  assert.throws(() => parseSplitInput({ items: [{ key: 'QSENSE-5', parts: 2, size: 'XL' }] }), RangeError);
});
