// Tela "Apontar horas": monta as horas por tarefa, gera a prévia das batidas no servidor,
// permite editar comentários e grava os worklogs. Texto do Jira/IA entra só por textContent.
import { parseDuration, formatDuration, splitTotal, businessDays, DEFAULT_SCHEDULE } from '/lib/time.js';
import { setupAuto } from './auto.js';
import { onlyWorkable, WORKABLE } from '/lib/taskFilter.js';
import { splitByPercent, DEFAULT_PERCENT, PHASES } from '/lib/groupPlan.js';
const WORKABLE_TEXT = WORKABLE.join(' ou ');

const $ = (id) => document.getElementById(id);
const MODEL_LABEL = { analise: 'Análise', implementacao: 'Implementação', avulsa: 'Avulsa' };
const STORE_KEY = 'apontar.schedule';
const TAB_KEY = 'apontar.tab';
// mode: 'tasks' (Horas por tarefa) ou 'split' (Dividir um total), escolhido no passo 1.
const state = { epics: [], allEpics: [], hidden: [], aiEnabled: false, entries: [], ui: new Map(), busy: false, loose: [], looseUi: { hours: {}, checked: {}, perDay: {} }, mode: 'tasks' };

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

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ error: `Resposta inválida do app (HTTP ${res.status})` }));
  if (!res.ok) { const e = new Error(json.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return json;
}

function showError(msg) {
  $('errorBox').textContent = msg ?? '';
  $('errorBox').hidden = !msg;
}

// ---------- período e expediente ----------
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function thisWeek() {
  const d = new Date();
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  const friday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 4);
  return [isoLocal(monday), isoLocal(friday)];
}

function loadSchedule() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') ?? {}; } catch { /* sem storage */ }
  const s = { ...DEFAULT_SCHEDULE, ...saved };
  for (const k of ['start', 'lunchStart', 'lunchEnd', 'end']) $(k).value = s[k];
  $('dailyLimit').value = formatDuration(s.dailyLimit);
  const [from, to] = thisWeek();
  $('from').value = from;
  $('to').value = to;
}

function readSchedule() {
  const dailyLimit = parseDuration($('dailyLimit').value);
  if (!dailyLimit) throw new Error('Limite por dia inválido (ex.: 8h).');
  const s = { start: $('start').value, lunchStart: $('lunchStart').value, lunchEnd: $('lunchEnd').value, end: $('end').value, dailyLimit };
  try { localStorage.setItem(STORE_KEY, JSON.stringify(s)); } catch { /* sem storage */ }
  return s;
}

// ---------- seleção de horas ----------
// Feriados do período do passo 2, para estimar as horas "por dia útil".
const hol = { key: '', set: new Set() };
async function refreshHolidays() {
  const from = $('from').value;
  const to = $('to').value;
  const key = `${from}|${to}`;
  if (!from || !to || to < from || key === hol.key) return;
  try {
    const res = await fetch(`/api/holidays?from=${from}&to=${to}`);
    if (!res.ok) return;
    hol.set = new Set((await res.json()).holidays.map((h) => h.date));
    hol.key = key;
    renderEpics();
  } catch { /* estimativa sem feriados */ }
}
function periodBusinessDays() {
  const from = $('from').value;
  const to = $('to').value;
  return from && to && to >= from ? businessDays(from, to, hol.key === `${from}|${to}` ? hol.set : new Set()).length : 0;
}

