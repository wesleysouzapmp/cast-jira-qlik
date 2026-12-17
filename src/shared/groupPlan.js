// Tarefa agrupadora com subtarefas (Parte 3): regras puras do wizard "Tarefas de apoio" e da
// divisão por fase de "Apontar horas". Sem imports: usado no navegador (/lib/groupPlan.js) e no
// servidor (validação), com os mesmos números nos dois lados.
// Tudo em minutos, blocos de 15 min. Datas 'AAAA-MM-DD', horários em minutos desde 00:00.

export const PHASES = [
  { id: 'analise', label: 'Análise' },
  { id: 'execucao', label: 'Execução' },
  { id: 'testes', label: 'Testes' },
  { id: 'producao', label: 'Produção' },
];
export const PHASE_IDS = PHASES.map((p) => p.id);
export const DEFAULT_PERCENT = { analise: 10, execucao: 50, testes: 30, producao: 10 };
// Subtarefa criada fora do app (sem fase guardada) conta como Execução.
export const DEFAULT_PHASE = 'execucao';
export const GROUP_CAT = 'CAT-87';
export const GROUP_TITLE = 'Apoio da demanda {EPICO}';
export const GROUP_INTRO = 'As atividades realizadas foram:';
export const GROUP_LIMITS = {
  subtaskMax: 450, // 7h30 por subtarefa
  totalMin: 15,
  totalMax: 200 * 60,
  activityMin: 10,
  activityMax: 300,
  activities: 60,
  title: 255,
  description: 2000,
  notes: 1000, // descrição livre do assistente (gera as atividades e abre a descrição da agrupadora)
  comment: 1000,
  entryMax: 480,
};
// Rascunho (lista de subtarefas com CAT/tamanho opcionais e atividades): limites ao salvar.
export const DRAFT_LIMITS = { subtasks: 20, activities: 50 };

const STEP = 15;
const ELLIPSIS = '…';
const floor15 = (m) => Math.floor(m / STEP) * STEP;
const ceil15 = (m) => Math.ceil(m / STEP) * STEP;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - ELLIPSIS.length)}${ELLIPSIS}` : s);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "40h", "7h30", "0h15" (como a spec escreve as horas).
export function fmtHours(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}h${m ? String(m).padStart(2, '0') : ''}`;
}

// Quantidade de subtarefas: uma a cada 7h30 informadas (⌈total ÷ 7h30⌉).
export function subtaskCount(totalMin) {
  return Math.max(1, Math.ceil(totalMin / GROUP_LIMITS.subtaskMax));
}

// Quantidade escolhida no passo Horas: de subtaskCount (o mínimo pelas horas) até uma por atividade,
// limitada a subtarefas de pelo menos 15 min.
export function maxSubtasks(totalMin, activityCount) {
  return Math.min(activityCount, Math.floor(totalMin / STEP));
}

// Problema da quantidade escolhida ('' = ok). A falta de atividade para o mínimo é shortageMessage.
export function countProblem(totalMin, activityCount, count) {
  if (!Number.isInteger(count) || count < 1) return 'Informe a quantidade de subtarefas.';
  const min = subtaskCount(totalMin);
  if (count < min) return `Para ${fmtHours(totalMin)} são pelo menos ${plural(min, 'subtarefa', 'subtarefas')} (uma a cada 7h30).`;
  const max = maxSubtasks(totalMin, activityCount);
  if (count > max) return `No máximo ${plural(max, 'subtarefa', 'subtarefas')} (uma por atividade, cada uma com pelo menos 15 min).`;
  return '';
}

// Mensagem de falta de insumo (menos atividades que subtarefas) ou '' quando dá.
export function shortageMessage(totalMin, activityCount) {
  const n = subtaskCount(totalMin);
  if (activityCount >= n) return '';
  const need = n - activityCount;
  return `${fmtHours(totalMin)} ${n === 1 ? 'exige 1 subtarefa' : `exigem ${n} subtarefas`}; você descreveu ${plural(activityCount, 'atividade', 'atividades')}. Detalhe mais ${plural(need, 'atividade', 'atividades')}.`;
}

