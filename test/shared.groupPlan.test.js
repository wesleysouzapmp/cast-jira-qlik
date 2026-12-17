// Parte 3: regras puras do wizard da tarefa agrupadora (contagem, distribuição das atividades,
// fase pela maioria, divisão por percentual e distribuição pelo calendário).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  subtaskCount, shortageMessage, distributeActivities, majorityPhase, activityLine, defaultSubtaskTitle,
  subtaskDescription, groupDescription, proposeSubtasks, isValidPartition, moveActivity, splitByPercent,
  hoursProblems, planCalendar, fmtHours, DEFAULT_PERCENT, maxSubtasks, countProblem,
} from '../src/shared/groupPlan.js';
import { ACTIONS, phaseOfAction } from '../src/support/actions.js';

test('quantidade de subtarefas = ⌈total ÷ 7h30⌉ (7h30 → 1; 8h → 2; 40h → 6)', () => {
  assert.equal(subtaskCount(15), 1);
  assert.equal(subtaskCount(450), 1);
  assert.equal(subtaskCount(465), 2);
  assert.equal(subtaskCount(480), 2);
  assert.equal(subtaskCount(900), 2);
  assert.equal(subtaskCount(2400), 6);
  assert.equal(subtaskCount(12000), 27);
});

test('falta de insumo: mensagem exata da spec', () => {
  assert.equal(shortageMessage(2400, 4), '40h exigem 6 subtarefas; você descreveu 4 atividades. Detalhe mais 2 atividades.');
  assert.equal(shortageMessage(480, 1), '8h exigem 2 subtarefas; você descreveu 1 atividade. Detalhe mais 1 atividade.');
  assert.equal(shortageMessage(450, 0), '7h30 exige 1 subtarefa; você descreveu 0 atividades. Detalhe mais 1 atividade.');
  assert.equal(shortageMessage(2400, 6), '');
  assert.equal(fmtHours(15), '0h15');
});

test('distribuição das atividades: em ordem, blocos seguidos, as primeiras com uma a mais', () => {
  assert.deepEqual(distributeActivities(6, 3), [[0, 1], [2, 3], [4, 5]]);
  assert.deepEqual(distributeActivities(7, 3), [[0, 1, 2], [3, 4], [5, 6]]);
  assert.deepEqual(distributeActivities(3, 3), [[0], [1], [2]]);
  assert.deepEqual(distributeActivities(5, 1), [[0, 1, 2, 3, 4]]);
  assert.equal(distributeActivities(2, 3), null);
});

test('fase da maioria das ações; empate vale a primeira', () => {
  assert.equal(majorityPhase(['analise', 'execucao', 'execucao']), 'execucao');
  assert.equal(majorityPhase(['testes', 'analise']), 'testes');
  assert.equal(majorityPhase(['analise', 'testes', 'testes', 'analise']), 'analise');
  assert.equal(majorityPhase([]), 'execucao');
});

test('ações: lista fixa ligada às fases', () => {
  assert.equal(ACTIONS.length, 15);
  assert.equal(phaseOfAction('Analisar'), 'analise');
  assert.equal(phaseOfAction('Fazer engenharia reversa'), 'execucao');
  assert.equal(phaseOfAction('Disponibilizar para validação'), 'testes');
  assert.equal(phaseOfAction('Documentar'), 'producao');
  assert.equal(phaseOfAction('Dançar'), null);
});

test('textos: linha = ação + atividade (sem repetir a ação), título e descrições numeradas', () => {
  const a = { action: 'Analisar', text: 'o script SQL e o documento de negócio' };
  assert.equal(activityLine(a), 'Analisar o script SQL e o documento de negócio');
  assert.equal(activityLine({ action: 'Analisar', text: 'analisar o script SQL' }), 'Analisar o script SQL');
  assert.equal(defaultSubtaskTitle(a), 'Analisar - o script SQL e o documento de negócio');
  assert.equal(defaultSubtaskTitle({ action: 'Criar', text: 'x'.repeat(300) }).length, 255);
  const b = { action: 'Desenvolver', text: 'as telas do painel' };
  assert.equal(subtaskDescription([a, b]), '1. Analisar o script SQL e o documento de negócio\n2. Desenvolver as telas do painel');
  assert.equal(groupDescription([a, b]), 'As atividades realizadas foram:\n1. Analisar o script SQL e o documento de negócio\n2. Desenvolver as telas do painel');
  assert.equal(groupDescription(Array.from({ length: 60 }, () => ({ action: 'Criar', text: 'y'.repeat(100) }))).length, 2000);
});

