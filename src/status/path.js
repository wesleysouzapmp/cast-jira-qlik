// Caminho de status (tela "Mudar status"). Funções puras, testadas no Node.

// Ordem conhecida das tarefas de apoio e subtarefas do TJMG (dica quando o mapa ainda não sabe o caminho).
export const LADDER = ['Aberto', 'Aguardando Execução', 'Em Execução', 'Concluído'];
// Categoria do status no Jira: A fazer → Em andamento → Concluído.
export const CATEGORY_RANK = { new: 0, indeterminate: 1, done: 2 };
export const MAX_STEPS = 8;

// Menor caminho por transições conhecidas (busca em largura). Devolve os status depois de `from`
// até `target` ([] se já está lá) ou null se o mapa não liga os dois.
export function shortestPath(edges, from, target) {
  if (from === target) return [];
  const next = new Map();
  for (const e of edges) (next.get(e.from) ?? next.set(e.from, []).get(e.from)).push(e.to);
  const prev = new Map([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift();
    for (const to of next.get(at) ?? []) {
      if (prev.has(to)) continue;
      prev.set(to, at);
      if (to === target) {
        const path = [to];
        for (let s = at; s !== from; s = prev.get(s)) path.unshift(s);
        return path;
      }
      queue.push(to);
    }
  }
  return null;
}

// Próximo passo entre as transições disponíveis agora. options: [{ id, to, cat, blocked }];
// at/atCat: status atual; visited: status já passados (não volta). Ordem de preferência:
// 1) direto ao alvo; 2) o que tem o menor caminho conhecido até o alvo; 3) mais adiante na ordem
// conhecida (LADDER); 4) categoria que avança sem passar a do alvo. null = nenhum avança.
export function pickStep({ options, at, atCat, target, targetCat, edges, visited }) {
  const open = options.filter((o) => !visited.has(o.to));
  const direct = open.find((o) => o.to === target);
  if (direct) return direct;
  let best = null;
  for (const o of open) {
    const p = shortestPath(edges, o.to, target);
    if (p && (!best || p.length < best.len)) best = { o, len: p.length };
  }
  if (best) return best.o;
  const goal = LADDER.indexOf(target);
  const here = LADDER.indexOf(at);
  if (goal >= 0 && here >= 0) {
    const ladder = open.map((o) => ({ o, i: LADDER.indexOf(o.to) })).filter((x) => x.i > here && x.i <= goal).sort((a, b) => b.i - a.i);
    if (ladder.length) return ladder[0].o;
  }
  const rank = (c) => CATEGORY_RANK[c] ?? -1;
  if (rank(atCat) >= 0 && rank(targetCat) > rank(atCat)) {
    const cat = open.filter((o) => rank(o.cat) > rank(atCat) && rank(o.cat) <= rank(targetCat)).sort((a, b) => rank(a.cat) - rank(b.cat));
    if (cat.length) return cat[0];
  }
  return null;
}