// Atividades em ordem, em blocos seguidos, entre n subtarefas: as primeiras recebem uma a mais
// quando a divisão não é exata. Devolve n listas de índices (cada uma com pelo menos 1) ou null.
export function distributeActivities(count, n) {
  if (!Number.isInteger(count) || !Number.isInteger(n) || n < 1 || count < n) return null;
  const base = Math.floor(count / n);
  const extra = count % n;
  const out = [];
  let next = 0;
  for (let i = 0; i < n; i++) {
    const size = base + (i < extra ? 1 : 0);
    out.push(Array.from({ length: size }, (_, k) => next + k));
    next += size;
  }
  return out;
}

// Fase da maioria das ações; em empate, a que aparece primeiro.
export function majorityPhase(phases) {
  const count = new Map();
  for (const p of phases) count.set(p, (count.get(p) ?? 0) + 1);
  let best = null;
  for (const p of phases) if (best === null || count.get(p) > count.get(best)) best = p;
  return best ?? DEFAULT_PHASE;
}

// Texto da atividade sem a ação repetida no começo ("analisar o script" com ação Analisar → "o script").
function rest({ action, text }) {
  const a = String(action ?? '').trim();
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  return a && t.toLowerCase().startsWith(`${a.toLowerCase()} `) ? t.slice(a.length + 1).trim() : t;
}
// Linha do texto gerado: ação + atividade ("Analisar o script SQL e o documento de negócio").
export function activityLine(act) {
  return `${String(act.action ?? '').trim()} ${rest(act)}`.trim();
}
// Título padrão: "<Ação da 1ª atividade> - <atividade>".
export function defaultSubtaskTitle(first) {
  return cut(`${String(first.action ?? '').trim()} - ${rest(first)}`, GROUP_LIMITS.title);
}
const numbered = (acts) => acts.map((a, i) => `${i + 1}. ${activityLine(a)}`).join('\n');
export function subtaskDescription(acts) {
  return cut(numbered(acts), GROUP_LIMITS.description);
}
// notes: descrição livre escrita no assistente; vem antes da lista de atividades.
export function groupDescription(acts, notes = '') {
  const head = String(notes ?? '').trim();
  return cut(`${head ? `${head}\n\n` : ''}${GROUP_INTRO}\n${numbered(acts)}`, GROUP_LIMITS.description);
}

// Descrição livre → atividades, sem IA: uma por linha (marcadores "-", "*", "1." e "1)" saem);
// texto de uma linha só é quebrado em frases. Linha que começa com uma ação da lista já vem com
// ela (e o texto sem o verbo); senão a ação fica vazia para escolher. actions: nomes das ações.
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function activitiesFromText(text, actions) {
  let lines = String(text ?? '').split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  if (lines.length === 1) lines = lines[0].split(/(?<=[.;])\s+/).map((l) => l.trim()).filter(Boolean);
  const byLength = [...actions].sort((a, b) => b.length - a.length);
  return lines.slice(0, GROUP_LIMITS.activities).map((line) => {
    const clean = line.replace(/[.;]+$/, '').trim();
    const action = byLength.find((a) => fold(clean).startsWith(`${fold(a)} `)) ?? '';
    const body = action ? clean.slice(action.length).trim() : clean;
    return { action, text: cut(body, GROUP_LIMITS.activityMax) };
  });
}

// Proposta das subtarefas. activities: [{ action, text, phase }].
// Devolve { subtasks: [{ activities: [índices], phase, summary, description }] } ou { error }.
// count: quantidade escolhida no passo Horas (padrão: o mínimo pelas horas).
export function proposeSubtasks(activities, totalMin, count = subtaskCount(totalMin)) {
  const n = count;
  if (activities.length < subtaskCount(totalMin)) return { error: shortageMessage(totalMin, activities.length) };
  const blocks = distributeActivities(activities.length, n);
  if (!blocks) return { error: shortageMessage(totalMin, activities.length) };
  return { subtasks: blocks.map((idx) => describeBlock(activities, idx)) };
}

// Fase, título e descrição padrão de um bloco de atividades.
export function describeBlock(activities, idx) {
  const acts = idx.map((i) => activities[i]);
  return { activities: idx, phase: majorityPhase(acts.map((a) => a.phase)), summary: defaultSubtaskTitle(acts[0]), description: subtaskDescription(acts) };
}

// ---- Rascunho carregado no wizard ----
// Atividades do rascunho em ordem (achatadas), cada uma com origin = índice da subtarefa do rascunho
// de onde veio. Linhas novas no passo 2 ficam com origin null.
export function flattenDraft(subtasks) {
  return (subtasks ?? []).flatMap((s, i) => (s.activities ?? []).map((a) => ({ action: a.action, text: a.text, origin: i })));
}

