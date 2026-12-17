// Tela "Tarefas de apoio": lista itens atribuídos (com a agrupadora e as subtarefas de cada épico),
// mantém os rascunhos (subtarefas com CAT, tamanho e atividades) e cria, pelo assistente, a agrupadora do épico, as subtarefas e
// os apontamentos. Texto vindo do Jira ou dos rascunhos entra sempre por textContent/value.
import { parseDuration, formatDuration } from '/lib/time.js';
import { filterSupportItems, itemStatuses } from '/lib/taskFilter.js';
import {
  PHASES, DEFAULT_PERCENT, GROUP_LIMITS, GROUP_TITLE, GROUP_CAT, DRAFT_LIMITS, DRAFT_CAT_GONE, DRAFT_SIZE_GONE,
  subtaskCount, maxSubtasks, countProblem, shortageMessage, proposeSubtasks, proposeFromDraft, flattenDraft, describeBlock, keepEditedPicks,
  moveActivity, isValidPartition, splitByPercent, hoursProblems, fmtHours, activityLine,
} from '/lib/groupPlan.js';

const $ = (id) => document.getElementById(id);
const MODEL_LABEL = { analise: 'Análise', implementacao: 'Implementação' };
const SIZE_ORDER = ['P', 'M', 'G', 'Hora'];
const LIMITS = { name: 80 };
const PHASE_LABEL = Object.fromEntries(PHASES.map((p) => [p.id, p.label]));
const STORE_KEY = 'apontar.schedule'; // expediente salvo em "Apontar horas" (limite diário)
const STEPS = ['Agrupadora', 'Atividades', 'Horas', 'Subtarefas', 'Apontamento', 'Prévia'];
const state = {
  items: [], selected: null, results: new Map(), busy: false, collapsed: new Set(),
  cats: new Map(), // catálogo de UST: CAT → { task, sizes }
  catalogItems: [], // itens do catálogo [{ cat, size }] (herança de CAT/tamanho do rascunho)
  actions: [], // [{ action, phase }]
  templates: [], canEdit: false, lastUsedId: null,
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c instanceof Node ? c : String(c));
  return node;
}
const link = (key, url) => el('a', { href: url, target: '_blank', rel: 'noopener' }, key);

async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(path, method === 'GET' ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({ error: `Resposta inválida do app (HTTP ${res.status})` }));
  if (!res.ok) { const e = new Error(json.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return json;
}

function showError(msg, id = 'errorBox') {
  $(id).textContent = msg ?? '';
  $(id).hidden = !msg;
}

const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtDate = (d) => d.split('-').reverse().join('/');
function dailyLimit() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') ?? {};
    return Number.isInteger(saved.dailyLimit) && saved.dailyLimit >= 15 && saved.dailyLimit <= 1440 ? saved.dailyLimit : 480;
  } catch { return 480; }
}

