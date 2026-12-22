// Tela "Quebra de atividade": busca as subtarefas com muitas horas, prévia da quebra de cada marcada
// (conversão em Tarefa de apoio, subtarefas novas e divisão dos apontamentos) e a gravação. Texto do Jira só por textContent.
const $ = (id) => document.getElementById(id);
const PREFS = 'quebra.filtros';
const SIZES = ['P', 'M', 'G', 'Hora'];
const state = { items: [], picked: new Set(), loading: false, hidden: new Set() };
// Filtro de status: os marcados saem da lista (e da seleção); o resto aparece.
const visible = () => state.items.filter((i) => !state.hidden.has(i.status));
function savePrefs() {
  try { localStorage.setItem(PREFS, JSON.stringify({ minHours: $('minHours').value, parts: $('parts').value, hiddenStatus: [...state.hidden] })); } catch { /* sem armazenamento */ }
}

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
const hours = (min) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
const br = (d) => d.split('-').reverse().join('/');

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({ error: `Resposta inválida do app (HTTP ${res.status})` }));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}
function showError(msg, id = 'errorBox') {
  $(id).textContent = msg ?? '';
  $(id).hidden = !msg;
}
const partsValue = () => Number($('parts').value);

// ---------- lista ----------
async function search() {
  showError('');
  state.loading = true;
  state.picked.clear();
  $('items').replaceChildren(el('tr', {}, el('td', { colSpan: 9, class: 'muted' }, 'Buscando no Jira…')));
  renderPicked();
  try {
    const r = await api(`/api/split/candidates?minHours=${encodeURIComponent($('minHours').value)}`);
    state.items = r.items;
    $('truncatedNote').hidden = !r.truncated;
  } catch (e) {
    state.items = [];
    showError(e.message);
  } finally {
    state.loading = false;
    render();
  }
}

function renderStatusFilter() {
  const statuses = [...new Set([...state.items.map((i) => i.status), ...state.hidden])].filter(Boolean).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  $('statusFilter').hidden = !statuses.length;
  $('statusBoxes').replaceChildren(...statuses.map((s) => {
    const n = state.items.filter((i) => i.status === s).length;
    const box = el('input', { type: 'checkbox', checked: state.hidden.has(s) });
    box.addEventListener('change', () => {
      if (box.checked) state.hidden.add(s); else state.hidden.delete(s);
      savePrefs();
      render();
    });
    return el('label', { class: 'inline' }, box, ` ${s} (${n})`);
  }));
}

function render() {
  renderStatusFilter();
  for (const k of [...state.picked]) if (!visible().some((i) => i.key === k)) state.picked.delete(k);
  const list = visible();
  const hiddenCount = state.items.length - list.length;
  $('count').textContent = state.loading ? '' : `${list.length} ${list.length === 1 ? 'subtarefa' : 'subtarefas'}${hiddenCount ? ` (${hiddenCount} oculta${hiddenCount === 1 ? '' : 's'} pelo filtro de status)` : ''}`;
  if (!list.length) {
    $('items').replaceChildren(el('tr', {}, el('td', { colSpan: 9, class: 'muted' }, state.items.length ? 'Todas as subtarefas encontradas estão ocultas pelo filtro de status.' : 'Nenhuma subtarefa com essas horas.')));
    renderPicked();
    return;
  }
  $('items').replaceChildren(...list.map((i) => {
    const box = el('input', { type: 'checkbox', checked: state.picked.has(i.key), ariaLabel: `Marcar ${i.key}` });
    box.addEventListener('change', () => { if (box.checked) state.picked.add(i.key); else state.picked.delete(i.key); renderPicked(); });
    return el('tr', {},
      el('td', {}, box), el('td', {}, link(i.key, i.url)), el('td', { class: 'wrap' }, i.summary, i.resume ? el('span', { class: 'tk-note' }, ' · quebra interrompida') : null), el('td', {}, i.status),
      el('td', {}, i.direct || i.resume ? '—' : i.parent ?? '—'), el('td', {}, i.epic ?? '—'),
      el('td', { title: i.catLabel }, i.cat ?? '—'), el('td', {}, i.size ?? '—'), el('td', { class: 'mono' }, hours(i.timeSpentMin)));
  }));
  renderPicked();
}

