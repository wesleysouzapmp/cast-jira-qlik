// Divisão da UST das tarefas concluídas pelos dias trabalhados (calendário).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ustByDay } from '../src/shared/ustDays.js';

const e = (issueKey, date, minutes) => ({ issueKey, date, minutes });
const t = (key, ust, spentMin, extra = {}) => ({ key, ust, spentMin, size: 'M', doneDate: '2026-12-22', ...extra });
const days = (r) => Object.fromEntries([...r.days].map(([d, x]) => [d, x.ust]));

test('reparte pelas horas de cada dia', () => {
  const r = ustByDay([t('Q-1', 16, 480)], [e('Q-1', '2026-12-10', 240), e('Q-1', '2026-12-10', 120), e('Q-1', '2026-12-11', 120), e('Q-9', '2026-12-11', 60)]);
  assert.deepEqual(days(r), { '2026-12-10': 12, '2026-12-11': 4 });
  assert.equal(r.missing, 0);
});

test('soma as tarefas do mesmo dia e lista cada uma', () => {
  const r = ustByDay([t('Q-1', 8, 60), t('Q-2', 4, 60)], [e('Q-1', '2026-12-10', 60), e('Q-2', '2026-12-10', 60)]);
  assert.deepEqual(r.days.get('2026-12-10'), { ust: 12, tasks: [{ key: 'Q-1', ust: 8 }, { key: 'Q-2', ust: 4 }] });
});

test('horas fora do período não aparecem e contam como faltantes', () => {
  const r = ustByDay([t('Q-1', 16, 480), t('Q-2', 5, 60)], [e('Q-1', '2026-12-10', 120)]);
  assert.deepEqual(days(r), { '2026-12-10': 4 });
  assert.equal(r.missing, 17);
});

test('tarefa sem hora nenhuma fica no dia da conclusão', () => {
  assert.deepEqual(days(ustByDay([t('Q-1', 8, 0)], [])), { '2026-12-22': 8 });
});

test('item por hora usa só as horas do período', () => {
  assert.deepEqual(days(ustByDay([t('Q-1', 2, 600, { size: 'Hora' })], [e('Q-1', '2026-12-10', 60), e('Q-1', '2026-12-11', 60)])), { '2026-12-10': 1, '2026-12-11': 1 });
});
