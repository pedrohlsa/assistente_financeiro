# Funções que faltam no AssistFin (30/11/2026, Claude)

O dono pediu uma revisão do app inteiro: o que as pessoas precisam de verdade e ainda não existe, a começar pelo motorista. Este documento traz o que o app faz hoje, os defeitos encontrados no caminho e as propostas em ordem de prioridade.

**Situação em 01/12/2026:** os defeitos 1, 2 e 4 e as propostas 1 a 9 foram feitos; o defeito 3 também: seguro, IPVA e licenciamento têm data e aviso em Documentos e seguros, e, sem o campo "Custos fixos mensais" preenchido, entram no custo por km pelo valor anotado ÷ 12 (o cadastro em etapas veio no redesenho; o resto está na última seção do `PROGRESS.md`). A proposta 10, lançar sem abrir o app, depende de código nativo e de gerar o APK, e ficou para depois.

## O que o cadastro pergunta hoje

O onboarding (`src/screens/Onboarding.tsx`) tem quatro telas:

1. Nome.
2. Perfil: motorista, autônomo, CLT ou outro.
3. Prioridade: "Controlar gastos", "Ganhar mais", "Sair das dívidas", "Comprar algo" ou "Entender meu dinheiro".
4. Uma meta de compra, opcional.

Para o motorista, não há nenhuma pergunta sobre o carro, o trabalho ou as contas dele. O veículo é cadastrado depois, em Mais → Meu veículo, que pede só marca, modelo, ano, hodômetro e média de km por dia. Seguro, IPVA, financiamento e locação entram num campo único, "Custos fixos mensais (R$)", nas Configurações, sem vencimento e sem aviso.

## Defeitos encontrados (corrigir antes das ideias)

1. **A prioridade do cadastro não é usada.** `settings.priority` é gravada e nenhum código lê o valor. Quem escolhe "Sair das dívidas" recebe o mesmo app de quem escolhe "Comprar algo". Ou a tela sai do cadastro, ou passa a mudar alguma coisa (ver a proposta 4).
2. **A meta diária do motorista e a meta mensal dos outros perfis usam um valor que ninguém informou.** O padrão de `monthlyProfitTarget` é R$ 4.500 (`store.tsx`), o cadastro não pergunta esse valor, e nenhuma trava esconde a meta enquanto ele não é definido. No motorista, a meta diária da tela inicial sai desse número. No autônomo, no CLT e em "outro", o mesmo campo vira a "meta mensal para guardar" (regra 4): um CLT novo vê que precisa guardar R$ 4.500 por mês. É a mesma família da regra 43 (sem amostra, o app cala), só que pior, porque o número parece do usuário e não é.
3. **Seguro, IPVA, financiamento e locação são um número só, sem data.** O custo por km fica certo na média, mas o app não avisa quando o seguro vence, não sabe que o IPVA cai em janeiro e não separa o carro alugado do financiado.
4. **Não há lembrete de backup.** O app é 100% local (sem nuvem). Se o celular for perdido ou formatado, o histórico vai junto. O backup existe, mas depende de o usuário lembrar.

## Propostas, em ordem de prioridade

Esforço: **P** cabe em um lote; **M** leva alguns lotes; **G** é um projeto.

### 1. Cadastro do motorista em etapas (M)

Quatro ou cinco perguntas curtas depois de escolher "Motorista", todas puláveis:

- **O carro é próprio, financiado ou alugado?**
  - Alugado: valor e dia da locação (semanal ou mensal) viram uma conta recorrente, como previsão (regra 18).
  - Financiado: valor da parcela, dia e quantas parcelas faltam.
- **Seguro:** se tem, quanto custa, quando vence a apólice e o valor da franquia.
- **Apps usados:** Uber, 99, inDrive, apps de entrega. A taxa de saque da 99 só aparece para quem usa a 99 (regra 1).
- **Quanto quer tirar de lucro por mês.** Resolve o defeito 2. Sem resposta, o app não inventa a meta diária: mostra "defina seu objetivo" no lugar dela.
- **Dias de trabalho.**

Toca as regras 1, 2, 3, 15, 18 e 22. Campos novos são opcionais (compatibilidade com `assistfin-state-v1`).

### 2. Aba "Documentos e seguros" no Meu veículo (M)

O motorista de app precisa de documentos que vencem e de dados que procura com pressa:

- **Seguro:** seguradora, número da apólice, vigência, franquia e **telefone do guincho e da assistência 24h**. O app avisa 30 e 7 dias antes de vencer.
- **IPVA e licenciamento:** cota única ou parcelas e o mês de cada uma, como previsão.
- **CNH:** validade e se tem a observação EAR (exerce atividade remunerada), que as plataformas exigem. Aviso antes de vencer.
- **Vistoria da plataforma ou do carro alugado,** quando houver data.

Os avisos usam o canal de notificações que já existe (`services/notifications.ts`). Os valores com data alimentam o custo fixo por km no lugar do número único, com a mesma régua do custo por km (regra 58).

### 3. Caixinha do carro: manutenção e franquia (P)

O app já calcula o custo de desgaste por km. Proposta: mostrar quanto separar por dia ou por semana para a próxima troca de pneus, para o óleo e para a **franquia do seguro**, que é o gasto que quebra o mês de quem bate o carro. O depósito é um `saving` com nome ("Reserva do carro"); guardado não é lucro (regra 5).

### 4. Dívidas e "quem me deve" (M)

Hoje o assistente responde "empréstimo não é gasto… eu ainda não acompanho quem te deve", e quem escolhe "Sair das dívidas" não tem onde pôr as dívidas.

- **Minhas dívidas:** cartão no rotativo, empréstimo, cheque especial e acordo, com saldo, parcela e juros. O app mostra quanto falta e qual quitar primeiro (a de maior juro).
- **Quem me deve:** "emprestei 50 pro colega", "cobrei 150 do cliente e ele não pagou". Um registro a receber, que vira receita só quando entrar (regra 69).
- A prioridade "Sair das dívidas" passa a pôr esse quadro na tela inicial (resolve o defeito 1).

### 5. Comprovante de renda em PDF (M)

Motorista e autônomo não têm holerite. Para alugar casa, financiar carro ou pedir crédito, precisam provar renda. Proposta: um relatório dos últimos 3, 6 ou 12 meses, com a receita por mês, a média, as plataformas e o resultado. Sai pelo `ExportPlugin` que já funciona no APK (regra 36). O relatório diz que foi gerado a partir dos registros do próprio usuário e não substitui extrato bancário.

### 6. Lembrete e cópia de segurança (P)

Um aviso mensal, "faz 30 dias desde o último backup", com o botão de exportar. O app passa a guardar a data do último backup. Resolve o defeito 4 sem backend.

### 7. 13º e férias de quem não tem carteira (P)

Motorista e autônomo não recebem 13º nem férias pagas. Proposta: uma meta pronta, "Meu 13º" ou "Minhas férias", com o valor por dia de trabalho sugerido a partir da média dele (regra 43: só com amostra). É uma meta comum, sem estrutura nova.

### 8. Multas com prazo (P)

O assistente já entende "chegou uma multa de 195" e não registra (regra 69). Falta guardar a multa com o vencimento e o prazo de recurso, e avisar antes. Na tela, a multa aparece como conta a vencer, igual às recorrentes.

### 9. Alugar ou ter carro próprio (M)

Pergunta comum e hoje sem resposta ("vale a pena alugar carro ou comprar?"). A comparação usa os números do próprio usuário: o custo do carro alugado (locação, combustível e franquia) contra o do próprio (parcela, seguro, IPVA, manutenção e depreciação estimada), por km e por mês. Sai como simulação, com a fonte de cada número (regras 54 e 66). Depende da proposta 2 para ter os valores.

### 10. Lançar sem abrir o app (G)

O app já lê as notificações das corridas (`RideNotificationListener`) para o analisador flutuante. Duas ideias que reaproveitam isso, todas com permissão explícita e opt-in:

- Um atalho ou widget de "fechar o dia" na tela inicial do Android.
- Ao fim do turno, uma notificação "Hoje: R$ X em N corridas. Registrar?", sempre como proposta, nunca registro direto (regra 8).

## O que fica fora, de propósito

- **Ler SMS ou notificações do banco para lançar sozinho.** Fere a regra 8 e expõe dados sensíveis. Se um dia entrar, que seja só como sugestão confirmada.
- **Conselho de investimento.** O app não é consultor.
- **Cálculo de imposto (IR, INSS) com número fechado.** As regras mudam e dependem da situação de cada um. No máximo, um lembrete de que existe a obrigação e onde consultar.

## Sugestão de ordem

1. Defeitos 2 e 1, porque hoje a meta diária usa um valor que o usuário nunca deu.
2. Proposta 1, o cadastro do motorista em etapas.
3. Proposta 2, a aba de documentos e seguros, com a proposta 3 junto.
4. Propostas 6 e 7, que são pequenas e de alto valor.
5. As demais, conforme o retorno de quem usa.
