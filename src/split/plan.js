// Quebra de atividade: divide os apontamentos (já em ordem de início) em n partes contíguas, com
// minutos mais ou menos iguais. Nenhum apontamento é partido e nenhuma parte fica vazia.
export const MIN_PARTS = 2;
export const MAX_PARTS = 20;

export function splitWorklogs(worklogs, n) {
  const len = worklogs.length;
  if (len < MIN_PARTS) return { error: 'É preciso ao menos 2 apontamentos seus para quebrar a tarefa.' };
  if (len < n) return { error: `Só há ${len} apontamentos seus; escolha até ${len} subtarefas.` };
  const total = worklogs.reduce((t, w) => t + w.minutes, 0) || 1;
  const parts = Array.from({ length: n }, () => []);
  let before = 0;
  let prev = -1;
  worklogs.forEach((w, i) => {
    // Parte pela soma acumulada, sem pular parte e deixando apontamentos para as que faltam.
    let k = Math.min(Math.floor((before * n) / total), prev + 1, n - 1);
    k = Math.max(k, prev, n - (len - i));
    parts[k].push(w);
    before += w.minutes;
    prev = k;
  });
  return { parts };
}
