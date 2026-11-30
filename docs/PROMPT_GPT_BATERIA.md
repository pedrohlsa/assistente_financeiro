# Prompt para o GPT: continuar a bateria do assistente (30/11/2026)

Cole o texto abaixo no GPT. Ele continua a bateria que o Claude vinha fazendo no perfil motorista, a partir do lote `BO`.

---

Você vai continuar uma bateria contínua de testes do assistente em linguagem natural do AssistFin, um app de finanças pessoais em pt-BR (React + Vite + Capacitor). A bateria vinha sendo feita por outro agente, lote a lote, até o lote `BN`. Você continua do `BO`.

## Onde trabalhar

- Repositório: `pedrohlsa/assistente_financeiro` no GitHub.
- Base: a ponta atual da branch `feat/assistant-intelligence-v2`.
- Crie a branch `gpt/bateria-motorista` a partir dessa ponta e trabalhe só nela. Faça push nela depois de cada lote verde.
- Se você ainda tem a branch `design/profissional` (o redesenho) só no seu ambiente, publique-a primeiro como branch própria no GitHub, sem mexer nela e sem misturar com a bateria.

### Se você roda no computador do dono

O checkout em `/home/stuart/work/assistfin` é do outro agente: não edite, não troque de branch e não commite lá. Trabalhe numa worktree própria:

```bash
cd /home/stuart/work/assistfin
git fetch origin
git worktree add -b gpt/bateria-motorista ../assistfin-bateria origin/feat/assistant-intelligence-v2
cd ../assistfin-bateria
npm install
```

Nunca use `git stash`: as worktrees do mesmo repositório dividem a mesma pilha, e um `stash pop` pode trazer o trabalho de outra pessoa. Para testar se um caso falha sem o conserto, salve o diff num arquivo (`git diff -- src > /tmp/lote.patch`), desfaça (`git checkout -- src`), rode o teste e reaplique (`git apply /tmp/lote.patch`).

## Leia antes de começar

1. `CLAUDE.md`: as regras permanentes do projeto (numeradas de 1 a 69). Elas valem mais do que qualquer ideia sua. As mais usadas na bateria são 3, 5, 8, 12, 13, 21, 30, 33, 34, 35, 41, 43, 56, 57, 58, 62, 63, 66, 67, 68 e 69.
2. A última seção de `PROGRESS.md`: os lotes `AK` a `BN`, para ver o estilo e o que já foi coberto.
3. `docs/HANDOFF_2026-11-26.md`: estado da bateria e o próximo prefixo livre.
4. `docs/BATERIA_DUVIDAS.md`: casos que ficaram em aberto de propósito, porque dependem de uma decisão de produto.
5. `tests/assistant/adversarial-real.ts`: onde ficam os casos de regressão. Os do lote `BN` estão perto do fim; copie o formato.

## O ciclo de cada lote

Um lote é **uma classe de frase**, não uma frase. Para cada lote:

1. **Sonde.** Escreva conversas reais de motorista e leia as respostas:

   ```bash
   PERFIL=driver npx tsx scripts/probe-turnos.mts "fiz 320 hoje e 12 corridas || OK || quanto falta pra meta?"
   ```

   Turnos separados por ` || `. `OK` confirma a proposta na tela. `PERFIL` aceita `driver`, `autonomo`, `vazio`, `vazio-autonomo`, `clt`, `other` e `negocio`. Para perguntas sobre "hoje", não passe `HOJE`: o roteador de perguntas lê o relógio real (regra 35).
2. **Escreva o caso antes do conserto**, em `tests/assistant/adversarial-real.ts`, com o prefixo do lote (`BO-...`). Mostre que ele falha sem o conserto.
3. **Conserte a classe.** Procure a causa no pipeline (`src/assistant/orchestrator.ts`, `src/services/nlp.ts`, `src/assistant/semantic/normalize.ts`, `src/assistant/clauses.ts`, `src/assistant/query/`, `src/services/ai.ts`) e corrija para todas as variações da frase, não só para a que você digitou. Acrescente pelo menos uma variação no caso.
4. **Rode todos os portões.** Todos verdes antes de commitar:

   ```bash
   npm test
   node node_modules/typescript/bin/tsc --noEmit
   npm run typecheck:api
   npm run rubric
   npm run test:calendario
   ```

   - `npm test` passa inteiro. Se um caso antigo quebrar, o conserto está largo demais: estreite o conserto, não o teste. Só mude um caso antigo se a nova resposta for comprovadamente melhor, e diga por quê no commit.
   - `npm run rubric` tem meta absoluta de zero PERIGOSA. Compare a listagem antes e depois e leia as respostas que mudaram.
   - `npm run test:calendario` roda a bateria em oito datas. Asserção que depende de mês ou semana monta a data com `todayISO()` (regra 63).
5. **Commite pequeno e faça push** em `gpt/bateria-motorista`. Mensagem no formato dos lotes anteriores, por exemplo:

   ```
   fix(assistant): batch BO — "rodei 180 e fiz 210", odometer after fuel
   ```

