import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlyWorkable, WORKABLE } from '../src/shared/taskFilter.js';

const t = (key, status, model = 'analise') => ({ key, status, model });
const epics = [
  { key: 'BI-1', tasks: [t('Q-1', 'Em Execução'), t('Q-2', 'Aberto', 'implementacao')] },
  { key: 'BI-2', tasks: [t('Q-3', 'Concluído')] },
  { key: 'BI-3', tasks: [t('Q-4', ' em execução '), t('Q-5', 'Em Homologação')] },
];

test('onlyWorkable mantém tarefas Em Execução e Aberto e some com épicos vazios', () => {
  const r = onlyWorkable(epics);
  assert.deepEqual(WORKABLE, ['Em Execução', 'Aberto']);
  assert.deepEqual(r.epics.map((e) => [e.key, e.tasks.map((x) => x.key)]), [['BI-1', ['Q-1', 'Q-2']], ['BI-3', ['Q-4']]]);
  assert.deepEqual(r.hidden, [{ key: 'Q-3', status: 'Concluído', epicKey: 'BI-2' }, { key: 'Q-5', status: 'Em Homologação', epicKey: 'BI-3' }]);
});

test('onlyWorkable não altera a lista original', () => {
  onlyWorkable(epics);
  assert.equal(epics[0].tasks.length, 2);
});

test('hasSupportTasks: tarefa antiga ou subtarefa da agrupadora contam; agrupadora vazia não', async () => {
  const { hasSupportTasks, filterSupportItems } = await import('../src/shared/taskFilter.js');
  const items = [
    { key: 'BI-1', isEpic: true, existing: [] },
    { key: 'BI-2', isEpic: true, existing: [{ key: 'Q-1', cat: 'CAT-105', status: 'Concluído' }] },
    { key: 'BI-3', isEpic: true, existing: [{ key: 'Q-2', group: true, subtasks: [] }] },
    { key: 'BI-4', isEpic: true, existing: [{ key: 'Q-3', group: true, subtasks: [{ key: 'Q-4' }] }] },
    { key: 'SIJUD-1', isEpic: false, existing: [] },
  ];
  assert.deepEqual(items.map(hasSupportTasks), [false, true, false, true, false]);
  assert.deepEqual(filterSupportItems(items, { onlyWithout: true }).map((i) => i.key), ['BI-1', 'BI-3']);
  assert.equal(filterSupportItems(items).length, 5);
});

test('filterSupportItems: filtra por status (vários), sozinho ou junto com "sem tarefa de apoio"', async () => {
  const { filterSupportItems, itemStatuses } = await import('../src/shared/taskFilter.js');
  const items = [
    { key: 'BI-1', isEpic: true, status: 'Aberto', existing: [] },
    { key: 'BI-2', isEpic: true, status: 'Em Execução', existing: [{ key: 'Q-1' }] },
    { key: 'BI-3', isEpic: true, status: 'Em Execução', existing: [] },
    { key: 'BI-4', isEpic: true, status: 'Concluído', existing: [] },
  ];
  assert.deepEqual(itemStatuses(items), ['Aberto', 'Em Execução', 'Concluído']);
  assert.deepEqual(filterSupportItems(items, { statuses: ['Em Execução'] }).map((i) => i.key), ['BI-2', 'BI-3']);
  assert.deepEqual(filterSupportItems(items, { statuses: ['aberto', 'Concluído'] }).map((i) => i.key), ['BI-1', 'BI-4']);
  assert.deepEqual(filterSupportItems(items, { statuses: ['Em Execução'], onlyWithout: true }).map((i) => i.key), ['BI-3']);
  assert.equal(filterSupportItems(items, { statuses: [] }).length, 4);
});