export const DRAFT_CAT_GONE = 'o CAT do rascunho não está mais no catálogo';
export const DRAFT_SIZE_GONE = 'o tamanho do rascunho não está mais no catálogo';

// CAT e tamanho herdados de uma subtarefa do rascunho, conferidos no catálogo ([{ cat, size }]).
// O que saiu do catálogo fica vazio, com aviso.
function inherit(src, catalog) {
  if (!src?.cat) return { cat: '', size: '', warning: '' };
  const sizes = catalog.filter((i) => i.cat === src.cat).map((i) => i.size);
  if (!sizes.length) return { cat: '', size: '', warning: DRAFT_CAT_GONE };
  if (!src.size) return { cat: src.cat, size: '', warning: '' };
  if (!sizes.includes(src.size)) return { cat: src.cat, size: '', warning: DRAFT_SIZE_GONE };
  return { cat: src.cat, size: src.size, warning: '' };
}

// Proposta das subtarefas quando o passo 2 veio de um rascunho.
// activities: [{ action, text, phase, origin }]; draft: subtarefas do rascunho [{ cat, size }];
// catalog: itens do catálogo de UST [{ cat, size }]. count: quantidade escolhida (padrão: a das horas).
// - Mesma quantidade do rascunho, com toda atividade vinda dele, em ordem, e cada subtarefa do
//   rascunho com pelo menos 1 atividade: usa o agrupamento do rascunho (exact = true).
// - Senão: distribuição de hoje (proposeSubtasks), e cada subtarefa herda CAT e tamanho da subtarefa
//   do rascunho de onde veio a sua 1ª atividade (sem origem: vazio).
// Devolve { subtasks: [{ activities, phase, summary, description, cat, size, warning }], exact } ou { error }.
export function proposeFromDraft(activities, totalMin, draft, catalog = [], count = subtaskCount(totalMin)) {
  const n = count;
  if (activities.length < subtaskCount(totalMin)) return { error: shortageMessage(totalMin, activities.length) };
  const origins = activities.map((a) => (Number.isInteger(a.origin) ? a.origin : null));
  let blocks = null;
  if (n === draft.length && origins.every((o) => o !== null) && origins.every((o, i) => i === 0 || o >= origins[i - 1])) {
    const groups = draft.map(() => []);
    origins.forEach((o, i) => groups[o]?.push(i));
    if (groups.every((g) => g.length) && isValidPartition(groups, activities.length)) blocks = groups;
  }
  const exact = Boolean(blocks);
  if (!blocks) blocks = distributeActivities(activities.length, n);
  return {
    exact,
    subtasks: blocks.map((idx, i) => ({
      ...describeBlock(activities, idx),
      ...inherit(exact ? draft[i] : draft[origins[idx[0]]], catalog),
    })),
  };
}

// Passo 4 refeito (horas, atividades ou rascunho mudaram): o CAT/tamanho que a pessoa escolheu à
// mão fica, por posição; o resto vem da proposta nova (do rascunho ou vazio). Editar o CAT leva o
// tamanho junto (o tamanho foi escolhido para aquele CAT). Tamanho editado sozinho só fica se o CAT
// resultante é o mesmo com que foi escolhido; senão volta a vir da proposta (e deixa de contar como
// editado). Campo editado não mostra aviso do rascunho.
// proposed: [{ cat, size, warning }]; previous: [{ cat, size, catEdited, sizeEdited }] (o passo 4 de antes).
export function keepEditedPicks(proposed, previous = []) {
  return proposed.map((p, i) => {
    const old = previous[i];
    const catEdited = Boolean(old?.catEdited);
    const cat = catEdited ? old.cat : p.cat;
    const sizeEdited = Boolean(old?.sizeEdited) && (catEdited || old.cat === cat);
    const size = catEdited || sizeEdited ? old.size : p.size;
    const warning = catEdited || (sizeEdited && p.warning === DRAFT_SIZE_GONE) ? '' : p.warning ?? '';
    return { ...p, cat, size, warning, catEdited, sizeEdited };
  });
}

// O bloco de cada subtarefa precisa ser contíguo, em ordem, cobrindo todas as atividades e com
// pelo menos 1 atividade por subtarefa (mover só entre vizinhas mantém isso).
export function isValidPartition(blocks, count) {
  if (!Array.isArray(blocks) || !blocks.length) return false;
  let next = 0;
  for (const b of blocks) {
    if (!Array.isArray(b) || !b.length) return false;
    for (const i of b) { if (i !== next) return false; next++; }
  }
  return next === count;
}

