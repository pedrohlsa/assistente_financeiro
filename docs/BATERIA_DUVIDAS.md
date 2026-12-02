# Casos em aberto na bateria local

| Frase | Resposta observada | Questão em aberto |
|---|---|---|
| “fiz 250 ontem e 200 hoje na Uber” | Propôs R$ 250 ontem sem plataforma e R$ 200 hoje na Uber. | A plataforma no fim pode qualificar os dois valores. Falta evidência para atribuir a Uber aos R$ 250. |
| “ontem rodei 170 km e hj 200 km”, com relógio injetado no dia 25 e o ambiente no dia 26 | As datas das ações foram dia 24 e 25. Os rótulos na proposta foram “anteontem” e “ontem”. | A data de referência dos rótulos deve ser a mesma usada para interpretar a mensagem. |
| “rodei 230 km hoje, quanto gastei de gasolina?” | Propôs os 230 km e respondeu o combustível do MÊS. | O “hoje” foi consumido pelo registro; a pergunta sem período cai no mês. Não está claro se a data do registro deve passar para a pergunta. (Claude, 29/11) |
| “quanto fica uma corrida de 18 reais com 9 km?”, perfil autônomo | Pergunta o que aconteceu com os R$ 18 e diz que trabalho é registro do motorista. | Não registra nada, mas a resposta não explica que a análise de corrida é do perfil motorista. (Claude, 29/11) |
| “fiz 12 na uber e 6 na 99” | Propôs R$ 12 e R$ 6 de receita. | Valores pequenos podem ser viagens, não reais. Perguntar exigiria um limite de valor que também pegaria uma corrida curta de verdade. (Claude, 29/11) |
| “tenho 800 na conta e 150 em dinheiro” | Propôs só o saldo de R$ 800 e não disse nada dos R$ 150. | O app tem um saldo só. Falta decidir se soma os dois ou avisa que o dinheiro em espécie ficou de fora. (Claude, 29/11) |
| “o aluguel da casa 1 é 1800 por mês”, perfil autônomo | Pergunta o que aconteceu com os R$ 1.800. | Valor de uma entrada recorrente dito no presente: deveria apontar o Planejamento, como no motorista. Perfil do GPT. (Claude, 29/11) |
| “Gastei dezesseis e oitenta no pedágio da ida e doze e vinte no da volta” | A ida foi classificada como Pedágio e a volta caiu em Outros. | A frase precisa recuperar o pedágio para o segundo valor e manter ida e volta distintas. |

| “vale a pena alugar carro ou comprar?” | Cai na ajuda. | Conselho que depende de valores que o app não tem; falta decidir a resposta honesta. (Claude, 29/11) |
| “abasteci 12 m³ de GNV e paguei 54,00” | GBH passou a propor uma despesa de R$ 54,00 em Combustível e guardar 12 m³ na descrição. | Um histórico próprio de consumo e preço por m³ exigiria suporte à unidade no modelo de abastecimento. |
| “paguei 20 de estacionamento e 15 amanhã”, sem data no primeiro item | A proposta pede a data e mantém os dois valores como candidatos à correção. | GBI separou as quantias quando o primeiro item tem data explícita. Ainda falta esclarecer a qual item pertence “amanhã” quando essa é a única data dita. |
| “troquei o óleo ontem, ficou 140 e a próxima troca é aos 92.500 km” | GBJ preservou o custo e manteve o hodômetro atual do cadastro. | Para criar o lembrete, pedir o hodômetro da troca em uma conversa posterior ou aceitar um marco absoluto no modelo. |
| “troquei o óleo aos 87.500 e paguei 185,50” | Propôs manutenção de R$ 87.500,00 e despesa de R$ 185,50. | A unidade ficou implícita. Ver como associar o pagamento à troca e esclarecer a quilometragem sem reclassificar valores ambíguos. |
| “paguei 12,90 de pedágio e a Uber ressarciu 12,90” | Prepara o pedágio e pergunta o que aconteceu com o valor do reembolso. | GBK tratou pagamento direto do passageiro. Ainda falta reconhecer o ressarcimento realizado e ligar os dois fatos sem somá-lo à receita de corridas. |
| “fiz 10 corridas e ganhei 220 na Uber, a 11ª foi cancelada” | Preserva as dez viagens e a receita, mas pergunta o que aconteceu com R$ 11. | GBL separou as contagens explícitas. Ainda falta reconhecer o ordinal como referência à corrida cancelada. |
| “quanto ganho por km sem o caminho até o cliente?” | Calcula com todos os km, mas dá à resposta um rótulo que sugere exclusão do trajeto até o cliente. | Os registros guardam km por dia. Explicar a diferença entre a consulta do histórico e a simulação de uma oferta com as distâncias informadas. |

