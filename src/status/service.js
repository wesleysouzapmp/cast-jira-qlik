// Tela "Mudar status": árvore dos itens atribuídos ao usuário (épico → tarefas → subtarefas), status
// de cada tipo no projeto, prévia do caminho e a mudança, um passo por vez pelo fluxo do Jira.
// Sem permissão de administrador o Jira só mostra as transições do status atual: o app guarda as que
// vê (workflow) e usa esse mapa para achar caminhos com status intermediários.
import { JiraError } from '../support/service.js';
import { shortestPath, pickStep, MAX_STEPS } from './path.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const BATCH = 100;
const STATUS_TTL_MS = 10 * 60 * 1000;
const FIELDS = ['summary', 'issuetype', 'status', 'project', 'parent', 'assignee'];
const JQL_ALL = 'assignee = currentUser() ORDER BY updated DESC';

const keyNum = (k) => Number(String(k).split('-').pop()) || 0;
const byKey = (a, b) => (a.project === b.project ? keyNum(a.key) - keyNum(b.key) : a.project.localeCompare(b.project));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

function jiraMessage(data) {
  if (!data || typeof data !== 'object') return typeof data === 'string' ? data.slice(0, 200) : '';
  const parts = [...(data.errorMessages ?? []), ...Object.values(data.errors ?? {})];
  return parts.join(' ').slice(0, 300);
}

