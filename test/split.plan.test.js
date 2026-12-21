// Quebra de atividade: divisão dos apontamentos entre as subtarefas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitWorklogs } from '../src/split/plan.js';

const wl = (...mins) => mins.map((minutes, i) => ({ id: String(i + 1), minutes }));
const ids = (r) => r.parts.map((p) => p.map((w) => w.id));

test('divide em partes contíguas, mais ou menos iguais', () => {
  assert.deepEqual(ids(splitWorklogs(wl(60, 60, 60, 60), 2)), [['1', '2'], ['3', '4']]);
  assert.deepEqual(ids(splitWorklogs(wl(60, 60, 60, 60, 60, 60), 3)), [['1', '2'], ['3', '4'], ['5', '6']]);
});

test('apontamento grande fica sozinho e nenhum é partido', () => {
  const r = splitWorklogs(wl(240, 15, 15, 15), 2);
  assert.deepEqual(ids(r), [['1'], ['2', '3', '4']]);
  assert.equal(r.parts.flat().reduce((t, w) => t + w.minutes, 0), 285);
});

test('nenhuma parte vazia mesmo com o grande no fim', () => {
  const r = splitWorklogs(wl(15, 15, 15, 240), 3);
  assert.equal(r.parts.length, 3);
  assert.ok(r.parts.every((p) => p.length));
});

test('menos apontamentos que partes', () => {
  assert.match(splitWorklogs(wl(60, 60, 60), 4).error, /até 3 subtarefas/);
  assert.match(splitWorklogs(wl(60), 2).error, /ao menos 2 apontamentos/);
  assert.match(splitWorklogs([], 2).error, /ao menos 2 apontamentos/);
});
