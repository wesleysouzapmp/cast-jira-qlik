// Tela "Quebra de atividade": acha Tarefas de apoio do usuário com muitas horas e, para as
// escolhidas, cria N subtarefas, move os apontamentos do usuário para elas (o Jira não move: cria na
// subtarefa com a mesma data, duração e comentário e apaga na original), troca o Item do Catálogo da
// original para CAT-87 (agrupadora) e leva as subtarefas ao status da original.
// Ordem pensada para falhar cedo: se alguma subtarefa não puder ser criada, nada mais muda.
import { JiraError, jiraMessage, isGroupInfo } from '../support/service.js';
import { QSENSE } from '../support/models.js';
import { supportTaskInfo } from '../support/render.js';
import { optionText } from '../support/jiraFields.js';
import { normSize, catOf, SIZES } from '../shared/ustCatalog.js';
import { splitWorklogs, MIN_PARTS, MAX_PARTS } from './plan.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const BATCH = 100;
const OFFSET_MS = 3 * 3600 * 1000; // horário de Brasília (-03:00)
export const MAX_ITEMS = 50;
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const JQL = `project = ${QSENSE.projectKey} AND issuetype = ${QSENSE.issueTypeId} AND assignee = currentUser() ORDER BY updated DESC`;

const localDate = (started) => new Date(Date.parse(String(started).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) - OFFSET_MS).toISOString().slice(0, 10);
const startedMs = (w) => Date.parse(String(w.started).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
const minutesOf = (w) => Math.round((w.timeSpentSeconds ?? 0) / 60);
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
export const partSummary = (summary, k, n) => `${summary} - parte ${k}/${n}`;

// Query de /api/split/candidates: { minHours } entre 1 e 999, em passos de 0,25.
export function parseSplitQuery(query) {
  const minHours = Number(String(query?.minHours ?? '').replace(',', '.'));
  if (!Number.isFinite(minHours) || minHours < 1 || minHours > 999 || Math.round(minHours * 4) !== minHours * 4) {
    throw new RangeError('Horas mínimas: de 1 a 999, em passos de 0,25.');
  }
  return { minHours };
}

// Corpo de /api/split/preview e /api/split/run: { items: [{ key, parts, cat?, size? }] }.
export function parseSplitInput(body) {
  const items = body?.items;
  if (!Array.isArray(items) || !items.length) throw new RangeError('Escolha ao menos uma tarefa.');
  if (items.length > MAX_ITEMS) throw new RangeError(`Escolha até ${MAX_ITEMS} tarefas por vez.`);
  const seen = new Set();
  return {
    items: items.map((i) => {
      const key = i?.key;
      if (typeof key !== 'string' || !KEY_RE.test(key)) throw new RangeError('Chave de tarefa inválida.');
      if (seen.has(key)) throw new RangeError(`${key} aparece mais de uma vez.`);
      seen.add(key);
      const parts = i.parts;
      if (!Number.isInteger(parts) || parts < MIN_PARTS || parts > MAX_PARTS) throw new RangeError(`${key}: quantidade de subtarefas de ${MIN_PARTS} a ${MAX_PARTS}.`);
      const out = { key, parts };
      if (i.cat !== undefined && i.cat !== null && i.cat !== '') {
        const cat = catOf(i.cat);
        if (!cat) throw new RangeError(`${key}: Item do Catálogo inválido (use CAT-nnn).`);
        out.cat = cat;
      }
      if (i.size !== undefined && i.size !== null && i.size !== '') {
        const size = normSize(i.size);
        if (!size) throw new RangeError(`${key}: Tamanho inválido (${SIZES.join(', ')}).`);
        out.size = size;
      }
      return out;
    }),
  };
}

export function createSplitService({ client, baseUrl, supportService, statusService }) {
  const browse = (key) => `${String(baseUrl).replace(/\/$/, '')}/browse/${key}`;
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
  const fieldsFor = (prep) => ['summary', 'status', 'issuetype', 'project', 'parent', 'assignee', 'timespent', QSENSE.catalogFieldId, ...(prep.size ? [prep.size.id] : [])];

  function describe(i, prep) {
    const info = supportTaskInfo(i);
    return {
      key: i.key, url: browse(i.key), summary: i.fields?.summary ?? '', status: i.fields?.status?.name ?? '',
      cat: info?.cat ?? null, catLabel: info?.catLabel ?? '', size: prep.size ? normSize(optionText(i.fields?.[prep.size.id])) : null,
      timeSpentMin: Math.round((i.fields?.timespent ?? 0) / 60), parent: i.fields?.parent?.key ?? null, group: isGroupInfo(info),
    };
  }

  async function candidates({ minHours }) {
    const prep = await supportService.prepareGroup();
    const issues = [];
    let nextPageToken;
    let truncated = false;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) { truncated = true; break; }
      const data = await call({ method: 'POST', path: '/rest/api/3/search/jql', body: { jql: JQL, maxResults: PAGE_SIZE, fields: fieldsFor(prep), ...(nextPageToken ? { nextPageToken } : {}) } }, 'Busca das tarefas de apoio');
      issues.push(...(data.issues ?? []));
      if (!data.nextPageToken || data.isLast === true) break;
      nextPageToken = data.nextPageToken;
    }
    const items = issues
      .filter((i) => !i.fields?.issuetype?.subtask && (i.fields?.timespent ?? 0) >= minHours * 3600)
      .map((i) => describe(i, prep))
      .filter((d) => !d.group)
      .sort((a, b) => b.timeSpentMin - a.timeSpentMin || a.key.localeCompare(b.key))
      .map(({ group, ...d }) => d);
    return { items, truncated };
  }

  // Relê as tarefas e os apontamentos; devolve por chave { task } ou { error }. Nunca confia na tela.
  async function load(keys, prep) {
    const acc = await me();
    const found = new Map();
    for (const part of chunk(keys, BATCH)) {
      const data = await call({ method: 'POST', path: '/rest/api/3/issue/bulkfetch', body: { issueIdsOrKeys: part, fields: fieldsFor(prep) } }, 'Leitura das tarefas');
      for (const i of data.issues ?? []) found.set(i.key, i);
    }
    const out = new Map();
    for (const key of keys) {
      const i = found.get(key);
      if (!i) { out.set(key, { error: `${key} não encontrada ou sem acesso.` }); continue; }
      const f = i.fields ?? {};
      if (f.project?.key !== QSENSE.projectKey || String(f.issuetype?.id) !== QSENSE.issueTypeId || f.issuetype?.subtask) { out.set(key, { error: `${key} não é uma Tarefa de apoio do ${QSENSE.projectKey}.` }); continue; }
      if (f.assignee?.accountId !== acc) { out.set(key, { error: `${key} não está atribuída a você.` }); continue; }
      const d = describe(i, prep);
      if (d.group) { out.set(key, { error: `${key} já é uma tarefa agrupadora (CAT-87).` }); continue; }
      const wl = await call({ method: 'GET', path: `/rest/api/3/issue/${key}/worklog`, query: { maxResults: 5000 } }, `Apontamentos de ${key}`);
      const all = (wl.worklogs ?? []).slice().sort((a, b) => startedMs(a) - startedMs(b));
      const mine = all.filter((w) => w.author?.accountId === acc);
      const othersMin = all.filter((w) => w.author?.accountId !== acc).reduce((t, w) => t + minutesOf(w), 0);
      out.set(key, { task: d, mine, othersMin });
    }
    return out;
  }

  function plan(row, item) {
    const cat = item.cat ?? row.task.cat;
    const size = item.size ?? row.task.size;
    if (!cat) return { error: `${row.task.key}: sem Item do Catálogo; informe o CAT das subtarefas.` };
    if (!size) return { error: `${row.task.key}: sem Tamanho; informe o Tamanho das subtarefas.` };
    const split = splitWorklogs(row.mine.map((w) => ({ ...w, minutes: minutesOf(w) })), item.parts);
    if (split.error) return { error: `${row.task.key}: ${split.error}` };
    return { cat, size, parts: split.parts.map((p, k) => ({ summary: partSummary(row.task.summary, k + 1, item.parts), worklogs: p })) };
  }

  async function preview({ items }) {
    const prep = await supportService.prepareGroup();
    const rows = await load(items.map((i) => i.key), prep);
    return {
      items: items.map((item) => {
        const row = rows.get(item.key);
        if (row.error) return { key: item.key, error: row.error };
        const p = plan(row, item);
        if (p.error) return { key: item.key, error: p.error };
        const t = row.task;
        return {
          key: t.key, url: t.url, summary: t.summary, status: t.status, cat: p.cat, size: p.size, catOrig: t.cat, sizeOrig: t.size,
          totalMin: t.timeSpentMin, mineMin: row.mine.reduce((s, w) => s + minutesOf(w), 0), othersMin: row.othersMin,
          parts: p.parts.map((x) => ({
            summary: x.summary, minutes: x.worklogs.reduce((s, w) => s + w.minutes, 0), count: x.worklogs.length,
            from: localDate(x.worklogs[0].started), to: localDate(x.worklogs.at(-1).started),
          })),
        };
      }),
    };
  }

  async function runOne(prep, row, item) {
    const result = { key: item.key, status: 'error', subtasks: [], moved: 0, duplicated: [], errors: [] };
    if (row.error) { result.errors.push(row.error); return result; }
    const p = plan(row, item);
    if (p.error) { result.errors.push(p.error); return result; }

    // 1. Subtarefas: qualquer falha para aqui, sem mover nada.
    for (const part of p.parts) {
      const r = await supportService.createSubtask(prep, { groupKey: item.key, epic: null, task: { cat: p.cat, size: p.size, summary: part.summary, description: '' } });
      if (r.status !== 'created') {
        result.errors.push(`Subtarefa "${part.summary}": ${r.error}`);
        if (result.subtasks.length) result.errors.push(`Já criadas: ${result.subtasks.map((s) => s.key).join(', ')}; a original não foi alterada.`);
        return result;
      }
      result.subtasks.push({ key: r.key, url: r.url, ...(r.warning ? { warning: r.warning } : {}) });
      if (r.warning) result.errors.push(`${r.key}: ${r.warning}`);
    }

    // 2. Apontamentos: cria na subtarefa com a mesma data, duração e comentário; depois apaga na original.
    const fail = (res) => `HTTP ${res.status} ${jiraMessage(res.data)}`.trim();
    for (const [k, part] of p.parts.entries()) {
      const target = result.subtasks[k].key;
      for (const w of part.worklogs) {
        const body = { started: w.started, timeSpentSeconds: w.timeSpentSeconds, ...(w.comment ? { comment: w.comment } : {}) };
        const created = await client.call({ method: 'POST', path: `/rest/api/3/issue/${target}/worklog`, query: { notifyUsers: 'false', adjustEstimate: 'leave' }, body });
        if (!created.ok) { result.errors.push(`Apontamento ${w.id} (${localDate(w.started)}): não foi criado em ${target} (${fail(created)}); ficou na original.`); continue; }
        const del = await client.call({ method: 'DELETE', path: `/rest/api/3/issue/${item.key}/worklog/${w.id}`, query: { notifyUsers: 'false', adjustEstimate: 'leave' } });
        if (del.ok) result.moved++;
        else {
          result.duplicated.push(String(w.id));
          result.errors.push(`Apontamento ${w.id} (${localDate(w.started)}): copiado para ${target}, mas não foi apagado da original (${fail(del)}); confira no Jira.`);
        }
      }
    }

    // 3. Original vira agrupadora.
    const put = await client.call({ method: 'PUT', path: `/rest/api/3/issue/${item.key}`, query: { notifyUsers: 'false' }, body: { fields: { [QSENSE.catalogFieldId]: prep.groupCat.value } } });
    if (!put.ok) result.errors.push(`Item do Catálogo de ${item.key} não mudou para CAT-87 (${fail(put)}).`);

    // 4. Subtarefas no status da original.
    try {
      const ch = await statusService.change({ keys: result.subtasks.map((s) => s.key), target: row.task.status });
      for (const r of ch.results ?? []) if (r.status === 'error') result.errors.push(`${r.key}: não chegou em "${row.task.status}": ${r.error}`);
    } catch (err) {
      result.errors.push(`Status das subtarefas: ${err.message}`);
    }
    result.status = result.errors.length ? 'partial' : 'done';
    return result;
  }

  async function run({ items }) {
    const prep = await supportService.prepareGroup();
    const rows = await load(items.map((i) => i.key), prep);
    const results = [];
    for (const item of items) results.push(await runOne(prep, rows.get(item.key), item));
    return { results };
  }

  return { candidates, preview, run };
}
