import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDraft, validateActivity, validateTask, LIMITS } from '../src/support/templates.js';

const CATALOG = [
  { cat: 'CAT-105', size: 'P', ust: 1, task: 'Realizar diagnóstico', description: '' },
  { cat: 'CAT-105', size: 'M', ust: 2, task: 'Realizar diagnóstico', description: '' },
  { cat: 'CAT-166', size: 'P', ust: 8, task: 'Manter script', description: '' },
];
const act = (o = {}) => ({ action: 'Analisar', text: 'o script SQL e o documento', ...o });

const sub = (o = {}) => ({ cat: 'CAT-105', size: 'M', activities: [act()], ...o });
const draft = (o = {}) => ({ name: 'X', public: false, subtasks: [sub()], ...o });

test('rascunho válido: nome e espaços normalizados; subtarefas com CAT, tamanho e atividades', () => {
  const t = validateDraft({ name: '  Meu rascunho ', public: true, subtasks: [
    { cat: ' cat-105 ', size: 'm', activities: [act({ text: '  o script   SQL e o documento ' })] },
    { activities: [act({ action: 'Desenvolver' }), act({ action: 'Testar' })] },
    { cat: 'CAT-166', size: '', activities: [act()] },
  ] }, CATALOG);
  assert.deepEqual(t, { name: 'Meu rascunho', public: true, subtasks: [
    { cat: 'CAT-105', size: 'M', activities: [{ action: 'Analisar', text: 'o script SQL e o documento' }] },
    { cat: null, size: null, activities: [{ action: 'Desenvolver', text: 'o script SQL e o documento' }, { action: 'Testar', text: 'o script SQL e o documento' }] },
    { cat: 'CAT-166', size: null, activities: [{ action: 'Analisar', text: 'o script SQL e o documento' }] },
  ] });
});

test('rascunho: limites de nome, 1 a 20 subtarefas, 1+ atividade por subtarefa, até 50 atividades, public booleano', () => {
  assert.equal(LIMITS.name, 80);
  const v = (body) => validateDraft(body, CATALOG);
  const no = (body, re) => assert.throws(() => v(body), (e) => e instanceof RangeError && re.test(e.message));
  no(draft({ name: '' }), /nome/i);
  no(draft({ name: 'x'.repeat(81) }), /80/);
  no(draft({ subtasks: [] }), /1 a 20 subtarefas/);
  no(draft({ subtasks: undefined }), /1 a 20 subtarefas/);
  no(draft({ subtasks: Array.from({ length: 21 }, () => sub()) }), /1 a 20 subtarefas/);
  no(draft({ subtasks: [sub(), sub({ activities: [] })] }), /^Subtarefa 2: .*atividade/);
  no(draft({ subtasks: [sub({ activities: Array.from({ length: 51 }, () => act()) })] }), /50 atividades/);
  no(draft({ subtasks: Array.from({ length: 20 }, () => sub({ activities: [act(), act(), act()] })) }), /50 atividades/);
  no(draft({ public: 'sim' }), /público/i);
  no(draft({ subtasks: [sub({ activities: [act({ action: 'Dançar' })] })] }), /^Subtarefa 1, atividade 1: escolha a ação/);
  no(draft({ subtasks: [sub(), sub({ activities: [act(), act({ text: 'curto' })] })] }), /^Subtarefa 2, atividade 2: .*10 a 300/);
  no(draft({ subtasks: [null] }), /Subtarefa 1/);
  v(draft({ name: 'x'.repeat(80), subtasks: Array.from({ length: 10 }, () => sub({ activities: Array.from({ length: 5 }, () => act({ text: 'y'.repeat(300) })) })) }));
});