## Negócio próprio

- Troca de perfil e backup legado. O reconhecimento de `business` ocorre em memória ao abrir os dados. Uma gravação solicitada pelo uso do app pode salvar o perfil ativo como `negocio`; os valores armazenados em `profileAtCreation` permanecem como vieram.
- Recorte do salão. O resumo usa as quatro categorias novas e seus tipos originais. Históricos pessoais, categorias antigas e parcelas sem classificação de salão seguem em movimentações, relatórios e backup. Os gastos do salão usam uma categoria única, com o detalhe na descrição.
- Lançamento rápido de entrada. “Entrou” usa Atendimentos por padrão. Vendas podem ser lançadas pelo chat ou pelo formulário completo com a categoria Venda de produtos.
- Agenda. Horário e telefone são opcionais, e a manutenção pode ser remarcada, concluída ou cancelada. Sem duração declarada, horários iguais de clientes diferentes são permitidos. Nenhuma operação da agenda gera receita. O JSON completo é a forma de restaurar clientes, vínculos e horários.

## Bateria pessoal — autônomo e CLT

| Frase | Resposta observada | Questão em aberto |
|---|---|---|
| “Qual cliente me pagou mais este mês”, com a base rica de aluguel | Respondeu “Casa 1, com R$ 1.800,00” e listou Casa 2 depois. | O agrupamento usa todas as origens. O extrato antigo não distingue locatário, cliente de serviço e nome do imóvel quando a origem é texto livre. |
| “O vale transporte foi depositado hoje 180”, perfil CLT vazio | Caiu na ajuda genérica. | É preciso separar depósito em conta de benefício creditado num cartão de transporte. A fala não informa a modalidade. |

### Sondas ainda abertas

| Frase | Resposta observada | Questão em aberto |
|---|---|---|
| “Paguei 80 na internet ontem e 80 em janeiro no telefone” | Propôs “Janeiro” como descrição de uma despesa de R$ 80 ontem. | A segunda conta tem período expresso em mês. O app precisa perguntar o dia e conservar a primeira conta. |
| “Quanto de aluguel do mês passado caiu este mês” | Respondeu o gasto de Casa no mês passado. | O mês de referência do aluguel e a data do recebimento são informações distintas. Lançamentos avulsos antigos podem não ter a referência. |
| “Que parte do meu salário foi para o mercado ontem” | Caiu na ajuda genérica. | A construção sem “quanto”, “percentual” ou “porcentagem” pede a mesma proporção. |
| “Quais aluguéis estão atrasados amanhã” | Respondeu o total gasto deste mês. | A frase pede uma projeção com hipótese sobre o que pode ser recebido até amanhã. |
| “E contando a proposta”, depois de consultar a proporção do salário gasta na feira com uma despesa na tela | Caiu na ajuda genérica. | A continuação deve usar o filtro em foco e apresentar a prévia sem gravar a proposta. |
| “E quanto sobrou do salário ontem”, depois de consultar a participação do Mercado | Repetiu os 12% do Mercado. | Sobra é outra medida. O extrato pode mostrar a diferença aritmética entre salário e gastos confirmados, mas não a origem de cada pagamento. |
| “Vendi 200 de produtos no cartão ontem com taxa de 12 ainda não caiu” | Propôs despesa de R$ 200 e perguntou pela taxa. | A venda ainda pendente deve ficar fora do caixa. |
| “Faturei 200 de atendimentos a maquininha reteve 12 ficou 188 líquido” | Propôs R$ 200 brutos e perguntou pelos outros dois valores. | “Ficou líquido” não basta para saber se o repasse entrou. |
| “Na verdade entrou 189 e cinquenta”, corrigindo um repasse líquido na proposta | Corrigiu para R$ 189,00. | A variante “na verdade foi” preserva os centavos. A forma “entrou” ainda separa o número ditado. |
| “A Ana pagou 200 dos cílios no cartão ontem e entrou 188 hoje” | Propôs R$ 188 hoje e exibiu um aviso de movimentação de terceiros. | O crédito é do salão, mas o vínculo com a cliente se perdeu. |