// ---------- catálogo de UST ----------
const catNum = (cat) => Number(String(cat).slice(4));
function setCatalog(items) {
  state.catalogItems = items.map((i) => ({ cat: i.cat, size: i.size }));
  state.cats = new Map();
  for (const i of items) {
    const c = state.cats.get(i.cat) ?? { task: i.task ?? '', sizes: [] };
    if (!c.sizes.includes(i.size)) c.sizes.push(i.size);
    state.cats.set(i.cat, c);
  }
  for (const c of state.cats.values()) c.sizes.sort((a, b) => SIZE_ORDER.indexOf(a) - SIZE_ORDER.indexOf(b));
}
const catTask = (cat) => state.cats.get(cat)?.task ?? '';
const draftActivityCount = (t) => t.subtasks.reduce((n, s) => n + s.activities.length, 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Selects de CAT e tamanho de uma subtarefa s ({ cat, size, warning }); trocar limpa o aviso e marca
// o campo como escolhido à mão (catEdited/sizeEdited: o passo 4 refeito não sobrescreve).
// noGroup: tira o CAT-87 (item da agrupadora) da lista.
function catSizeSelects(s, { noGroup = false, onChange } = {}) {
  const cats = [...state.cats.keys()].filter((c) => !noGroup || c !== GROUP_CAT).sort((a, b) => catNum(a) - catNum(b));
  const catSel = el('select', { class: 'tk-cat', 'aria-label': 'CAT' }, el('option', { value: '' }, 'escolha o CAT'),
    ...cats.map((c) => el('option', { value: c }, catTask(c) ? `${c} · ${catTask(c)}` : c)));
  catSel.value = s.cat;
  const sizeSel = el('select', { class: 'tk-size', 'aria-label': 'Tamanho' });
  const fillSizes = () => {
    const sizes = state.cats.get(s.cat)?.sizes ?? [];
    if (!sizes.includes(s.size)) s.size = '';
    sizeSel.replaceChildren(el('option', { value: '' }, 'tamanho'), ...sizes.map((z) => el('option', { value: z }, z)));
    sizeSel.value = s.size;
  };
  fillSizes();
  const warn = el('span', { class: 'tk-note' }, s.warning ?? '');
  const changed = () => { s.warning = ''; warn.textContent = ''; onChange?.(); };
  catSel.addEventListener('change', () => { s.cat = catSel.value; s.catEdited = true; fillSizes(); changed(); });
  sizeSel.addEventListener('change', () => { s.size = sizeSel.value; s.sizeEdited = true; changed(); });
  return [catSel, sizeSel, warn];
}
// Rótulo de uma tarefa de apoio: "CAT-105 · Realizar diagnóstico" (catálogo do app, senão o texto do Jira).
function taskLabel(t) {
  if (!t.cat) return MODEL_LABEL[t.model] ?? 'Apoio';
  const fromJira = String(t.catLabel ?? '').replace(/^\s*CAT-\d+\s*[-–]\s*/i, '');
  const name = catTask(t.cat) || fromJira || MODEL_LABEL[t.model] || '';
  return name ? `${t.cat} · ${name}` : t.cat;
}

// ---------- itens atribuídos ----------
const selectable = (i) => i.isEpic;

// Árvore: o épico na linha de cima e, abaixo, as tarefas de apoio antigas, a agrupadora e as subtarefas dela.
// "Só sem tarefas de apoio" e status: filtram na tela o que já veio do servidor (sem nova busca no Jira).
// statusFilter: status escolhidos (vazio = todos); o navegador lembra a escolha.
const statusFilter = new Set();
const shownItems = () => filterSupportItems(state.items, { onlyWithout: $('onlyWithout').checked, statuses: statusFilter });
const saveFilters = () => {
  try {
    localStorage.setItem('apoio.onlyWithout', $('onlyWithout').checked ? '1' : '0');
    localStorage.setItem('apoio.statuses', JSON.stringify([...statusFilter]));
  } catch { /* sem armazenamento */ }
};

// Menu de status: as opções são os status presentes na lista carregada, com a quantidade de cada.
// Um status escolhido que sumiu da lista continua aparecendo (para dar para desmarcar).
function renderStatusFilter() {
  const present = itemStatuses(state.items);
  const all = [...present, ...[...statusFilter].filter((x) => !present.includes(x))];
  const count = (st) => state.items.filter((i) => String(i.status ?? '').trim() === st).length;
  const boxes = all.map((st) => {
    const c = el('input', { type: 'checkbox', checked: statusFilter.has(st) });
    c.addEventListener('change', () => { c.checked ? statusFilter.add(st) : statusFilter.delete(st); saveFilters(); renderItems(); });
    return el('label', {}, c, st, el('span', { class: 'status-count' }, String(count(st))));
  });
  const clear = el('button', { type: 'button', class: 'link status-clear', disabled: !statusFilter.size }, 'Mostrar todos os status');
  clear.addEventListener('click', () => { statusFilter.clear(); saveFilters(); renderItems(); });
  $('statusOptions').replaceChildren(...(boxes.length ? boxes : [el('span', { class: 'muted' }, 'Nenhum status na lista.')]), clear);
  const picked = [...statusFilter];
  $('statusSummary').textContent = !picked.length ? 'Status: todos' : picked.length === 1 ? `Status: ${picked[0]}` : `Status: ${picked.length} escolhidos`;
}

function renderItems() {
  const tbody = $('items');
  renderStatusFilter();
  const shown = shownItems();
  const plural = (n) => `${n} ${n === 1 ? 'item' : 'itens'}`;
  $('count').textContent = shown.length === state.items.length ? plural(state.items.length) : `${shown.length} de ${plural(state.items.length)}`;
  if (!shown.length) {
    const why = !state.items.length ? 'Nenhum item atribuído a você.'
      : statusFilter.size ? 'Nenhum item com os filtros escolhidos.' : 'Todos os épicos já têm tarefa de apoio vinculada.';
    tbody.replaceChildren(el('tr', {}, el('td', { colSpan: 6, class: 'muted' }, why)));
    updateButtons();
    return;
  }
  const rows = [];
  for (const i of shown) {
    const box = el('input', { type: 'radio', name: 'epicPick', checked: state.selected === i.key, disabled: !selectable(i) || state.busy, 'aria-label': `Escolher ${i.key}` });
    box.title = i.isEpic ? '' : 'Só épicos recebem tarefas de apoio';
    box.addEventListener('change', () => { state.selected = box.checked ? i.key : null; updateButtons(); });
    const open = !state.collapsed.has(i.key);
    const toggle = i.isEpic
      ? el('button', { class: 'tree-toggle', title: open ? 'Recolher' : 'Expandir', 'aria-expanded': String(open) }, el('span', { class: 'i i-chevron', 'aria-hidden': 'true' }))
      : el('span', { class: 'tree-toggle' });
    if (i.isEpic) toggle.addEventListener('click', () => { open ? state.collapsed.add(i.key) : state.collapsed.delete(i.key); renderItems(); });
    rows.push(el('tr', { class: i.isEpic ? 'tree-root' : 'tree-root dim' },
      el('td', {}, box),
      el('td', { class: 'nowrap' }, toggle, link(i.key, i.url)),
      el('td', {}, i.type),
      el('td', {}, i.status),
      el('td', { class: 'wrap', title: i.summary }, i.summary),
      el('td', { class: 'wrap' }, ...renderResult(i.key))));
    if (!i.isEpic || !open) continue;
    const slot = (t, extra = '') => el('div', { class: `slot${/conclu/i.test(t.status ?? '') ? ' done' : ''}${extra}`, title: t.summary ?? '' },
      el('span', { class: 'slot-label' }, t.group ? 'Agrupadora (CAT-87)' : taskLabel(t), t.size ? ` (${t.size})` : '', t.subtaskOf ? ` · subtarefa de ${t.subtaskOf}` : ''),
      link(t.key, t.url), el('span', { class: 'slot-status' }, t.status ?? ''));
    const groups = i.existing.filter((t) => t.group);
    const slots = [
      ...i.existing.filter((t) => !t.group).map((t) => slot(t)),
      ...groups.flatMap((g) => [slot(g, ' group'), ...(g.subtasks ?? []).map((s) => slot({ ...s, subtaskOf: g.key }, ' sub'))]),
    ];
    if (!groups.length) {
      slots.push(el('div', { class: 'slot todo' }, el('span', { class: 'slot-label' }, 'Agrupadora (CAT-87)'),
        el('span', { class: 'slot-missing' }, 'ainda não existe'), el('span', { class: 'slot-will' }, 'será criada')));
    }
    rows.push(el('tr', { class: 'tree-child slots-row' }, el('td'), el('td', { colSpan: 5 }, el('div', { class: 'slots' }, ...slots))));
  }
  tbody.replaceChildren(...rows);
  updateButtons();
}

function renderResult(key) {
  const r = state.results.get(key);
  if (!r) return [];
  const out = [];
  const line = (label, step) => {
    if (out.length) out.push(el('br'));
    if (step.status === 'created' || step.status === 'existing') out.push(el('span', { class: 'ok' }, `${label}: ${step.status === 'created' ? 'criada' : 'usada'} `), link(step.key, step.url), step.warning ? el('span', { class: 'bad' }, ` — ${step.warning}`) : null);
    else if (step.status === 'skipped') out.push(el('span', { class: 'muted' }, `${label}: não feita`));
    else out.push(el('span', { class: 'bad' }, `${label}: erro — ${step.error}`));
  };
  line('Agrupadora', r.group);
  r.subtasks.forEach((s, n) => line(`Subtarefa ${n + 1}`, s));
  const ok = r.worklogs.filter((w) => w.status === 'created').length;
  out.push(el('br'), el('span', { class: ok === r.worklogs.length ? 'ok' : 'bad' }, `Apontamentos: ${ok} de ${r.worklogs.length} gravados`));
  return out;
}

function updateButtons() {
  if (state.selected && !shownItems().some((i) => i.key === state.selected && selectable(i))) state.selected = null;
  $('btnCreate').disabled = !state.selected || state.busy;
  $('btnCreate').textContent = state.selected ? `Criar tarefa de apoio em ${state.selected}` : 'Criar tarefa de apoio';
  $('btnRefresh').disabled = state.busy;
  const picked = state.items.find((i) => i.key === state.selected);
  $('btnComplete').disabled = !picked?.existing?.length || state.busy;
  $('btnComplete').textContent = picked ? `Concluir tarefas de apoio de ${picked.key}` : 'Concluir tarefas de apoio';
  const epics = shownItems().filter((i) => i.isEpic);
  $('btnToggleAll').textContent = epics.length && epics.every((i) => state.collapsed.has(i.key)) ? 'Expandir tudo' : 'Recolher tudo';
}

async function load() {
  showError('');
  try {
    const r = await api(`/api/support/items?includeDone=1&onlyEpics=${$('onlyEpics').checked ? 1 : 0}`);
    state.items = r.items;
    $('truncatedNote').hidden = !r.truncated;
  } catch (e) {
    state.items = [];
    showError(`Não foi possível carregar os itens: ${e.message}`);
  }
  renderItems();
}

// ---------- concluir tarefas de apoio ----------
// cp: { epicKey, tree (prévia lida na hora), picked: Set de chaves, busy, result }.
let cp = null;

async function openComplete() {
  cp = { epicKey: state.selected, tree: null, picked: new Set(), busy: true, result: null };
  showError('', 'cpError');
  $('cpTitle').textContent = `Concluir tarefas de apoio de ${cp.epicKey}`;
  $('completeDialog').showModal();
  renderComplete();
  try {
    cp.tree = await api(`/api/support/complete?epic=${encodeURIComponent(cp.epicKey)}`);
    for (const t of cp.tree.tasks) if (!t.done) cp.picked.add(t.key);
  } catch (e) {
    showError(`Não foi possível ler as tarefas: ${e.message}`, 'cpError');
  } finally {
    cp.busy = false;
    renderComplete();
  }
}

// Agrupadoras que vão para Concluído com a escolha atual: nenhuma subtarefa fica aberta.
function groupsClosing() {
  const done = new Map(cp.tree.tasks.map((t) => [t.key, t.done]));
  return cp.tree.groups.filter((g) => !g.done && g.subtasks.every((k) => done.get(k) || cp.picked.has(k)));
}

function renderComplete() {
  const body = $('cpBody');
  const go = $('cpGo');
  if (cp.result) {
    go.hidden = true;
    $('cpCancel').textContent = 'Fechar';
    const urlOf = new Map([...cp.tree.tasks, ...cp.tree.groups].map((x) => [x.key, x.url]));
    const rows = cp.result.transitions.map((t) => el('li', {},
      urlOf.get(t.key) ? link(t.key, urlOf.get(t.key)) : t.key, ' ',
      t.status === 'moved' ? el('span', { class: 'ok' }, `${t.group ? 'agrupadora ' : ''}concluída (${[t.from, ...(t.path ?? [])].join(' → ')})`)
        : t.status === 'unchanged' ? el('span', { class: 'muted' }, `sem mudança (${t.from})`)
          : el('span', { class: 'bad' }, `erro — ${t.error}`)));
    const fails = cp.result.transitions.filter((t) => t.status === 'error').length;
    body.replaceChildren(
      el('p', { class: fails ? 'bad' : 'ok' }, fails ? `${fails} ${fails === 1 ? 'tarefa não foi concluída' : 'tarefas não foram concluídas'}. Confira no Jira.` : 'Pronto.'),
      el('ul', {}, ...rows),
      el('p', { class: 'muted' }, `O épico ${cp.epicKey} não muda.`));
    return;
  }
  go.hidden = false;
  $('cpCancel').textContent = 'Cancelar';
  if (!cp.tree) {
    body.replaceChildren(el('p', { class: 'muted' }, cp.busy ? 'Lendo as tarefas no Jira…' : ''));
    go.disabled = true;
    return;
  }
  const open = cp.tree.tasks.filter((t) => !t.done);
  const closing = groupsClosing();
  const line = (t) => {
    const c = el('input', { type: 'checkbox', checked: cp.picked.has(t.key), disabled: cp.busy });
    c.addEventListener('change', () => { c.checked ? cp.picked.add(t.key) : cp.picked.delete(t.key); renderComplete(); });
    const where = t.kind === 'sub' ? `subtarefa de ${t.groupKey}` : 'tarefa de apoio';
    return el('label', { class: 'cp-line' }, c, el('span', {}, el('strong', {}, t.key), ` — ${t.summary} `,
      el('span', { class: 'muted' }, `(${t.status}; ${where})`), t.mine ? null : el('span', { class: 'bad' }, ' de outra pessoa')));
  };
  const parts = [];
  if (!open.length) parts.push(el('p', { class: 'muted' }, closing.length ? 'As subtarefas já estão concluídas; falta só a agrupadora.' : 'Todas as tarefas de apoio deste épico já estão concluídas.'));
  else {
    const all = el('button', { type: 'button', class: 'link', disabled: cp.busy }, cp.picked.size === open.length ? 'Desmarcar todas' : 'Marcar todas');
    all.addEventListener('click', () => { if (cp.picked.size === open.length) cp.picked.clear(); else open.forEach((t) => cp.picked.add(t.key)); renderComplete(); });
    parts.push(el('p', {}, 'Marque as tarefas que vão para Concluído. O app segue o caminho Aberto → Aguardando Execução → Em Execução → Concluído (ou direto, quando o Jira permite). ', all),
      ...open.map(line));
  }
  const doneList = cp.tree.tasks.filter((t) => t.done);
  if (doneList.length) parts.push(el('p', { class: 'muted' }, `Já concluídas: ${doneList.map((t) => t.key).join(', ')}.`));
  for (const g of cp.tree.groups) {
    if (g.done) parts.push(el('p', { class: 'muted' }, `Agrupadora ${g.key}: já concluída.`));
    else if (closing.includes(g)) parts.push(el('p', { class: 'ok' }, `Agrupadora ${g.key}: vai para Concluído${cp.picked.size ? ' junto' : ''} (nenhuma subtarefa fica aberta).`));
    else parts.push(el('p', { class: 'muted' }, `Agrupadora ${g.key}: continua aberta (sobram subtarefas abertas).`));
  }
  parts.push(el('p', { class: 'muted' }, `O épico ${cp.epicKey} não muda.`));
  body.replaceChildren(...parts);
  const total = cp.picked.size + closing.length;
  go.disabled = cp.busy || !total;
  go.textContent = cp.busy ? 'Concluindo…' : total ? `Concluir ${total} ${total === 1 ? 'tarefa' : 'tarefas'}` : 'Concluir';
}

async function runCompleteNow() {
  cp.busy = true;
  showError('', 'cpError');
  renderComplete();
  try {
    cp.result = await api('/api/support/complete', { epicKey: cp.epicKey, keys: [...cp.picked] });
  } catch (e) {
    showError(e.message, 'cpError');
  } finally {
    cp.busy = false;
    renderComplete();
  }
}

// ---------- assistente ----------
// wz: estado do assistente; step 0–5 (Agrupadora … Prévia).
let wz = null;
const phaseOf = (action) => state.actions.find((a) => a.action === action)?.phase ?? null;
const withPhase = (list) => list.map((a) => ({ ...a, phase: phaseOf(a.action) }));
const totalMin = () => parseDuration(wz.totalText);
// Quantidade de subtarefas: a escolhida no passo Horas ou, sem escolha, uma por atividade (nunca
// abaixo do mínimo das horas, uma a cada 7h30).
const chosenCount = () => wz.count ?? Math.max(subtaskCount(totalMin() || 15), maxSubtasks(totalMin() || 0, wz.activities.length));

function newWizard(epicKey) {
  return {
    // notes: descrição livre do passo 2 (gera as atividades e abre a descrição da agrupadora nova).
    // count: quantidade de subtarefas escolhida no passo Horas (null = uma por atividade).
    epicKey, step: 0, status: null, epic: null, count: null, groupSummary: GROUP_TITLE, notes: '', notesInfo: null,
    // genAsk: pergunta "Como gerar as atividades?" aberta; genFrom: 'text' ou 'draft'; genDraft: id do rascunho.
    genAsk: false, genFrom: 'text', genDraft: null,
    // activities[k].origin: subtarefa do rascunho carregado de onde veio a linha (null = linha nova).
    // draft: subtarefas do rascunho carregado ([{ cat, size }]) ou null.
    activities: [{ action: '', text: '', origin: null }], draft: null, totalText: '', blocks: null, subs: [], picks: [],
    mode: 'percent', percents: { ...DEFAULT_PERCENT }, manual: [], startDate: isoLocal(new Date()), startTime: '08:00', limit: dailyLimit(),
    // logHours: apontar as horas ao criar (false = só agrupadora e subtarefas). stale: a grade mudou
    // depois da prévia (Confirmar espera Atualizar prévia).
    // complete[i]: concluir a subtarefa i depois de gravar as horas dela.
    logHours: true, complete: [], worklogs: null, preview: null, stale: false, templateId: null, busy: false, draftName: '', draftPublic: false,
  };
}

async function openWizard() {
  wz = newWizard(state.selected);
  showError('', 'wzError');
  $('wizardDialog').showModal();
  renderWizard();
  await loadGroup();
}

async function loadGroup() {
  wz.busy = true;
  renderWizard();
  try {
    const r = await api(`/api/support/group?epic=${encodeURIComponent(wz.epicKey)}`);
    wz.status = r.group;
    wz.epic = r.epic;
  } catch (e) {
    wz.status = { status: 'error', error: e.message };
  } finally {
    wz.busy = false;
    renderWizard();
  }
}

// Problema que impede avançar do passo atual ('' = pode).
function stepProblem() {
  if (wz.busy) return 'Aguarde…';
  switch (wz.step) {
    case 0:
      if (!wz.status) return 'Carregando a agrupadora…';
      if (wz.status.status === 'error') return wz.status.error;
      if (wz.status.status === 'conflict') return 'Corrija no Jira: o épico tem mais de uma agrupadora.';
      if (wz.status.status === 'new' && !wz.groupSummary.trim()) return 'Informe o título da agrupadora.';
      if (wz.groupSummary.trim().length > GROUP_LIMITS.title) return `Título com até ${GROUP_LIMITS.title} caracteres.`;
      return '';
    case 1: {
      if (!wz.activities.length) return 'Descreva ao menos uma atividade.';
      if (wz.activities.length > GROUP_LIMITS.activities) return `No máximo ${GROUP_LIMITS.activities} atividades.`;
      const k = wz.activities.findIndex((a) => !phaseOf(a.action));
      if (k >= 0) return `Atividade ${k + 1}: escolha a ação.`;
      const t = wz.activities.findIndex((a) => a.text.trim().length < GROUP_LIMITS.activityMin || a.text.trim().length > GROUP_LIMITS.activityMax);
      if (t >= 0) return `Atividade ${t + 1}: de ${GROUP_LIMITS.activityMin} a ${GROUP_LIMITS.activityMax} caracteres.`;
      return '';
    }
    case 2: {
      const m = totalMin();
      if (!m || m < GROUP_LIMITS.totalMin) return 'Informe o total de horas (0h15 a 200h, em blocos de 15 min).';
      return shortageMessage(m, wz.activities.length) || countProblem(m, wz.activities.length, chosenCount());
    }
    case 3: {
      const k = wz.subs.findIndex((s) => !s.cat || !s.size);
      if (k >= 0) return `Subtarefa ${k + 1}: escolha CAT e tamanho.`;
      const t = wz.subs.findIndex((s) => !s.summary.trim() || s.summary.trim().length > GROUP_LIMITS.title);
      if (t >= 0) return `Subtarefa ${t + 1}: título de 1 a ${GROUP_LIMITS.title} caracteres.`;
      const d = wz.subs.findIndex((s) => s.description.length > GROUP_LIMITS.description);
      if (d >= 0) return `Subtarefa ${d + 1}: descrição com até ${GROUP_LIMITS.description} caracteres.`;
      return '';
    }
    case 4: {
      if (!wz.logHours) return '';
      const hp = hoursProblems(subMinutes(), totalMin());
      if (hp.length) return hp[0];
      if (wz.mode === 'percent' && PHASES.reduce((s, p) => s + (Number(wz.percents[p.id]) || 0), 0) !== 100) return 'Os percentuais precisam somar 100%.';
      if (!wz.worklogs) return 'Clique em Montar datas.';
      return gridProblem();
    }
    default: {
      const p = wz.preview;
      if (!p) return 'Montando a prévia…';
      if (!p.logHours) return '';
      if (wz.stale) return 'A grade mudou: clique em Atualizar prévia.';
      const g = gridProblem();
      if (g) return g;
      if (p.clashes.length) return 'Há apontamento no horário de outro; ajuste a grade e atualize a prévia.';
      const over = p.days.find((d) => d.overBy > 0);
      if (over) return `${fmtDate(over.date)} passa ${fmtHours(over.overBy)} do limite de ${fmtHours(wz.limit)}; ajuste a grade e atualize a prévia.`;
      return '';
    }
  }
}

// Horas por subtarefa no modo escolhido.
function percentSplit() {
  return splitByPercent(totalMin(), wz.subs.map((s) => s.phase), wz.percents);
}
function subMinutes() {
  if (wz.mode === 'percent') return percentSplit().minutes;
  return wz.subs.map((_, i) => parseDuration(wz.manual[i] ?? '') ?? 0);
}

function gridProblem() {
  const sums = wz.subs.map(() => 0);
  for (const [k, w] of wz.worklogs.entries()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.date)) return `Apontamento ${k + 1}: data inválida.`;
    if (!/^\d{2}:\d{2}$/.test(w.start) || (Number(w.start.slice(0, 2)) * 60 + Number(w.start.slice(3))) % 15) return `Apontamento ${k + 1}: início múltiplo de 15 min.`;
    const m = parseDuration(w.dur);
    if (!m || m > GROUP_LIMITS.entryMax) return `Apontamento ${k + 1}: duração de 15 min a 8h.`;
    if (Number(w.start.slice(0, 2)) * 60 + Number(w.start.slice(3)) + m > 1440) return `Apontamento ${k + 1}: passa da meia-noite.`;
    if (w.comment.length > GROUP_LIMITS.comment) return `Apontamento ${k + 1}: comentário com até ${GROUP_LIMITS.comment} caracteres.`;
    sums[w.sub] += m;
  }
  const mins = subMinutes();
  const bad = sums.findIndex((s, i) => s !== mins[i]);
  if (bad >= 0) return `Subtarefa ${bad + 1}: os apontamentos somam ${fmtHours(sums[bad])}, mas ela tem ${fmtHours(mins[bad])}.`;
  return '';
}

