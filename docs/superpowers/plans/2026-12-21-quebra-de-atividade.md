# Quebra de atividade — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tela "Quebra de atividade" na Rotina: acha Tarefas de apoio com ≥ X horas, e para as escolhidas cria N subtarefas, move os apontamentos do usuário para elas e transforma a original em agrupadora (CAT-87).

**Architecture:** Função pura de divisão (`src/split/plan.js`), serviço `src/split/service.js` que usa o client do Jira, o `supportService` (prepareGroup/createSubtask) e o `statusService` (change), rotas em `src/server.js`, tela `public/quebra.html` + `public/quebra.js`.

**Tech Stack:** Node 24, Express 5, node:test, front sem framework (CSP estrita, `el()` + textContent).

**Spec:** `docs/superpowers/specs/2026-12-21-quebra-de-atividade-design.md`

## Global Constraints
- Busca: `project = QSENSE AND issuetype = 10002 AND assignee = currentUser()` (qualquer status); fora: CAT-87 e subtarefas.
- X: 1 a 999 horas, passo 0,25. N: 2 a 20. Até 50 tarefas por pedido.
- Subtarefa: resumo `<resumo da original> - parte k/N`, descrição vazia, CAT e Tamanho herdados (ou os escolhidos na prévia).
- Só apontamentos do usuário (author.accountId = myself) são movidos; nunca partidos.
- Ordem: criar subtarefas → mover (POST na subtarefa com `started`, `timeSpentSeconds` e `comment` originais; depois DELETE na original, `notifyUsers=false`) → PUT Item do Catálogo = opção CAT-87 → `statusService.change` das subtarefas para o status da original.
- Falha ao criar qualquer subtarefa: para a tarefa ali, sem mover nem trocar o CAT.
- Gravação dentro de `supportService.exclusive`; auditoria `split.run`.
- Front: textContent sempre; nada de estilo inline; link "Quebra de atividade" depois de "Mudar status" no menu de todas as páginas.

## Review Focus
- Tarefa que virou agrupadora entre a prévia e a confirmação → erro naquela tarefa, nada gravado.
- N maior que o número de apontamentos do usuário → erro claro na prévia e na gravação.
- Tarefa com apontamentos de outras pessoas → prévia avisa os minutos que ficam na agrupadora.
- DELETE da original falha depois do POST → resultado "duplicado", com aviso para conferir (sem repetir).
- CAT ou Tamanho fora do catálogo do tipo subtarefa → erro da createSubtask aparece na tarefa.

---

### Task 1: Divisão dos apontamentos

**Files:** Create `src/split/plan.js`; Test `test/split.plan.test.js`

**Interfaces — Produces:** `splitWorklogs(worklogs, n) -> { parts: Worklog[][] } | { error: string }` (worklogs já ordenados por início; cada um tem `minutes`); `MIN_PARTS = 2`, `MAX_PARTS = 20`.

Algoritmo: total T; percorre em ordem; o apontamento i vai para a parte k = mín(n-1, floor(acumuladoAntes × n / T)); depois, garante parte não vazia: se alguma parte ficar vazia, retorna erro. Com menos apontamentos que n: `{ error: 'Só há A apontamento(s) seu(s); escolha até A subtarefa(s).' }` (A ≥ 2) ou `'É preciso ao menos 2 apontamentos seus para quebrar.'`.

- [ ] Testes: 4×60 min em 2 partes → [[1,2],[3,4]]; [240,15,15,15] em 2 → parte 1 = [240], parte 2 = 3 restantes; 3 apontamentos em 4 partes → erro com "até 3"; 1 apontamento → erro "ao menos 2"; nenhum apontamento é partido (soma das partes = total).
- [ ] Rodar `node --test test/split.plan.test.js` → falha; implementar; passa; commit.

### Task 2: Serviço (busca, prévia, gravação) e entrada

**Files:** Create `src/split/service.js`; Modify `src/context.js` (ctx.splitService); Test `test/split.service.test.js` (fake próprio do client, supportService e statusService)

