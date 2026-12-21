# Quebra de atividade — design

## Intenção
Na Rotina, uma tela **Quebra de atividade** para achar tarefas com muitas horas concentradas e
transformá-las em tarefa de apoio (agrupadora) com N subtarefas, espalhando os apontamentos entre elas.
Parâmetros na tela: horas mínimas (X) e quantidade de subtarefas (N). Qualquer status.

## Aprovado pelo usuário (2026-12-21)
- Busca: Tarefas de apoio do QSENSE (tipo 10002) atribuídas ao usuário, qualquer status, com tempo
  apontado ≥ X horas. Ficam fora as que já são agrupadoras (Item do Catálogo = CAT-87) e as subtarefas.
  Outros tipos/projetos ficam fora porque a API do Jira não muda tipo/projeto ("Mover").
- Lista: chave, resumo, status, CAT, horas; o usuário escolhe quais quebrar.
- Prévia por tarefa: N subtarefas "<resumo> - parte k/N", CAT e Tamanho herdados da original
  (podem ser trocados na prévia), apontamentos divididos por ordem de data, mais ou menos igual.
- Confirmar: original vira agrupadora (CAT-87), cria as subtarefas e move os apontamentos
  (o Jira não move: cria na subtarefa com a mesma data/hora/comentário e apaga na original). Auditoria.

## Decisões minhas (o usuário pode corrigir)
- Só os apontamentos **do usuário** são movidos (a API só permite apagar os próprios); os de outras
  pessoas ficam na agrupadora e a prévia avisa.
- Um apontamento nunca é partido. Divisão: em ordem de data/hora, a parte k recebe apontamentos até a
  soma acumulada passar de k/N do total. Cada subtarefa precisa de pelo menos um apontamento:
  N maior que o número de apontamentos do usuário → erro na prévia daquela tarefa.
- Ordem na gravação: cria as subtarefas → move os apontamentos → troca o CAT da original para CAT-87
  → leva as subtarefas ao status da original (se a original não estiver no status inicial). Se a
  criação falhar, a original não é alterada. Erros de um passo seguinte aparecem por tarefa.
- O resumo da original não muda.
- N: 2 a 20. X: de 1 a 999 horas, em passos de 0,25.
- Roda na fila única do usuário (`supportService.exclusive`), auditoria `split.run`.

## Abordagens consideradas
1. **Escolhida:** tela própria que reusa `supportService` (prepareGroup, createSubtask) para criar
   subtarefas, o padrão POST+DELETE de `worklogService.batchNow` para mover apontamentos e
   `statusService` para o status das subtarefas.
2. Estender o assistente de Tarefas de apoio: descartado, ele parte de um épico e cria a agrupadora do zero.
3. Só converter, sem mover horas: descartado pelo usuário (as horas devem ir para as subtarefas).

## Fora do escopo
Tarefas de outros tipos/projetos, partir apontamentos, renomear a original, MCP.