test('proposta: N subtarefas com fase, título e descrição; erro quando falta atividade', () => {
  const acts = [
    { action: 'Analisar', text: 'o script SQL', phase: 'analise' },
    { action: 'Levantar', text: 'as regras de negócio', phase: 'analise' },
    { action: 'Desenvolver', text: 'a carga nova', phase: 'execucao' },
  ];
  const { subtasks } = proposeSubtasks(acts, 480);
  assert.deepEqual(subtasks.map((s) => [s.activities, s.phase, s.summary]), [
    [[0, 1], 'analise', 'Analisar - o script SQL'],
    [[2], 'execucao', 'Desenvolver - a carga nova'],
  ]);
  assert.equal(subtasks[0].description, '1. Analisar o script SQL\n2. Levantar as regras de negócio');
  assert.match(proposeSubtasks(acts, 2400).error, /^40h exigem 6 subtarefas; você descreveu 3 atividades\. Detalhe mais 3 atividades\.$/);
});

test('partição contígua e mover atividade para a vizinha', () => {
  assert.equal(isValidPartition([[0, 1], [2]], 3), true);
  assert.equal(isValidPartition([[0], [2], [1]], 3), false);
  assert.equal(isValidPartition([[0, 1], []], 2), false);
  assert.equal(isValidPartition([[0]], 2), false);
  assert.deepEqual(moveActivity([[0, 1], [2]], 0, 1), [[0], [1, 2]]);
  assert.deepEqual(moveActivity([[0], [1, 2]], 1, -1), [[0, 1], [2]]);
  assert.equal(moveActivity([[0], [1]], 0, 1), null);
  assert.equal(moveActivity([[0, 1]], 0, 1), null);
});

test('dividir por percentual: todas as fases, 15 min e sobra para a primeira', () => {
  // 8h: Análise 48→45 (+15 da sobra), Execução 240, Testes 144→135, Produção 48→45.
  const r = splitByPercent(480, ['analise', 'execucao', 'testes', 'producao'], DEFAULT_PERCENT);
  assert.deepEqual(r.byPhase, { analise: 60, execucao: 240, testes: 135, producao: 45 });
  assert.deepEqual(r.minutes, [60, 240, 135, 45]);
  assert.equal(r.adjusted, false);
});

test('dividir por percentual: fase sem subtarefa sai e o percentual é redistribuído', () => {
  // Só Análise e Execução: 10/60 e 50/60 de 8h = 80 → 75 e 400 → 390 (+15 da sobra na primeira).
  const r = splitByPercent(480, ['analise', 'execucao'], DEFAULT_PERCENT, { cap: Infinity });
  assert.deepEqual(r.byPhase, { analise: 90, execucao: 390 });
  assert.deepEqual(r.minutes, [90, 390]);
});

test('dividir por percentual: partes iguais dentro da fase, sobra na primeira subtarefa da fase', () => {
  // 7h45 só Execução em 3 subtarefas → 155 cada → 150, 150, 150 + 15 na primeira.
  const r = splitByPercent(465, ['execucao', 'execucao', 'execucao'], DEFAULT_PERCENT);
  assert.deepEqual(r.minutes, [165, 150, 150]);
});

test('dividir por percentual: acima de 7h30 o excesso vai para as outras (mesma fase primeiro)', () => {
  // 40h em 6 subtarefas: Análise, Execução x3, Testes, Produção → Testes ficaria com 12h.
  const phases = ['analise', 'execucao', 'execucao', 'execucao', 'testes', 'producao'];
  const r = splitByPercent(2400, phases, DEFAULT_PERCENT);
  assert.equal(r.adjusted, true);
  assert.equal(r.minutes.reduce((s, m) => s + m, 0), 2400);
  assert.ok(r.minutes.every((m) => m <= 450 && m % 15 === 0), JSON.stringify(r.minutes));
  assert.deepEqual(hoursProblems(r.minutes, 2400), []);
  // Sem limite (Apontar horas), mantém os percentuais.
  assert.deepEqual(splitByPercent(2400, phases, DEFAULT_PERCENT, { cap: Infinity }).minutes, [240, 420, 390, 390, 720, 240]);
});