export function createStatusService({ client, baseUrl, workflow, now = () => Date.now() }) {
  const browse = (key) => `${String(baseUrl).replace(/\/$/, '')}/browse/${key}`;
  const statusCache = new Map(); // projeto → { at, types: Map(typeId → [{ name, category }]) }
  let accountId = null;

  async function call(req, what) {
    const res = await client.call(req);
    if (!res.ok) throw new JiraError(res.status, `${what}: HTTP ${res.status} ${jiraMessage(res.data)}`.trim());
    return res.data;
  }

  async function me() {
    if (!accountId) accountId = (await call({ method: 'GET', path: '/rest/api/3/myself' }, 'Usuário do token')).accountId;
    return accountId;
  }

  const node = (i, mine) => ({
    key: i.key, url: browse(i.key), summary: i.fields?.summary ?? '',
    type: i.fields?.issuetype?.name ?? '', typeId: String(i.fields?.issuetype?.id ?? ''), level: i.fields?.issuetype?.hierarchyLevel ?? 0,
    status: i.fields?.status?.name ?? '', category: i.fields?.status?.statusCategory?.key ?? '',
    project: i.fields?.project?.key ?? String(i.key).split('-')[0], parent: i.fields?.parent?.key ?? null, mine,
  });

  async function bulk(keys, fields = FIELDS) {
    const out = new Map();
    for (const part of chunk([...new Set(keys)], BATCH)) {
      const data = await call({ method: 'POST', path: '/rest/api/3/issue/bulkfetch', body: { issueIdsOrKeys: part, fields } }, 'Leitura dos itens');
      for (const i of data.issues ?? []) out.set(i.key, i);
    }
    return out;
  }

  // Status de cada tipo de item no projeto (GET /project/{key}/statuses; não exige administrador).
  async function projectStatuses(project) {
    const hit = statusCache.get(project);
    if (hit && now() - hit.at < STATUS_TTL_MS) return hit.types;
    const data = await call({ method: 'GET', path: `/rest/api/3/project/${encodeURIComponent(project)}/statuses` }, `Status do projeto ${project}`);
    const types = new Map((Array.isArray(data) ? data : []).map((t) => [String(t.id), (t.statuses ?? []).map((s) => ({ name: s.name, category: s.statusCategory?.key ?? '' }))]));
    statusCache.set(project, { at: now(), types });
    return types;
  }

  // Busca paginada (até MAX_PAGES páginas). Devolve { issues, truncated }.
  async function searchAll(jql, what) {
    const issues = [];
    let nextPageToken;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) return { issues, truncated: true };
      const data = await call({ method: 'POST', path: '/rest/api/3/search/jql', body: { jql, maxResults: PAGE_SIZE, fields: FIELDS, ...(nextPageToken ? { nextPageToken } : {}) } }, what);
      issues.push(...(data.issues ?? []));
      if (!data.nextPageToken || data.isLast === true) return { issues, truncated: false };
      nextPageToken = data.nextPageToken;
    }
  }

  // Árvore: { items: [nó com children], statuses: { 'PROJ:typeId': [{ name, category }] }, truncated }.
  // Base: tudo o que está atribuído ao usuário, em qualquer status. Entram também os filhos e netos
  // desses itens (qualquer status e responsável: épico concluído com tarefa concluída e subtarefa
  // aberta aparece inteiro) e o pai/avô como contexto. editable: atribuído ao usuário ou abaixo de um
  // item dele; mine: atribuído a ele. A tela esconde o que está concluído quando pedido.
  async function tree() {
    const acc = await me();
    const base = await searchAll(JQL_ALL, 'Busca dos itens atribuídos');
    let truncated = base.truncated;
    const nodes = new Map(base.issues.map((i) => [i.key, node(i, i.fields?.assignee?.accountId === acc)]));
    let frontier = [...nodes.values()].filter((n) => n.level >= 0).map((n) => n.key);
    for (let depth = 0; depth < 2 && frontier.length; depth++) {
      const found = [];
      for (const part of chunk(frontier, 50)) {
        const r = await searchAll(`parent in (${part.join(', ')}) ORDER BY key ASC`, 'Busca dos itens filhos');
        truncated ||= r.truncated;
        for (const i of r.issues) if (!nodes.has(i.key)) { const n = node(i, i.fields?.assignee?.accountId === acc); nodes.set(i.key, n); found.push(n); }
      }
      frontier = found.filter((n) => n.level >= 0).map((n) => n.key);
    }
    for (let level = 0; level < 2; level++) {
      const missing = [...new Set([...nodes.values()].map((n) => n.parent).filter((k) => k && !nodes.has(k)))];
      if (!missing.length) break;
      for (const [k, i] of await bulk(missing)) nodes.set(k, node(i, i.fields?.assignee?.accountId === acc));
    }
    const roots = [];
    for (const n of nodes.values()) n.children = [];
    for (const n of nodes.values()) (n.parent && nodes.has(n.parent) ? nodes.get(n.parent).children : roots).push(n);
    const mark = (list, under) => list.forEach((n) => { n.editable = n.mine || under; mark(n.children, n.editable); });
    mark(roots, false);
    const sortDeep = (list) => { list.sort(byKey); list.forEach((n) => sortDeep(n.children)); };
    sortDeep(roots);
    const statuses = {};
    for (const project of new Set([...nodes.values()].map((n) => n.project))) {
      try {
        for (const [typeId, list] of await projectStatuses(project)) statuses[`${project}:${typeId}`] = list;
      } catch { /* sem a lista do projeto: a tela oferece só os status já conhecidos */ }
    }
    return { items: roots, statuses, truncated };
  }

  // Relê os itens pedidos (devolvidos dos filhos para o pai) e confere: atribuídos ao usuário ou abaixo (pai ou avô) de um item dele, e
  // com o status de destino no fluxo do tipo.
  async function check(keys, target) {
    const acc = await me();
    const found = await bulk(keys);
    const up = new Map(found);
    for (let level = 0; level < 2; level++) {
      const missing = [...new Set([...up.values()].map((i) => i.fields?.parent?.key).filter((k) => k && !up.has(k)))];
      if (!missing.length) break;
      for (const [k, i] of await bulk(missing)) up.set(k, i);
    }
    const allowed = (i) => {
      for (let x = i, n = 0; x && n < 3; x = up.get(x.fields?.parent?.key), n++) if (x.fields?.assignee?.accountId === acc) return true;
      return false;
    };
    const out = [];
    for (const key of keys) {
      const i = found.get(key);
      if (!i) { out.push({ key, error: 'Item não encontrado ou sem permissão.' }); continue; }
      const n = node(i, i.fields?.assignee?.accountId === acc);
      if (!allowed(i)) { out.push({ key, error: 'Item não está atribuído a você nem abaixo de um item seu.' }); continue; }
      let list = null;
      try { list = (await projectStatuses(n.project)).get(n.typeId) ?? null; } catch { list = null; }
      const tgt = list?.find((s) => s.name === target);
      if (list && !tgt) { out.push({ key, error: `"${target}" não existe no fluxo de ${n.type}.` }); continue; }
      out.push({ key, node: n, targetCat: tgt?.category ?? '' });
    }
    // Filhos antes do pai (subtarefa, tarefa, épico): o fluxo pode exigir os filhos concluídos.
    const level = (r) => found.get(r.key)?.fields?.issuetype?.hierarchyLevel ?? 0;
    return out.map((r, i) => ({ r, i })).sort((a, b) => level(a.r) - level(b.r) || a.i - b.i).map((x) => x.r);
  }

  // Prévia: [{ key, summary, from, path (status depois do atual) | null, same?, error? }]. Nada muda.
  async function preview({ keys, target }) {
    const rows = await check(keys, target);
    return {
      items: rows.map((r) => {
        if (r.error) return { key: r.key, error: r.error };
        const n = r.node;
        if (n.status === target) return { key: n.key, summary: n.summary, from: n.status, same: true };
        return { key: n.key, summary: n.summary, from: n.status, path: shortestPath(workflow.edges(n.project, n.typeId), n.status, target) };
      }),
    };
  }

  // Leva o item até `target`, um passo por vez. Devolve { from, path }; erro diz onde parou.
  async function moveTo(n, target, targetCat) {
    const from = n.status;
    let at = from;
    let atCat = n.category;
    const path = [];
    const visited = new Set([from]);
    const fail = (msg) => Object.assign(new Error(`${path.length ? `parou em "${path.at(-1)}": ` : ''}${msg}`), { path, from });
    for (let step = 0; step < MAX_STEPS; step++) {
      const data = await call({ method: 'GET', path: `/rest/api/3/issue/${n.key}/transitions`, query: { expand: 'transitions.fields' } }, `Transições de ${n.key}`);
      const options = (data.transitions ?? []).map((x) => ({
        id: x.id, to: x.to?.name ?? '', cat: x.to?.statusCategory?.key ?? '',
        blocked: Object.values(x.fields ?? {}).some((f) => f?.required && !f?.hasDefaultValue),
      }));
      workflow.record(n.project, n.typeId, at, options.map((o) => o.to));
      const edges = workflow.edges(n.project, n.typeId);
      const args = { at, atCat, target, targetCat, edges, visited };
      const pick = pickStep({ ...args, options: options.filter((o) => !o.blocked) }) ?? pickStep({ ...args, options });
      if (!pick) throw fail(`não há transição de "${at}" que leve a "${target}".`);
      if (pick.blocked) throw fail(`a transição para "${pick.to}" pede campos obrigatórios; faça essa no Jira.`);
      const res = await client.call({ method: 'POST', path: `/rest/api/3/issue/${n.key}/transitions`, body: { transition: { id: pick.id } } });
      if (!res.ok) throw fail(`HTTP ${res.status} ${jiraMessage(res.data)}`.trim());
      path.push(pick.to);
      visited.add(pick.to);
      at = pick.to;
      atCat = pick.cat;
      if (at === target) return { from, path };
    }
    throw fail(`não chegou a "${target}" em ${MAX_STEPS} passos.`);
  }

  // Mudança: [{ key, status: 'moved' | 'unchanged' | 'error', from?, path?, error? }], na ordem pedida.
  async function change({ keys, target }) {
    const rows = await check(keys, target);
    const results = [];
    for (const r of rows) {
      if (r.error) { results.push({ key: r.key, status: 'error', error: r.error }); continue; }
      if (r.node.status === target) { results.push({ key: r.key, status: 'unchanged', from: target }); continue; }
      try {
        const m = await moveTo(r.node, target, r.targetCat);
        results.push({ key: r.key, status: 'moved', from: m.from, path: m.path });
      } catch (err) {
        if (err instanceof JiraError) results.push({ key: r.key, status: 'error', from: r.node.status, error: err.message });
        else results.push({ key: r.key, status: 'error', from: err.from ?? r.node.status, error: err.message, ...(err.path?.length ? { path: err.path } : {}) });
      }
    }
    return { results };
  }

  return { tree, preview, change };
}

// Corpo de /api/status/preview e /api/status/change: { keys: [chaves], target: nome do status }.
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
export const MAX_KEYS = 100;
export function parseStatusInput(body) {
  const keys = body?.keys;
  if (!Array.isArray(keys) || !keys.length) throw new RangeError('Escolha ao menos um item.');
  if (keys.length > MAX_KEYS) throw new RangeError(`Escolha até ${MAX_KEYS} itens.`);
  if (keys.some((k) => typeof k !== 'string' || !KEY_RE.test(k))) throw new RangeError('Chave de item inválida.');
  const target = typeof body?.target === 'string' ? body.target.trim() : '';
  if (!target || target.length > 80) throw new RangeError('Escolha o status de destino.');
  return { keys: [...new Set(keys)], target };
}

