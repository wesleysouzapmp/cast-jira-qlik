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

function setup({ issues = base(), worklogs = WLS(), failSubtaskAt = 0, failDelete = [], failMove = false, failParent = false, failWorklogFor = [], changelog = {} } = {}) {
  const byKey = new Map(issues.map((i) => [i.key, structuredClone(i)]));
  // Como o Jira: o campo subtasks lista os filhos (subtarefas) de cada item.
  const withSubs = (i) => ({ ...i, fields: { ...i.fields, subtasks: [...byKey.values()].filter((x) => x.fields.parent?.key === i.key && x.fields.issuetype.subtask).map((x) => ({ key: x.key })) } });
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
      if (path === '/rest/api/3/search/jql') return ok({ issues: [...byKey.values()].filter((i) => i.fields.assignee?.accountId === ME && i.key.startsWith('QSENSE-')).map(withSubs), isLast: true });
      if (path === '/rest/api/3/issue/bulkfetch') return ok({ issues: body.issueIdsOrKeys.map((k) => byKey.get(k)).filter(Boolean).map(withSubs) });
      if ((m = path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/))) return ok({ values: changelog[m[1]] ?? [], isLast: true });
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
        if (failWorklogFor.includes(m[1])) return { ok: false, status: 400, data: { errorMessages: ['apontamento recusado (simulado)'] } };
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
  assert.equal(p.cut, false);
  assert.match((await s.svc.preview({ items: [{ key: 'QSENSE-4188', parts: 20, cat: 'CAT-1' }] })).items[0].summary, /4188/);
  assert.equal(writes(s.calls).length, 0);
});

