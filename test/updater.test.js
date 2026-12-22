// Contagem regressiva da atualização automática (Meus apontamentos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUpdater, fmtMoment } from '../public/updater.js';

function setup(t, read = async () => {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = { t: 1000000, paused: false, reads: 0, state: null, read };
  s.up = createUpdater({ read: () => { s.reads++; return s.read(); }, show: (x) => { s.state = x; }, every: 10000, retry: 60000, paused: () => s.paused, now: () => s.t });
  s.pass = async (sec) => { s.t += sec * 1000; await s.up.beat(); };
  return s;
}

test('conta até zero, lê e recomeça', async (t) => {
  const s = setup(t);
  s.up.done();
  s.up.start();
  assert.deepEqual(s.state, { phase: 'waiting', last: 1000000, left: 10, error: '' });
  await s.pass(3);
  assert.deepEqual([s.state.left, s.reads], [7, 0]);
  await s.pass(7);
  assert.deepEqual([s.reads, s.state.phase, s.state.left, s.state.last], [1, 'waiting', 10, 1010000]);
});

test('falha: mantém a hora da última leitura boa e tenta de novo em 1 minuto', async (t) => {
  const s = setup(t, async () => { throw new Error('HTTP 503'); });
  s.up.done();
  s.up.start();
  await s.pass(10);
  assert.deepEqual(s.state, { phase: 'waiting', last: 1000000, left: 60, error: 'HTTP 503' });
  s.read = async () => {};
  await s.pass(60);
  assert.deepEqual([s.state.error, s.state.last], ['', 1070000]);
});

test('pausado não lê; ao voltar lê na hora', async (t) => {
  const s = setup(t);
  s.up.done();
  s.up.start();
  s.paused = true;
  await s.pass(50);
  assert.deepEqual([s.reads, s.state.phase], [0, 'paused']);
  s.paused = false;
  await s.pass(0);
  assert.equal(s.reads, 1);
});

test('leitura que não aconteceu não muda a hora da última', async (t) => {
  const s = setup(t, async () => false);
  s.up.done();
  s.up.start();
  await s.pass(10);
  assert.deepEqual([s.state.last, s.state.left], [1000000, 10]);
});

test('carga manual reinicia a contagem', async (t) => {
  const s = setup(t);
  s.up.done();
  s.up.start();
  await s.pass(8);
  s.up.done();
  assert.equal(s.state.left, 10);
});

test('data e hora', () => {
  const at = new Date(2026, 11, 22, 10, 5, 9).getTime();
  assert.equal(fmtMoment(at, at + 60000), 'às 10:05:09');
  assert.equal(fmtMoment(at, at + 24 * 3600000), 'em 22/12 às 10:05:09');
});
