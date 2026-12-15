// Tela "Tarefas de apoio", botão Concluir: leva as tarefas de apoio de um épico até Concluído.
// Prévia (sem gravar) com as tarefas e a agrupadora lidas na hora no Jira; na conclusão, só as
// tarefas escolhidas mudam. A agrupadora vai junto quando nenhuma subtarefa dela fica aberta.
// O épico nunca é concluído pelo app.
import { ScopeError } from '../worklog/service.js';

const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const MAX_KEYS = 100;
const isDone = (status) => /^(conclu|cancel|done)/i.test(String(status ?? '').trim());

// body: { epicKey, keys: [chaves das tarefas a concluir] } → { epicKey, keys } (sem repetidas).
export function parseCompleteInput(body) {
  const epicKey = body?.epicKey;
  if (typeof epicKey !== 'string' || !KEY_RE.test(epicKey)) throw new RangeError('Chave do épico inválida.');
  const keys = body?.keys;
  // Lista vazia vale: conclui só a agrupadora cujas subtarefas já estão todas concluídas.
  if (!Array.isArray(keys)) throw new RangeError('Escolha as tarefas para concluir.');
  if (keys.length > MAX_KEYS) throw new RangeError(`Escolha até ${MAX_KEYS} tarefas.`);
  if (keys.some((k) => typeof k !== 'string' || !KEY_RE.test(k))) throw new RangeError('Chave de tarefa inválida.');
  return { epicKey, keys: [...new Set(keys)] };
}

// Árvore do épico lida na hora: { epic, tasks: [{ key, url, summary, status, kind, mine, done, groupKey? }],
// groups: [{ key, url, summary, status, done, subtasks: [chaves] }] }.
async function readTree({ supportService }, epicKey) {
  const { epics, rejected, existing } = await supportService.resolve([epicKey]);
  if (!epics.length) throw new ScopeError(`${epicKey}: ${rejected[0]?.reason ?? 'item não encontrado.'}`);
  const e = epics[0];
  const me = await supportService.myAccountId();
  const list = existing.get(epicKey) ?? [];
  const task = (t, kind, groupKey) => ({
    key: t.key, url: t.url, summary: t.summary ?? '', status: t.status ?? '', kind,
    mine: Boolean(t.assignee) && t.assignee === me, done: isDone(t.status), ...(groupKey ? { groupKey } : {}),
  });
  const tasks = [];
  const groups = [];
  for (const t of list) {
    if (!t.group) { tasks.push(task(t, 'task')); continue; }
    const subs = t.subtasks ?? [];
    groups.push({ key: t.key, url: t.url, summary: t.summary ?? '', status: t.status ?? '', done: isDone(t.status), subtasks: subs.map((s) => s.key) });
    for (const s of subs) tasks.push(task(s, 'sub', t.key));
  }
  return { epic: { key: e.key, summary: e.fields?.summary ?? '', status: e.fields?.status?.name ?? '' }, tasks, groups };
}

export function previewComplete(ctx, epicKey) {
  return readTree(ctx, epicKey);
}

// Conclui as tarefas escolhidas (na fila única do usuário) e depois as agrupadoras sem subtarefa aberta.
// Resposta: { transitions: [{ key, status, from, to?, path?, error?, group? }] }.
export function runComplete(ctx, input) {
  return ctx.supportService.exclusive(() => completeNow(ctx, input));
}

async function completeNow(ctx, { epicKey, keys }) {
  const tree = await readTree(ctx, epicKey);
  const byKey = new Map(tree.tasks.map((t) => [t.key, t]));
  const outside = keys.filter((k) => !byKey.has(k));
  if (outside.length) throw new ScopeError(`${outside.join(', ')} não ${outside.length === 1 ? 'é tarefa' : 'são tarefas'} de apoio de ${epicKey}.`);
  const todo = keys.filter((k) => !byKey.get(k).done);
  const openGroups = tree.groups.filter((g) => !g.done);
  if (!todo.length && !openGroups.some((g) => g.subtasks.every((k) => byKey.get(k)?.done))) {
    throw new ScopeError('Nada a concluir: escolha ao menos uma tarefa aberta.');
  }
  const transitions = await ctx.worklogService.completeIssues(todo);
  const ended = new Set(transitions.filter((t) => t.status === 'moved' || (t.status === 'unchanged' && isDone(t.from))).map((t) => t.key));
  const closable = openGroups.filter((g) => g.subtasks.every((k) => byKey.get(k)?.done || ended.has(k)));
  for (const t of await ctx.worklogService.completeIssues(closable.map((g) => g.key))) transitions.push({ ...t, group: true });
  return { transitions };
}