// Marcar, horas, modo (no total / por dia útil) e estimativa de uma tarefa.
function hoursControls(ui, key) {
  const check = el('input', { type: 'checkbox', checked: Boolean(ui.checked[key]) });
  const hours = el('input', { value: ui.hours[key] ?? '', placeholder: 'ex.: 1h 30m', class: 'short', id: `hours-${key}` });
  const mode = el('select', { title: 'No total: as horas são distribuídas no período. Por dia útil: as horas se repetem em cada dia útil.' },
    el('option', { value: 'total' }, 'no total'), el('option', { value: 'day' }, 'por dia útil'));
  mode.value = ui.perDay[key] ? 'day' : 'total';
  const est = el('span', { class: 'muted' });
  const estimate = () => {
    const m = parseDuration(hours.value);
    const n = periodBusinessDays();
    est.textContent = ui.perDay[key] && m ? `${formatDuration(m)} × ${n} dia(s) útil(eis) ≈ ${formatDuration(m * n) || '0'}` : '';
  };
  check.addEventListener('change', () => { ui.checked[key] = check.checked; });
  hours.addEventListener('input', () => { ui.hours[key] = hours.value; if (hours.value) { ui.checked[key] = true; check.checked = true; } estimate(); });
  mode.addEventListener('change', () => { ui.perDay[key] = mode.value === 'day'; estimate(); });
  estimate();
  return { check, rest: [hours, mode, est] };
}

// Lembrete: o que ficou fora da lista por não estar Em Execução nem Aberto.
function renderExecNote() {
  const box = $('execNote');
  const intro = `Só aparecem tarefas de apoio com status ${WORKABLE_TEXT} (as em Aberto passam para Em Execução ao gravar). Para apontar em outra, mude o status dela para Em Execução no Jira e recarregue a página.`;
  if (!state.hidden.length) { box.replaceChildren(intro); return; }
  const n = state.hidden.length;
  box.replaceChildren(intro, ' ', el('details', { class: 'inline-details' },
    el('summary', {}, `${n} ${n === 1 ? 'tarefa fora da lista' : 'tarefas fora da lista'}`),
    el('ul', {}, ...state.hidden.map((h) => el('li', {}, `${h.key} (${h.status || 'sem status'}) — épico ${h.epicKey}`)))));
}

function uiFor(e) {
  const ui = state.ui.get(e.key) ?? { split: false, total: '', pct: 30, percents: { ...DEFAULT_PERCENT }, day: isoLocal(new Date()), hours: {}, checked: {}, perDay: {} };
  state.ui.set(e.key, ui);
  // O modo do passo 1 vale para todos os épicos: "Dividir um total" só nos que permitem.
  ui.split = state.mode === 'split' && canSplit(e);
  return ui;
}