test('dividir por percentual: percentuais todos zerados dividem igualmente entre as fases presentes', () => {
  assert.deepEqual(splitByPercent(120, ['testes', 'producao'], { analise: 0, execucao: 0, testes: 0, producao: 0 }).minutes, [60, 60]);
});

test('regra das horas: blocos de 15, até 7h30 e soma = total', () => {
  assert.deepEqual(hoursProblems([450, 30], 480), []);
  assert.match(hoursProblems([465, 15], 480)[0], /Subtarefa 1: no máximo 7h30/);
  assert.match(hoursProblems([0, 480], 480)[0], /Subtarefa 1: informe/);
  assert.match(hoursProblems([10, 470], 480)[0], /blocos de 15/);
  assert.match(hoursProblems([240, 225], 480)[0], /7h45.*8h/);
});

test('calendário: dias úteis em sequência, limite diário e continuação no próximo dia', () => {
  // 2026-11-27 é sexta; 2026-11-30 segunda.
  const r = planCalendar({ minutes: [450, 450, 60], startDate: '2026-11-27', startTime: '08:00', dailyLimit: 480 });
  assert.deepEqual(r.entries, [
    { sub: 0, date: '2026-11-27', start: '08:00', minutes: 450 },
    { sub: 1, date: '2026-11-27', start: '15:30', minutes: 30 },
    { sub: 1, date: '2026-11-30', start: '08:00', minutes: 420 },
    { sub: 2, date: '2026-11-30', start: '15:00', minutes: 60 },
  ]);
  assert.equal(r.unallocated, 0);
});

test('calendário: pula fim de semana e feriado na data inicial e no meio', () => {
  const r = planCalendar({ minutes: [480, 120], startDate: '2026-11-28', dailyLimit: 480, holidays: new Set(['2026-11-30']) });
  assert.deepEqual(r.entries.map((e) => [e.sub, e.date, e.start, e.minutes]), [[0, '2026-12-01', '08:00', 480], [1, '2026-12-02', '08:00', 120]]);
});

test('calendário: desvia dos apontamentos que já existem e conta no limite do dia', () => {
  const busy = [{ date: '2026-11-30', startMin: 9 * 60, endMin: 10 * 60 + 7 }];
  const r = planCalendar({ minutes: [480], startDate: '2026-11-30', dailyLimit: 480, busy });
  assert.deepEqual(r.entries.map((e) => [e.date, e.start, e.minutes]), [
    ['2026-11-30', '08:00', 60],
    ['2026-11-30', '10:15', 345],
    ['2026-12-01', '08:00', 75],
  ]);
});

test('calendário: limite diário menor e hora de início própria', () => {
  const r = planCalendar({ minutes: [300], startDate: '2026-11-30', startTime: '13:00', dailyLimit: 240 });
  assert.deepEqual(r.entries.map((e) => [e.date, e.start, e.minutes]), [['2026-11-30', '13:00', 240], ['2026-12-01', '13:00', 60]]);
  // Início tarde: não cruza a meia-noite.
  const late = planCalendar({ minutes: [120], startDate: '2026-11-30', startTime: '23:00', dailyLimit: 480 });
  assert.deepEqual(late.entries.map((e) => [e.date, e.start, e.minutes]), [['2026-11-30', '23:00', 60], ['2026-12-01', '23:00', 60]]);
});

// ---- Rascunho com subtarefas (CAT, tamanho, atividades) carregado no wizard ----
import { flattenDraft, proposeFromDraft, DRAFT_LIMITS } from '../src/shared/groupPlan.js';

const DRAFT_CATALOG = [
  { cat: 'CAT-105', size: 'P' }, { cat: 'CAT-105', size: 'M' },
  { cat: 'CAT-166', size: 'P' }, { cat: 'CAT-200', size: 'G' },
];
const dAct = (action, text) => ({ action, text, phase: phaseOfAction(action) });
const DRAFT = [
  { cat: 'CAT-105', size: 'M', activities: [dAct('Analisar', 'o script SQL atual'), dAct('Levantar', 'as regras de negócio')] },
  { cat: 'CAT-166', size: 'P', activities: [dAct('Desenvolver', 'a carga nova do painel'), dAct('Testar', 'a carga com dados reais'), dAct('Publicar', 'o painel em produção')] },
];
const loaded = () => flattenDraft(DRAFT).map((a) => ({ ...a, phase: phaseOfAction(a.action) }));