// Proposta das subtarefas a partir das atividades (refeita quando a contagem, as atividades ou o
// rascunho carregado mudam). Com rascunho: agrupamento e CAT/tamanho vêm dele (proposeFromDraft);
// sem rascunho: distribuição de hoje. Em ambos, o CAT/tamanho escolhido à mão fica, por posição
// (keepEditedPicks).
function ensureSubtasks() {
  const acts = withPhase(wz.activities);
  const n = chosenCount();
  const key = JSON.stringify([acts.map((a) => [a.action, a.text, a.origin ?? null]), n, wz.draft]);
  if (wz.subsKey === key && wz.blocks && isValidPartition(wz.blocks, acts.length)) return;
  const old = wz.subs;
  const prop = wz.draft ? proposeFromDraft(acts, totalMin(), wz.draft, state.catalogItems, n) : proposeSubtasks(acts, totalMin(), n);
  if (prop.error) return;
  wz.blocks = prop.subtasks.map((s) => s.activities);
  wz.exact = Boolean(prop.exact);
  // Escolhas à mão por posição, guardadas mesmo quando a quantidade diminui (7h30 → 15h não perde a 2ª).
  old.forEach((x, i) => { wz.picks[i] = { cat: x.cat, size: x.size, catEdited: Boolean(x.catEdited), sizeEdited: Boolean(x.sizeEdited) }; });
  const proposed = prop.subtasks.map((s) => ({ ...s, cat: s.cat ?? '', size: s.size ?? '', warning: s.warning ?? '' }));
  wz.subs = keepEditedPicks(proposed, wz.picks).map((s) => ({ ...s, summaryEdited: false, descEdited: false }));
  wz.subsKey = key;
  wz.worklogs = null;
}

// Fase, título e descrição de uma subtarefa depois de mover atividades (textos editados ficam).
function refreshBlock(i) {
  const d = describeBlock(withPhase(wz.activities), wz.blocks[i]);
  const s = wz.subs[i];
  s.activities = wz.blocks[i];
  s.phase = d.phase;
  if (!s.summaryEdited) s.summary = d.summary;
  if (!s.descEdited) s.description = d.description;
}

function renderWizard() {
  if (!wz) return;
  $('wzTitle').textContent = `Criar tarefa de apoio${wz.epic ? ` — ${wz.epic.label}` : ` — ${wz.epicKey}`}`;
  $('wzSteps').replaceChildren(...STEPS.map((s, i) => el('li', { class: i === wz.step ? 'on' : i < wz.step ? 'done' : '' }, `${i + 1}. ${s}`)));
  const view = [stepGroup, stepActivities, stepHours, stepSubtasks, stepWorklogs, stepPreview][wz.step]();
  if (wz.result) $('wzBody').replaceChildren(...resultView());
  else $('wzBody').replaceChildren(...view.filter((x) => x != null)); // replaceChildren(null) escreveria "null"
  refreshNav();
}

function refreshNav() {
  if (!wz) return; // linhas de atividade também são usadas no editor de rascunhos, sem assistente aberto
  const p = wz.result ? '' : stepProblem();
  $('wzHint').textContent = wz.result ? '' : p;
  $('wzBack').hidden = wz.step === 0 || Boolean(wz.result);
  $('wzBack').disabled = wz.busy;
  $('wzCancel').textContent = wz.result ? 'Fechar' : 'Cancelar';
  $('wzCancel').disabled = wz.busy;
  $('wzNext').hidden = Boolean(wz.result);
  $('wzNext').textContent = wz.step === 5 ? (wz.busy ? 'Gravando…' : 'Confirmar') : 'Continuar';
  $('wzNext').disabled = Boolean(p);
}

const field = (label, control, cls = '') => el('label', { class: cls }, label, control);
function textInput(value, props, onInput) {
  const x = el(props.tag ?? 'input', { ...props, value });
  x.addEventListener('input', () => { onInput(x.value); refreshNav(); });
  return x;
}