function renderEpics() {
  renderLoose();
  renderExecNote();
  const box = $('epics');
  if (!state.epics.length) {
    box.replaceChildren(el('p', { class: 'muted' }, state.hidden.length
      ? `Nenhuma tarefa de apoio ${WORKABLE_TEXT}. Mude o status no Jira para apontar nela.`
      : 'Nenhum épico em aberto com tarefas de apoio. Crie as tarefas na página “Tarefas de apoio”.'));
    updateSummary();
    return;
  }
  for (const e of state.epics) uiFor(e);
  const shown = state.mode === 'split' ? state.epics.filter(canSplit) : state.epics;
  if (!shown.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Nenhum épico permite dividir um total: é preciso ter agrupadora ou uma tarefa de Análise e uma de Implementação. Use “Horas por tarefa”.'));
    updateSummary();
    return;
  }
  box.replaceChildren(...shown.map((e) => {
    const ui = state.ui.get(e.key);
    const head = el('div', { class: 'ep-row' },
      el('strong', {}, link(e.key, e.url), ` - ${e.summary}`),
      el('span', { class: 'badge' }, e.status));
    // Dividir um total (Análise/Implementação por percentual): épicos com exatamente uma tarefa de cada.
    // Épico com agrupadora: divide entre as subtarefas pelo percentual por fase (Parte 3).
    const byPhase = splitsByPhase(e);

    const taskRow = (t) => {
      const c = hoursControls(ui, t.key);
      return el('div', { class: 'task-row' },
        c.check,
        el('span', { class: 'task-name' }, link(t.key, t.url), ` ${t.label ?? MODEL_LABEL[t.model]}${t.subtask ? ` — ${t.summary}` : ''}`),
        el('span', { class: 'badge' }, t.status),
        el('span', { class: 'muted' }, `apontado: ${t.timeSpentMin ? formatDuration(t.timeSpentMin) : '0'}`),
        ...c.rest);
    };
    let body;
    if (ui.split) {
      const total = el('input', { value: ui.total, placeholder: 'ex.: 4h', class: 'short' });
      const pct = el('input', { type: 'number', min: 0, max: 100, step: 5, value: ui.pct, class: 'short' });
      const day = el('input', { type: 'date', value: ui.day, title: 'Dia em que as horas começam. Se o dia passar de 8h somando os outros apontamentos, a sobra vai para o próximo dia útil.' });
      day.addEventListener('input', () => { ui.day = day.value; });
      const info = el('span', { class: 'muted' });
      const pcts = PHASES.map((ph) => {
        const x = el('input', { type: 'number', min: 0, max: 100, step: 5, value: ui.percents[ph.id], class: 'short', 'aria-label': `% ${ph.label}` });
        x.addEventListener('input', () => { ui.percents[ph.id] = Number(x.value) || 0; update(); });
        return el('label', { class: 'inline' }, `% ${ph.label}`, x);
      });
      const update = () => {
        ui.total = total.value; ui.pct = Number(pct.value);
        const t = parseDuration(total.value);
        if (!t) { info.textContent = total.value ? 'total inválido' : ''; return; }
        if (byPhase) {
          const sum = PHASES.reduce((s, ph) => s + (Number(ui.percents[ph.id]) || 0), 0);
          if (sum !== 100) { info.textContent = `os percentuais somam ${sum}%; precisam somar 100%`; return; }
          const subs = e.tasks.filter((x) => x.subtask);
          const r = splitByPercent(t, subs.map((x) => x.phase), ui.percents, { cap: Infinity });
          info.textContent = subs.map((x, i) => `${x.key} ${formatDuration(r.minutes[i] || 0)}`).join(' · ');
          return;
        }
        const p = Math.min(Math.max(Number(pct.value) || 0, 0), 100);
        const r = splitTotal(t, p);
        info.textContent = `Análise ${formatDuration(r.analise || 0)} · Implementação ${formatDuration(r.implementacao || 0)}`;
      };
      total.addEventListener('input', update);
      pct.addEventListener('input', update);
      update();
      body = el('div', {},
        el('div', { class: 'task-row' }, el('label', { class: 'inline' }, 'Dia do apontamento', day), el('label', { class: 'inline' }, 'Total', total), ...(byPhase ? pcts : [el('label', { class: 'inline' }, '% Análise', pct)]), info),
        el('div', { class: 'muted' }, 'Até 8h no dia, somando os apontamentos de outras tarefas; a sobra vai para o próximo dia útil.'));
    } else {
      body = el('div', {}, ...e.tasks.map(taskRow));
    }
    return el('div', { class: 'epic-block' }, head, body);
  }));
  updateSummary();
}

// Épico com agrupadora e subtarefas na lista: "Dividir total" usa o percentual por fase.
const splitsByPhase = (e) => (e.groups?.length ?? 0) > 0 && e.tasks.some((t) => t.subtask);
// Épicos que permitem "Dividir um total": com agrupadora, ou com uma tarefa de Análise e uma de Implementação.
const canSplit = (e) => splitsByPhase(e)
  || (e.tasks.filter((t) => t.model === 'analise').length === 1 && e.tasks.filter((t) => t.model === 'implementacao').length === 1);

