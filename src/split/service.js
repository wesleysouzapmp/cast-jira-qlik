// Tela "Quebra de atividade": acha subtarefas do usuário com muitas horas e, para as escolhidas:
// (Tarefa de apoio é só quem tem o CAT-87: uma tarefa ligada direto ao épico com outro CAT também conta
// como subtarefa e pula os passos 1 e 2.)
//  1. converte a subtarefa em Tarefa de apoio (o "Mover" do Jira: bulk move, assíncrono, mesma chave);
//  2. põe como pai o épico da agrupadora antiga; 3. troca o Item do Catálogo para CAT-87 (agrupadora);
//  4. cria N subtarefas com o CAT e o Tamanho antigos e leva todas a Em Execução;
//  5. move os apontamentos do usuário (o Jira não move: cria na subtarefa com a mesma data, duração e
//     comentário e apaga na original). Com menos apontamentos do que partes, divide os maiores.
// Conversão recusada: nada mais muda. Notificações ficam ligadas (desligar exige administrador).
import { JiraError, jiraMessage, isGroupInfo } from '../support/service.js';
import { QSENSE } from '../support/models.js';
import { supportTaskInfo } from '../support/render.js';
import { optionText } from '../support/jiraFields.js';
import { normSize, catOf, SIZES } from '../shared/ustCatalog.js';
import { GROUP_CAT } from '../shared/groupPlan.js';
import { splitWorklogs, MIN_PARTS, MAX_PARTS } from './plan.js';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const BATCH = 100;
const OFFSET_MS = 3 * 3600 * 1000; // horário de Brasília (-03:00)
export const MAX_ITEMS = 50;
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
// Subtarefas e tarefas ligadas ao épico (o CAT-87 é separado depois), já pelo tempo apontado.
const jqlFor = (minHours) => `project = ${QSENSE.projectKey} AND (issuetype in subTaskIssueTypes() OR issuetype = ${QSENSE.issueTypeId}) AND assignee = currentUser() AND timespent >= ${Math.round(minHours * 60)} ORDER BY updated DESC`; // o JQL compara timespent em minutos
export const NEW_STATUS = 'Em Execução';
const MOVE_POLLS = 45;
const MOVE_WAIT_MS = 2000;

