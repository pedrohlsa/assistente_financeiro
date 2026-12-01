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
| “vale a pena alugar carro ou comprar?” | Cai na ajuda. | Conselho que depende de valores que o app não tem; falta decidir a resposta honesta. (Claude, 29/11) |
| “abasteci 12 m³ de GNV e paguei 54,00” | GBH passou a propor uma despesa de R$ 54,00 em Combustível e guardar 12 m³ na descrição. | Um histórico próprio de consumo e preço por m³ exigiria suporte à unidade no modelo de abastecimento. |
| “paguei 20 de estacionamento e 15 amanhã”, sem data no primeiro item | A proposta pede a data e mantém os dois valores como candidatos à correção. | GBI separou as quantias quando o primeiro item tem data explícita. Ainda falta esclarecer a qual item pertence “amanhã” quando essa é a única data dita. |
| “troquei o óleo ontem, ficou 140 e a próxima troca é aos 92.500 km” | GBJ preservou o custo e manteve o hodômetro atual do cadastro. | Para criar o lembrete, pedir o hodômetro da troca em uma conversa posterior ou aceitar um marco absoluto no modelo. |
| “troquei o óleo aos 87.500 e paguei 185,50” | Propôs manutenção de R$ 87.500,00 e despesa de R$ 185,50. | A unidade ficou implícita. Ver como associar o pagamento à troca e esclarecer a quilometragem sem reclassificar valores ambíguos. |
| “paguei 12,90 de pedágio e a Uber ressarciu 12,90” | Prepara o pedágio e pergunta o que aconteceu com o valor do reembolso. | GBK tratou pagamento direto do passageiro. Ainda falta reconhecer o ressarcimento realizado e ligar os dois fatos sem somá-lo à receita de corridas. |
| “fiz 10 corridas e ganhei 220 na Uber, a 11ª foi cancelada” | Preserva as dez viagens e a receita, mas pergunta o que aconteceu com R$ 11. | GBL separou as contagens explícitas. Ainda falta reconhecer o ordinal como referência à corrida cancelada. |
| “corrida de 18,50, 3 km até o cliente, 8 km de viagem, 5 min até o cliente e 16 min de viagem, compensa?” | Pede os quilômetros até o passageiro, apesar de estarem informados. | Reconhecer “cliente” na ida para o embarque e no trecho com passageiro. A análise continua sendo uma simulação por texto. |
| “na 99 tocou uma corrida de 24,60, 6 minutos pra buscar e 16 minutos com passageiro, distância total de 10 km, aceita?” | Pergunta se ela já foi concluída e paga. | Reconhecer a pergunta de avaliação e conservar a corrida como oferta. |
| “quanto ganho por km sem o caminho até o cliente?” | Calcula com todos os km, mas dá à resposta um rótulo que sugere exclusão do trajeto até o cliente. | Os registros guardam km por dia. Explicar a diferença entre a consulta do histórico e a simulação de uma oferta com as distâncias informadas. |
| “quanto gastei de estacionamento no sábado e domingo?”, sem lançamentos | Diz que faltam dados em cada dia e termina com total de R$ 0,00. | O resumo deve deixar claro quando nenhum dos dias tem registros e quais dias entram num total parcial. |

## Negócio próprio

- Troca de perfil e backup legado. O reconhecimento de `business` ocorre em memória ao abrir os dados. Uma gravação solicitada pelo uso do app pode salvar o perfil ativo como `negocio`; os valores armazenados em `profileAtCreation` permanecem como vieram.
- Recorte do salão. O resumo usa as quatro categorias novas e seus tipos originais. Históricos pessoais, categorias antigas e parcelas sem classificação de salão seguem em movimentações, relatórios e backup. Os gastos do salão usam uma categoria única, com o detalhe na descrição.
- Lançamento rápido de entrada. “Entrou” usa Atendimentos por padrão. Vendas podem ser lançadas pelo chat ou pelo formulário completo com a categoria Venda de produtos.
- Agenda. Horário e telefone são opcionais, e a manutenção pode ser remarcada, concluída ou cancelada. Sem duração declarada, horários iguais de clientes diferentes são permitidos. Nenhuma operação da agenda gera receita. O JSON completo é a forma de restaurar clientes, vínculos e horários.
