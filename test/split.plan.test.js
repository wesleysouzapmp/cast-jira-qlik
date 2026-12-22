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

const cuts = (r) => r.parts.map((p) => p.map((w) => [w.id, w.offset ?? 0, w.minutes]));
test('menos apontamentos que partes: divide os maiores em blocos de 15 min', () => {
  assert.deepEqual(cuts(splitWorklogs(wl(450), 3)), [[['1', 0, 150]], [['1', 150, 150]], [['1', 300, 150]]]);
  assert.deepEqual(cuts(splitWorklogs(wl(450), 4)), [[['1', 0, 120]], [['1', 120, 120]], [['1', 240, 105]], [['1', 345, 105]]]);
  assert.deepEqual(cuts(splitWorklogs(wl(60, 240), 3)), [[['1', 0, 60]], [['2', 0, 120]], [['2', 120, 120]]]);
  assert.deepEqual(cuts(splitWorklogs(wl(50), 2)), [[['1', 0, 30]], [['1', 30, 20]]]); // o resto fica no último
});

test('sem apontamentos ou com pouco tempo: erro', () => {
  assert.match(splitWorklogs([], 2).error, /Não há apontamentos seus/);
  assert.match(splitWorklogs(wl(30, 15), 4).error, /15 min/);
});
