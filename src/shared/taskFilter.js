// Filtro da tela "Apontar horas": só tarefas de apoio Em Execução ou Aberto aparecem para apontar
// (as em Aberto passam para Em Execução ao gravar). Usado no navegador (/lib/taskFilter.js) e testado no Node.

export const WORKABLE = ['Em Execução', 'Aberto'];

const norm = (s) => String(s ?? '').trim().toLowerCase();
const allowed = new Set(WORKABLE.map(norm));

// epics: [{ key, tasks: [{ key, status, ... }] }] → { epics (só com tarefas permitidas), hidden }.
export function onlyWorkable(epics) {
  const hidden = [];
  const kept = [];
  for (const e of epics) {
    const tasks = e.tasks.filter((t) => {
      const ok = allowed.has(norm(t.status));
      if (!ok) hidden.push({ key: t.key, status: t.status, epicKey: e.key });
      return ok;
    });
    if (tasks.length) kept.push({ ...e, tasks });
  }
  return { epics: kept, hidden };
}

// Tela "Tarefas de apoio": o épico tem tarefa de apoio vinculada? Conta tarefa de apoio direta no
// épico (antigas) ou subtarefa da agrupadora; a agrupadora sozinha (sem subtarefas) não conta,
// porque não recebe horas nem UST. item: { isEpic, existing: [{ group, subtasks }] }.
export function hasSupportTasks(item) {
  return (item.existing ?? []).some((t) => (t.group ? (t.subtasks ?? []).length > 0 : true));
}

// Com `onlyWithout`, fica só épico sem tarefa de apoio (os outros itens não recebem tarefa de apoio).
// statuses: status do item (épico) a mostrar; vazio ou ausente = todos.
export function filterSupportItems(items, { onlyWithout = false, statuses = [] } = {}) {
  const want = new Set([...statuses].map(norm));
  return items.filter((i) => (!onlyWithout || (i.isEpic && !hasSupportTasks(i))) && (!want.size || want.has(norm(i.status))));
}

// Status presentes na lista, na ordem em que aparecem (para o seletor da tela).
export function itemStatuses(items) {
  return [...new Set(items.map((i) => String(i.status ?? '').trim()).filter(Boolean))];
}
