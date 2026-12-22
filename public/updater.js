// Ciclo de atualização automática com contagem regressiva. A mesma hora que a tela mostra ("próxima
// em N s") é a que dispara a leitura. Sem DOM: show(state) desenha.
//  read(): relê os dados; false = nada foi lido agora (ex.: carga em andamento); exceção = falhou.
//  paused(): true = não lê (aba escondida, painel aberto); ao voltar, lê na hora se já venceu.
//  state: { phase: 'waiting' | 'running' | 'paused', last (ms ou 0), left (s até a próxima), error }
export function createUpdater({ read, show, every, retry, paused = () => false, now = () => Date.now() }) {
  let last = 0;
  let error = '';
  let nextAt = 0;
  let running = false;
  let started = false;

  function paint() {
    if (!started) return;
    show({ phase: running ? 'running' : paused() ? 'paused' : 'waiting', last, left: Math.max(0, Math.ceil((nextAt - now()) / 1000)), error });
  }
  // Fim de uma leitura, automática ou não (carga da página, troca de período): reinicia a contagem.
  function done(message = '') {
    error = message;
    if (!message) last = now();
    nextAt = now() + (message ? retry : every);
    paint();
  }
  async function run() {
    running = true;
    paint();
    try {
      if (await read() !== false) done();
      else if (nextAt <= now()) nextAt = now() + every;
    } catch (e) {
      done(e.message);
    } finally {
      running = false;
      paint();
    }
  }
  function beat() {
    if (started && !running && !paused() && now() >= nextAt) return run();
    paint();
  }
  function start() {
    started = true;
    if (!nextAt) nextAt = now() + every;
    paint();
    setInterval(beat, 1000);
  }
  return { start, done, beat };
}

const two = (n) => String(n).padStart(2, '0');
// "às 10:05:12"; em outro dia, "em 22/12 às 10:05:12" (hora local).
export function fmtMoment(ms, now = Date.now()) {
  const d = new Date(ms);
  const day = d.toDateString() === new Date(now).toDateString() ? '' : `em ${two(d.getDate())}/${two(d.getMonth() + 1)} `;
  return `${day}às ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