// Passo 1: agrupadora (criar ou usar).
function stepGroup() {
  const st = wz.status;
  if (!st) return [el('p', { class: 'muted' }, 'Verificando a agrupadora do épico…')];
  if (st.status === 'error') return [el('p', { class: 'bad' }, `Não foi possível verificar a agrupadora: ${st.error}`)];
  if (st.status === 'conflict') {
    return [el('p', { class: 'bad' }, `O épico ${wz.epicKey} tem mais de uma tarefa agrupadora: ${st.keys.join(', ')}. É um erro de cadastro: deixe só uma no Jira e abra o assistente de novo.`)];
  }
  if (st.status === 'existing') {
    return [el('p', {}, 'Usará ', link(st.key, st.url), ` — ${st.summary}. As novas subtarefas entram nela.`),
      st.subtasks.length ? el('p', { class: 'muted' }, `Já tem ${st.subtasks.length} ${st.subtasks.length === 1 ? 'subtarefa' : 'subtarefas'}: ${st.subtasks.map((s) => s.key).join(', ')}.`) : null];
  }
  return [el('p', {}, 'Será criada a tarefa agrupadora (Apoio › CAT-87, não contabilizada), com você como responsável e o épico como pai:'),
    field('Título', textInput(wz.groupSummary, { maxLength: GROUP_LIMITS.title, class: 'wide-input' }, (v) => { wz.groupSummary = v; }), 'wide'),
    el('p', { class: 'help' }, `{EPICO} vira “${wz.epic?.label ?? wz.epicKey}”.`)];
}

function actionSelect(a, onChange) {
  const sel = el('select', { 'aria-label': 'Ação' }, el('option', { value: '' }, 'ação'),
    ...PHASES.map((p) => el('optgroup', { label: p.label }, ...state.actions.filter((x) => x.phase === p.id).map((x) => el('option', { value: x.action }, x.action)))));
  sel.value = a.action;
  sel.addEventListener('change', () => { a.action = sel.value; onChange?.(); refreshNav(); });
  return sel;
}

// Linhas Ação + Atividade (usadas no assistente e no editor de rascunhos).
function activityRows(list, redraw) {
  return list.map((a, n) => {
    const text = textInput(a.text, { maxLength: GROUP_LIMITS.activityMax, class: 'tk-title', placeholder: 'atividade executada (10 a 300 caracteres)', 'aria-label': 'Atividade executada' }, (v) => { a.text = v; preview.textContent = activityLine(a); });
    const preview = el('div', { class: 'tk-note muted' }, a.action && a.text ? activityLine(a) : '');
    const move = (d) => { const [x] = list.splice(n, 1); list.splice(n + d, 0, x); redraw(); };
    const up = el('button', { type: 'button', class: 'link', disabled: n === 0 }, 'subir');
    up.addEventListener('click', () => move(-1));
    const down = el('button', { type: 'button', class: 'link', disabled: n === list.length - 1 }, 'descer');
    down.addEventListener('click', () => move(1));
    const remove = el('button', { type: 'button', class: 'link', disabled: list.length === 1 }, 'remover');
    remove.addEventListener('click', () => { list.splice(n, 1); redraw(); });
    return el('div', { class: 'tk-row' },
      el('div', { class: 'tk-head' }, el('strong', {}, `${n + 1}.`), actionSelect(a, () => { preview.textContent = activityLine(a); }), text),
      preview, el('div', { class: 'tk-tools' }, up, down, remove,
        Number.isInteger(a.origin) ? el('span', { class: 'muted' }, `do rascunho: subtarefa ${a.origin + 1}`) : null));
  });
}

// Passo 2: atividades, rascunhos.
function stepActivities() {
  const redraw = () => renderWizard();
  const add = el('button', { type: 'button', disabled: wz.activities.length >= GROUP_LIMITS.activities }, 'Adicionar atividade');
  add.addEventListener('click', () => { wz.activities.push({ action: '', text: '', origin: null }); redraw(); });
  const usable = state.templates.filter((t) => t.usable);
  const pick = el('select', { 'aria-label': 'Rascunho' }, el('option', { value: '' }, usable.length ? 'escolha um rascunho' : 'nenhum rascunho'),
    ...usable.map((t) => el('option', { value: t.id }, `${t.name}${t.public ? '' : ' (privado)'} · ${plural(t.subtasks.length, 'subtarefa', 'subtarefas')}, ${plural(draftActivityCount(t), 'atividade', 'atividades')}`)));
  pick.value = wz.templateId ?? state.lastUsedId ?? '';
  const loadBtn = el('button', { type: 'button', disabled: !usable.length }, 'Carregar rascunho');
  loadBtn.addEventListener('click', () => {
    const t = usable.find((x) => x.id === pick.value);
    if (!t) return;
    const hasText = wz.activities.some((a) => a.text.trim());
    if (hasText && !confirm('Carregar o rascunho substitui as atividades atuais. Continuar?')) return;
    applyDraft(t);
    redraw();
  });
  const loaded = wz.draft ? [el('p', { class: 'help' }, `Rascunho com ${plural(wz.draft.length, 'subtarefa', 'subtarefas')}: se a quantidade de subtarefas (passo Horas) for a mesma, o agrupamento do rascunho é mantido; senão cada subtarefa herda o CAT e o tamanho da subtarefa do rascunho de onde vem a sua 1ª atividade.`)] : [];
  return [...notesBox(redraw), el('p', { class: 'help' }, 'Cada linha vira uma linha da descrição: a ação com a atividade, por exemplo “Analisar o script SQL e o documento de negócio”. A ação define a fase (Análise, Execução, Testes ou Produção).'),
    ...loaded, ...activityRows(wz.activities, redraw), el('div', { class: 'tk-tools' }, add, el('span', { class: 'spacer' }), pick, loadBtn), ...draftSaveTools()];
}

// Troca as atividades pelas do rascunho t (o passo 4 recomeça dele, sem as escolhas do anterior).
function applyDraft(t) {
  wz.activities = flattenDraft(t.subtasks);
  wz.draft = t.subtasks.map((x) => ({ cat: x.cat ?? null, size: x.size ?? null }));
  wz.templateId = t.id;
  wz.subsKey = null;
  wz.subs = [];
  wz.picks = [];
  wz.notesInfo = null;
}

// Descrição livre: "Gerar atividades" pergunta de onde vêm as atividades (o texto da descrição ou
// um rascunho). Pelo texto, pede ao servidor as linhas (pela IA com a chave de Minha conta,
// ou uma por linha sem ela) e substitui a lista para revisar. Na agrupadora criada agora, o texto
// também abre a descrição no Jira.
function notesBox(redraw) {
  const count = el('span', { class: 'muted' }, `${wz.notes.length}/${GROUP_LIMITS.notes}`);
  const area = textInput(wz.notes, { tag: 'textarea', rows: 4, maxLength: GROUP_LIMITS.notes, 'aria-label': 'Descrição do que será feito',
    placeholder: 'Ex.: Analisar o script de carga atual e o documento de negócio. Ajustar o painel de vendas com os novos filtros. Testar com o gestor e publicar.' },
  (v) => {
    wz.notes = v; count.textContent = `${v.length}/${GROUP_LIMITS.notes}`;
    // Pergunta aberta: liga/desliga "com base no texto" e o Gerar sem redesenhar (o campo perderia o foco).
    if (fromText) fromText.disabled = !v.trim();
    if (go) go.disabled = !ready();
  });
  const usable = state.templates.filter((t) => t.usable);
  const gen = el('button', { type: 'button', disabled: wz.busy || wz.genAsk }, 'Gerar atividades');
  gen.addEventListener('click', () => { wz.genAsk = true; wz.genFrom = wz.notes.trim() || !usable.length ? 'text' : 'draft'; redraw(); });

  // Pergunta: com base no texto ou usando um rascunho.
  let fromText = null;
  let go = null;
  let ready = () => false;
  const ask = [];
  if (wz.genAsk) {
    const radio = (value, label, disabled) => {
      const r = el('input', { type: 'radio', name: 'genFrom', value, checked: wz.genFrom === value, disabled });
      r.addEventListener('change', () => { wz.genFrom = value; redraw(); });
      return [r, el('label', { class: 'inline' }, r, label)];
    };
    const [rt, lt] = radio('text', 'Criar com base no texto da descrição', !wz.notes.trim());
    fromText = rt;
    const [, ld] = radio('draft', 'Usar um rascunho', !usable.length);
    const pick = el('select', { 'aria-label': 'Rascunho para gerar', disabled: wz.genFrom !== 'draft' || !usable.length },
      el('option', { value: '' }, usable.length ? 'escolha um rascunho' : 'nenhum rascunho'),
      ...usable.map((t) => el('option', { value: t.id }, `${t.name}${t.public ? '' : ' (privado)'} · ${plural(t.subtasks.length, 'subtarefa', 'subtarefas')}, ${plural(draftActivityCount(t), 'atividade', 'atividades')}`)));
    pick.value = wz.genDraft ?? state.lastUsedId ?? '';
    pick.addEventListener('change', () => { wz.genDraft = pick.value; go.disabled = !ready(); });
    ready = () => (wz.genFrom === 'text' ? Boolean(wz.notes.trim()) : Boolean(pick.value));
    go = el('button', { type: 'button', class: 'primary', disabled: !ready() }, 'Gerar');
    const cancel = el('button', { type: 'button' }, 'Cancelar');
    cancel.addEventListener('click', () => { wz.genAsk = false; redraw(); });
    go.addEventListener('click', async () => {
      if (wz.genFrom === 'draft') {
        const t = usable.find((x) => x.id === pick.value);
        if (!t) return;
        if (wz.activities.some((a) => a.text.trim()) && !confirm('Usar o rascunho substitui as atividades atuais. Continuar?')) return;
        applyDraft(t);
        wz.genAsk = false;
        redraw();
        return;
      }
      await fromDescription();
    });
    ask.push(el('div', { class: 'gen-ask' },
      el('strong', {}, 'Como gerar as atividades?'),
      lt,
      el('div', { class: 'tk-tools' }, ld, pick),
      el('div', { class: 'tk-tools' }, go, cancel)));
  }

  async function fromDescription() {
    if (wz.activities.some((a) => a.text.trim()) && !confirm('Gerar atividades substitui as atividades atuais. Continuar?')) return;
    wz.busy = true;
    showError('', 'wzError');
    try {
      const r = await api('/api/support/activities/suggest', { description: wz.notes });
      if (!r.activities.length) throw new Error('Nenhuma atividade encontrada na descrição.');
      wz.activities = r.activities.map((a) => ({ action: a.action, text: a.text, origin: null }));
      wz.draft = null; wz.templateId = null; wz.subsKey = null; wz.subs = []; wz.picks = [];
      wz.notesInfo = { source: r.source, warning: r.warning ?? null, blank: r.activities.filter((a) => !a.action).length };
      wz.genAsk = false;
    } catch (e) {
      showError(`Não foi possível gerar as atividades: ${e.message}`, 'wzError');
    } finally {
      wz.busy = false;
      redraw();
    }
  }
  const info = wz.notesInfo;
  const where = wz.status?.status === 'existing'
    ? `A agrupadora ${wz.status.key} já existe: a descrição serve só para gerar as atividades.`
    : 'Também vai para a descrição da agrupadora, antes da lista de atividades.';
  return [
    field('Descrição do que será feito', area, 'wide'),
    el('div', { class: 'tk-tools' }, gen, count, el('span', { class: 'muted' }, where)),
    ...ask,
    info ? el('p', { class: info.warning ? 'bad' : 'help' },
      info.warning ?? (info.source === 'ia' ? 'Atividades sugeridas pela IA a partir da descrição: revise antes de continuar.' : 'Uma atividade por linha da descrição (sem chave Anthropic em Minha conta): revise antes de continuar.'),
      info.blank ? ` ${plural(info.blank, 'linha está', 'linhas estão')} sem ação: escolha na lista.` : '') : null,
  ];
}