**Interfaces — Produces:**
- `parseSplitQuery(query) -> { minHours }`, `parseSplitInput(body) -> { items: [{ key, parts, cat?, size? }] }` (RangeError com mensagem em pt-BR).
- `createSplitService({ client, baseUrl, supportService, statusService })` →
  - `candidates({ minHours }) -> { items: [{ key, url, summary, status, cat, catLabel, size, timeSpentMin, parent }], truncated }` (timespent ≥ minHours×60, sem CAT-87; ordenado por horas desc).
  - `preview({ items }) -> { items: [{ key, summary, status, cat, size, totalMin, mineMin, othersMin, parts: [{ summary, minutes, count, from, to }] } | { key, error }] }` (from/to = datas AAAA-MM-DD).
  - `run({ items }) -> { results: [{ key, status: 'done'|'partial'|'error', subtasks: [{ key, url }], moved, duplicated: [ids], errors: [string], statusChange? }] }`.
- **Consumes:** `supportService.prepareGroup()` (`{ groupCat, catField, size, acc, type }`), `supportService.createSubtask(prep, { groupKey, epic: null, task: { cat, size, summary, description: '' } })`, `statusService.change({ keys, target })`, `supportTaskInfo`, `optionText`, `isGroupInfo`, `QSENSE`.

Leitura: `/rest/api/3/issue/bulkfetch` (campos summary, status, issuetype, project, parent, assignee, timespent, Item do Catálogo, Tamanho = `prep.size.id`); apontamentos: `GET /rest/api/3/issue/{key}/worklog?maxResults=5000`. A gravação relê tudo (não confia na prévia) e recusa: não é tipo 10002 do QSENSE, não é do usuário, já é CAT-87, é subtarefa.

- [ ] Testes (fake): candidates filtra por horas e exclui CAT-87; preview divide e informa othersMin; preview com N demais → `{ key, error }`; run cria N subtarefas com "parte k/N", move só os apontamentos do usuário (POST com started/comment originais + DELETE), troca o CAT para a opção CAT-87, chama change com o status da original; run numa tarefa que virou CAT-87 → error e nenhuma escrita; falha na 2ª subtarefa → error, nenhum apontamento movido, CAT intacto; DELETE falhando → `duplicated` e status `partial`; parseSplitInput recusa N=1, N=21, chave inválida, 51 itens.
- [ ] Rodar → falha; implementar; passa; `npm test` inteiro verde; commit.

### Task 3: Rotas

**Files:** Modify `src/server.js` (`registerSplitRoutes`); Test `test/server.split.test.js`

- `GET /api/split/candidates?minHours=` → `ctx.splitService.candidates`; `POST /api/split/preview`; `POST /api/split/run` dentro de `ctx.supportService.exclusive`, auditoria `split.run` com `{ items: [{ key, parts }], done: [keys], errors: [keys] }`. RangeError → 400.
- [ ] Testes no padrão de `test/server.status.test.js`: 400 com minHours inválido; prévia sem auditoria; run auditado. Rodar, implementar, passar, commit.

### Task 4: Tela

**Files:** Create `public/quebra.html`, `public/quebra.js`; Modify o menu de todas as `public/*.html` que têm "Mudar status".

- Filtros: "Horas mínimas" (number, min 1, step 0.25, padrão 40), "Subtarefas por tarefa" (number 2–20, padrão 4), botão Buscar.
- Tabela: marcar, chave (link), resumo, status, CAT, Tamanho, horas. Botão "Ver prévia" (marcadas).
- Diálogo de prévia: por tarefa, CAT (texto) e Tamanho (P/M/G/Hora) editáveis + lista das partes (resumo, horas, nº de apontamentos, período) + aviso de minutos de outras pessoas; "Atualizar prévia" e "Confirmar". Depois, resultado por tarefa com links das subtarefas e erros.
- [ ] Conferir no mock ("apoio-mock") com o fluxo completo e console sem erros; commit.
