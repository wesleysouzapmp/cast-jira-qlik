// Validação dos rascunhos (antigos modelos), das atividades e das tarefas/subtarefas criadas.
// CAT e tamanho precisam existir no catálogo de UST do app. Lança RangeError com mensagem para o usuário.
import { SIZES, normSize } from '../shared/ustCatalog.js';
import { GROUP_LIMITS, DRAFT_LIMITS, GROUP_CAT } from '../shared/groupPlan.js';
import { phaseOfAction } from './actions.js';

export const LIMITS = { name: 80, items: 20, summary: 255, description: 2000 };
const CAT_RE = /^CAT-\d{1,6}$/i;

// Uma tarefa { cat, size, summary, description }; where identifica o item nas mensagens.
// truncate: corta a descrição no limite (tarefas já renderizadas da prévia) em vez de recusar.
export function validateTask(t, catalog, where, { truncate = false } = {}) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new RangeError(`${where}: tarefa inválida.`);
  if (!catalog.length) throw new RangeError('O catálogo de UST está vazio: o administrador precisa importar a planilha na tela Catálogo.');
  const cat = typeof t.cat === 'string' && CAT_RE.test(t.cat.trim()) ? t.cat.trim().toUpperCase() : null;
  if (!cat) throw new RangeError(`${where}: item do catálogo inválido (use CAT-123).`);
  const size = SIZES.includes(t.size) ? t.size : normSize(t.size);
  if (!size) throw new RangeError(`${where}: tamanho inválido (use P, M, G ou Hora).`);
  const sizes = catalog.filter((i) => i.cat === cat).map((i) => i.size);
  if (!sizes.length) throw new RangeError(`${where}: ${cat} não está no catálogo de UST.`);
  if (!sizes.includes(size)) throw new RangeError(`${where}: ${cat} não tem tamanho ${size} no catálogo de UST (há ${sizes.join(', ')}).`);
  if (typeof t.summary !== 'string' || !t.summary.trim()) throw new RangeError(`${where}: informe o título.`);
  const summary = t.summary.trim();
  if (summary.length > LIMITS.summary) throw new RangeError(`${where}: título com até ${LIMITS.summary} caracteres.`);
  const description = t.description ?? '';
  if (typeof description !== 'string') throw new RangeError(`${where}: descrição inválida.`);
  let desc = description.trim();
  if (desc.length > LIMITS.description) {
    if (!truncate) throw new RangeError(`${where}: descrição com até ${LIMITS.description} caracteres.`);
    desc = `${desc.slice(0, LIMITS.description - 1)}…`;
  }
  return { cat, size, summary, description: desc };
}

// Corpo de criação/edição de um rascunho (antigo modelo):
// { name, public, subtasks: [{ cat?, size?, activities: [{ action, text }] }] }.
// Até 20 subtarefas e 50 atividades no total, ao menos 1 atividade por subtarefa. CAT e tamanho são
// opcionais; quando informados, precisam existir no catálogo de UST (o tamanho, naquele CAT; CAT-87
// não). Tamanho sem CAT é recusado. Sem horas nem datas.
export function validateDraft(body, catalog = []) {
  if (!body || typeof body !== 'object') throw new RangeError('Envie o rascunho.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new RangeError('Informe o nome do rascunho.');
  if (name.length > LIMITS.name) throw new RangeError(`Nome do rascunho com até ${LIMITS.name} caracteres.`);
  if (typeof body.public !== 'boolean') throw new RangeError('Informe se o rascunho é público (true ou false).');
  const list = body.subtasks;
  if (!Array.isArray(list) || !list.length || list.length > DRAFT_LIMITS.subtasks) throw new RangeError(`O rascunho precisa ter de 1 a ${DRAFT_LIMITS.subtasks} subtarefas.`);
  const total = list.reduce((n, s) => n + (Array.isArray(s?.activities) ? s.activities.length : 0), 0);
  if (total > DRAFT_LIMITS.activities) throw new RangeError(`O rascunho pode ter até ${DRAFT_LIMITS.activities} atividades no total.`);
  const subtasks = list.map((s, i) => {
    const where = `Subtarefa ${i + 1}`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new RangeError(`${where}: subtarefa inválida.`);
    const { cat, size } = validateDraftCatSize(s, catalog, where);
    if (!Array.isArray(s.activities) || !s.activities.length) throw new RangeError(`${where}: inclua ao menos uma atividade.`);
    const activities = s.activities.map((a, n) => validateActivity(a, `${where}, atividade ${n + 1}`)).map(({ action, text }) => ({ action, text }));
    return { cat, size, activities };
  });
  return { name, public: body.public, subtasks };
}

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

// CAT e tamanho opcionais de uma subtarefa do rascunho → { cat | null, size | null }.
function validateDraftCatSize(s, catalog, where) {
  if (blank(s.cat)) {
    if (!blank(s.size)) throw new RangeError(`${where}: escolha o CAT antes do tamanho.`);
    return { cat: null, size: null };
  }
  const cat = typeof s.cat === 'string' && CAT_RE.test(s.cat.trim()) ? s.cat.trim().toUpperCase() : null;
  if (!cat) throw new RangeError(`${where}: item do catálogo inválido (use CAT-123).`);
  if (cat === GROUP_CAT) throw new RangeError(`${where}: ${GROUP_CAT} é o item da tarefa agrupadora; escolha outro CAT.`);
  if (!catalog.length) throw new RangeError('O catálogo de UST está vazio: o administrador precisa importar a planilha na tela Catálogo.');
  const sizes = catalog.filter((i) => i.cat === cat).map((i) => i.size);
  if (!sizes.length) throw new RangeError(`${where}: ${cat} não está no catálogo de UST.`);
  if (blank(s.size)) return { cat, size: null };
  const size = SIZES.includes(s.size) ? s.size : normSize(s.size);
  if (!size) throw new RangeError(`${where}: tamanho inválido (use P, M, G ou Hora).`);
  if (!sizes.includes(size)) throw new RangeError(`${where}: ${cat} não tem tamanho ${size} no catálogo de UST (há ${sizes.join(', ')}).`);
  return { cat, size };
}

// Uma linha { action, text } do passo Atividades (rascunho ou wizard): ação da lista fixa
// (src/support/actions.js) e atividade de 10 a 300 caracteres. Devolve também a fase da ação.
export function validateActivity(a, where) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new RangeError(`${where}: atividade inválida.`);
  const phase = typeof a.action === 'string' ? phaseOfAction(a.action) : null;
  if (!phase) throw new RangeError(`${where}: escolha a ação na lista.`);
  const text = typeof a.text === 'string' ? a.text.trim().replace(/\s+/g, ' ') : '';
  if (text.length < GROUP_LIMITS.activityMin || text.length > GROUP_LIMITS.activityMax) {
    throw new RangeError(`${where}: descreva a atividade executada com ${GROUP_LIMITS.activityMin} a ${GROUP_LIMITS.activityMax} caracteres.`);
  }
  return { action: a.action, text, phase };
}