// "Salvar como rascunho" (passos 2 e 4). No passo 4 grava as subtarefas propostas (CAT, tamanho e
// atividades); antes dele, cada atividade do passo 2 vira uma subtarefa sem CAT/tamanho.
function draftSaveTools() {
  if (!state.canEdit) return [];
  const name = textInput(wz.draftName, { maxLength: LIMITS.name, placeholder: 'nome do rascunho', 'aria-label': 'Nome do rascunho' }, (v) => { wz.draftName = v; });
  const pub = el('input', { type: 'checkbox', checked: wz.draftPublic });
  pub.addEventListener('change', () => { wz.draftPublic = pub.checked; });
  const save = el('button', { type: 'button' }, 'Salvar como rascunho');
  const note = el('span', { class: 'muted' });
  save.addEventListener('click', async () => {
    if (!wz.draftName.trim()) { note.textContent = 'Informe o nome do rascunho.'; return; }
    const act = (a) => ({ action: a.action, text: a.text.trim() });
    const subtasks = wz.step >= 3 && wz.subs.length
      ? wz.subs.map((x) => ({ cat: x.cat || null, size: x.size || null, activities: x.activities.map((k) => act(wz.activities[k])) }))
      : wz.activities.map((a) => ({ cat: null, size: null, activities: [act(a)] }));
    save.disabled = true;
    try {
      const { template } = await api('/api/support/templates', { name: wz.draftName.trim(), public: wz.draftPublic, subtasks });
      note.textContent = `Rascunho “${template.name}” salvo (${plural(template.subtasks.length, 'subtarefa', 'subtarefas')}).`;
      wz.templateId = template.id;
      await loadTemplates();
    } catch (e) {
      note.textContent = e.message;
    } finally {
      save.disabled = false;
    }
  });
  const what = wz.step >= 3
    ? 'Salvar como rascunho grava as subtarefas acima, com CAT, tamanho e atividades.'
    : 'Salvar como rascunho grava cada atividade como uma subtarefa, sem CAT nem tamanho (no passo Subtarefas grava o agrupamento com CAT e tamanho).';
  return [el('div', { class: 'tk-tools' }, name, el('label', { class: 'inline' }, pub, 'Público'), save, note), el('p', { class: 'help' }, what)];
}

// Passo 3: total de horas e quantidade de subtarefas (padrão: uma por atividade; mínimo: uma a cada 7h30).
function stepHours() {
  const info = el('p');
  const count = el('input', { type: 'number', class: 'short', step: 1, 'aria-label': 'Quantidade de subtarefas' });
  const reset = el('button', { type: 'button', class: 'link' }, 'uma por atividade');
  const update = () => {
    const m = totalMin();
    count.value = m ? String(chosenCount()) : '';
    count.disabled = !m;
    reset.hidden = wz.count === null;
    if (!m) { info.textContent = wz.totalText ? 'Total inválido (0h15 a 200h, em blocos de 15 min).' : ''; info.className = 'bad'; return; }
    const min = subtaskCount(m);
    const max = Math.max(min, maxSubtasks(m, wz.activities.length));
    count.min = String(min);
    count.max = String(max);
    const problem = shortageMessage(m, wz.activities.length) || countProblem(m, wz.activities.length, chosenCount());
    info.className = problem ? 'bad' : '';
    info.textContent = problem || `${fmtHours(m)} em ${chosenCount()} ${chosenCount() === 1 ? 'subtarefa' : 'subtarefas'}: de ${min} (uma a cada 7h30) a ${max} (uma por atividade).`;
  };
  count.addEventListener('input', () => { const v = Number(count.value); wz.count = Number.isInteger(v) && count.value !== '' ? v : 0; reset.hidden = false; const keep = count.value; update(); count.value = keep; refreshNav(); });
  reset.addEventListener('click', () => { wz.count = null; update(); refreshNav(); });
  const total = textInput(wz.totalText, { class: 'short', placeholder: 'ex.: 40h', 'aria-label': 'Total de horas' }, (v) => { wz.totalText = v; update(); });
  update();
  return [field('Total de horas ', total), el('div', { class: 'tk-tools' }, field('Quantidade de subtarefas ', count), reset), info,
    el('p', { class: 'help' }, 'De 0h15 a 200h, em blocos de 15 min. A quantidade já vem com uma subtarefa por atividade; dá para diminuir até o mínimo das horas (uma a cada 7h30: 7h30 pede 1; 8h, 2; 40h, 6). As horas são divididas entre as subtarefas, até 7h30 cada.')];
}

// Passo 4: subtarefas propostas (CAT, tamanho, título, descrição; mover atividades entre vizinhas).
function stepSubtasks() {
  ensureSubtasks();
  const acts = withPhase(wz.activities);
  const cards = wz.subs.map((s, i) => {
    const [catSel, sizeSel, warn] = catSizeSelects(s, { onChange: refreshNav });
    const title = textInput(s.summary, { class: 'tk-title', maxLength: GROUP_LIMITS.title, 'aria-label': 'Título' }, (v) => { s.summary = v; s.summaryEdited = true; });
    const desc = textInput(s.description, { tag: 'textarea', rows: 3, maxLength: GROUP_LIMITS.description, 'aria-label': 'Descrição' }, (v) => { s.description = v; s.descEdited = true; });
    const moves = [];
    if (i > 0) {
      const b = el('button', { type: 'button', class: 'link', disabled: s.activities.length < 2 }, '← 1ª atividade para a anterior');
      b.addEventListener('click', () => { wz.blocks = moveActivity(wz.blocks, i, -1) ?? wz.blocks; refreshBlock(i); refreshBlock(i - 1); wz.worklogs = null; renderWizard(); });
      moves.push(b);
    }
    if (i < wz.subs.length - 1) {
      const b = el('button', { type: 'button', class: 'link', disabled: s.activities.length < 2 }, 'última atividade para a próxima →');
      b.addEventListener('click', () => { wz.blocks = moveActivity(wz.blocks, i, 1) ?? wz.blocks; refreshBlock(i); refreshBlock(i + 1); wz.worklogs = null; renderWizard(); });
      moves.push(b);
    }
    return el('div', { class: 'tk-row' },
      el('div', { class: 'tk-head' }, el('strong', {}, `Subtarefa ${i + 1}`), el('span', { class: 'badge' }, PHASE_LABEL[s.phase]), catSel, sizeSel, warn),
      el('ol', { class: 'wz-acts', start: s.activities[0] + 1 }, ...s.activities.map((k) => el('li', {}, activityLine(acts[k])))),
      field('Título', title, 'wide'), field('Descrição', desc, 'wide'),
      el('div', { class: 'tk-tools' }, ...moves));
  });
  const empty = state.cats.size ? [] : [el('p', { class: 'bad' }, 'O catálogo de UST está vazio: o administrador precisa importar a planilha na tela Catálogo.')];
  const how = !wz.draft
    ? 'As atividades foram distribuídas em ordem entre as subtarefas. Escolha CAT e tamanho de cada subtarefa (só os do catálogo de UST).'
    : wz.exact
      ? 'Agrupamento do rascunho mantido, com o CAT e o tamanho de cada subtarefa dele (dá para trocar).'
      : 'O agrupamento do rascunho não se aplica (outra quantidade de subtarefas ou atividades alteradas): as atividades foram distribuídas em ordem e cada subtarefa herdou o CAT e o tamanho da subtarefa do rascunho de onde vem a sua 1ª atividade (dá para trocar).';
  return [el('p', { class: 'help' }, `${how} Cada subtarefa fica com a fase da maioria das suas ações.`), ...empty, ...cards, ...draftSaveTools()];
}