test('rascunho: limites de 20 subtarefas e 50 atividades', () => {
  assert.deepEqual(DRAFT_LIMITS, { subtasks: 20, activities: 50 });
});

test('flattenDraft: atividades em ordem, cada uma lembrando a subtarefa do rascunho de origem', () => {
  assert.deepEqual(flattenDraft(DRAFT).map((a) => [a.action, a.origin]), [['Analisar', 0], ['Levantar', 0], ['Desenvolver', 1], ['Testar', 1], ['Publicar', 1]]);
  assert.deepEqual(Object.keys(flattenDraft(DRAFT)[0]).sort(), ['action', 'origin', 'text']);
  assert.deepEqual(flattenDraft([]), []);
});

test('proposeFromDraft: mesma quantidade de subtarefas → agrupamento exato do rascunho, com CAT e tamanho', () => {
  const out = proposeFromDraft(loaded(), 900, DRAFT, DRAFT_CATALOG); // 15h → 2 subtarefas
  assert.equal(out.exact, true);
  assert.deepEqual(out.subtasks.map((s) => [s.activities, s.cat, s.size, s.warning]), [
    [[0, 1], 'CAT-105', 'M', ''],
    [[2, 3, 4], 'CAT-166', 'P', ''],
  ]);
  assert.equal(out.subtasks[0].phase, 'analise');
  assert.equal(out.subtasks[0].summary, 'Analisar - o script SQL atual');
  assert.equal(out.subtasks[1].description, '1. Desenvolver a carga nova do painel\n2. Testar a carga com dados reais\n3. Publicar o painel em produção');
});

test('proposeFromDraft: quantidade diferente → distribuição de hoje; cada subtarefa herda da origem da 1ª atividade', () => {
  const out = proposeFromDraft(loaded(), 1320, DRAFT, DRAFT_CATALOG); // 22h → 3 subtarefas
  assert.equal(out.exact, false);
  assert.deepEqual(out.subtasks.map((s) => [s.activities, s.cat, s.size]), [
    [[0, 1], 'CAT-105', 'M'],
    [[2, 3], 'CAT-166', 'P'],
    [[4], 'CAT-166', 'P'],
  ]);
  const one = proposeFromDraft(loaded(), 450, DRAFT, DRAFT_CATALOG); // 7h30 → 1 subtarefa
  assert.deepEqual(one.subtasks.map((s) => [s.activities, s.cat, s.size]), [[[0, 1, 2, 3, 4], 'CAT-105', 'M']]);
});

test('proposeFromDraft: falta de atividade devolve a mesma mensagem de hoje', () => {
  assert.match(proposeFromDraft(loaded(), 2400, DRAFT, DRAFT_CATALOG).error, /^40h exigem 6 subtarefas; você descreveu 5 atividades/);
});

test('proposeFromDraft: linhas editadas depois de carregar (nova sem origem, removida, reordenada)', () => {
  // Linha nova no começo: sem origem → a 1ª subtarefa fica sem CAT; agrupamento exato não vale mais.
  const withNew = [dAct('Mapear', 'as fontes de dados novas'), ...loaded()].map((a) => ({ ...a, origin: a.origin ?? null }));
  const a = proposeFromDraft(withNew, 900, DRAFT, DRAFT_CATALOG);
  assert.equal(a.exact, false);
  assert.deepEqual(a.subtasks.map((s) => [s.activities, s.cat, s.size]), [[[0, 1, 2], '', ''], [[3, 4, 5], 'CAT-166', 'P']]);
  // Todas as atividades da subtarefa 1 do rascunho removidas: não é exato (subtarefa sem atividade).
  const noFirst = loaded().slice(2).concat([dAct('Documentar', 'o processo de carga')]).map((x) => ({ ...x, origin: x.origin ?? null }));
  const b = proposeFromDraft(noFirst, 900, DRAFT, DRAFT_CATALOG);
  assert.equal(b.exact, false);
  assert.deepEqual(b.subtasks.map((s) => [s.activities, s.cat]), [[[0, 1], 'CAT-166'], [[2, 3], 'CAT-166']]);
  // Reordenada de forma que as origens se cruzam: distribuição de hoje.
  const l = loaded();
  const crossed = [l[2], l[0], l[1], l[3], l[4]];
  const c = proposeFromDraft(crossed, 900, DRAFT, DRAFT_CATALOG);
  assert.equal(c.exact, false);
  assert.deepEqual(c.subtasks.map((s) => [s.activities, s.cat, s.size]), [[[0, 1, 2], 'CAT-166', 'P'], [[3, 4], 'CAT-166', 'P']]);
  // Reordenada dentro da mesma subtarefa: continua exato.
  const inside = [l[1], l[0], l[4], l[2], l[3]];
  assert.equal(proposeFromDraft(inside, 900, DRAFT, DRAFT_CATALOG).exact, true);
});

