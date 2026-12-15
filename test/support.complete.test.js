// Concluir as tarefas de apoio de um épico (tela Tarefas de apoio): prévia sem gravar e conclusão das
// tarefas escolhidas; a agrupadora vai junto quando não sobra subtarefa aberta; o épico nunca muda.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ME, taskIssue } from './fakeJira.js';
import { quickSetup } from './helpers/quick.js';
import { previewComplete, runComplete, parseCompleteInput } from '../src/support/complete.js';
import { ScopeError } from '../src/worklog/service.js';

const WF = {
  Aberto: ['Aguardando Execução', 'Concluído'],
  'Aguardando Execução': ['Em Execução'],
  'Em Execução': ['Concluído'],
};
const groupIssue = (key, parent, status = 'Aberto') => ({ key, fields: {
  summary: `Apoio da demanda ${parent}`, status: { name: status }, parent: { key: parent }, issuetype: { name: 'Tarefa', hierarchyLevel: 0 },
  customfield_10104: { id: '13000', child: { id: '13087', value: 'CAT-87 - Item agrupador (Não será contabilizado)' } },
} });
const subIssue = (key, parent, status = 'Aberto', assignee = ME) => ({ key, fields: {
  summary: `Sub ${key}`, status: { name: status }, parent: { key: parent }, issuetype: { name: 'Subtarefa', hierarchyLevel: -1 }, timespent: 1800,
  assignee: { accountId: assignee }, customfield_10104: { id: '11927', child: { id: '12200', value: 'CAT-200 - Revisar painel' } },
} });
const status = (q, key) => q.jira.issues.get(key).fields.status.name;

function setup(opts = {}) {
  const q = quickSetup({ workflow: WF, ...opts });
  q.jira.issues.set('QSENSE-50', groupIssue('QSENSE-50', 'BI-1'));
  q.jira.issues.set('QSENSE-60', subIssue('QSENSE-60', 'QSENSE-50', 'Em Execução'));
  q.jira.issues.set('QSENSE-61', subIssue('QSENSE-61', 'QSENSE-50', 'Aberto', 'acc-colega'));
  q.jira.issues.set('QSENSE-62', subIssue('QSENSE-62', 'QSENSE-50', 'Concluído'));
  return q;
}

test('validação: épico e lista de chaves', () => {
  assert.deepEqual(parseCompleteInput({ epicKey: 'BI-1', keys: ['QSENSE-60', 'QSENSE-60'] }), { epicKey: 'BI-1', keys: ['QSENSE-60'] });
  assert.throws(() => parseCompleteInput({ epicKey: 'x', keys: [] }), /épico/);
  assert.deepEqual(parseCompleteInput({ epicKey: 'BI-1', keys: [] }), { epicKey: 'BI-1', keys: [] });
  assert.throws(() => parseCompleteInput({ epicKey: 'BI-1' }), /Escolha/);
  assert.throws(() => parseCompleteInput({ epicKey: 'BI-1', keys: ['nada'] }), /inválid/);
});

test('prévia: tarefas abertas (direta, subtarefas, de colega) e a agrupadora; nada é gravado', async () => {
  const q = setup();
  const p = await previewComplete(q.ctx, 'BI-1');
  assert.equal(p.epic.key, 'BI-1');
  assert.deepEqual(p.tasks.map((t) => [t.key, t.status, t.kind, t.mine, t.done]), [
    ['QSENSE-1', 'Aberto', 'task', false, false],
    ['QSENSE-60', 'Em Execução', 'sub', true, false],
    ['QSENSE-61', 'Aberto', 'sub', false, false],
    ['QSENSE-62', 'Concluído', 'sub', true, true],
  ]);
  assert.deepEqual(p.groups.map((g) => [g.key, g.status, g.done, g.subtasks]), [['QSENSE-50', 'Aberto', false, ['QSENSE-60', 'QSENSE-61', 'QSENSE-62']]]);
  assert.ok(!q.jira.calls.some((c) => c.method === 'POST' && /transitions/.test(c.path)));
});

test('prévia: item que não é épico = erro de escopo', async () => {
  const q = setup();
  await assert.rejects(previewComplete(q.ctx, 'QSENSE-1'), ScopeError);
});

