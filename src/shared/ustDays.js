// UST por dia no calendário: a UST de cada tarefa concluída é repartida pelas horas que o usuário
// apontou nela em cada dia.
//  tasks: concluídas do indicador { key, ust, size, spentMin (total apontado na tarefa), doneDate }
//  entries: apontamentos do período exibido { issueKey, date, minutes }
// A parte das horas fora do período (ou de outra pessoa) não aparece em dia nenhum. Item por hora já
// vale só as horas do período. Tarefa sem hora nenhuma fica inteira no dia da conclusão.
// Devolve { days: Map data → { ust, tasks: [{ key, ust }] }, missing: UST que não coube em nenhum dia }.
export function ustByDay(tasks, entries) {
  const minutes = new Map(); // chave → Map data → minutos
  for (const e of entries) {
    const m = minutes.get(e.issueKey) ?? new Map();
    m.set(e.date, (m.get(e.date) ?? 0) + e.minutes);
    minutes.set(e.issueKey, m);
  }
  const days = new Map();
  let missing = 0;
  const add = (date, key, ust) => {
    const day = days.get(date) ?? { ust: 0, tasks: [] };
    day.ust += ust;
    day.tasks.push({ key, ust });
    days.set(date, day);
  };
  for (const t of tasks) {
    if (!t.ust) continue;
    const mine = minutes.get(t.key) ?? new Map();
    const inPeriod = [...mine.values()].reduce((s, m) => s + m, 0);
    const total = t.size === 'Hora' ? inPeriod : Math.max(t.spentMin ?? 0, inPeriod);
    if (!total) {
      if (t.doneDate) add(t.doneDate, t.key, t.ust); else missing += t.ust;
      continue;
    }
    for (const [date, m] of mine) if (m) add(date, t.key, t.ust * m / total);
    missing += t.ust * (total - inPeriod) / total;
  }
  return { days, missing };
}