test('proposeFromDraft: CAT ou tamanho que saiu do catálogo fica vazio, com aviso', () => {
  const draft = [
    { cat: 'CAT-999', size: 'M', activities: DRAFT[0].activities },
    { cat: 'CAT-166', size: 'G', activities: DRAFT[1].activities },
  ];
  const out = proposeFromDraft(loaded(), 900, draft, DRAFT_CATALOG);
  assert.deepEqual(out.subtasks.map((s) => [s.cat, s.size, s.warning]), [
    ['', '', 'o CAT do rascunho não está mais no catálogo'],
    ['CAT-166', '', 'o tamanho do rascunho não está mais no catálogo'],
  ]);
  // Sem CAT/tamanho no rascunho: campos vazios, sem aviso.
  const blank = [{ cat: null, size: null, activities: DRAFT[0].activities }, { cat: 'CAT-105', size: null, activities: DRAFT[1].activities }];
  assert.deepEqual(proposeFromDraft(loaded(), 900, blank, DRAFT_CATALOG).subtasks.map((s) => [s.cat, s.size, s.warning]), [['', '', ''], ['CAT-105', '', '']]);
});

// ---- Passo 4 refeito: o CAT/tamanho que a pessoa escolheu à mão fica (por posição) ----
import { keepEditedPicks } from '../src/shared/groupPlan.js';

test('keepEditedPicks: campos editados à mão ficam por posição; o resto vem da proposta (rascunho)', () => {
  const proposed = [
    { cat: 'CAT-105', size: 'M', warning: '' },
    { cat: 'CAT-166', size: 'P', warning: '' },
    { cat: '', size: '', warning: 'o CAT do rascunho não está mais no catálogo' },
    { cat: 'CAT-166', size: '', warning: 'o tamanho do rascunho não está mais no catálogo' },
  ];
  const previous = [
    { cat: 'CAT-200', size: 'G', catEdited: true, sizeEdited: true },
    { cat: 'CAT-105', size: 'P', catEdited: false, sizeEdited: false }, // veio do rascunho: não é edição
    { cat: 'CAT-200', size: '', catEdited: true, sizeEdited: false },
    { cat: 'CAT-166', size: 'P', catEdited: false, sizeEdited: true },
  ];
  assert.deepEqual(keepEditedPicks(proposed, previous), [
    { cat: 'CAT-200', size: 'G', warning: '', catEdited: true, sizeEdited: true },
    { cat: 'CAT-166', size: 'P', warning: '', catEdited: false, sizeEdited: false },
    { cat: 'CAT-200', size: '', warning: '', catEdited: true, sizeEdited: false },
    { cat: 'CAT-166', size: 'P', warning: '', catEdited: false, sizeEdited: true },
  ]);
});

test('keepEditedPicks: mais subtarefas que antes (sem edição ali) e sem rascunho (proposta vazia) mantém o de antes', () => {
  const blank = { cat: '', size: '', warning: '' };
  assert.deepEqual(keepEditedPicks([blank, blank], [{ cat: 'CAT-105', size: 'M', catEdited: true, sizeEdited: true }]), [
    { cat: 'CAT-105', size: 'M', warning: '', catEdited: true, sizeEdited: true },
    { cat: '', size: '', warning: '', catEdited: false, sizeEdited: false },
  ]);
  // Editou só o CAT: o tamanho escolhido junto com ele fica (mesmo sem marcar edição de tamanho).
  assert.deepEqual(keepEditedPicks([{ cat: 'CAT-105', size: 'M', warning: '' }], [{ cat: 'CAT-200', size: 'G', catEdited: true }]),
    [{ cat: 'CAT-200', size: 'G', warning: '', catEdited: true, sizeEdited: false }]);
  assert.deepEqual(keepEditedPicks([], []), []);
});

