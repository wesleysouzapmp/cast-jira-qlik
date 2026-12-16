// Tela "Mudar status": árvore dos itens atribuídos (épico → tarefas → subtarefas), mudança de um item
// pelo seletor da linha ou de vários marcados, sempre com prévia do caminho antes de gravar.
// Texto vindo do Jira entra sempre por textContent.
const $ = (id) => document.getElementById(id);
const PREFS = 'status.filters';
const state = {
  items: [], statuses: {}, collapsed: new Set(), picked: new Set(), results: new Map(),
  filters: { project: '', type: '', status: '' },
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

// ---------- árvore ----------
const walk = (list, fn, depth = 0) => list.forEach((n) => { fn(n, depth); walk(n.children, fn, depth + 1); });
const allNodes = () => { const out = []; walk(state.items, (n) => out.push(n)); return out; };
const byKey = () => new Map(allNodes().map((n) => [n.key, n]));
const statusesOf = (n) => state.statuses[`${n.project}:${n.typeId}`] ?? [];
const isDone = (n) => n.category === 'done' || /^(conclu|cancel)/i.test(n.status);
// Combina: pode mudar (seu ou abaixo de um item seu), aparece pelo filtro de concluídas e pelos filtros.
const matches = (n) => n.editable
  && ($('includeDone').checked || !isDone(n))
  && (!state.filters.project || n.project === state.filters.project)
  && (!state.filters.type || n.type === state.filters.type)
  && (!state.filters.status || n.status === state.filters.status);
// Filtros escolhem os itens de cima; abaixo de um item que combina, vêm todos os filhos e netos
// (drilldown), qualquer tipo e status (os concluídos só com "Mostrar concluídas"). Item que não entra
// mas tem descendente que entra aparece em cinza, como contexto.
// Devolve { visible: Set, own: Set } (own = pode marcar e mudar).
function scope() {
  const visible = new Set();
  const own = new Set();
  const showDone = $('includeDone').checked;
  const visit = (n, under) => {
    const mine = matches(n) || (under && n.editable && (showDone || !isDone(n)));
    if (mine) own.add(n.key);
    let any = mine;
    for (const c of n.children) if (visit(c, under || matches(n))) any = true;
    if (any) visible.add(n.key);
    return any;
  };
  state.items.forEach((n) => visit(n, false));
  return { visible, own };
}

function fillFilter(id, values, current) {
  const sel = $(id);
  sel.replaceChildren(el('option', { value: '' }, 'Todos'), ...values.map((v) => el('option', { value: v, selected: v === current }, v)));
  if (current && !values.includes(current)) sel.append(el('option', { value: current, selected: true }, current));
}

function renderFilters() {
  const mine = allNodes().filter((n) => n.editable);
  const uniq = (f) => [...new Set(mine.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fillFilter('fProject', uniq((n) => n.project), state.filters.project);
  fillFilter('fType', uniq((n) => n.type), state.filters.type);
  fillFilter('fStatus', uniq((n) => n.status), state.filters.status);
}

function render() {
  renderFilters();
  const { visible, own: owned } = scope();
  const tbody = $('items');
  const rows = [];
  let shown = 0;
  const add = (n, depth) => {
    if (!visible.has(n.key)) return;
    const own = owned.has(n.key);
    if (own) shown++;
    const box = el('input', { type: 'checkbox', checked: state.picked.has(n.key), disabled: !own, 'aria-label': `Marcar ${n.key}` });
    box.addEventListener('change', () => { box.checked ? state.picked.add(n.key) : state.picked.delete(n.key); renderBatch(); });
    const open = !state.collapsed.has(n.key);
    const hasKids = n.children.some((c) => visible.has(c.key));
    const toggle = hasKids
      ? el('button', { class: 'tree-toggle', title: open ? 'Recolher' : 'Expandir', 'aria-expanded': String(open) }, el('span', { class: 'i i-chevron', 'aria-hidden': 'true' }))
      : el('span', { class: 'tree-toggle' });
    if (hasKids) toggle.addEventListener('click', () => { open ? state.collapsed.add(n.key) : state.collapsed.delete(n.key); render(); });
    const options = statusesOf(n).filter((s) => s.name !== n.status);
    const pick = el('select', { disabled: !own || !options.length, 'aria-label': `Mudar status de ${n.key}` },
      el('option', { value: '' }, options.length ? 'Mudar para…' : '—'), ...options.map((s) => el('option', { value: s.name }, s.name)));
    pick.addEventListener('change', () => { if (pick.value) openPreview(expand([n.key]), pick.value); pick.value = ''; });
    const cls = n.level >= 1 ? 'tree-root' : 'tree-child';
    const why = own ? '' : n.editable ? 'Concluído ou fora dos filtros (aparece por causa dos itens abaixo)' : 'Item de outra pessoa (só contexto)';
    rows.push(el('tr', { class: `${cls}${own ? '' : ' dim'}`, title: why },
      el('td', {}, box),
      el('td', { class: 'nowrap' }, el('span', { class: `indent depth-${Math.min(depth, 4)}` }), toggle, link(n.key, n.url)),
      el('td', {}, n.type),
      el('td', {}, n.status),
      el('td', { class: 'wrap', title: n.summary }, n.summary, n.editable && !n.mine ? el('span', { class: 'muted' }, ' · de outra pessoa') : null),
      el('td', {}, pick),
      el('td', { class: 'wrap' }, ...resultCell(n.key))));
    if (open) n.children.forEach((c) => add(c, depth + 1));
  };
  state.items.forEach((n) => add(n, 0));
  const total = allNodes().filter((n) => n.editable).length;
  $('count').textContent = shown === total ? `${total} ${total === 1 ? 'item' : 'itens'}` : `${shown} de ${total} itens`;
  tbody.replaceChildren(...(rows.length ? rows : [el('tr', {}, el('td', { colSpan: 7, class: 'muted' }, total ? 'Nenhum item com os filtros escolhidos.' : 'Nenhum item atribuído a você.'))]));
  const roots = state.items.filter((n) => visible.has(n.key) && n.children.length);
  $('btnToggleAll').textContent = roots.length && roots.every((n) => state.collapsed.has(n.key)) ? 'Expandir tudo' : 'Recolher tudo';
  renderBatch();
}

function resultCell(key) {
  const r = state.results.get(key);
  if (!r) return [];
  if (r.status === 'moved') return [el('span', { class: 'ok' }, [r.from, ...r.path].join(' → '))];
  if (r.status === 'unchanged') return [el('span', { class: 'muted' }, 'já estava nesse status')];
  return [el('span', { class: 'bad' }, `erro — ${r.error}`)];
}

// Barra dos marcados: status de destino = os status dos tipos marcados (com quantos itens têm cada um).
// Com "Incluir os filhos abertos": os itens escolhidos mais os filhos e netos abertos que podem mudar.
function expand(keys) {
  if (!$('withChildren').checked) return [...keys];
  const nodes = byKey();
  const out = new Set(keys);
  const add = (n) => n.children.forEach((c) => { if (c.editable && !isDone(c)) out.add(c.key); add(c); });
  for (const k of keys) if (nodes.get(k)) add(nodes.get(k));
  return [...out];
}

function renderBatch() {
  const nodes = byKey();
  for (const k of [...state.picked]) if (!nodes.get(k)?.editable) state.picked.delete(k);
  const marked = state.picked.size;
  const picked = expand([...state.picked]).map((k) => nodes.get(k)).filter(Boolean);
  const extra = picked.length - marked;
  $('picked').textContent = marked ? `${marked} ${marked === 1 ? 'item marcado' : 'itens marcados'}${extra ? ` (+${extra} ${extra === 1 ? 'filho aberto' : 'filhos abertos'})` : ''}` : 'Nenhum item marcado.';
  const count = new Map();
  for (const n of picked) for (const s of statusesOf(n)) count.set(s.name, (count.get(s.name) ?? 0) + 1);
  const sel = $('batchTarget');
  const keep = sel.value;
  sel.replaceChildren(el('option', { value: '' }, 'Escolha o status'),
    ...[...count].map(([name, n]) => el('option', { value: name, selected: name === keep }, n === picked.length ? name : `${name} (${n} de ${picked.length})`)));
  sel.disabled = !picked.length;
  $('btnBatch').disabled = !picked.length || !sel.value;
  const { own: owned } = scope();
  const visibleOwn = allNodes().filter((n) => owned.has(n.key));
  $('checkAll').checked = visibleOwn.length > 0 && visibleOwn.every((n) => state.picked.has(n.key));
}

async function load() {
  showError('');
  try {
    const r = await api('/api/status/tree');
    state.items = r.items;
    state.statuses = r.statuses;
    $('truncatedNote').hidden = !r.truncated;
  } catch (e) {
    state.items = [];
    showError(`Não foi possível carregar os itens: ${e.message}`);
  }
  render();
}

// ---------- prévia e mudança ----------
// ch: { keys, target, preview, result, busy }.
let ch = null;

async function openPreview(keys, target) {
  ch = { keys, target, preview: null, result: null, busy: true };
  showError('', 'chError');
  $('chTitle').textContent = `Mudar para "${target}"`;
  $('changeDialog').showModal();
  renderDialog();
  try {
    ch.preview = await api('/api/status/preview', { keys, target });
  } catch (e) {
    showError(e.message, 'chError');
  } finally {
    ch.busy = false;
    renderDialog();
  }
}

function renderDialog() {
  const body = $('chBody');
  const go = $('chGo');
  const nodes = byKey();
  const label = (key) => { const n = nodes.get(key); return n ? [link(key, n.url), ` — ${n.summary} `] : [key, ' ']; };
  if (ch.result) {
    go.hidden = true;
    $('chCancel').textContent = 'Fechar';
    const fails = ch.result.results.filter((r) => r.status === 'error').length;
    body.replaceChildren(
      el('p', { class: fails ? 'bad' : 'ok' }, fails ? `${fails} ${fails === 1 ? 'item não chegou' : 'itens não chegaram'} a "${ch.target}". Os passos já feitos ficaram no Jira.` : 'Pronto.'),
      el('ul', {}, ...ch.result.results.map((r) => el('li', {}, ...label(r.key),
        r.status === 'moved' ? el('span', { class: 'ok' }, [r.from, ...r.path].join(' → '))
          : r.status === 'unchanged' ? el('span', { class: 'muted' }, 'já estava nesse status')
            : el('span', { class: 'bad' }, `erro — ${r.error}${r.path?.length ? ` (passou por ${r.path.join(' → ')})` : ''}`)))));
    return;
  }
  go.hidden = false;
  $('chCancel').textContent = 'Cancelar';
  if (!ch.preview) {
    body.replaceChildren(el('p', { class: 'muted' }, ch.busy ? 'Lendo os itens no Jira…' : ''));
    go.disabled = true;
    return;
  }
  const items = ch.preview.items;
  const todo = items.filter((i) => !i.error && !i.same);
  body.replaceChildren(
    el('p', {}, 'Caminho previsto de cada item. Onde o app ainda não conhece o fluxo, ele descobre os passos ao mudar (só avança; nunca volta para um status anterior). Os filhos mudam antes do pai; o pai só leva os filhos quando "Incluir os filhos abertos" está marcado.'),
    el('ul', {}, ...items.map((i) => el('li', {}, ...label(i.key),
      i.error ? el('span', { class: 'bad' }, `não muda — ${i.error}`)
        : i.same ? el('span', { class: 'muted' }, `já está em "${ch.target}"`)
          : i.path ? el('span', {}, [i.from, ...i.path].join(' → '))
            : el('span', {}, `${i.from} → … → ${ch.target} `, el('span', { class: 'muted' }, '(caminho a descobrir)'))))));
  go.disabled = ch.busy || !todo.length;
  go.textContent = ch.busy ? 'Mudando…' : todo.length ? `Confirmar ${todo.length} ${todo.length === 1 ? 'item' : 'itens'}` : 'Confirmar';
}

async function confirmChange() {
  const keys = ch.preview.items.filter((i) => !i.error && !i.same).map((i) => i.key);
  ch.busy = true;
  showError('', 'chError');
  renderDialog();
  try {
    ch.result = await api('/api/status/change', { keys, target: ch.target });
    for (const r of ch.result.results) state.results.set(r.key, r);
  } catch (e) {
    showError(e.message, 'chError');
  } finally {
    ch.busy = false;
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
    state.filters = { project: saved.project ?? '', type: saved.type ?? '', status: saved.status ?? '' };
    $('includeDone').checked = saved.includeDone === true;
    $('withChildren').checked = saved.withChildren === true;
  } catch { /* sem armazenamento */ }
  const save = () => { try { localStorage.setItem(PREFS, JSON.stringify({ ...state.filters, includeDone: $('includeDone').checked, withChildren: $('withChildren').checked })); } catch { /* sem armazenamento */ } };
  for (const [id, f] of [['fProject', 'project'], ['fType', 'type'], ['fStatus', 'status']]) {
    $(id).addEventListener('change', () => { state.filters[f] = $(id).value; save(); render(); });
  }
  $('includeDone').addEventListener('change', () => { save(); render(); });
  $('withChildren').addEventListener('change', () => { save(); renderBatch(); });
  $('btnRefresh').addEventListener('click', () => { state.results.clear(); load(); });
  $('btnToggleAll').addEventListener('click', () => {
    const roots = state.items.filter((n) => n.children.length).map((n) => n.key);
    if (!roots.every((k) => state.collapsed.has(k))) roots.forEach((k) => state.collapsed.add(k));
    else roots.forEach((k) => state.collapsed.delete(k));
    render();
  });
  $('checkAll').addEventListener('change', () => {
    const { own: owned } = scope();
    for (const n of allNodes()) if (owned.has(n.key)) $('checkAll').checked ? state.picked.add(n.key) : state.picked.delete(n.key);
    render();
  });
  $('batchTarget').addEventListener('change', () => { $('btnBatch').disabled = !$('batchTarget').value || !state.picked.size; });
  $('btnBatch').addEventListener('click', () => openPreview(expand([...state.picked]), $('batchTarget').value));
  $('chCancel').addEventListener('click', () => $('changeDialog').close());
  $('chGo').addEventListener('click', confirmChange);
  $('changeDialog').addEventListener('cancel', (ev) => { if (ch?.busy) ev.preventDefault(); });
  $('changeDialog').addEventListener('close', () => {
    const done = Boolean(ch?.result);
    ch = null;
    if (done) { state.picked.clear(); load(); }
  });
  await load();
}

init();
