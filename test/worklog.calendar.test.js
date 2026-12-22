// Calendário com atualização automática: só relê no Jira as tarefas que mudaram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeJira, epicIssue, taskIssue, ME } from './fakeJira.js';
import { createSupportService } from '../src/support/service.js';
import { createWorklogService } from '../src/worklog/service.js';

const BASE = 'https://x.atlassian.net';
const wl = (id, day, hh, sec = 3600) => ({ id, author: { accountId: ME }, started: `${day}T${hh}:00.000-0300`, timeSpentSeconds: sec });

function setup() {
  const clock = { t: Date.parse('2026-11-09T12:00:00Z') };
  const issues = [epicIssue('BI-1', 'Em Execução'), taskIssue('QSENSE-1', 'BI-1', 'analise', 'Em Execução'), taskIssue('QSENSE-2', 'BI-1', 'implementacao', 'Em Execução')];
  for (const i of issues) i.fields.updated = 'u1';
  const jira = createFakeJira({ issues, worklogs: { 'QSENSE-1': [wl('1', '2026-11-09', '08:00')], 'QSENSE-2': [wl('2', '2026-11-10', '08:00')] } });
  const supportService = createSupportService({ client: jira.client, baseUrl: BASE });
  const svc = createWorklogService({ client: jira.client, baseUrl: BASE, supportService, ai: { enabled: false }, now: () => clock.t });
  const reads = async (fn) => {
    const n = jira.calls.length;
    const out = await fn();
    return { out, keys: jira.calls.slice(n).filter((c) => c.method === 'GET' && /\/worklog$/.test(c.path)).map((c) => c.path.split('/')[5]) };
  };
  const cal = (reuse) => reads(() => svc.calendar('2026-11-09', '2026-11-10', { reuse }));
  return { clock, jira, svc, cal };
}
const ids = (r) => r.out.map((w) => w.id);

test('atualização automática sem mudança: nenhuma leitura de apontamentos', async () => {
  const { cal } = setup();
  assert.deepEqual((await cal(false)).keys, ['QSENSE-1', 'QSENSE-2']);
  const r = await cal(true);
  assert.deepEqual(r.keys, []);
  assert.deepEqual(ids(r), ['1', '2']);
});

test('tarefa atualizada no Jira é relida; as outras não', async () => {
  const { cal, jira } = setup();
  await cal(false);
  jira.worklogs['QSENSE-2'].push(wl('3', '2026-11-10', '10:00'));
  jira.issues.get('QSENSE-2').fields.updated = 'u2';
  const r = await cal(true);
  assert.deepEqual(r.keys, ['QSENSE-2']);
  assert.deepEqual(ids(r), ['1', '2', '3']);
});

test('tarefa cujo último apontamento foi apagado some', async () => {
  const { cal, jira } = setup();
  await cal(false);
  jira.worklogs['QSENSE-2'].length = 0;
  assert.deepEqual(ids(await cal(true)), ['1']);
});

test('carga normal e leitura com mais de 5 minutos releem tudo', async () => {
  const { cal, clock } = setup();
  await cal(false);
  assert.equal((await cal(false)).keys.length, 2);
  clock.t += 5 * 60000 + 1;
  assert.equal((await cal(true)).keys.length, 2);
  assert.equal((await cal(true)).keys.length, 0);
});

test('apontamento gravado pelo app e apagado no Jira some do calendário', async () => {
  const { cal, clock, jira, svc } = setup();
  await svc.submit({ entries: [{ taskKey: 'QSENSE-1', date: '2026-11-09', start: '14:00', minutes: 60, comment: 'x' }] });
  assert.equal((await cal(false)).out.length, 3);
  jira.worklogs['QSENSE-1'].pop();
  jira.issues.get('QSENSE-1').fields.updated = 'u2';
  clock.t += 3 * 60000;
  assert.deepEqual(ids(await cal(true)), ['1', '2']);
});

test('UST da atualização automática não relê apontamentos sem mudança', async () => {
  const { cal, svc, jira } = setup();
  const original = jira.client.call.bind(jira.client);
  const open = { key: 'QSENSE-1', fields: { summary: 'x', status: { name: 'Em Execução' }, customfield_10104: { child: { value: 'CAT-105 - X' } }, customfield_10200: { value: 'P' } } };
  jira.client.call = async (req) => {
    if (req.path === '/rest/api/3/field') return { ok: true, status: 200, data: [{ id: 'customfield_10200', name: 'Tamanho', custom: true }] };
    if (req.body?.jql?.includes('cf[')) return { ok: true, status: 200, data: { issues: req.body.jql.includes('!= Done') ? [open] : [], isLast: true } };
    return original(req);
  };
  await cal(false);
  const reads = async (reuse) => {
    const n = jira.calls.length;
    const r = await svc.ustSummary({ from: '2026-11-09', to: '2026-11-10', catalog: [{ cat: 'CAT-105', size: 'P', ust: 1 }], reuse });
    assert.equal(r.inProgress.ust, 1);
    return jira.calls.slice(n).filter((c) => c.method === 'GET' && /\/worklog$/.test(c.path)).length;
  };
  assert.equal(await reads(true), 0);
  assert.equal(await reads(false), 2);
});