test('keepEditedPicks: tamanho editado só fica se o CAT resultante é o mesmo com que foi escolhido', () => {
  // Posição 2 tinha CAT-166 (do rascunho) e a pessoa trocou só o tamanho; a proposta nova traz CAT-105.
  assert.deepEqual(keepEditedPicks([{ cat: 'CAT-105', size: 'M', warning: '' }], [{ cat: 'CAT-166', size: 'P', catEdited: false, sizeEdited: true }]),
    [{ cat: 'CAT-105', size: 'M', warning: '', catEdited: false, sizeEdited: false }]);
  assert.deepEqual(keepEditedPicks([{ cat: 'CAT-105', size: '', warning: '' }], [{ cat: 'CAT-166', size: 'P', sizeEdited: true }]),
    [{ cat: 'CAT-105', size: '', warning: '', catEdited: false, sizeEdited: false }]);
  // Mesmo CAT: o tamanho editado fica.
  assert.deepEqual(keepEditedPicks([{ cat: 'CAT-166', size: 'M', warning: '' }], [{ cat: 'CAT-166', size: 'P', sizeEdited: true }]),
    [{ cat: 'CAT-166', size: 'P', warning: '', catEdited: false, sizeEdited: true }]);
});

import { autoPlanned, dayReport } from '../src/shared/groupPlan.js';

const rule = (o = {}) => ({ id: 'r1', key: 'SIJUD-9', summary: null, start: '09:00', minutes: 15, since: '2026-11-01', until: null, enabled: true, ...o });

test('automáticos previstos: dias úteis da vigência, de hoje em diante, sem o que já está gravado', () => {
  const holidays = new Set(['2026-12-03']);
  const existing = [{ issueKey: 'SIJUD-9', date: '2026-12-02', start: '09:00', minutes: 15 }];
  const out = autoPlanned({ paused: false, rules: [rule(), rule({ id: 'r2', key: null, summary: 'Daily {MM/AAAA}', start: '17:00', until: '2026-12-02' }), rule({ id: 'r3', enabled: false })] },
    { from: '2026-11-30', to: '2026-12-07', today: '2026-12-01', holidays, existing });
  assert.deepEqual(out.map((a) => `${a.date} ${a.start} ${a.minutes} ${a.label}`), [
    '2026-12-01 09:00 15 SIJUD-9',
    '2026-12-04 09:00 15 SIJUD-9',
    '2026-12-07 09:00 15 SIJUD-9',
    '2026-12-01 17:00 15 Daily 12/2026',
    '2026-12-02 17:00 15 Daily 12/2026',
  ]);
  assert.deepEqual(autoPlanned({ paused: true, rules: [rule()] }, { from: '2026-12-01', to: '2026-12-01', today: '2026-12-01' }), []);
  assert.deepEqual(autoPlanned(null, { from: '2026-12-01', to: '2026-12-01', today: '2026-12-01' }), []);
  assert.deepEqual(autoPlanned({ paused: false, rules: [rule({ since: '2026-12-05' })] }, { from: '2026-12-01', to: '2026-12-04', today: '2026-12-01' }), []);
});