function readItems() {
  const items = [];
  for (const e of state.epics) {
    const ui = state.ui.get(e.key);
    if (!ui) continue;
    const split = ui.split;
    // Só entra o que está à vista no modo escolhido: em "Dividir um total", só os totais dos épicos;
    // em "Horas por tarefa", só as horas de cada tarefa.
    if (state.mode === 'split' && !split) continue;
    for (const t of e.tasks) {
      if (split) break;
      if (!ui.checked[t.key]) continue;
      const m = parseDuration(ui.hours[t.key]);
      if (!m) throw new Error(`${t.key}: informe as horas (ex.: 1h 30m).`);
      if (ui.perDay[t.key] && m > 480) throw new Error(`${t.key}: no máximo 8h por dia útil.`);
      items.push({ taskKey: t.key, minutes: m, ...(ui.perDay[t.key] ? { perDay: true } : {}) });
    }
    if (split) {
      if (!ui.total) continue;
      const t = parseDuration(ui.total);
      if (!t) throw new Error(`${e.key}: total de horas inválido.`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ui.day ?? '')) throw new Error(`${e.key}: informe o dia do apontamento.`);
      if (splitsByPhase(e)) {
        const sum = PHASES.reduce((s, ph) => s + (Number(ui.percents[ph.id]) || 0), 0);
        if (sum !== 100) throw new Error(`${e.key}: os percentuais por fase precisam somar 100%.`);
        const subs = e.tasks.filter((x) => x.subtask);
        const r = splitByPercent(t, subs.map((x) => x.phase), ui.percents, { cap: Infinity });
        subs.forEach((x, i) => { if (r.minutes[i]) items.push({ taskKey: x.key, minutes: r.minutes[i], startDate: ui.day }); });
        continue;
      }
      const r = splitTotal(t, Math.min(Math.max(Number(ui.pct) || 0, 0), 100));
      const byModel = Object.fromEntries(e.tasks.filter((x) => x.model === 'analise' || x.model === 'implementacao').map((x) => [x.model, x.key]));
      if (r.analise && byModel.analise) items.push({ taskKey: byModel.analise, minutes: r.analise, startDate: ui.day });
      if (r.implementacao && byModel.implementacao) items.push({ taskKey: byModel.implementacao, minutes: r.implementacao, startDate: ui.day });
    }
  }
  const lu = state.looseUi;
  for (const t of state.loose) {
    if (!lu.checked[t.key]) continue;
    if (!t.available) throw new Error(`${t.key}: ${t.error}`);
    const m = parseDuration(lu.hours[t.key]);
    if (!m) throw new Error(`${t.key}: informe as horas (ex.: 1h 30m).`);
    if (lu.perDay[t.key] && m > 480) throw new Error(`${t.key}: no máximo 8h por dia útil.`);
    items.push({ taskKey: t.key, minutes: m, ...(lu.perDay[t.key] ? { perDay: true } : {}) });
  }
  if (!items.length) throw Object.assign(new Error(state.mode === 'split' ? 'Informe o total de ao menos um épico.' : 'Marque ao menos uma tarefa e informe as horas.'), { empty: true });
  return items;
}