// Passo 5: divisão das horas e grade de datas.
function stepWorklogs() {
  const total = totalMin();
  // Horas, data ou início mudaram: a grade de datas deixa de valer e some da tela na hora.
  const gridHolder = el('div');
  let build = null;
  const invalidate = () => {
    if (!wz.worklogs) return;
    wz.worklogs = null;
    gridHolder.replaceChildren(el('p', { class: 'tk-note' }, 'As horas ou as datas mudaram: clique em Montar datas para refazer a grade.'));
    if (build) build.textContent = 'Montar datas';
  };
  const mode = (value, text) => {
    const r = el('input', { type: 'radio', name: 'wzMode', value, checked: wz.mode === value });
    r.addEventListener('change', () => { wz.mode = value; if (value === 'manual' && !wz.manual.length) wz.manual = percentSplit().minutes.map(formatDuration); invalidate(); renderWizard(); });
    return el('label', { class: 'inline' }, r, text);
  };
  const log = (value, text) => {
    const r = el('input', { type: 'radio', name: 'wzLog', value: String(value), checked: wz.logHours === value });
    r.addEventListener('change', () => { wz.logHours = value; wz.preview = null; renderWizard(); });
    return el('label', { class: 'inline' }, r, text);
  };
  const ask = el('div', { class: 'tk-tools', role: 'radiogroup', 'aria-label': 'Apontar as horas agora?' }, el('strong', {}, 'Apontar as horas agora?'), log(true, 'Sim'), log(false, 'Não, só criar as subtarefas'));
  if (!wz.logHours) {
    const n = wz.subs.length;
    return [ask, el('p', { class: 'help' }, `Serão criadas a agrupadora e ${n} ${n === 1 ? 'subtarefa' : 'subtarefas'}, sem apontamento. As horas podem ser lançadas depois em Apontar horas ou no calendário de Meus apontamentos.`)];
  }
  const parts = [ask, el('div', { class: 'tk-tools' }, el('strong', {}, 'Modo de divisão'), mode('percent', 'Dividir por percentual'), mode('manual', 'Uma a uma'))];
  const hoursInfo = el('div', { class: 'muted' });
  const showHours = () => {
    const mins = subMinutes();
    hoursInfo.textContent = wz.subs.map((s, i) => `Subtarefa ${i + 1} (${PHASE_LABEL[s.phase]}): ${mins[i] ? fmtHours(mins[i]) : '—'}`).join(' · ');
    if (wz.mode === 'percent' && percentSplit().adjusted) hoursInfo.textContent += ' — ajustado para o máximo de 7h30 por subtarefa.';
  };
  if (wz.mode === 'percent') {
    const present = new Set(wz.subs.map((s) => s.phase));
    parts.push(el('div', { class: 'tk-tools' }, ...PHASES.map((p) => {
      const x = textInput(String(wz.percents[p.id]), { type: 'number', min: 0, max: 100, step: 5, class: 'short', 'aria-label': `% ${p.label}` }, (v) => { wz.percents[p.id] = Number(v) || 0; invalidate(); showHours(); });
      return el('label', { class: `inline${present.has(p.id) ? '' : ' muted'}`, title: present.has(p.id) ? '' : 'Sem subtarefa nesta fase: o percentual é redistribuído' }, `${p.label} `, x, '%');
    })));
  } else {
    parts.push(el('div', { class: 'tk-tools' }, ...wz.subs.map((s, i) => el('label', { class: 'inline' }, `Subtarefa ${i + 1} `,
      textInput(wz.manual[i] ?? '', { class: 'short', placeholder: 'ex.: 7h30', 'aria-label': `Horas da subtarefa ${i + 1}` }, (v) => { wz.manual[i] = v; invalidate(); showHours(); })))));
  }
  showHours();
  parts.push(hoursInfo, el('p', { class: 'help' }, `A soma tem que fechar ${fmtHours(total)}, com no máximo 7h30 por subtarefa.`));
  const closeBoxes = wz.subs.map((s, i) => {
    const c = el('input', { type: 'checkbox', checked: Boolean(wz.complete[i]) });
    c.addEventListener('change', () => { wz.complete[i] = c.checked; });
    return el('label', { class: 'inline', title: 'Depois de gravar as horas, a subtarefa vai para Concluído (passando por Em Execução quando o Jira exigir)' }, c, `Subtarefa ${i + 1}`);
  });
  parts.push(el('div', { class: 'tk-tools' }, el('strong', {}, 'Concluir ao final:'), ...closeBoxes),
    el('p', { class: 'help' }, 'Marcada, a subtarefa vai para Concluído depois de gravar as horas dela. A agrupadora vai junto quando todas as subtarefas dela ficarem concluídas.'));
  const date = textInput(wz.startDate, { type: 'date', 'aria-label': 'Data inicial' }, (v) => { wz.startDate = v; invalidate(); });
  const start = textInput(wz.startTime, { type: 'time', step: 900, 'aria-label': 'Hora de início' }, (v) => { wz.startTime = v; invalidate(); });
  build = el('button', { type: 'button', disabled: wz.busy }, wz.worklogs ? 'Montar datas de novo' : 'Montar datas');
  build.addEventListener('click', buildGrid);
  parts.push(el('div', { class: 'tk-tools' }, field('Data inicial ', date), field('Início ', start), el('span', { class: 'muted' }, `limite diário ${fmtHours(wz.limit)} (de Apontar horas)`), build));
  if (wz.worklogs) gridHolder.append(gridView());
  parts.push(gridHolder);
  return parts;
}

async function buildGrid() {
  showError('', 'wzError');
  const hp = hoursProblems(subMinutes(), totalMin());
  if (hp.length) { showError(hp[0], 'wzError'); return; }
  wz.busy = true;
  renderWizard();
  let err = null;
  try {
    const r = await api('/api/support/group/preview', requestBody({ withGrid: false }));
    wz.worklogs = r.worklogs.map((w) => ({ sub: w.sub, date: w.date, start: w.start, dur: formatDuration(w.minutes), comment: w.comment }));
    if (wz.step === 5) { wz.preview = r; wz.stale = false; }
    if (r.unallocated) showError(`Não coube ${fmtHours(r.unallocated)} na distribuição; ajuste a grade.`, 'wzError');
  } catch (e) {
    err = e;
    showError(e.message, 'wzError');
  } finally {
    wz.busy = false;
    renderWizard();
  }
  if (err) await recheckGroup(err);
}