// Move a última atividade da subtarefa i para o começo da próxima (dir = 1) ou a primeira para o
// fim da anterior (dir = -1). Devolve os blocos novos ou null se a origem ficaria vazia.
export function moveActivity(blocks, i, dir) {
  const j = i + dir;
  if (!blocks[i] || !blocks[j] || blocks[i].length < 2) return null;
  const out = blocks.map((b) => [...b]);
  if (dir === 1) out[j].unshift(out[i].pop());
  else out[j].push(out[i].shift());
  return out;
}

// Dividir por percentual. phases: fase de cada subtarefa (em ordem); percents: { fase: % }.
// - Fase sem subtarefa não entra; o percentual dela é redistribuído proporcionalmente.
// - Horas da fase em blocos de 15 min; a sobra do arredondamento vai para a primeira fase presente.
// - Dentro da fase, partes iguais em blocos de 15 min; a sobra vai para a primeira subtarefa dela.
// - cap (padrão 7h30): o que passar do máximo vai para as outras subtarefas da mesma fase e depois
//   para as demais, em ordem (adjusted = true). Use cap = Infinity para não limitar.
// Devolve { minutes: [por subtarefa], byPhase: { fase: minutos }, adjusted }.
export function splitByPercent(totalMin, phases, percents = DEFAULT_PERCENT, { cap = GROUP_LIMITS.subtaskMax } = {}) {
  const present = PHASE_IDS.filter((p) => phases.includes(p));
  const pct = (p) => Math.max(Number(percents?.[p]) || 0, 0);
  const sum = present.reduce((s, p) => s + pct(p), 0);
  const byPhase = {};
  for (const p of present) byPhase[p] = sum > 0 ? floor15((totalMin * pct(p)) / sum) : floor15(totalMin / present.length);
  const used = present.reduce((s, p) => s + byPhase[p], 0);
  if (present.length) byPhase[present[0]] += totalMin - used;
  const minutes = phases.map(() => 0);
  for (const p of present) {
    const idx = phases.map((x, i) => (x === p ? i : -1)).filter((i) => i >= 0);
    const each = floor15(byPhase[p] / idx.length);
    idx.forEach((i) => { minutes[i] = each; });
    minutes[idx[0]] += byPhase[p] - each * idx.length;
  }
  let adjusted = false;
  for (let i = 0; i < minutes.length; i++) {
    let over = minutes[i] - cap;
    if (over <= 0) continue;
    adjusted = true;
    minutes[i] = cap;
    const order = [...phases.keys()].filter((k) => k !== i).sort((a, b) => (phases[a] === phases[i] ? 0 : 1) - (phases[b] === phases[i] ? 0 : 1) || a - b);
    for (const k of order) {
      if (over <= 0) break;
      const room = Math.max(cap - minutes[k], 0);
      const give = Math.min(room, over);
      minutes[k] += give;
      over -= give;
    }
    if (over > 0) minutes[i] += over; // não coube em lugar nenhum: a validação acusa
  }
  return { minutes, byPhase, adjusted };
}

// Problemas das horas das subtarefas (lista vazia = ok): blocos de 15, de 15 min a 7h30, soma = total.
export function hoursProblems(minutes, totalMin) {
  const out = [];
  minutes.forEach((m, i) => {
    if (!Number.isInteger(m) || m < STEP || m % STEP) out.push(`Subtarefa ${i + 1}: informe as horas em blocos de 15 min.`);
    else if (m > GROUP_LIMITS.subtaskMax) out.push(`Subtarefa ${i + 1}: no máximo ${fmtHours(GROUP_LIMITS.subtaskMax)}.`);
  });
  const sum = minutes.reduce((s, m) => s + (Number.isInteger(m) ? m : 0), 0);
  if (!out.length && sum !== totalMin) out.push(`A soma das subtarefas (${fmtHours(sum)}) precisa fechar o total de ${fmtHours(totalMin)}.`);
  return out;
}

