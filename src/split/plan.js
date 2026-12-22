// Quebra de atividade: divide os apontamentos (já em ordem de início) em n partes contíguas, com
// minutos mais ou menos iguais. Nenhuma parte fica vazia. Com apontamentos suficientes nenhum é
// partido; com menos apontamentos do que partes, os maiores são divididos em blocos de 15 min.
export const MIN_PARTS = 2;
export const MAX_PARTS = 20;
const STEP = 15;

export function splitWorklogs(worklogs, n) {
  const len = worklogs.length;
  if (!len) return { error: 'Não há apontamentos seus para dividir.' };
  if (len < n) return cutWorklogs(worklogs, n);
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

// Um pedaço por parte. Pedaço = o apontamento com { cut, offset (minutos desde o início dele), minutes }.
function cutWorklogs(worklogs, n) {
  const pieces = worklogs.map(() => 1);
  for (let left = n - worklogs.length; left > 0; left--) {
    // O próximo corte vai para o apontamento com os maiores pedaços.
    let best = -1;
    worklogs.forEach((w, i) => {
      if (w.minutes < (pieces[i] + 1) * STEP) return;
      if (best < 0 || w.minutes / pieces[i] > worklogs[best].minutes / pieces[best]) best = i;
    });
    if (best < 0) return { error: `Os seus apontamentos não dão para ${n} subtarefas com ao menos 15 min cada.` };
    pieces[best]++;
  }
  return {
    parts: worklogs.flatMap((w, i) => {
      if (pieces[i] === 1) return [[w]];
      const units = Math.floor(w.minutes / STEP);
      const size = Math.floor(units / pieces[i]);
      const extra = units % pieces[i];
      let offset = 0;
      return Array.from({ length: pieces[i] }, (_, k) => {
        const minutes = k === pieces[i] - 1 ? w.minutes - offset : (size + (k < extra ? 1 : 0)) * STEP;
        const piece = [{ ...w, cut: true, offset, minutes, last: k === pieces[i] - 1 }];
        offset += minutes;
        return piece;
      });
    }),
  };
}