function renderPicked() {
  const n = state.picked.size;
  $('picked').textContent = n ? `${n} ${n === 1 ? 'subtarefa marcada' : 'subtarefas marcadas'}.` : 'Nenhuma subtarefa marcada.';
  $('btnPreview').disabled = !n;
  $('checkAll').checked = n > 0 && n === visible().length;
}

// ---------- prévia e quebra ----------
// sp: { rows: [{ key, parts, cat, size }], preview, result, busy }
let sp = null;

async function openPreview() {
  const parts = partsValue();
  if (!Number.isInteger(parts) || parts < 2 || parts > 20) { showError('Subtarefas por tarefa: de 2 a 20.'); return; }
  sp = { rows: state.items.filter((i) => state.picked.has(i.key)).map((i) => ({ key: i.key, parts, cat: '', size: '' })), preview: null, result: null, busy: false };
  $('splitDialog').showModal();
  await loadPreview();
}

const bodyItems = () => sp.rows.map((r) => ({ key: r.key, parts: r.parts, ...(r.cat ? { cat: r.cat } : {}), ...(r.size ? { size: r.size } : {}) }));

async function loadPreview() {
  sp.busy = true;
  showError('', 'spError');
  renderDialog();
  try {
    sp.preview = await api('/api/split/preview', { items: bodyItems() });
  } catch (e) {
    showError(e.message, 'spError');
  } finally {
    sp.busy = false;
    renderDialog();
  }
}

function controls(row, preview) {
  const orig = state.items.find((i) => i.key === row.key);
  const p = { cat: preview?.cat ?? orig?.cat, size: preview?.size ?? orig?.size };
  const parts = el('input', { type: 'number', min: 2, max: 20, step: 1, value: row.parts, ariaLabel: `Subtarefas de ${row.key}` });
  parts.addEventListener('change', () => { row.parts = Number(parts.value); });
  const cat = el('input', { type: 'text', class: 'short mono', value: row.cat || p.cat || '', placeholder: 'CAT-nnn', ariaLabel: `CAT das subtarefas de ${row.key}` });
  cat.addEventListener('change', () => { row.cat = cat.value.trim(); });
  const size = el('select', { ariaLabel: `Tamanho das subtarefas de ${row.key}` }, ...SIZES.map((s) => el('option', { value: s, selected: (row.size || p.size) === s }, s)));
  if (!(row.size || p.size)) size.prepend(el('option', { value: '', selected: true }, 'Escolha'));
  size.addEventListener('change', () => { row.size = size.value; });
  return el('div', { class: 'actions' },
    el('label', { class: 'inline' }, 'Subtarefas ', parts),
    el('label', { class: 'inline' }, 'CAT ', cat),
    el('label', { class: 'inline' }, 'Tamanho ', size));
}