test('prévia recusa a tarefa de apoio (CAT-87)', async () => {
  const s = setup();
  assert.match((await s.svc.preview({ items: [{ key: 'QSENSE-4186', parts: 2 }] })).items[0].error, /CAT-87/);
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
  assert.equal(s.created[0].description, 'Parte 1 de 2 da atividade QSENSE-4188 - Item QSENSE-4188.');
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

// Conversão interrompida (já é Tarefa de apoio CAT-87, sem subtarefas, ainda com as horas).
const resumed = () => [
  issue('BI-2985', { id: '10000', name: 'Épico', hierarchyLevel: 1 }, { catN: 1 }),
  issue('QSENSE-4186', TASK, { parent: 'BI-2985', catN: 87 }),
  issue('QSENSE-4188', TASK, { parent: 'BI-2985', catN: 87, hours: 20 }),
  issue('QSENSE-4300', TASK, { parent: 'BI-2985', catN: 87, hours: 30 }),
  issue('QSENSE-4301', SUB, { parent: 'QSENSE-4300', hours: 0 }),
];
const CONVERTED = { created: '2026-12-21T16:20:00.000-0300', items: [{ fieldId: 'issuetype', field: 'issuetype', fromString: 'Subtask', toString: 'Task' }, { field: 'IssueParentAssociation', fromString: 'QSENSE-4186', toString: null }] };
const CHANGELOG = { 'QSENSE-4188': [
  CONVERTED,
  { created: '2026-12-21T16:20:05.000-0300', items: [{ fieldId: CATF, field: 'Item do Catálogo', fromString: 'Parent values: Serviços(1)Level 1 values: CAT-164 - Manter script(164)', toString: 'Parent values: Apoio(1)Level 1 values: CAT-87 - Item agrupador(87)' }] },
] };

test('busca traz a conversão interrompida, com o CAT antigo do histórico', async () => {
  const s = setup({ issues: resumed(), changelog: CHANGELOG });
  const r = await s.svc.candidates({ minHours: 13 });
  assert.deepEqual(r.items.map((i) => i.key), ['QSENSE-4188']); // 4300 já tem subtarefa; 4186 sem horas
  const i = r.items[0];
  assert.deepEqual([i.resume, i.cat, i.epic, i.parent], [true, 'CAT-164', 'BI-2985', 'BI-2985']);
});

test('retomada: não converte de novo, cria as subtarefas com o CAT antigo e move', async () => {
  const s = setup({ issues: resumed(), changelog: CHANGELOG });
  const r = await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  const out = r.results[0];
  assert.equal(out.status, 'done', out.errors.join(' | '));
  assert.equal(s.calls.filter((c) => c.path === '/rest/api/3/bulk/issues/move' || c.method === 'PUT').length, 0);
  assert.deepEqual(s.created.map((c) => [c.groupKey, c.cat]), [['QSENSE-4188', 'CAT-164'], ['QSENSE-4188', 'CAT-164']]);
  assert.equal(out.moved, 4);
});

test('retomada sem CAT no histórico pede o CAT', async () => {
  const s = setup({ issues: resumed(), changelog: { 'QSENSE-4188': [CONVERTED] } });
  const p = await s.svc.preview({ items: [{ key: 'QSENSE-4188', parts: 2 }] });
  assert.match(p.items[0].error, /informe o CAT/);
  const ok = await s.svc.preview({ items: [{ key: 'QSENSE-4188', parts: 2, cat: 'CAT-164' }] });
  assert.equal(ok.items[0].cat, 'CAT-164');
});

// Regra do usuário: só é tarefa de apoio quem tem o CAT-87; sem ele, conta como subtarefa.
const direct = () => [...base(), issue('QSENSE-4256', TASK, { parent: 'BI-2985', catN: 164, hours: 7.5 })];
const DIRECT_WL = () => ({ 'QSENSE-4256': [wlog(7, '2026-12-23T07:00:00.000-0300', 450)] });

test('tarefa ligada ao épico sem CAT-87 entra na busca; com CAT-87 não', async () => {
  const s = setup({ issues: [...direct(), issue('QSENSE-4500', TASK, { parent: 'BI-2985', catN: 87, hours: 50 })] });
  const r = await s.svc.candidates({ minHours: 7 });
  assert.deepEqual(r.items.map((i) => i.key), ['QSENSE-4188', 'QSENSE-4256']);
  assert.deepEqual([r.items[1].direct, r.items[1].resume, r.items[1].epic, r.items[1].cat], [true, false, 'BI-2985', 'CAT-164']);
});

test('tarefa ligada ao épico: não converte, vira CAT-87 e divide o único apontamento', async () => {
  const s = setup({ issues: direct(), worklogs: DIRECT_WL() });
  const p = (await s.svc.preview({ items: [{ key: 'QSENSE-4256', parts: 3 }] })).items[0];
  assert.deepEqual([p.direct, p.cut, p.parts.map((x) => x.minutes)], [true, true, [150, 150, 150]]);
  assert.equal(writes(s.calls).length, 0);
  const out = (await s.svc.run({ items: [{ key: 'QSENSE-4256', parts: 3 }] })).results[0];
  assert.equal(out.status, 'done', out.errors.join(' | '));
  assert.equal(s.calls.filter((c) => c.path === '/rest/api/3/bulk/issues/move').length, 0);
  assert.deepEqual(s.byKey.get('QSENSE-4256').fields[CATF], { id: '1', child: { id: '87' } });
  assert.deepEqual(s.wls['QSENSE-4256'], []);
  assert.deepEqual(['100', '101', '102'].map((k) => s.wls['QSENSE-' + k].map((w) => [w.started, w.timeSpentSeconds, w.comment.content[0].content[0].text])), [
    [['2026-12-23T07:00:00.000-0300', 9000, 'c7']], [['2026-12-23T09:30:00.000-0300', 9000, 'c7']], [['2026-12-23T12:00:00.000-0300', 9000, 'c7']],
  ]);
  assert.equal(out.moved, 1);
});

test('apontamento dividido: se um pedaço falha, desfaz os outros e mantém o original', async () => {
  const s = setup({ issues: direct(), worklogs: DIRECT_WL(), failWorklogFor: ['QSENSE-102'] });
  const out = (await s.svc.run({ items: [{ key: 'QSENSE-4256', parts: 3 }] })).results[0];
  assert.equal(out.status, 'partial');
  assert.match(out.errors.join(' '), /ficou na original/);
  assert.deepEqual(s.wls['QSENSE-4256'].map((w) => w.id), ['7']);
  assert.deepEqual([s.wls['QSENSE-100'], s.wls['QSENSE-101'], out.moved, out.duplicated], [[], [], 0, []]);
});

test('tarefa ligada ao épico interrompida depois do CAT-87: entra como retomada', async () => {
  const issues = [...base(), issue('QSENSE-4256', TASK, { parent: 'BI-2985', catN: 87, hours: 7.5 })];
  const s = setup({ issues, worklogs: DIRECT_WL(), changelog: { 'QSENSE-4256': [CHANGELOG['QSENSE-4188'][1]] } });
  const i = (await s.svc.candidates({ minHours: 7 })).items.find((x) => x.key === 'QSENSE-4256');
  assert.deepEqual([i.resume, i.cat], [true, 'CAT-164']);
});

test('retomada com o CAT já devolvido e sem pai: completa pai, CAT-87 e o resto', async () => {
  const issues = resumed().filter((i) => i.key !== 'QSENSE-4188');
  issues.push(issue('QSENSE-4188', TASK, { catN: 164, hours: 20 }));
  const s = setup({ issues, changelog: { 'QSENSE-4188': [CONVERTED] } });
  const c = await s.svc.candidates({ minHours: 13 });
  assert.deepEqual([c.items[0].key, c.items[0].resume, c.items[0].cat, c.items[0].epic], ['QSENSE-4188', true, 'CAT-164', 'BI-2985']);
  const out = (await s.svc.run({ items: [{ key: 'QSENSE-4188', parts: 2 }] })).results[0];
  assert.equal(out.status, 'done', out.errors.join(' | '));
  assert.equal(s.calls.filter((x) => x.path === '/rest/api/3/bulk/issues/move').length, 0);
  const f = s.byKey.get('QSENSE-4188').fields;
  assert.deepEqual([f.parent?.key, f[CATF]], ['BI-2985', { id: '1', child: { id: '87' } }]);
  assert.deepEqual(s.created.map((x) => x.cat), ['CAT-164', 'CAT-164']);
});

test('busca filtra o tempo em minutos no JQL', async () => {
  const s = setup();
  await s.svc.candidates({ minHours: 13 });
  assert.match(s.calls.find((x) => x.path === '/rest/api/3/search/jql').body.jql, /timespent >= 780 /);
});