test('horas por dia: soma o já apontado, os automáticos e os novos; marca o excesso e os choques', () => {
  const worklogs = [
    { sub: 0, date: '2026-12-01', start: '08:00', minutes: 240 },
    { sub: 1, date: '2026-12-01', start: '12:00', minutes: 240 },
    { sub: 1, date: '2026-12-02', start: '08:00', minutes: 120 },
  ];
  const existing = [
    { issueKey: 'SIJUD-1', date: '2026-12-01', start: '16:00', minutes: 60 },
    { issueKey: 'SIJUD-2', date: '2026-12-02', start: '09:00', minutes: 60 },
    { issueKey: 'SIJUD-3', date: '2026-12-09', start: '09:00', minutes: 60 },
  ];
  const auto = [{ date: '2026-12-01', start: '17:00', minutes: 15, label: 'Daily' }];
  const r = dayReport({ worklogs, existing, auto, dailyLimit: 480 });
  assert.deepEqual(r.days.map((d) => [d.date, d.existingMinutes, d.autoMinutes, d.newMinutes, d.totalMinutes, d.overBy]), [
    ['2026-12-01', 60, 15, 480, 555, 75],
    ['2026-12-02', 60, 0, 120, 180, 0],
  ]);
  assert.deepEqual(r.days[0].existing, [{ label: 'SIJUD-1', start: '16:00', minutes: 60 }]);
  assert.deepEqual(r.days[0].auto, [{ label: 'Daily', start: '17:00', minutes: 15 }]);
  // 12:00–16:00 não choca com 16:00; 08:00–10:00 choca com SIJUD-2 às 09:00.
  assert.deepEqual(r.clashes, [{ index: 2, label: 'SIJUD-2', start: '09:00' }]);
  const auto2 = dayReport({ worklogs: [{ sub: 0, date: '2026-12-01', start: '17:00', minutes: 60 }], existing: [], auto, dailyLimit: 480 });
  assert.deepEqual(auto2.clashes, [{ index: 0, label: 'Daily (automático)', start: '17:00' }]);
});

test('automáticos previstos: agendador desligado não conta; {MM/AAAA} vira o mês do dia', () => {
  assert.deepEqual(autoPlanned({ disabled: true, paused: false, rules: [rule()] }, { from: '2026-12-01', to: '2026-12-01', today: '2026-12-01' }), []);
  const out = autoPlanned({ paused: false, rules: [rule({ key: null, summary: 'Daily - {MM/AAAA}' })] }, { from: '2026-12-01', to: '2026-12-01', today: '2026-12-01' });
  assert.equal(out[0].label, 'Daily - 12/2026');
});

test('horas por dia: dois apontamentos novos no mesmo horário também são choque', () => {
  const r = dayReport({ worklogs: [{ sub: 0, date: '2026-12-01', start: '08:00', minutes: 120 }, { sub: 1, date: '2026-12-01', start: '09:00', minutes: 60 }] });
  assert.deepEqual(r.clashes, [{ index: 1, label: 'apontamento 1', start: '08:00' }]);
});

test('activitiesFromText: uma por linha, ação reconhecida no começo, marcadores fora', async () => {
  const { activitiesFromText } = await import('../src/shared/groupPlan.js');
  const names = ['Analisar', 'Desenvolver', 'Fazer engenharia reversa', 'Testar'];
  const text = '- analisar o script SQL do painel\n2) Fazer engenharia reversa do app antigo.\n\n* revisar o layout com o gestor\nTESTAR as cargas;';
  assert.deepEqual(activitiesFromText(text, names), [
    { action: 'Analisar', text: 'o script SQL do painel' },
    { action: 'Fazer engenharia reversa', text: 'do app antigo' },
    { action: '', text: 'revisar o layout com o gestor' },
    { action: 'Testar', text: 'as cargas' },
  ]);
  // Um parágrafo só vira uma atividade por frase.
  assert.deepEqual(activitiesFromText('Analisar a base atual. Desenvolver o novo painel.', names).map((a) => a.action), ['Analisar', 'Desenvolver']);
  assert.deepEqual(activitiesFromText('   ', names), []);
});

test('groupDescription: descrição livre antes da lista de atividades', async () => {
  const { groupDescription, GROUP_INTRO } = await import('../src/shared/groupPlan.js');
  const acts = [{ action: 'Analisar', text: 'o script' }];
  assert.equal(groupDescription(acts, '  Ajuste do painel X.  '), `Ajuste do painel X.\n\n${GROUP_INTRO}\n1. Analisar o script`);
  assert.equal(groupDescription(acts), `${GROUP_INTRO}\n1. Analisar o script`);
});