function renderDialog() {
  const body = $('spBody');
  const go = $('spGo');
  if (sp.result) {
    go.hidden = true;
    $('spRefresh').hidden = true;
    $('spCancel').textContent = 'Fechar';
    body.replaceChildren(...sp.result.results.map((r) => el('div', { class: 'stack' },
      el('h3', {}, r.key, ' — ', el('span', { class: r.status === 'done' ? 'ok' : 'bad' }, r.status === 'done' ? 'quebrada' : r.status === 'partial' ? (r.converted ? 'convertida, com avisos' : 'quebrada com avisos') : 'não quebrada')),
      r.subtasks?.length ? el('p', {}, 'Subtarefas: ', ...r.subtasks.flatMap((s, k) => [k ? ', ' : '', link(s.key, s.url)]), ` · ${r.moved} ${r.moved === 1 ? 'apontamento movido' : 'apontamentos movidos'}`) : null,
      r.errors?.length ? el('ul', {}, ...r.errors.map((e) => el('li', { class: 'bad' }, e))) : null)));
    return;
  }
  go.hidden = false;
  $('spRefresh').hidden = false;
  $('spCancel').textContent = 'Cancelar';
  if (!sp.preview) {
    body.replaceChildren(el('p', { class: 'muted' }, sp.busy ? 'Lendo as subtarefas e os apontamentos no Jira…' : ''));
    go.disabled = true;
    return;
  }
  const byKey = new Map(sp.preview.items.map((p) => [p.key, p]));
  const ok = sp.preview.items.filter((p) => !p.error);
  body.replaceChildren(
    el('p', {}, 'Confira cada tarefa. Mudou a quantidade, o CAT ou o Tamanho? Clique em Atualizar prévia antes de confirmar.'),
    ...sp.rows.map((row) => {
      const p = byKey.get(row.key);
      const head = el('h3', {}, p?.url ? link(row.key, p.url) : row.key, p?.summary ? ` — ${p.summary}` : '');
      if (!p || p.error) return el('div', { class: 'stack' }, head, controls(row, p), el('p', { class: 'bad' }, p?.error ?? 'Sem prévia.'));
      return el('div', { class: 'stack' }, head, controls(row, p),
        el('p', {}, p.resume
          ? `Quebra interrompida: o app completa o que faltar (pai ${p.epic ?? 'sem épico'}, CAT-87), cria as subtarefas em Em Execução e move os apontamentos.`
          : p.direct ? `Vira Tarefa de apoio (troca o CAT para CAT-87)${p.epic ? ` e continua no épico ${p.epic}` : ', sem épico'}. Subtarefas novas em Em Execução.`
          : `Vira Tarefa de apoio (CAT-87)${p.epic ? ` com pai ${p.epic}` : ' sem épico'}, saindo de ${p.parent ?? '—'}. Subtarefas novas em Em Execução.`),
        el('p', { class: 'muted' }, `Status ${p.status} · ${hours(p.mineMin)} seus para mover`, p.othersMin ? el('span', { class: 'tk-note' }, ` · ${hours(p.othersMin)} de outras pessoas ficam na agrupadora`) : ''),
        p.cut ? el('p', { class: 'tk-note' }, 'Há menos apontamentos do que subtarefas: os maiores serão divididos em horários seguidos, com o mesmo comentário.') : null,
        el('table', { class: 'items' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Subtarefa'), el('th', {}, 'Horas'), el('th', {}, 'Apontamentos'), el('th', {}, 'Período'))),
          el('tbody', {}, ...p.parts.map((x) => el('tr', {},
            el('td', { class: 'wrap' }, x.summary), el('td', { class: 'mono' }, hours(x.minutes)), el('td', {}, String(x.count)),
            el('td', {}, x.from === x.to ? br(x.from) : `${br(x.from)} a ${br(x.to)}`))))));
    }));
  go.disabled = sp.busy || !ok.length;
  go.textContent = sp.busy ? 'Aguarde (a conversão leva alguns segundos por subtarefa)…' : ok.length ? `Quebrar ${ok.length} ${ok.length === 1 ? 'subtarefa' : 'subtarefas'}` : 'Confirmar';
}

async function confirmSplit() {
  const ok = new Set(sp.preview.items.filter((p) => !p.error).map((p) => p.key));
  const items = bodyItems().filter((i) => ok.has(i.key));
  sp.busy = true;
  showError('', 'spError');
  renderDialog();
  try {
    sp.result = await api('/api/split/run', { items });
  } catch (e) {
    showError(e.message, 'spError');
  } finally {
    sp.busy = false;
    renderDialog();
  }
}

// ---------- início ----------
async function init() {
  const config = await api('/api/config').catch(() => ({}));
  $('baseUrl').textContent = config.baseUrl ?? '';
  $('tokenBadge').textContent = config.tokenConfigured ? 'Token OK' : 'Token ausente';
  $('tokenBadge').className = 'badge ' + (config.tokenConfigured ? 'ok' : 'bad');
  $('tokenBanner').hidden = Boolean(config.tokenConfigured);
  $('user').textContent = config.email ?? '';
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS) ?? '{}');
    if (saved.minHours) $('minHours').value = saved.minHours;
    if (saved.parts) $('parts').value = saved.parts;
    if (Array.isArray(saved.hiddenStatus)) state.hidden = new Set(saved.hiddenStatus.filter((s) => typeof s === 'string'));
  } catch { /* sem armazenamento */ }
  const save = savePrefs;
  $('minHours').addEventListener('change', save);
  $('parts').addEventListener('change', save);
  $('btnSearch').addEventListener('click', search);
  $('checkAll').addEventListener('change', () => {
    if ($('checkAll').checked) visible().forEach((i) => state.picked.add(i.key)); else state.picked.clear();
    render();
  });
  $('btnPreview').addEventListener('click', openPreview);
  $('spRefresh').addEventListener('click', loadPreview);
  $('spGo').addEventListener('click', confirmSplit);
  $('spCancel').addEventListener('click', () => {
    $('splitDialog').close();
    if (sp?.result) search();
  });
}
init();