test('concluir todas: tarefas e agrupadora vão para Concluído; épico não muda', async () => {
  const q = setup();
  const r = await runComplete(q.ctx, { epicKey: 'BI-1', keys: ['QSENSE-1', 'QSENSE-60', 'QSENSE-61'] });
  for (const k of ['QSENSE-1', 'QSENSE-60', 'QSENSE-61', 'QSENSE-50']) assert.equal(status(q, k), 'Concluído', k);
  assert.equal(status(q, 'BI-1'), 'Aberto');
  assert.deepEqual(r.transitions.map((t) => [t.key, t.status]), [['QSENSE-1', 'moved'], ['QSENSE-60', 'moved'], ['QSENSE-61', 'moved'], ['QSENSE-50', 'moved']]);
  assert.equal(r.transitions.at(-1).group, true);
  assert.deepEqual(r.transitions.find((t) => t.key === 'QSENSE-60').path, ['Concluído']);
});

test('concluir parte: subtarefa aberta fica → agrupadora não é concluída', async () => {
  const q = setup();
  const r = await runComplete(q.ctx, { epicKey: 'BI-1', keys: ['QSENSE-60'] });
  assert.equal(status(q, 'QSENSE-60'), 'Concluído');
  assert.equal(status(q, 'QSENSE-61'), 'Aberto');
  assert.equal(status(q, 'QSENSE-50'), 'Aberto');
  assert.ok(!r.transitions.some((t) => t.key === 'QSENSE-50'));
});

test('concluir: falha numa subtarefa segura a agrupadora e aparece com o erro', async () => {
  const q = setup({ workflow: { ...WF, Aberto: ['Aguardando Execução'], 'Aguardando Execução': [] } });
  const r = await runComplete(q.ctx, { epicKey: 'BI-1', keys: ['QSENSE-60', 'QSENSE-61'] });
  assert.equal(status(q, 'QSENSE-60'), 'Concluído');
  const bad = r.transitions.find((t) => t.key === 'QSENSE-61');
  assert.equal(bad.status, 'error');
  assert.match(bad.error, /Aguardando Execução/);
  assert.equal(status(q, 'QSENSE-50'), 'Aberto');
});

test('concluir: chave fora das tarefas de apoio do épico = erro, nada muda', async () => {
  const q = setup();
  q.jira.issues.set('QSENSE-99', taskIssue('QSENSE-99', 'BI-2', 'analise', 'Aberto'));
  await assert.rejects(runComplete(q.ctx, { epicKey: 'BI-1', keys: ['QSENSE-60', 'QSENSE-99'] }), /QSENSE-99/);
  assert.equal(status(q, 'QSENSE-60'), 'Em Execução');
});

test('concluir: agrupadora já sem subtarefa aberta é concluída mesmo sem escolher nada mais', async () => {
  const q = setup();
  q.jira.issues.get('QSENSE-60').fields.status = { name: 'Concluído' };
  q.jira.issues.get('QSENSE-61').fields.status = { name: 'Concluído' };
  const r = await runComplete(q.ctx, { epicKey: 'BI-1', keys: ['QSENSE-1'] });
  assert.equal(status(q, 'QSENSE-50'), 'Concluído');
  assert.ok(r.transitions.some((t) => t.key === 'QSENSE-50' && t.status === 'moved'));
});

test('concluir só a agrupadora: subtarefas já concluídas, sem escolher tarefa', async () => {
  const q = setup();
  q.jira.issues.get('QSENSE-60').fields.status = { name: 'Concluído' };
  q.jira.issues.get('QSENSE-61').fields.status = { name: 'Concluído' };
  const r = await runComplete(q.ctx, { epicKey: 'BI-1', keys: [] });
  assert.deepEqual(r.transitions.map((t) => [t.key, t.status, t.group]), [['QSENSE-50', 'moved', true]]);
  assert.equal(status(q, 'QSENSE-50'), 'Concluído');
  assert.equal(status(q, 'QSENSE-1'), 'Aberto');
});

test('concluir sem tarefa escolhida e sem agrupadora para fechar = erro', async () => {
  const q = setup();
  await assert.rejects(runComplete(q.ctx, { epicKey: 'BI-1', keys: [] }), /Nada a concluir/);
  assert.ok(!q.jira.calls.some((c) => c.method === 'POST' && /transitions/.test(c.path)));
});