// ---------- quantidade escolhida no passo Horas ----------
test('quantidade: mínimo pelas horas (1 a cada 7h30), máximo uma por atividade (e blocos de 15 min)', () => {
  assert.equal(maxSubtasks(90, 3), 3); // 1h30 e 3 atividades → até 3
  assert.equal(maxSubtasks(30, 3), 2); // 0h30 só dá 2 subtarefas de 15 min
  assert.equal(countProblem(90, 3, 3), '');
  assert.equal(countProblem(90, 3, 1), '');
  assert.equal(countProblem(90, 3, 4), 'No máximo 3 subtarefas (uma por atividade, cada uma com pelo menos 15 min).');
  assert.equal(countProblem(480, 3, 1), 'Para 8h são pelo menos 2 subtarefas (uma a cada 7h30).');
  assert.equal(countProblem(90, 3, 1.5), 'Informe a quantidade de subtarefas.');
});

test('proposta com a quantidade escolhida: 1h30 e 3 atividades em 3 subtarefas; rascunho também', () => {
  const acts = [
    { action: 'Ajustar', text: 'Levantar os streams', phase: 'execucao' },
    { action: 'Ajustar', text: 'Aplicar os acessos A', phase: 'execucao' },
    { action: 'Ajustar', text: 'Aplicar os acessos B', phase: 'execucao' },
  ];
  assert.deepEqual(proposeSubtasks(acts, 90, 3).subtasks.map((s) => s.activities), [[0], [1], [2]]);
  assert.deepEqual(proposeSubtasks(acts, 90).subtasks.map((s) => s.activities), [[0, 1, 2]]); // sem escolha: o mínimo
  const out = proposeFromDraft(loaded(), 450, DRAFT, DRAFT_CATALOG, 5);
  assert.deepEqual(out.subtasks.map((s) => [s.activities, s.cat]), [[[0], 'CAT-105'], [[1], 'CAT-105'], [[2], 'CAT-166'], [[3], 'CAT-166'], [[4], 'CAT-166']]);
  assert.equal(proposeFromDraft(loaded(), 450, DRAFT, DRAFT_CATALOG, 2).exact, true); // mesma quantidade do rascunho
});

// ---------- mover para o próximo horário livre ----------
import { moveClashes } from '../src/shared/groupPlan.js';

test('moveClashes: só os que batem ou passam do limite vão para o próximo horário livre; o resto fica', () => {
  // 17/12/2026 (quinta): já apontado 09:15–10:45 e 11:00–12:00.
  const busy = [{ date: '2026-12-17', startMin: 555, endMin: 645 }, { date: '2026-12-17', startMin: 660, endMin: 720 }];
  const worklogs = [
    { sub: 0, date: '2026-12-17', start: '10:30', minutes: 30, comment: 'a' }, // bate (09:15–10:45)
    { sub: 1, date: '2026-12-17', start: '11:00', minutes: 30, comment: 'b' }, // bate (11:00–12:00)
    { sub: 2, date: '2026-12-17', start: '11:30', minutes: 30, comment: 'c' }, // bate (11:00–12:00)
    { sub: 3, date: '2026-12-17', start: '13:00', minutes: 30, comment: 'd' }, // livre: fica
  ];
  const r = moveClashes({ worklogs, busy, startTime: '10:00', dailyLimit: 450 });
  assert.equal(r.moved, 3);
  assert.equal(r.unallocated, 0);
  assert.deepEqual(r.worklogs.map((w) => [w.sub, w.date, w.start, w.minutes, w.comment]), [
    [0, '2026-12-17', '12:00', 30, 'a'],
    [1, '2026-12-17', '12:30', 30, 'b'],
    [3, '2026-12-17', '13:00', 30, 'd'],
    [2, '2026-12-17', '13:30', 30, 'c'],
  ]);
});

test('moveClashes: dia cheio (limite) manda para o próximo dia útil; sem choque nada muda', () => {
  const busy = [{ date: '2026-12-18', startMin: 480, endMin: 900 }]; // sexta com 7h já apontadas
  const worklogs = [{ sub: 0, date: '2026-12-18', start: '15:00', minutes: 60, comment: '' }];
  const r = moveClashes({ worklogs, busy, startTime: '08:00', dailyLimit: 450 });
  assert.equal(r.moved, 1);
  assert.deepEqual(r.worklogs.map((w) => [w.date, w.start, w.minutes]), [['2026-12-21', '08:00', 60]]); // segunda
  const same = moveClashes({ worklogs, busy: [], startTime: '08:00', dailyLimit: 450 });
  assert.equal(same.moved, 0);
  assert.deepEqual(same.worklogs, worklogs);
});