const localDate = (started) => new Date(Date.parse(String(started).replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) - OFFSET_MS).toISOString().slice(0, 10);
const startedMs = (w) => Date.parse(String(w.started).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
const minutesOf = (w) => Math.round((w.timeSpentSeconds ?? 0) / 60);
// Pedaço de um apontamento dividido: início deslocado e duração em segundos (o resto fica no último).
function pieceOf(w) {
  if (!w.cut) return { started: w.started, timeSpentSeconds: w.timeSpentSeconds };
  const started = `${new Date(startedMs(w) + w.offset * 60000 - OFFSET_MS).toISOString().slice(0, 23)}-0300`;
  return { started, timeSpentSeconds: w.last ? w.timeSpentSeconds - w.offset * 60 : w.minutes * 60 };
}
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const bulkText = (res) => `HTTP ${res.status} ${(res.data?.errors ?? []).map((e) => e?.message ?? '').join(' ') || jiraMessage(res.data)}`.trim();
// Descrição das subtarefas novas (o TJMG exige descrição na subtarefa).
export const partDescription = (t, k, n) => `Parte ${k} de ${n} da atividade ${t.key} - ${t.summary}.`;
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

export function createSplitService({ client, baseUrl, supportService, statusService, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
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
  const fieldsFor = (prep) => ['summary', 'status', 'issuetype', 'project', 'parent', 'assignee', 'timespent', 'subtasks', QSENSE.catalogFieldId, ...(prep.size ? [prep.size.id] : [])];

  // Histórico do Jira: { fromSubtask (já foi subtarefa e virou tarefa), oldCat (CAT antes do CAT-87),
  // oldParent (agrupadora de quando era subtarefa) }.
  async function history(key) {
    const found = { fromSubtask: false, oldCat: null, oldParent: null };
    for (let page = 0, startAt = 0; page < MAX_PAGES; page++) {
      const res = await client.call({ method: 'GET', path: `/rest/api/3/issue/${key}/changelog`, query: { startAt, maxResults: PAGE_SIZE } });
      if (!res.ok) return found;
      const values = res.data?.values ?? [];
      for (const h of values) {
        for (const it of h.items ?? []) {
          if ((it.fieldId === QSENSE.catalogFieldId || it.field === 'Item do Catálogo') && catOf(it.toString) === GROUP_CAT && catOf(it.fromString)) found.oldCat = catOf(it.fromString);
          if ((it.fieldId === 'issuetype' || it.field === 'issuetype') && /^sub/i.test(String(it.fromString ?? '')) && !/^sub/i.test(String(it.toString ?? ''))) found.fromSubtask = true;
          if (it.field === 'IssueParentAssociation' && it.fromString && !it.toString) found.oldParent = String(it.fromString);
        }
      }
      startAt += values.length;
      if (!values.length || res.data?.isLast === true || (Number.isFinite(res.data?.total) && startAt >= res.data.total)) break;
    }
    return found;
  }

  // Épico de cada agrupadora (pai das subtarefas): chave da agrupadora → chave do épico ou null.
  async function epicsOf(parentKeys) {
    const out = new Map();
    const keys = [...new Set(parentKeys.filter(Boolean))];
    for (const part of chunk(keys, BATCH)) {
      const data = await call({ method: 'POST', path: '/rest/api/3/issue/bulkfetch', body: { issueIdsOrKeys: part, fields: ['parent'] } }, 'Leitura das agrupadoras');
      for (const i of data.issues ?? []) out.set(i.key, i.fields?.parent?.key ?? null);
    }
    return out;
  }

  function describe(i, prep, epics = new Map()) {
    const info = supportTaskInfo(i);
    const parent = i.fields?.parent?.key ?? null;
    const type = i.fields?.issuetype ?? {};
    const group = isGroupInfo(info);
    const task = !type.subtask && String(type.id) === QSENSE.issueTypeId;
    // direct: já é do tipo certo, mas sem o CAT-87 (conta como subtarefa; não precisa converter).
    const direct = task && !group;
    // Possível quebra interrompida: agrupadora sem subtarefas, ou tarefa que ficou sem pai (o histórico confirma).
    const unfinished = task && (group ? !(i.fields?.subtasks ?? []).length : !parent);
    return {
      key: i.key, id: String(i.id ?? ''), url: browse(i.key), summary: i.fields?.summary ?? '', status: i.fields?.status?.name ?? '',
      cat: info?.cat ?? null, catLabel: info?.catLabel ?? '', size: prep.size ? normSize(optionText(i.fields?.[prep.size.id])) : null,
      timeSpentMin: Math.round((i.fields?.timespent ?? 0) / 60), parent, epic: task ? parent : parent ? epics.get(parent) ?? null : null,
      group, subtask: type.subtask === true, direct, unfinished, resume: false,
    };
  }

  // Quebra interrompida (já foi subtarefa, ou trocou outro CAT pelo CAT-87): marca como retomada, com o
  // CAT antigo e o épico.
  async function asResume(d) {
    const h = await history(d.key);
    if (!h.fromSubtask && !(d.group && h.oldCat)) return;
    d.resume = true;
    if (d.group) { d.cat = h.oldCat; d.catLabel = ''; }
    if (d.parent) d.epic = d.parent; // já está embaixo do épico
    else if (h.oldParent) d.epic = (await epicsOf([h.oldParent])).get(h.oldParent) ?? null;
  }
  // Dá para quebrar: subtarefa ou tarefa sem o CAT-87, ou uma quebra interrompida.
  const splittable = (d) => ((d.subtask || d.direct) && !d.group) || d.resume;

  async function candidates({ minHours }) {
    const prep = await supportService.prepareGroup();
    const issues = [];
    let nextPageToken;
    let truncated = false;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) { truncated = true; break; }
      const data = await call({ method: 'POST', path: '/rest/api/3/search/jql', body: { jql: jqlFor(minHours), maxResults: PAGE_SIZE, fields: fieldsFor(prep), ...(nextPageToken ? { nextPageToken } : {}) } }, 'Busca das tarefas de apoio');
      issues.push(...(data.issues ?? []));
      if (!data.nextPageToken || data.isLast === true) break;
      nextPageToken = data.nextPageToken;
    }
    const big = issues.filter((i) => (i.fields?.timespent ?? 0) >= minHours * 3600);
    const epics = await epicsOf(big.filter((i) => i.fields?.issuetype?.subtask).map((i) => i.fields?.parent?.key));
    const picked = [];
    for (const d of big.map((i) => describe(i, prep, epics))) {
      if (d.unfinished) await asResume(d);
      if (splittable(d)) picked.push(d);
    }
    const items = picked
      .sort((a, b) => b.timeSpentMin - a.timeSpentMin || a.key.localeCompare(b.key))
      .map(({ subtask, unfinished, ...d }) => d);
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
    const epics = await epicsOf([...found.values()].map((i) => i.fields?.parent?.key));
    const out = new Map();
    for (const key of keys) {
      const i = found.get(key);
      if (!i) { out.set(key, { error: `${key} não encontrada ou sem acesso.` }); continue; }
      const f = i.fields ?? {};
      const d = describe(i, prep, epics);
      if (f.project?.key !== QSENSE.projectKey || !(d.subtask || d.direct || d.group)) { out.set(key, { error: `${key} não é uma subtarefa do ${QSENSE.projectKey}.` }); continue; }
      if (f.assignee?.accountId !== acc) { out.set(key, { error: `${key} não está atribuída a você.` }); continue; }
      if (d.unfinished) await asResume(d);
      if (!splittable(d)) { out.set(key, { error: `${key} tem o CAT-87 (agrupadora); não dá para quebrar.` }); continue; }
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
    return { cat, size, parts: split.parts.map((p, k) => ({ summary: partSummary(row.task.summary, k + 1, item.parts), description: partDescription(row.task, k + 1, item.parts), worklogs: p })) };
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
          key: t.key, url: t.url, summary: t.summary, status: t.status, parent: t.parent, epic: t.epic, resume: t.resume, direct: t.direct, cut: p.parts.some((x) => x.worklogs.some((w) => w.cut)), cat: p.cat, size: p.size, catOrig: t.cat, sizeOrig: t.size,
          totalMin: t.timeSpentMin, mineMin: row.mine.reduce((s, w) => s + minutesOf(w), 0), othersMin: row.othersMin,
          parts: p.parts.map((x) => ({
            summary: x.summary, minutes: x.worklogs.reduce((s, w) => s + w.minutes, 0), count: x.worklogs.length,
            from: localDate(pieceOf(x.worklogs[0]).started), to: localDate(pieceOf(x.worklogs.at(-1)).started),
          })),
        };
      }),
    };
  }

  // "Mover" do Jira: subtarefa → Tarefa de apoio (mesma chave). Erro = texto; sucesso = null.
  async function convert(key, id) {
    const body = { sendBulkNotification: true, targetToSourcesMapping: { [`${QSENSE.projectKey},${QSENSE.issueTypeId}`]: { issueIdsOrKeys: [key], inferFieldDefaults: true, inferStatusDefaults: true, inferSubtaskTypeDefault: true } } };
    const res = await client.call({ method: 'POST', path: '/rest/api/3/bulk/issues/move', body });
    if (!res.ok || !res.data?.taskId) return `conversão em Tarefa de apoio recusada (${bulkText(res)})`;
    for (let n = 0; n < MOVE_POLLS; n++) {
      await sleep(MOVE_WAIT_MS);
      const q = await client.call({ method: 'GET', path: `/rest/api/3/bulk/queue/${res.data.taskId}` });
      if (!q.ok) continue;
      const st = q.data?.status;
      if (st === 'COMPLETE' || st === 'FAILED' || st === 'CANCELLED' || st === 'DEAD') {
        const failed = q.data?.failedAccessibleIssues ?? {};
        const why = Object.values(failed).flat().map((x) => (typeof x === 'string' ? x : x?.message ?? '')).filter(Boolean).join(' ');
        if (st === 'COMPLETE' && !Object.keys(failed).length) break;
        return `conversão em Tarefa de apoio não concluiu (${st}${why ? `: ${why}` : ''})`;
      }
      if (n === MOVE_POLLS - 1) return 'a conversão em Tarefa de apoio ainda não terminou no Jira; confira a tarefa e tente de novo.';
    }
    const now = await client.call({ method: 'GET', path: `/rest/api/3/issue/${key}`, query: { fields: 'issuetype' } });
    if (!now.ok || String(now.data?.fields?.issuetype?.id) !== QSENSE.issueTypeId || now.data?.fields?.issuetype?.subtask) return 'o Jira terminou a movimentação, mas a tarefa não virou Tarefa de apoio; confira no Jira.';
    return null;
  }

  async function runOne(prep, row, item) {
    const result = { key: item.key, status: 'error', converted: false, subtasks: [], moved: 0, duplicated: [], errors: [] };
    if (row.error) { result.errors.push(row.error); return result; }
    const p = plan(row, item);
    if (p.error) { result.errors.push(p.error); return result; }
    const fail = (res) => `HTTP ${res.status} ${jiraMessage(res.data)}`.trim();

    // 1. Conversão (pulada quando a tarefa já é do tipo Tarefa de apoio). Recusada → nada mais muda.
    result.status = 'partial';
    if (row.task.subtask) {
      const why = await convert(item.key, row.task.id);
      if (why) { result.errors.push(`${item.key}: ${why}`); result.status = 'error'; return result; }
    }
    result.converted = true;
    // 2. Pai = épico da agrupadora antiga (se ainda não tem). 3. CAT-87 (se ainda não tem).
    if (row.task.epic && row.task.parent !== row.task.epic) {
      const par = await client.call({ method: 'PUT', path: `/rest/api/3/issue/${item.key}`, body: { fields: { parent: { key: row.task.epic } } } });
      if (!par.ok) result.errors.push(`Épico ${row.task.epic} não ficou como pai de ${item.key} (${fail(par)}); ajuste no Jira.`);
    }
    const put = row.task.group ? { ok: true } : await client.call({ method: 'PUT', path: `/rest/api/3/issue/${item.key}`, body: { fields: { [QSENSE.catalogFieldId]: prep.groupCat.value } } });
    if (!put.ok) result.errors.push(`Item do Catálogo de ${item.key} não mudou para CAT-87 (${fail(put)}).`);

    // 4. Subtarefas novas: qualquer falha para aqui, sem mover apontamentos.
    for (const part of p.parts) {
      const r = await supportService.createSubtask(prep, { groupKey: item.key, epic: null, task: { cat: p.cat, size: p.size, summary: part.summary, description: part.description } });
      if (r.status !== 'created') {
        result.errors.push(`Subtarefa "${part.summary}": ${r.error}. Nenhum apontamento foi movido.`);
        return result;
      }
      result.subtasks.push({ key: r.key, url: r.url, ...(r.warning ? { warning: r.warning } : {}) });
      if (r.warning) result.errors.push(`${r.key}: ${r.warning}`);
    }
    try {
      const ch = await statusService.change({ keys: result.subtasks.map((s) => s.key), target: NEW_STATUS });
      for (const r of ch.results ?? []) if (r.status === 'error') result.errors.push(`${r.key}: não chegou em "${NEW_STATUS}": ${r.error}`);
    } catch (err) {
      result.errors.push(`Status das subtarefas: ${err.message}`);
    }

    // 5. Apontamentos: cria na subtarefa com a mesma data, duração e comentário; depois apaga na original.
    // Um apontamento dividido só sai da original com todos os pedaços criados; se um falha, desfaz os outros.
    const quiet = { notifyUsers: 'false', adjustEstimate: 'leave' };
    const remove = (key, id) => client.call({ method: 'DELETE', path: `/rest/api/3/issue/${key}/worklog/${id}`, query: quiet });
    const byWorklog = new Map();
    p.parts.forEach((part, k) => part.worklogs.forEach((w) => byWorklog.set(w.id, [...(byWorklog.get(w.id) ?? []), { w, target: result.subtasks[k].key }])));
    for (const [id, pieces] of byWorklog) {
      const label = `Apontamento ${id} (${localDate(pieces[0].w.started)})`;
      const made = [];
      let failed = null;
      for (const { w, target } of pieces) {
        const body = { ...pieceOf(w), ...(w.comment ? { comment: w.comment } : {}) };
        const created = await client.call({ method: 'POST', path: `/rest/api/3/issue/${target}/worklog`, query: quiet, body });
        if (!created.ok) { failed = `não foi criado em ${target} (${fail(created)})`; break; }
        made.push({ target, id: created.data?.id });
      }
      if (failed) {
        const left = [];
        for (const m of made) if (!(await remove(m.target, m.id)).ok) left.push(m.target);
        if (left.length) result.duplicated.push(String(id));
        result.errors.push(`${label}: ${failed}; ficou na original.${left.length ? ` Sobrou uma cópia de parte dele em ${left.join(', ')}; apague no Jira.` : ''}`);
        continue;
      }
      const del = await remove(item.key, id);
      if (del.ok) result.moved++;
      else {
        result.duplicated.push(String(id));
        result.errors.push(`${label}: copiado para ${made.map((m) => m.target).join(', ')}, mas não foi apagado da original (${fail(del)}); confira no Jira.`);
      }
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