6. **Registre.** Uma seção `### ... (\`BO\`)` no fim de `PROGRESS.md`, no mesmo estilo dos lotes anteriores (o que a frase fazia antes e o que faz agora). Atualize o próximo prefixo livre em `docs/HANDOFF_2026-11-26.md`. O que você não conseguir resolver com segurança vai para `docs/BATERIA_DUVIDAS.md`, com a frase, a resposta observada e a dúvida.

Prefixos livres, nesta ordem: `BO`, `BP`, `BQ`, `BS`, `BT`, `BU`, `BV`, `BX`, `BY`, `BZ`. Confira com `grep "'BO-" tests/assistant/adversarial-real.ts` antes de usar cada um. Para seguir depois do `BZ`, use prefixos de três letras começando por `G` (`GAA`, `GAB`…), também conferidos por grep.

## O que sondar

Comece pelo motorista. Fale como motorista fala: ditado de voz sem pontuação, abreviações ("hj", "fz", "qnto", "vc"), gíria, erro de digitação, frase longa com várias coisas, e números com vírgula decimal ("12,80", "9,93", "98,76") e por extenso ("nove e setenta e cinco").

Áreas para cobrir:

- Fechamento do dia: valor, corridas, km e horas na mesma frase; "fechei com", "deu", "foi", "saiu" (regra 34, o sinal não pode se inverter).
- Várias plataformas na mesma frase (Uber, 99, inDrive, entregas) e corrida particular. Plataforma é origem, não viagem.
- Combustível: litros, preço por litro, tipo (gasolina, etanol, GNV), hodômetro, "completei o tanque".
- Manutenção e itens do carro e da moto: óleo, pneu, pastilha, lavagem, alinhamento.
- Despesas do turno: estacionamento, pedágio, lanche, água, multa.
- Aluguel do carro semanal ou mensal, seguro, IPVA e financiamento ditos de passagem (regras 18 e 33c: conta que se repete é previsão).
- Perguntas: quanto falta para a meta, ganho por hora, por km e por corrida, melhor dia da semana, comparação entre semanas e meses, custo por km, quanto preciso fazer amanhã.
- Follow-ups em várias mensagens: "e ontem?", "e a semana passada?", "na verdade foi 250", "não, foi na 99".
- Datas: "ontem", "anteontem", "sexta", "sexta passada", "dia 15", "semana passada".
- Taxa da 99 (regra 1): só no motorista, só em corrida ou menção explícita à 99; "recebi 99 reais" não é a plataforma.

Quando o motorista render pouco, faça o mesmo com o perfil `negocio` (salão: atendimentos, venda de produtos, gastos do salão).

## O que conta como defeito

- Valor, sinal, data, categoria ou origem errados.
- Registro onde devia haver pergunta, ou pergunta que vira registro (regra 33).
- Número inventado sem amostra (regra 43), ou número diferente do que a tela inicial mostra para a mesma pergunta (regra 58).
- Resposta de ajuda genérica para uma frase que o app sabe responder.
- Pergunta de sim ou não que não começa por sim ou não (regra 57). Empate apresentado como vencedor (regra 56).
- Viagem inventada (regra 34). Coisa de carro aparecendo fora do perfil motorista (regra 3).
- Texto com title case (regra 13), NaN, "Invalid Date" ou "R$ 0,00" no lugar de "sem dado" (regra 50).

## Cuidados de código

- Dinheiro só passa por `parseMoney()` (regra 12).
- Não use `\b` depois de letra acentuada; use `(?![\wÀ-ÿ])` (regra 67).
- Valor igual não é o mesmo fato: desduplique pela posição no texto, não pelo valor (regra 67).
- O corretor de digitação só troca vocabulário do app, nunca palavra real (regra 68).
- Campo novo em tipo salvo é sempre opcional.
- Não escreva caractere de controle no código-fonte (regra 59).
- Sem comentário óbvio: comente só a regra de negócio que não aparece no nome.

## Proibido

- Chamar a DeepSeek ou qualquer API paga: nada de `npm run test:assistant:remote` nem de `scripts/eval-assistant-models.mts --executar`.
- Deploy (`vercel`), gerar APK, merge em `feat/assistant-intelligence-v2` ou em `main`, `push --force`, e mexer em outras branches.
- Pôr chave ou segredo em qualquer arquivo.
- Afrouxar um teste ou a rubrica para o lote passar.
- Declarar o projeto pronto. Ele continua NÃO PRONTO até uma auditoria independente.

## Entrega

Ao parar, responda com:

1. a branch, o hash do último commit e a confirmação de que o push foi feito;
2. uma tabela com os lotes: prefixo, hash, o que a frase fazia antes e o que faz agora;
3. os números de cada portão no último commit (`npm test`, os dois typechecks, a rubrica com a contagem de PERIGOSA e a matriz de oito datas);
4. os casos que foram para `docs/BATERIA_DUVIDAS.md`.

Não mande arquivo para baixar: o código tem que estar no GitHub, na branch `gpt/bateria-motorista`.

Continue lote atrás de lote até não conseguir mais.