test('rascunho: CAT e tamanho, quando informados, precisam existir no catálogo (CAT-87 não)', () => {
  const v = (s, cat = CATALOG) => validateDraft(draft({ subtasks: [sub(s)] }), cat);
  const no = (s, re, cat) => assert.throws(() => v(s, cat), (e) => e instanceof RangeError && re.test(e.message));
  no({ cat: 'CAT-999', size: 'P' }, /^Subtarefa 1: CAT-999 não está no catálogo de UST/);
  no({ cat: 'CAT-105', size: 'G' }, /CAT-105 não tem tamanho G.*P, M/);
  no({ cat: 'xyz', size: 'P' }, /CAT-123/);
  no({ cat: 'CAT-105', size: 'Enorme' }, /P, M, G ou Hora/);
  no({ cat: null, size: 'P' }, /escolha o CAT/);
  no({ cat: 'CAT-87', size: null }, /CAT-87/, [...CATALOG, { cat: 'CAT-87', size: 'P' }]);
  no({ cat: 'CAT-105', size: 'M' }, /catálogo de UST está vazio/, []);
  assert.deepEqual(v({ cat: 'CAT-105', size: null }).subtasks[0], { cat: 'CAT-105', size: null, activities: [{ action: 'Analisar', text: 'o script SQL e o documento' }] });
  // Sem CAT nem tamanho: aceito mesmo com o catálogo vazio.
  assert.equal(v({ cat: undefined, size: undefined }, []).subtasks[0].cat, null);
  // Formato antigo (lista de atividades sem subtarefas) não é mais aceito.
  assert.throws(() => validateDraft({ name: 'X', public: false, activities: [act()] }, CATALOG), /1 a 20 subtarefas/);
});

test('atividade: ação da lista fixa e texto de 10 a 300 caracteres; devolve a fase', () => {
  assert.deepEqual(validateActivity(act({ action: 'Publicar' }), 'Atividade 1'), { action: 'Publicar', text: 'o script SQL e o documento', phase: 'producao' });
  assert.throws(() => validateActivity(act({ action: 'Dançar' }), 'Atividade 2'), /^RangeError: Atividade 2: escolha a ação/);
  assert.throws(() => validateActivity(act({ text: 'curto' }), 'Atividade 1'), /10 a 300/);
  assert.throws(() => validateActivity(act({ text: 'x'.repeat(301) }), 'Atividade 1'), /10 a 300/);
  assert.throws(() => validateActivity(null, 'Atividade 1'), RangeError);
});

test('validateTask: CAT e tamanho no catálogo de UST, título e descrição', () => {
  assert.deepEqual(validateTask({ cat: 'cat-105', size: 'p', summary: ' T ', description: 'D' }, CATALOG, 'Tarefa 1'), { cat: 'CAT-105', size: 'P', summary: 'T', description: 'D' });
  assert.throws(() => validateTask({ cat: 'CAT-105', size: 'G', summary: 'T' }, CATALOG, 'BI-1, tarefa 2'), /^RangeError: BI-1, tarefa 2: /);
  assert.throws(() => validateTask({ cat: 'CAT-999', size: 'P', summary: 'T' }, CATALOG, 'T'), /CAT-999.*catálogo/);
  assert.throws(() => validateTask({ cat: 'CAT-105', size: 'P', summary: 'x'.repeat(256) }, CATALOG, 'T'), /255/);
  assert.throws(() => validateTask({ cat: 'CAT-105', size: 'P', summary: 'T' }, [], 'T'), /catálogo de UST está vazio/);
  assert.throws(() => validateTask(null, CATALOG, 'Tarefa 1'), RangeError);
});

test('validateTask com truncate corta a descrição em 2000 em vez de recusar', () => {
  const t = validateTask({ cat: 'CAT-105', size: 'P', summary: 'T', description: 'x'.repeat(2500) }, CATALOG, 'T1', { truncate: true });
  assert.equal(t.description.length, 2000);
  assert.throws(() => validateTask({ cat: 'CAT-105', size: 'P', summary: 'T', description: 'x'.repeat(2001) }, CATALOG, 'T1'), /2000/);
});