// Grade editável (passo 5 e prévia). Na prévia, mexer nela pede Atualizar prévia antes de confirmar.
function gridView({ clashes = [] } = {}) {
  const touched = () => { if (wz.step === 5) wz.stale = true; };
  const clashOf = new Map(clashes.map((c) => [c.index, c]));
  const rows = wz.worklogs.map((w, k) => {
    const sub = el('select', { 'aria-label': 'Subtarefa' }, ...wz.subs.map((_, i) => el('option', { value: String(i) }, `Subtarefa ${i + 1}`)));
    sub.value = String(w.sub);
    sub.addEventListener('change', () => { w.sub = Number(sub.value); touched(); refreshNav(); });
    const remove = el('button', { type: 'button', class: 'link' }, 'remover');
    remove.addEventListener('click', () => { wz.worklogs.splice(k, 1); touched(); renderWizard(); });
    const c = clashOf.get(k);
    return el('tr', { class: c ? 'over' : '' },
      el('td', {}, sub),
      el('td', {}, textInput(w.date, { type: 'date', 'aria-label': 'Data' }, (v) => { w.date = v; touched(); })),
      el('td', {}, textInput(w.start, { type: 'time', step: 900, 'aria-label': 'Início' }, (v) => { w.start = v; touched(); })),
      el('td', {}, textInput(w.dur, { class: 'short', 'aria-label': 'Duração' }, (v) => { w.dur = v; touched(); })),
      el('td', {}, textInput(w.comment, { maxLength: GROUP_LIMITS.comment, 'aria-label': 'Comentário' }, (v) => { w.comment = v; touched(); })),
      el('td', {}, remove, c ? el('div', { class: 'bad' }, `bate com ${c.label} às ${c.start}`) : ''));
  });
  const add = el('button', { type: 'button', class: 'link' }, '+ Adicionar apontamento');
  add.addEventListener('click', () => { const last = wz.worklogs.at(-1); wz.worklogs.push({ sub: last?.sub ?? 0, date: last?.date ?? wz.startDate, start: '08:00', dur: '1h', comment: wz.subs[last?.sub ?? 0].summary }); touched(); renderWizard(); });
  return el('div', {},
    el('table', { class: 'small wz-grid' }, el('thead', {}, el('tr', {}, ...['Subtarefa', 'Data', 'Início', 'Duração', 'Comentário', ''].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows)),
    el('div', { class: 'tk-tools' }, add));
}

// Corpo da prévia/criação (o servidor revalida tudo).
// move: na prévia, o servidor leva o que bate com outro apontamento ao próximo horário livre.
function requestBody({ withGrid = true, move = false } = {}) {
  const toMin = (s) => parseDuration(s) ?? 0;
  // Sem apontar, as horas só definem as subtarefas: vai a divisão padrão por percentual.
  const split = wz.logHours ? null : splitByPercent(totalMin(), wz.subs.map((s) => s.phase), DEFAULT_PERCENT).minutes;
  const mins = split ?? subMinutes();
  return {
    epicKey: wz.epicKey,
    group: wz.status.status === 'existing' ? { key: wz.status.key } : { summary: wz.groupSummary.trim() },
    ...(wz.notes.trim() && wz.status.status !== 'existing' ? { notes: wz.notes.trim() } : {}),
    activities: wz.activities.map((a) => ({ action: a.action, text: a.text.trim() })),
    totalMinutes: totalMin(),
    subtasks: wz.subs.map((s, i) => ({ activities: s.activities, cat: s.cat, size: s.size, summary: s.summary.trim(), description: s.description.trim(), minutes: mins[i], ...(wz.logHours && wz.complete[i] ? { complete: true } : {}) })),
    ...(split ? { mode: 'percent', percents: { ...DEFAULT_PERCENT } } : {
      mode: wz.mode,
      ...(wz.mode === 'percent' ? { percents: Object.fromEntries(PHASES.map((p) => [p.id, Number(wz.percents[p.id]) || 0])) } : {}),
    }),
    startDate: wz.startDate, startTime: wz.startTime, dailyLimit: wz.limit, logHours: wz.logHours,
    ...(withGrid && wz.logHours && wz.worklogs ? { worklogs: wz.worklogs.map((w) => ({ sub: w.sub, date: w.date, start: w.start, minutes: toMin(w.dur), comment: w.comment.trim() })) } : {}),
    ...(wz.templateId ? { templateId: wz.templateId } : {}),
    ...(move ? { moveClashes: true } : {}),
  };
}

// Depois de um 409 (ou falha de rede), relê a agrupadora: se mudou (criada em outro lugar ou pela
// tentativa anterior), volta ao passo 1 mostrando a nova situação, sem perder o resto do assistente.
async function recheckGroup(e) {
  if (!wz || (e.status !== 409 && e.status !== undefined && e.status < 500)) return;
  const before = JSON.stringify([wz.status?.status, wz.status?.key]);
  await loadGroup();
  if (JSON.stringify([wz.status?.status, wz.status?.key]) === before) return;
  wz.step = 0;
  wz.preview = null;
  const now = wz.status.status === 'existing' ? `agora usará ${wz.status.key}` : wz.status.status === 'conflict' ? `o épico tem mais de uma agrupadora (${wz.status.keys.join(', ')})` : 'será criada';
  showError(`${e.message} A agrupadora foi relida: ${now}. Confira e continue; o resto do que você preencheu foi mantido.`, 'wzError');
  renderWizard();
}

// stay: atualização feita na própria prévia (um erro mantém a prévia, marcada como desatualizada).
async function loadPreview({ stay = false } = {}) {
  if (!stay) wz.preview = null;
  wz.busy = true;
  showError('', 'wzError');
  renderWizard();
  let err = null;
  try {
    wz.preview = await api('/api/support/group/preview', requestBody({ move: true }));
    wz.stale = false;
    // Choques acertados pelo servidor: a grade passa a ser a devolvida (a mesma que a prévia mostra).
    if (wz.preview.moved) wz.worklogs = wz.preview.worklogs.map((w) => ({ sub: w.sub, date: w.date, start: w.start, dur: formatDuration(w.minutes), comment: w.comment }));
    if (wz.preview.unallocated) showError(`Não coube ${fmtHours(wz.preview.unallocated)} nos próximos dias; ajuste a grade.`, 'wzError');
  } catch (e) {
    err = e;
    showError(e.message, 'wzError');
    if (stay) wz.stale = true;
    else wz.step = 4;
  } finally {
    wz.busy = false;
    renderWizard();
  }
  if (err) await recheckGroup(err);
}

// Passo 6: prévia. Com apontamento: horas de cada dia (já apontado, automáticos, novos) e a grade
// editável para ajustar dia que passa do limite ou horário que bate com outro.
function stepPreview() {
  const p = wz.preview;
  if (!p) return [el('p', { class: 'muted' }, 'Conferindo com o Jira…')];
  const g = p.group.status === 'existing'
    ? el('li', {}, 'Usar a agrupadora ', link(p.group.key, p.group.url), ` — ${p.group.summary}`)
    : el('li', {}, `Criar a agrupadora “${p.group.summary.replaceAll('{EPICO}', () => p.epic.label)}” (Apoio › CAT-87), pai ${p.epic.key}.`);
  const head = [el('p', { class: 'muted' }, `Nada é gravado antes de confirmar. Ordem: agrupadora → subtarefas, uma por vez${p.logHours ? ' → apontamentos' : ''}.`),
    el('ol', { class: 'dp-new-steps' }, g,
      ...p.subtasks.map((s, i) => el('li', {}, `Subtarefa ${i + 1}: “${s.summary}” — ${s.cat}, tamanho ${s.size}, ${PHASE_LABEL[s.phase]}${p.logHours ? `, ${fmtHours(s.minutes)}` : ''}${s.complete ? '; depois das horas, vai para Concluído' : ''}.`)),
      ...(p.subtasks.length && p.subtasks.every((s) => s.complete)
        ? [el('li', {}, p.group.status === 'existing' ? 'A agrupadora vai para Concluído se as outras subtarefas dela também estiverem concluídas.' : 'Com todas as subtarefas concluídas, a agrupadora vai para Concluído.')]
        : []))];
  if (!p.logHours) return [...head, el('p', { class: 'help' }, 'Sem apontamentos: as horas ficam para depois.')];
  const list = (items) => items.map((x) => `${x.label} ${x.start} ${fmtHours(x.minutes)}`).join(' · ');
  const cell = (min, items) => el('td', {}, min ? fmtHours(min) : '—', items.length ? el('div', { class: 'muted' }, list(items)) : '');
  const rows = p.days.map((d) => el('tr', { class: d.overBy ? 'over' : '' },
    el('td', {}, fmtDate(d.date)),
    cell(d.existingMinutes, d.existing),
    cell(d.autoMinutes, d.auto),
    el('td', {}, fmtHours(d.newMinutes)),
    el('td', {}, fmtHours(d.totalMinutes)),
    el('td', {}, d.overBy ? el('span', { class: 'bad' }, `passa ${fmtHours(d.overBy)} das ${fmtHours(wz.limit)}`) : el('span', { class: 'ok' }, 'ok'))));
  const refresh = el('button', { type: 'button', disabled: wz.busy }, 'Atualizar prévia');
  refresh.addEventListener('click', () => {
    const g2 = gridProblem();
    if (g2) showError(g2, 'wzError');
    else loadPreview({ stay: true });
  });
  const redo = el('button', { type: 'button', disabled: wz.busy, title: 'Monta a grade de novo, desviando do que já está apontado e dos automáticos' }, 'Refazer datas automaticamente');
  redo.addEventListener('click', buildGrid);
  return [...head,
    el('strong', {}, `Horas por dia (limite de ${fmtHours(wz.limit)})`),
    el('table', { class: 'small wz-days' },
      el('thead', {}, el('tr', {}, ...['Data', 'Já apontado', 'Automáticos previstos', 'Novos', 'Total', 'Situação'].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...rows)),
    wz.stale ? el('p', { class: 'tk-note' }, 'A grade mudou depois desta prévia: clique em Atualizar prévia.') : '',
    !wz.stale && p.moved ? el('p', { class: 'tk-note' }, `${p.moved === 1 ? '1 apontamento batia com outro horário (ou passava do limite do dia) e foi' : `${p.moved} apontamentos batiam com outros horários (ou passavam do limite do dia) e foram`} para o próximo horário livre. Confira abaixo antes de confirmar.`) : '',
    el('strong', {}, 'Apontamentos (ajuste aqui se precisar)'),
    gridView({ clashes: wz.stale ? [] : p.clashes }),
    el('div', { class: 'tk-tools' }, refresh, redo)];
}

async function confirmCreate() {
  showError('', 'wzError');
  let err = null;
  wz.busy = true;
  renderWizard();
  try {
    const r = await api('/api/support/group', requestBody());
    wz.result = r;
    state.results.set(wz.epicKey, r);
    if (wz.templateId) state.lastUsedId = wz.templateId;
  } catch (e) {
    err = e;
    // Recusado pelo app (validação ou sobreposição): nada foi gravado.
    if ([400, 404, 409].includes(e.status)) showError(`Nada foi gravado: ${e.message}`, 'wzError');
    else showError(`Falha ao criar: ${e.message}. Se foi falha de rede, o Jira pode ter criado parte: confira o épico no Jira antes de tentar de novo.`, 'wzError');
  } finally {
    wz.busy = false;
    renderWizard();
  }
  if (err) await recheckGroup(err);
  if (wz?.result) load();
}

// Nova tentativa depois de falha parcial, mantendo o que foi preenchido:
// - agrupadora falhou: volta ao passo 1 e relê a situação (se o Jira chegou a criá-la, passa a usá-la);
// - subtarefas falharam: cria só elas (com os apontamentos delas) na agrupadora já criada, uma por pedido.
async function retryFailed() {
  const r = wz.result;
  showError('', 'wzError');
  if (r.group.status !== 'created' && r.group.status !== 'existing') {
    wz.result = null;
    wz.preview = null;
    wz.step = 0;
    renderWizard();
    await loadGroup();
    return;
  }
  await loadGroup();
  if (wz.status.status !== 'existing') {
    showError(wz.status.status === 'conflict' ? `O épico tem mais de uma agrupadora (${wz.status.keys.join(', ')}); corrija no Jira.` : 'Não foi possível achar a agrupadora criada; atualize a tela e confira no Jira.', 'wzError');
    return;
  }
  const base = requestBody();
  wz.busy = true;
  renderWizard();
  for (const s of r.subtasks) {
    if (s.status === 'created') continue;
    const i = s.index;
    const sub = base.subtasks[i];
    const mine = (base.worklogs ?? []).map((w, k) => ({ w, k })).filter(({ w }) => w.sub === i);
    const { percents, ...rest } = base;
    const req = {
      ...rest, group: { key: wz.status.key }, mode: 'manual',
      activities: sub.activities.map((k) => base.activities[k]), totalMinutes: sub.minutes,
      subtasks: [{ ...sub, activities: sub.activities.map((_, j) => j) }],
      ...(base.logHours ? { worklogs: mine.map(({ w }) => ({ ...w, sub: 0 })) } : {}),
    };
    try {
      const out = await api('/api/support/group', req);
      r.subtasks[i] = { ...out.subtasks[0], index: i };
      out.worklogs.forEach((w, j) => { r.worklogs[mine[j].k] = { ...w, index: mine[j].k, sub: i }; });
      r.transitions = [...(r.transitions ?? []), ...(out.transitions ?? [])];
    } catch (e) {
      r.subtasks[i] = { index: i, status: 'error', error: e.message };
    }
  }
  r.group = { status: r.group.status, key: wz.status.key, url: wz.status.url };
  state.results.set(wz.epicKey, r);
  wz.busy = false;
  renderWizard();
  load();
}

function resultView() {
  const r = wz.result;
  const line = (label, step) => el('li', {}, `${label}${step.key ? ` ${step.key}` : ''}: `,
    el('span', { class: step.status === 'created' || step.status === 'existing' ? 'ok' : step.status === 'skipped' ? 'muted' : 'bad' },
      { created: 'criada', existing: 'usada', skipped: 'não feita', error: 'erro' }[step.status] ?? step.status),
    step.error ? ` — ${step.error}` : '', step.warning ? ` (aviso: ${step.warning})` : '');
  const wl = (w) => {
    const g = wz.preview.worklogs[w.index];
    return el('li', {}, `${fmtDate(g.date)} ${g.start} ${fmtHours(g.minutes)} (subtarefa ${w.sub + 1}): `,
      el('span', { class: w.status === 'created' ? 'ok' : w.status === 'skipped' ? 'muted' : 'bad' }, { created: 'gravado', skipped: 'não feito', error: 'erro' }[w.status] ?? w.status),
      w.error ? ` — ${w.error}` : '');
  };
  const failed = !['created', 'existing'].includes(r.group.status) || r.subtasks.some((s) => s.status !== 'created');
  const extra = [];
  if (failed) {
    const retry = el('button', { type: 'button', class: 'primary', disabled: wz.busy }, 'Tentar de novo o que falhou');
    retry.addEventListener('click', retryFailed);
    extra.push(el('div', { class: 'tk-tools' }, retry, el('span', { class: 'muted' }, 'O que já foi criado não é criado de novo; o resto do assistente fica como está.')));
  }
  if (r.worklogs.some((w) => w.status === 'error') && !failed) extra.push(el('p', { class: 'help' }, 'Os apontamentos com erro podem ser lançados nas subtarefas pela tela Apontar horas.'));
  // Mudanças de status (Em Execução / Concluído), com o caminho feito no Jira.
  const moves = (r.transitions ?? []).filter((t) => t.status === 'moved' || t.status === 'error');
  const status = moves.length ? [el('strong', {}, 'Status'), el('ul', { class: 'dp-new-steps' }, ...moves.map((t) => el('li', {},
    `${t.key}: ${[t.from, ...(t.path ?? (t.status === 'moved' ? [t.to] : []))].filter(Boolean).join(' → ')}`,
    t.status === 'error' ? el('span', { class: 'bad' }, ` — não foi para ${t.to ?? 'o status pedido'}: ${t.error}`) : '')))] : [];
  return [el('strong', {}, 'Resultado'),
    el('ul', { class: 'dp-new-steps' }, line('Agrupadora', r.group), ...r.subtasks.map((s, i) => line(`Subtarefa ${i + 1}`, s))),
    ...(r.worklogs.length
      ? [el('strong', {}, 'Apontamentos'), el('ul', { class: 'dp-new-steps' }, ...r.worklogs.map(wl))]
      : [el('p', { class: 'muted' }, 'Sem apontamentos: as horas podem ser lançadas depois em Apontar horas.')]),
    ...status,
    ...extra];
}

async function next() {
  if (stepProblem()) return;
  showError('', 'wzError');
  if (wz.step === 5) return confirmCreate();
  wz.step++;
  if (wz.step === 4 && wz.mode === 'manual' && wz.manual.length !== wz.subs.length) wz.manual = percentSplit().minutes.map(formatDuration);
  if (wz.step === 5) return loadPreview();
  renderWizard();
}

// ---------- rascunhos ----------
async function loadTemplates() {
  showError('', 'templatesError');
  try {
    const r = await api('/api/support/templates');
    state.templates = r.templates;
    state.canEdit = r.canEdit;
    state.lastUsedId = r.lastUsedId;
  } catch (e) {
    state.templates = [];
    showError(`Não foi possível carregar os rascunhos: ${e.message}`, 'templatesError');
  }
  renderTemplates();
}

function renderTemplates() {
  $('btnNewTemplate').hidden = !state.canEdit;
  $('templatesNote').hidden = state.canEdit;
  const tbody = $('templates');
  if (!state.templates.length) {
    tbody.replaceChildren(el('tr', {}, el('td', { colSpan: 5, class: 'muted' }, 'Nenhum rascunho disponível.')));
    return;
  }
  tbody.replaceChildren(...state.templates.map((t) => {
    const actions = el('td', { class: 'row-actions' });
    if (t.canEdit) {
      const edit = el('button', { type: 'button', class: 'link' }, 'editar');
      edit.addEventListener('click', () => openEditor(t));
      const del = el('button', { type: 'button', class: 'link' }, 'excluir');
      del.addEventListener('click', () => removeTemplate(t, del));
      actions.append(edit, ...(t.system ? [] : [del]));
    }
    return el('tr', {},
      el('td', {}, t.name),
      el('td', {}, t.public ? 'público' : 'privado'),
      el('td', {}, t.system ? 'sistema' : (t.mine ? 'você' : (t.ownerName ?? '—'))),
      el('td', { class: 'wrap', title: draftSummary(t) }, `${plural(t.subtasks.length, 'subtarefa', 'subtarefas')} · ${plural(draftActivityCount(t), 'atividade', 'atividades')}`,
        el('div', { class: 'muted' }, t.subtasks.slice(0, 3).map((x) => x.cat ? `${x.cat}${x.size ? ` ${x.size}` : ''}` : 'sem CAT').join(', ') + (t.subtasks.length > 3 ? '…' : ''))),
      actions);
  }));
}

// Texto do title da linha: cada subtarefa com CAT/tamanho e as atividades.
function draftSummary(t) {
  return t.subtasks.map((x, i) => `Subtarefa ${i + 1}${x.cat ? ` (${x.cat}${x.size ? ` ${x.size}` : ''})` : ''}: ${x.activities.map(activityLine).join('; ')}`).join('\n');
}

async function removeTemplate(t, button) {
  if (!confirm(`Excluir o rascunho "${t.name}"?`)) return;
  button.disabled = true;
  try {
    await api(`/api/support/templates/${encodeURIComponent(t.id)}`, undefined, 'DELETE');
    await loadTemplates();
  } catch (e) {
    showError(`Não foi possível excluir: ${e.message}`, 'templatesError');
    button.disabled = false;
  }
}

// Editor de rascunho: subtarefas em ordem, cada uma com CAT/tamanho opcionais e as suas atividades.
const editor = { id: null, subs: [] };
const newEditorSub = () => ({ cat: '', size: '', warning: '', activities: [{ action: '', text: '' }] });
const editorActivityCount = () => editor.subs.reduce((n, x) => n + x.activities.length, 0);

function openEditor(t) {
  editor.id = t?.id ?? null;
  // CAT/tamanho que saíram do catálogo ficam vazios, com aviso (o servidor recusaria ao salvar).
  editor.subs = t
    ? t.subtasks.map((x) => {
      const sizes = x.cat ? state.cats.get(x.cat)?.sizes : null;
      const catGone = Boolean(x.cat) && !sizes;
      const sizeGone = !catGone && Boolean(x.size) && !sizes?.includes(x.size);
      return {
        cat: catGone ? '' : x.cat ?? '', size: catGone || sizeGone ? '' : x.size ?? '',
        warning: catGone ? DRAFT_CAT_GONE : sizeGone ? DRAFT_SIZE_GONE : '',
        activities: x.activities.map((a) => ({ ...a })),
      };
    })
    : [newEditorSub()];
  $('templateTitle').textContent = t ? `Editar rascunho “${t.name}”` : 'Novo rascunho';
  $('tplName').value = t?.name ?? '';
  $('tplPublic').checked = Boolean(t?.public);
  showError('', 'tplError');
  renderEditor();
  $('templateDialog').showModal();
}

function renderEditor() {
  const full = editorActivityCount() >= DRAFT_LIMITS.activities;
  $('btnTplAdd').disabled = editor.subs.length >= DRAFT_LIMITS.subtasks || full;
  $('tplCount').textContent = `${plural(editor.subs.length, 'subtarefa', 'subtarefas')} de ${DRAFT_LIMITS.subtasks}; ${plural(editorActivityCount(), 'atividade', 'atividades')} de ${DRAFT_LIMITS.activities}.`;
  $('tplItems').replaceChildren(...editor.subs.map((sub, i) => {
    const [catSel, sizeSel, warn] = catSizeSelects(sub, { noGroup: true });
    const move = (d) => { const [x] = editor.subs.splice(i, 1); editor.subs.splice(i + d, 0, x); renderEditor(); };
    const up = el('button', { type: 'button', class: 'link', disabled: i === 0 }, 'subir subtarefa');
    up.addEventListener('click', () => move(-1));
    const down = el('button', { type: 'button', class: 'link', disabled: i === editor.subs.length - 1 }, 'descer subtarefa');
    down.addEventListener('click', () => move(1));
    const remove = el('button', { type: 'button', class: 'link', disabled: editor.subs.length === 1 }, 'remover subtarefa');
    remove.addEventListener('click', () => { editor.subs.splice(i, 1); renderEditor(); });
    const add = el('button', { type: 'button', disabled: full }, 'Adicionar atividade');
    add.addEventListener('click', () => { sub.activities.push({ action: '', text: '' }); renderEditor(); });
    return el('div', { class: 'tk-row tpl-sub' },
      el('div', { class: 'tk-head' }, el('strong', {}, `Subtarefa ${i + 1}`), catSel, sizeSel, warn),
      ...activityRows(sub.activities, renderEditor),
      el('div', { class: 'tk-tools' }, add, el('span', { class: 'spacer' }), up, down, remove));
  }));
}

async function saveTemplate() {
  const body = {
    name: $('tplName').value.trim(), public: $('tplPublic').checked,
    subtasks: editor.subs.map((x) => ({ cat: x.cat || null, size: x.size || null, activities: x.activities.map((a) => ({ action: a.action, text: a.text.trim() })) })),
  };
  if (!body.name) return showError('Informe o nome do rascunho.', 'tplError');
  for (const [i, x] of body.subtasks.entries()) {
    const bad = x.activities.findIndex((a) => !a.action || a.text.length < GROUP_LIMITS.activityMin);
    if (bad >= 0) return showError(`Subtarefa ${i + 1}, atividade ${bad + 1}: escolha a ação e descreva com ${GROUP_LIMITS.activityMin} a ${GROUP_LIMITS.activityMax} caracteres.`, 'tplError');
  }
  $('btnTplSave').disabled = true;
  try {
    if (editor.id) await api(`/api/support/templates/${encodeURIComponent(editor.id)}`, body, 'PUT');
    else await api('/api/support/templates', body);
    $('templateDialog').close();
    await loadTemplates();
  } catch (e) {
    showError(e.message, 'tplError');
  } finally {
    $('btnTplSave').disabled = false;
  }
}

async function init() {
  const config = await api('/api/config').catch(() => ({}));
  $('baseUrl').textContent = config.baseUrl ?? '';
  $('tokenBadge').textContent = config.tokenConfigured ? 'Token OK' : 'Token ausente';
  $('tokenBadge').className = 'badge ' + (config.tokenConfigured ? 'ok' : 'bad');
  $('tokenBanner').hidden = Boolean(config.tokenConfigured);
  $('user').textContent = config.email ?? '';

  $('onlyEpics').addEventListener('change', load);
  // Preferência do navegador (só conveniência): lembra o filtro entre visitas.
  try {
    $('onlyWithout').checked = localStorage.getItem('apoio.onlyWithout') === '1';
    const saved = JSON.parse(localStorage.getItem('apoio.statuses') ?? '[]');
    if (Array.isArray(saved)) saved.filter((x) => typeof x === 'string').forEach((x) => statusFilter.add(x));
  } catch { /* sem armazenamento */ }
  $('onlyWithout').addEventListener('change', () => { saveFilters(); renderItems(); });
  // Fecha o menu de status ao clicar fora dele ou com Esc.
  document.addEventListener('click', (ev) => { if (!$('statusFilter').contains(ev.target)) $('statusFilter').open = false; });
  $('statusFilter').addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { $('statusFilter').open = false; $('statusSummary').focus(); } });
  $('btnRefresh').addEventListener('click', () => { state.results.clear(); load(); });
  $('btnToggleAll').addEventListener('click', () => {
    const epics = shownItems().filter((i) => i.isEpic).map((i) => i.key);
    if (!epics.every((k) => state.collapsed.has(k))) epics.forEach((k) => state.collapsed.add(k));
    else epics.forEach((k) => state.collapsed.delete(k));
    renderItems();
  });
  $('btnCreate').addEventListener('click', openWizard);
  $('btnComplete').addEventListener('click', openComplete);
  $('cpCancel').addEventListener('click', () => $('completeDialog').close());
  $('cpGo').addEventListener('click', runCompleteNow);
  $('completeDialog').addEventListener('cancel', (ev) => { if (cp?.busy) ev.preventDefault(); });
  $('completeDialog').addEventListener('close', () => { const reload = Boolean(cp?.result); cp = null; if (reload) load(); });
  $('wzCancel').addEventListener('click', () => $('wizardDialog').close());
  // Voltar ao passo 1 relê a agrupadora (pode ter sido criada em outro lugar); o resto do assistente fica.
  $('wzBack').addEventListener('click', () => { if (wz && wz.step > 0) { wz.step--; showError('', 'wzError'); renderWizard(); if (wz.step === 0) loadGroup(); } });
  $('wzNext').addEventListener('click', next);
  // Esc não fecha o assistente enquanto grava.
  $('wizardDialog').addEventListener('cancel', (ev) => { if (wz?.busy) ev.preventDefault(); });
  $('wizardDialog').addEventListener('close', () => { if (wz?.result) renderItems(); wz = null; });
  $('btnNewTemplate').addEventListener('click', () => openEditor(null));
  $('btnTplAdd').addEventListener('click', () => { editor.subs.push(newEditorSub()); renderEditor(); });
  $('btnTplCancel').addEventListener('click', () => $('templateDialog').close());
  $('btnTplSave').addEventListener('click', saveTemplate);

  const [catalog, actions] = await Promise.all([
    api('/api/ust/catalogo').catch(() => ({ items: [] })),
    api('/api/support/actions').catch(() => ({ actions: [] })),
  ]);
  setCatalog(catalog.items ?? []);
  state.actions = actions.actions ?? [];
  await loadTemplates();
  if (config.tokenConfigured) await load();
  else renderItems();
}

init();
