# Quebra de atividade — design

## Intenção
Na Rotina, uma tela **Quebra de atividade** para achar **subtarefas** com muitas horas concentradas e
transformá-las em tarefa de apoio (agrupadora) com N subtarefas novas, espalhando os apontamentos
entre elas. Parâmetros na tela: horas mínimas (X) e quantidade de subtarefas (N). Qualquer status.

## Revisão (2026-12-21, aprovada pelo usuário)
A primeira versão buscava Tarefas de apoio; o usuário corrigiu: a busca é por **subtarefas** (que não
são tarefas de apoio). Teste no Jira real (QSENSE-4215) confirmou:
- `POST /rest/api/3/bulk/issues/move` com `targetToSourcesMapping["QSENSE,10002"]` converte a
  subtarefa em Tarefa de apoio, mantendo a chave (assíncrono: `GET /rest/api/3/bulk/queue/{taskId}`).
  `sendBulkNotification: false` exige administrador → vai `true`. Pai no destino ("QSENSE,10002,BI-…")
  é recusado (épico de outro projeto).
- Depois, `PUT /issue/{key}` com `parent: { key: <épico> }` funciona (sem `notifyUsers=false`, que
  também exige administrador).

## Fluxo aprovado
- Busca: subtarefas do QSENSE atribuídas ao usuário, qualquer status, tempo apontado ≥ X horas.
- Lista: chave, resumo, status, agrupadora atual, épico, CAT, Tamanho, horas.
- Prévia por subtarefa: o épico que vira pai (o pai da agrupadora atual; sem épico → fica sem pai),
  N subtarefas "<resumo> - parte k/N" com CAT e Tamanho antigos (podem ser trocados), apontamentos do
  usuário divididos por ordem de data, mais ou menos igual.
- Confirmar, por subtarefa:
  1. converte para Tarefa de apoio (bulk move); falhou → nada mais muda;
  2. pai = épico; 3. Item do Catálogo = CAT-87;
  4. cria as N subtarefas com o CAT/Tamanho antigos e leva a **Em Execução**;
  5. move os apontamentos do usuário (cria na subtarefa com mesma data/duração/comentário e apaga na original).
  Falha nos passos 2–5 → resultado "com avisos", dizendo onde parou; falha ao criar subtarefa → nenhum
  apontamento é movido.

## Decisões minhas (o usuário pode corrigir)
- Só os apontamentos do usuário são movidos; os de outras pessoas ficam na agrupadora (a prévia avisa).
- Um apontamento nunca é partido; N maior que o número de apontamentos do usuário → erro na prévia.
- O resumo da original não muda. N: 2 a 20. X: 1 a 999 horas, passos de 0,25. Até 50 por vez.
- Notificações do Jira ficam ligadas (o usuário não é administrador).
- Fila única do usuário (`supportService.exclusive`), auditoria `split.run`.

## Abordagens consideradas
1. **Escolhida:** converter a própria subtarefa (bulk move) — mantém chave e histórico.
2. Criar uma Tarefa de apoio nova e cancelar a subtarefa: descartada (chave muda; cancelar pela API
   esbarra num campo obrigatório do fluxo).

## Fora do escopo
Tarefas de outros projetos, partir apontamentos, renomear a original, MCP.

## Regra do CAT-87 (22/12/2026)

- Definição do usuário: **só é tarefa de apoio quem tem o CAT-87; sem ele, é subtarefa**. A busca traz também as tarefas do tipo Tarefa de apoio com outro CAT (ex.: QSENSE-4256, ligada direto ao épico). Elas não passam pelo Mover: só trocam o CAT.
- Agrupadora CAT-87 sem subtarefas cujo histórico mostra outro CAT antes conta como quebra interrompida.
- Com menos apontamentos do que partes, os maiores são divididos em blocos de 15 min, em horários seguidos e com o mesmo comentário. O original só é apagado com todos os pedaços criados; se um falha, os outros são desfeitos.

## Ajustes após o primeiro uso real (QSENSE-4188)

- O TJMG exige **Descrição** na subtarefa. As subtarefas novas levam "Parte k de n da atividade CHAVE - resumo.".
- **Retomada de conversão interrompida.** A busca também traz Tarefas de apoio do usuário sem subtarefas que o histórico do Jira mostra que já foram subtarefa (issuetype Subtask → Task).
  - O CAT antigo vem do histórico (a troca para CAT-87). Se a tarefa já voltou para o CAT antigo, vale o atual. Se não houver CAT, a prévia pede.
  - O épico é o pai atual ou, sem pai, o épico da agrupadora antiga (do histórico).
  - Ao confirmar, não converte de novo: completa o pai e o CAT-87 se faltarem, cria as subtarefas em Em Execução e move os apontamentos.
- O JQL compara `timespent` em **minutos** (não segundos); a busca filtra as horas no próprio JQL.