// ---- Datas dos apontamentos ----
export function addDaysIso(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function isWorkday(date, holidays = new Set()) {
  const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
  return wd !== 0 && wd !== 6 && !holidays.has(date);
}
const hhmm = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const MAX_PLAN_DAYS = 400;

// Distribui as horas de cada subtarefa (em ordem) pelos dias úteis a partir de startDate, começando
// em startTime todo dia, sem passar do limite diário (somando os apontamentos que já existem, busy)
// e sem sobrepor busy. Uma subtarefa que não cabe no dia continua no próximo dia útil.
// busy: [{ date, startMin, endMin }]. Devolve { entries: [{ sub, date, start, minutes }], unallocated }.
export function planCalendar({ minutes, startDate, startTime = '08:00', dailyLimit = 480, holidays = new Set(), busy = [] }) {
  const entries = [];
  const first = toMin(startTime);
  let date = startDate;
  let day = null;
  const open = () => {
    const mine = busy.filter((b) => b.date === date).sort((a, b) => a.startMin - b.startMin);
    let wins = [[first, 1440]];
    for (const b of mine) {
      wins = wins.flatMap(([a, z]) => {
        if (b.endMin <= a || b.startMin >= z) return [[a, z]];
        return [...(b.startMin > a ? [[a, b.startMin]] : []), ...(b.endMin < z ? [[b.endMin, z]] : [])];
      });
    }
    wins = wins.map(([a, z]) => [ceil15(a), floor15(z)]).filter(([a, z]) => z > a);
    day = { wins, wi: 0, cursor: wins[0]?.[0], room: floor15(dailyLimit - mine.reduce((s, b) => s + (b.endMin - b.startMin), 0)) };
  };
  const nextDay = () => { do date = addDaysIso(date, 1); while (!isWorkday(date, holidays)); open(); };
  while (!isWorkday(date, holidays)) date = addDaysIso(date, 1);
  open();
  let days = 0;
  for (const [sub, total] of minutes.entries()) {
    let left = total;
    while (left > 0) {
      if (days > MAX_PLAN_DAYS) return { entries, unallocated: minutes.slice(sub).reduce((s, m, k) => s + (k ? m : left), 0) };
      const win = day.wins[day.wi];
      if (!win || day.room <= 0) { nextDay(); days++; continue; }
      if (day.cursor >= win[1]) { day.wi++; day.cursor = day.wins[day.wi]?.[0]; continue; }
      const chunk = Math.min(left, win[1] - day.cursor, day.room, GROUP_LIMITS.entryMax);
      if (chunk <= 0) { nextDay(); days++; continue; }
      const last = entries.at(-1);
      // Mesmo dia, mesma subtarefa e emendado: um apontamento só (até 8h).
      if (last && last.sub === sub && last.date === date && toMin(last.start) + last.minutes === day.cursor && last.minutes + chunk <= GROUP_LIMITS.entryMax) last.minutes += chunk;
      else entries.push({ sub, date, start: hhmm(day.cursor), minutes: chunk });
      day.cursor += chunk;
      day.room -= chunk;
      left -= chunk;
    }
  }
  return { entries, unallocated: 0 };
}

// Total por dia dos apontamentos novos: Map data → minutos.
export function minutesByDay(entries) {
  const out = new Map();
  for (const e of entries) out.set(e.date, (out.get(e.date) ?? 0) + e.minutes);
  return out;
}

// Apontamentos automáticos que ainda vão ser gravados entre from e to: regras ativas (sem pausa
// geral), nos dias úteis da vigência, de hoje em diante. Um dia em que já há apontamento no horário
// da regra fica de fora (já foi gravado, ou a regra não grava por cima). status: o do agendador
// ({ paused, rules }). Saída: [{ date, start, minutes, label }].
export function autoPlanned(status, { from, to, today, holidays = new Set(), existing = [] }) {
  if (!status || status.paused || status.disabled || !Array.isArray(status.rules)) return [];
  const out = [];
  for (const r of status.rules) {
    if (!r?.enabled) continue;
    let date = [from, today, r.since].filter(Boolean).sort().at(-1);
    const last = r.until && r.until < to ? r.until : to;
    const a = toMin(r.start);
    for (; date <= last; date = addDaysIso(date, 1)) {
      if (!isWorkday(date, holidays)) continue;
      if (existing.some((e) => e.date === date && a < toMin(e.start) + e.minutes && toMin(e.start) < a + r.minutes)) continue;
      out.push({ date, start: r.start, minutes: r.minutes, label: r.key ?? (r.summary ? monthText(r.summary, date) : 'automático') });
    }
  }
  return out;
}

// {MM/AAAA}, {MM} e {AAAA} do título da regra com o mês do dia (como o agendador faz).
function monthText(text, date) {
  const [y, m] = date.split('-');
  return text.replaceAll('{MM/AAAA}', `${m}/${y}`).replaceAll('{MM}', m).replaceAll('{AAAA}', y);
}

// Horas de cada dia que recebe apontamento novo: já apontado no Jira (existing: { issueKey, date,
// start, minutes }), automáticos previstos (auto) e os novos (worklogs). overBy: quanto passa do
// limite diário (0 = cabe). clashes: apontamento novo (index) que bate no horário de outro (já
// apontado, automático ou um novo anterior).
export function dayReport({ worklogs, existing = [], auto = [], dailyLimit = 480 }) {
  const others = [
    ...existing.map((e) => ({ date: e.date, start: e.start, minutes: e.minutes, label: e.issueKey })),
    ...auto.map((e) => ({ date: e.date, start: e.start, minutes: e.minutes, label: `${e.label} (automático)` })),
  ];
  const clashes = [];
  worklogs.forEach((w, index) => {
    const a = toMin(w.start);
    // Também contra os novos anteriores a ele (dois novos no mesmo horário).
    const earlier = worklogs.slice(0, index).map((o, k) => ({ ...o, label: `apontamento ${k + 1}` }));
    const hit = [...others, ...earlier].find((o) => o.date === w.date && a < toMin(o.start) + o.minutes && toMin(o.start) < a + w.minutes);
    if (hit) clashes.push({ index, label: hit.label, start: hit.start });
  });
  const sum = (list) => list.reduce((s, x) => s + x.minutes, 0);
  const brief = (x, label) => ({ label: label(x), start: x.start, minutes: x.minutes });
  const days = [...minutesByDay(worklogs)].sort(([x], [y]) => x.localeCompare(y)).map(([date, newMinutes]) => {
    const ex = existing.filter((e) => e.date === date);
    const au = auto.filter((e) => e.date === date);
    const totalMinutes = sum(ex) + sum(au) + newMinutes;
    return {
      date,
      existing: ex.map((e) => brief(e, (x) => x.issueKey)), existingMinutes: sum(ex),
      auto: au.map((e) => brief(e, (x) => x.label)), autoMinutes: sum(au),
      newMinutes, totalMinutes, overBy: Math.max(0, totalMinutes - dailyLimit),
    };
  });
  return { days, clashes };
}

// Apontamentos que batem com outro (já apontado, automático ou novo anterior) ou que passam o
// limite do dia vão, inteiros, para o próximo horário livre: no mesmo dia a partir de startTime e,
// se não couber, nos próximos dias úteis. Os outros ficam onde estão.
// busy: [{ date, startMin, endMin }]. Devolve { worklogs (por data e hora), moved, unallocated }.
export function moveClashes({ worklogs, busy = [], startTime = '08:00', dailyLimit = 480, holidays = new Set() }) {
  const taken = busy.map((b) => ({ ...b }));
  const used = (date) => taken.filter((b) => b.date === date).reduce((s, b) => s + (b.endMin - b.startMin), 0);
  const free = (date, a, z) => z <= 1440 && !taken.some((b) => b.date === date && a < b.endMin && b.startMin < z);
  const kept = [];
  const moving = [];
  for (const w of worklogs) {
    const a = toMin(w.start);
    if (free(w.date, a, a + w.minutes) && used(w.date) + w.minutes <= dailyLimit) {
      kept.push(w);
      taken.push({ date: w.date, startMin: a, endMin: a + w.minutes });
    } else moving.push(w);
  }
  const first = ceil15(toMin(startTime));
  let unallocated = 0;
  const placed = moving.map((w) => {
    let date = w.date;
    for (let days = 0; days <= MAX_PLAN_DAYS; days++) {
      if (isWorkday(date, holidays) && used(date) + w.minutes <= dailyLimit) {
        for (let a = first; a + w.minutes <= 1440; a += STEP) {
          if (free(date, a, a + w.minutes)) {
            taken.push({ date, startMin: a, endMin: a + w.minutes });
            return { ...w, date, start: hhmm(a) };
          }
        }
      }
      date = addDaysIso(date, 1);
    }
    unallocated += w.minutes;
    return w;
  });
  const out = [...kept, ...placed].sort((x, y) => x.date.localeCompare(y.date) || x.start.localeCompare(y.start));
  return { worklogs: out, moved: moving.length, unallocated };
}