// ---------- resumo do rodapé e etapas ----------
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Etapa atual: 1 até haver o que apontar, 2 com horas informadas, 3 com a prévia aberta.
function setStep(n) {
  for (const i of [1, 2, 3]) {
    const li = $(`stepInd${i}`);
    li.classList.toggle('done', i < n);
    if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
}

// Linha do rodapé: tarefas, horas e dias úteis do que será enviado na prévia, com um aviso
// quando falta algo (as mesmas mensagens da validação) ou quando o total passa do limite por dia.
function updateSummary() {
  const sum = $('stepSummary');
  const warn = $('stepWarn');
  let items;
  try { items = readItems(); } catch (e) {
    sum.textContent = 'Nada para apontar ainda';
    // Sem nada marcado ainda não é erro: o aviso só aparece quando algo informado está incompleto.
    warn.textContent = e.empty ? '' : e.message;
    setStep($('previewPanel').hidden ? 1 : 3);
    return;
  }
  const days = periodBusinessDays();
  const minutesOf = (i) => (i.perDay ? i.minutes * days : i.minutes);
  const total = items.reduce((s, i) => s + minutesOf(i), 0);
  const tasks = new Set(items.map((i) => i.taskKey)).size;
  sum.textContent = `${plural(tasks, 'tarefa', 'tarefas')} · ${formatDuration(total)} em ${plural(days, 'dia útil', 'dias úteis')}`;
  const limit = parseDuration($('dailyLimit').value);
  const from = $('from').value;
  const to = $('to').value;
  // Itens com "Dia do apontamento" (Dividir um total) seguem o próprio dia; os demais vão no período.
  const inPeriod = items.filter((i) => !i.startDate).reduce((s, i) => s + minutesOf(i), 0);
  let msg = '';
  if (!limit) msg = 'Limite por dia inválido (ex.: 8h).';
  else if (!from || !to) msg = 'Informe o período (De e Até).';
  else if (to < from) msg = 'O fim do período é antes do início.';
  else if (inPeriod && !days) msg = 'O período não tem dias úteis.';
  else if (inPeriod > days * limit) msg = `Passa do limite de ${formatDuration(limit)} por dia: ${formatDuration(inPeriod)} para ${plural(days, 'dia útil', 'dias úteis')} (cabem ${formatDuration(days * limit)}).`;
  warn.textContent = msg;
  setStep($('previewPanel').hidden ? 2 : 3);
}

// ---------- prévia ----------
function taskInfo(key) {
  for (const e of state.epics) for (const t of e.tasks) if (t.key === key) return { task: t, epic: e };
  const l = state.loose.find((t) => t.key === key);
  if (l) return { task: { ...l, model: 'avulsa' }, epic: null };
  return null;
}

function renderPreview(extra = {}) {
  $('previewPanel').hidden = false;
  $('btnAi').hidden = !state.aiEnabled;
  const totals = new Map();
  for (const x of state.entries) totals.set(x.taskKey, (totals.get(x.taskKey) ?? 0) + x.minutes);
  $('summary').textContent = state.entries.length
    ? `${state.entries.length} lançamento(s): ` + [...totals].map(([k, m]) => `${k} ${formatDuration(m)}`).join(' · ')
    : 'Nenhum lançamento na prévia.';
  if (extra.unallocated !== undefined) {
    $('unallocated').hidden = !extra.unallocated.length;
    $('unallocated').textContent = extra.unallocated.length
      ? 'Sem horário livre no período para: ' + extra.unallocated.map((u) => (u.date ? `${u.taskKey} faltaram ${formatDuration(u.minutes)} em ${u.date.split('-').reverse().join('/')}` : `${u.taskKey} ${formatDuration(u.minutes)}`)).join(', ') + '. Aumente o período ou o expediente, ou ajuste as batidas desses dias.'
      : '';
  }
  if (extra.transitions !== undefined) {
    $('transitions').textContent = extra.transitions.length
      ? 'Mudança de status ao confirmar: ' + extra.transitions.map((t) => `${t.key}: ${t.from} → ${t.to}`).join(' · ')
      : 'Nenhuma mudança de status prevista.';
  }
  $('previewRows').replaceChildren(...state.entries.map((x, i) => {
    const info = taskInfo(x.taskKey);
    const comment = el('input', { value: x.comment ?? '', maxLength: 1000, class: 'comment', disabled: state.busy || x.result });
    comment.addEventListener('input', () => { x.comment = comment.value; });
    const remove = el('button', { class: 'link', disabled: state.busy || Boolean(x.result), title: 'Remover lançamento' }, 'remover');
    remove.addEventListener('click', () => { state.entries.splice(i, 1); renderPreview(); });
    const result = x.result
      ? (x.result.status === 'created' ? el('span', { class: 'ok' }, 'gravado') : el('span', { class: 'bad' }, `erro — ${x.result.error}`))
      : '';
    return el('tr', {},
      el('td', {}, info ? link(x.taskKey, info.task.url) : x.taskKey, info ? ` ${info.task.label ?? MODEL_LABEL[info.task.model]}` : ''),
      el('td', {}, x.date.split('-').reverse().join('/')),
      el('td', {}, x.start),
      el('td', {}, formatDuration(x.minutes)),
      el('td', { class: 'wrap' }, comment),
      el('td', {}, remove),
      el('td', { class: 'wrap' }, result));
  }));
  $('btnSubmit').disabled = state.busy || !state.entries.some((x) => !x.result);
  $('btnAi').disabled = state.busy || !state.entries.length;
  setStep(3);
}

function setBusy(b) {
  state.busy = b;
  $('btnPreview').disabled = b;
  if (!$('previewPanel').hidden) renderPreview();
}

async function preview() {
  showError('');
  let body;
  try { body = { items: readItems(), from: $('from').value, to: $('to').value, schedule: readSchedule() }; } catch (e) { return showError(e.message); }
  setBusy(true);
  try {
    const r = await api('/api/worklog/preview', body);
    state.entries = r.entries.map((x) => ({ ...x }));
    state.busy = false;
    renderPreview({ unallocated: r.unallocated, transitions: r.transitions });
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    $('previewPanel').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  } catch (e) {
    showError(`Não foi possível gerar a prévia: ${e.message}`);
  } finally {
    setBusy(false);
  }
}

async function aiComments() {
  showError('');
  setBusy(true);
  try {
    const pending = state.entries.filter((x) => !x.result);
    const r = await api('/api/worklog/ai-comments', { entries: pending.map(({ taskKey, date, start, minutes, comment }) => ({ taskKey, date, start, minutes, comment })) });
    pending.forEach((x, i) => { x.comment = r.comments[i]; });
  } catch (e) {
    showError(`IA indisponível — mantidas as frases-modelo. ${e.message}`);
  } finally {
    setBusy(false);
  }
}

async function submit() {
  showError('');
  const pending = state.entries.filter((x) => !x.result);
  if (!pending.length) return;
  setBusy(true);
  try {
    const r = await api('/api/worklog/submit', { entries: pending.map(({ taskKey, date, start, minutes, comment }) => ({ taskKey, date, start, minutes, comment })) });
    r.results.forEach((res) => { pending[res.index].result = res; });
    // As horas já gravadas saem dos campos: gerar nova prévia (para refazer o que falhou)
    // não pode apontar de novo o que já está no Jira.
    const savedTasks = new Set(r.results.filter((x) => x.status === 'created').map((x) => pending[x.index].taskKey));
    for (const e of state.epics) {
      const ui = state.ui.get(e.key);
      if (!ui || !e.tasks.some((t) => savedTasks.has(t.key))) continue;
      if (ui.split) ui.total = '';
      for (const t of e.tasks) if (savedTasks.has(t.key)) { ui.hours[t.key] = ''; ui.checked[t.key] = false; }
    }
    const moved = r.transitions.filter((t) => t.status === 'moved').map((t) => `${t.key}: ${t.from} → ${t.to}`);
    const failed = r.transitions.filter((t) => t.status === 'error').map((t) => `${t.key}: ${t.error}`);
    $('transitions').textContent = [moved.length ? `Status alterado: ${moved.join(' · ')}` : 'Nenhum status alterado.', failed.length ? `Falha ao mudar status: ${failed.join(' · ')}` : ''].filter(Boolean).join(' ');
    const errors = r.results.filter((x) => x.status === 'error').length;
    if (errors) showError(`${errors} lançamento(s) não foram gravados. Veja a coluna Resultado. As horas já gravadas foram retiradas dos campos; para refazer só o que falhou, informe essas horas e gere a prévia de novo.`);
    await loadTasks();
  } catch (e) {
    showError(e.status === 409 ? `${e.message}` : `Falha ao gravar: ${e.message}. Se foi falha de rede, confira no Jira antes de tentar de novo.`);
  } finally {
    setBusy(false);
  }
}

async function loadTasks() {
  try {
    const r = await api('/api/worklog/tasks');
    state.allEpics = r.epics.filter((e) => e.tasks.length);
    // Para apontar, só tarefas de apoio Em Execução ou Aberto; as demais ficam no lembrete.
    ({ epics: state.epics, hidden: state.hidden } = onlyWorkable(state.allEpics));
    state.aiEnabled = r.aiEnabled;
  } catch (e) {
    state.epics = [];
    state.allEpics = [];
    state.hidden = [];
    showError(`Não foi possível carregar as tarefas: ${e.message}`);
  }
  renderEpics();
}

// ---------- outras tarefas (avulsas) e favoritos ----------
function looseMsg(text, bad = false) {
  $('looseMsg').textContent = text;
  $('looseMsg').className = bad ? 'bad' : 'muted';
}

function renderLoose() {
  const box = $('looseList');
  if (!state.loose.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Nenhuma tarefa avulsa. Informe a chave acima; marque a estrela para guardar nos favoritos.'));
    updateSummary();
    return;
  }
  box.replaceChildren(...state.loose.map((t) => {
    const c = hoursControls(state.looseUi, t.key);
    const star = el('button', { class: 'icon', title: t.favorite ? 'Tirar dos favoritos' : 'Guardar nos favoritos', 'aria-pressed': String(Boolean(t.favorite)) }, el('span', { class: t.favorite ? 'i i-star-fill' : 'i i-star', 'aria-hidden': 'true' }));
    star.addEventListener('click', () => toggleFavorite(t));
    const remove = el('button', { class: 'icon', title: 'Tirar da lista (não mexe nos favoritos)', 'aria-label': 'Tirar da lista' }, el('span', { class: 'i i-x', 'aria-hidden': 'true' }));
    remove.addEventListener('click', () => { state.loose = state.loose.filter((x) => x !== t); delete state.looseUi.checked[t.key]; renderLoose(); });
    if (!t.available) c.check.disabled = true;
    return el('div', { class: `task-row${t.available ? '' : ' unavailable'}` },
      c.check,
      el('span', { class: 'task-name' }, t.url ? link(t.key, t.url) : t.key, t.summary ? ` - ${t.summary}` : ''),
      t.status ? el('span', { class: 'badge' }, t.status) : null,
      ...(t.available ? c.rest : [el('span', { class: 'bad' }, t.error)]),
      star, remove);
  }));
  updateSummary();
}

async function addLoose() {
  const key = $('looseKey').value.trim().toUpperCase();
  if (!key) return;
  if (state.loose.some((t) => t.key === key)) { looseMsg(`${key} já está na lista.`); return; }
  if (state.epics.some((e) => e.tasks.some((t) => t.key === key))) { looseMsg(`${key} é uma tarefa de apoio; use a lista acima.`, true); return; }
  const off = state.hidden.find((h) => h.key === key);
  if (off) { looseMsg(`${key} é uma tarefa de apoio em ${off.status}; mude para Em Execução no Jira para apontar nela.`, true); return; }
  $('looseAdd').disabled = true;
  looseMsg('Consultando o Jira…');
  try {
    const { task } = await api(`/api/worklog/lookup?key=${encodeURIComponent(key)}`);
    if (!task.available) { looseMsg(task.error, true); return; }
    state.loose.push({ ...task, favorite: false });
    state.looseUi.checked[key] = true;
    $('looseKey').value = '';
    looseMsg('');
    renderLoose();
    document.getElementById(`hours-${key}`)?.focus();
  } catch (e) {
    looseMsg(e.message, true);
  } finally {
    $('looseAdd').disabled = false;
  }
}

async function toggleFavorite(t) {
  try {
    if (t.favorite) {
      const res = await fetch(`/api/worklog/favorites/${encodeURIComponent(t.key)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    } else await api('/api/worklog/favorites', { key: t.key });
    t.favorite = !t.favorite;
    looseMsg(t.favorite ? `${t.key} guardada nos favoritos.` : `${t.key} saiu dos favoritos.`);
  } catch (e) {
    looseMsg(`Favoritos: ${e.message}`, true);
  }
  renderLoose();
}

async function loadFavorites() {
  try {
    const { favorites } = await api('/api/worklog/favorites');
    for (const f of favorites) if (!state.loose.some((t) => t.key === f.key)) state.loose.push({ ...f, favorite: true });
  } catch (e) {
    looseMsg(`Não foi possível carregar os favoritos: ${e.message}`, true);
  }
  renderLoose();
}

// Período e expediente: De/Até podem vir de "Meus apontamentos" (?from=AAAA-MM-DD&to=AAAA-MM-DD).
function setupPeriodInputs() {
  const q = new URLSearchParams(location.search);
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
  if (ok(q.get('from')) && ok(q.get('to')) && q.get('from') <= q.get('to')) {
    $('from').value = q.get('from');
    $('to').value = q.get('to');
    refreshHolidays();
  }
  for (const id of ['from', 'to']) $(id).addEventListener('change', () => { refreshHolidays(); renderEpics(); });
}

// ---------- modo do passo 1 ----------
function syncMode() {
  state.mode = $('modeSplit').checked ? 'split' : 'tasks';
  $('helpTasks').hidden = state.mode !== 'tasks';
  $('helpSplit').hidden = state.mode !== 'split';
}

function setupMode() {
  for (const id of ['modeTasks', 'modeSplit']) $(id).addEventListener('change', () => { syncMode(); renderEpics(); });
  // O navegador pode restaurar o rádio marcado ao voltar para a página.
  syncMode();
  // Qualquer campo dos passos 1 e 2 atualiza o resumo do rodapé (os ouvintes dos próprios campos rodam antes).
  for (const ev of ['input', 'change']) {
    for (const id of ['hoursPanel', 'periodPanel']) $(id).addEventListener(ev, updateSummary);
  }
}

// ---------- abas: Lançar horas / Automáticos ----------
const TABS = [
  { tab: 'tabBtnLancar', panel: 'tabLancar', name: 'lancar', hash: '' },
  { tab: 'tabBtnAuto', panel: 'tabAuto', name: 'automaticos', hash: '#automaticos' },
];

function selectTab(name, { focus = false, remember = true } = {}) {
  const current = TABS.find((t) => t.name === name) ?? TABS[0];
  for (const t of TABS) {
    const on = t === current;
    $(t.tab).setAttribute('aria-selected', String(on));
    $(t.tab).tabIndex = on ? 0 : -1;
    $(t.panel).hidden = !on;
  }
  if (focus) $(current.tab).focus();
  if (remember) { try { localStorage.setItem(TAB_KEY, current.name); } catch { /* sem storage */ } }
  if (location.hash !== current.hash) history.replaceState(null, '', location.pathname + location.search + current.hash);
}

function setupTabs() {
  TABS.forEach((t, i) => {
    $(t.tab).addEventListener('click', () => selectTab(t.name));
    $(t.tab).addEventListener('keydown', (ev) => {
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[ev.key];
      if (next === undefined) return;
      ev.preventDefault();
      selectTab(TABS[(next + TABS.length) % TABS.length].name, { focus: true });
    });
  });
  window.addEventListener('hashchange', () => selectTab(location.hash === '#automaticos' ? 'automaticos' : 'lancar'));
  // #automaticos abre essa aba; um período vindo de "Meus apontamentos" (?from&to) abre Lançar horas;
  // sem nada disso, a última aba usada.
  const q = new URLSearchParams(location.search);
  if (location.hash === '#automaticos') return selectTab('automaticos');
  if (q.has('from') || q.has('to')) return selectTab('lancar', { remember: false });
  let saved = null;
  try { saved = localStorage.getItem(TAB_KEY); } catch { /* sem storage */ }
  selectTab(saved === 'automaticos' ? 'automaticos' : 'lancar', { remember: false });
}

async function init() {
  setupTabs();
  setupMode();
  const config = await api('/api/config').catch(() => ({}));
  $('baseUrl').textContent = config.baseUrl ?? '';
  $('user').textContent = config.email ?? '';
  $('tokenBadge').textContent = config.tokenConfigured ? 'Token OK' : 'Token ausente';
  $('tokenBadge').className = 'badge ' + (config.tokenConfigured ? 'ok' : 'bad');
  $('tokenBanner').hidden = Boolean(config.tokenConfigured);
  loadSchedule();
  $('btnPreview').addEventListener('click', preview);
  $('btnAi').addEventListener('click', aiComments);
  $('btnSubmit').addEventListener('click', submit);
  setupPeriodInputs();
  updateSummary();
  $('looseAdd').addEventListener('click', addLoose);
  $('looseKey').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') addLoose(); });
  if (config.tokenConfigured) setupAuto();
  if (config.tokenConfigured) await Promise.all([loadTasks(), loadFavorites()]);
}

init();
