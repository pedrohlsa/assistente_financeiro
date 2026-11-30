# Redesign profissional do AssistFin

Branch de entrega `design/profissional`. Base de revisão `ec412fe`, descendente de `de3188a`. Destino previsto do PR `feat/assistant-intelligence-v2`.

## O que revisar

- O cadastro tem perguntas puláveis, dias de trabalho e objetivo por perfil. A Home destaca o resultado relevante e dá acesso à prioridade escolhida. Cadastros antigos com R$ 4.500 sem confirmação passam a pedir um objetivo. O valor original continua no backup. Quem escolheu exatamente esse valor em uma versão antiga pode informá-lo novamente.
- Movimentações oferece as categorias do perfil e totaliza receitas menos despesas por dia no filtro atual. A busca e o detalhe continuam acessando movimentos históricos de outros perfis.
- Metas distingue sobra, dinheiro efetivamente guardado e orçamento de compra. Planejamento ordena entradas e contas por vencimento. Cartões mostra fatura, limite e parcelas com identificação do banco.
- No salão, Agenda oferece semana, data e valor combinado. Concluir o atendimento abre uma proposta de receita. Só a confirmação altera o extrato. Clientes mostra visitas concluídas, histórico, total recebido e contato. Um lançamento antigo só entra no total da cliente por nome se for um atendimento com origem exata e houver uma única cliente com esse nome.
- Assistente mantém as confirmações individuais e em lote, diferencia consultas e propostas, destaca os avisos e usa exemplos do perfil. Meu veículo, análise de corrida, análises, configurações e Mais usam os componentes compartilhados. A navegação de negócio tem cinco itens, com Agenda na barra e Cartões e Metas em Mais.
- O ícone, o foreground e a splash têm originais vetoriais em `src/assets/illustrations/`. As variantes Android foram atualizadas nos recursos existentes.

## Evidência

[Comparação de 17 vistas em duas larguras e dois temas, mais a galeria interna](README.md). As 140 imagens incluem 68 originais, 68 finais e quatro da prévia de componentes. A verificação adicional a 320 px cobriu as mesmas vistas, nos dois temas.

Passaram `npm test`, `node node_modules/typescript/bin/tsc --noEmit`, `npm run typecheck:api`, `npm run build` e a matriz `npm run test:calendario` com as oito datas. O teste de navegação acompanha a nova aba Agenda e as rotas de Cartões e Metas. O núcleo também testa uma confirmação repetida de receita e o objetivo legado.

Fluxos exercitados no Chromium com dados locais:

- Cadastro pulado, objetivo vazio, prioridade de dívidas e cinco abas
- Objetivo antigo ambíguo só reaparece após informação explícita
- Conclusão, cancelamento da proposta, confirmação única, centavos, histórico e WhatsApp
- Categoria histórica consultável, filtro do salão e calendário em pt-BR
- Análises ocultam jornada dos perfis pessoais e de negócio

A auditoria automática de contraste e nomes acessíveis passou nas nove vistas selecionadas, em claro e escuro. Os testes de layout e navegação usaram Chromium. TalkBack, teclado físico em aparelho e versões específicas de Android WebView precisam de validação em dispositivo.

## Dependências e tamanho

Manrope variável com subconjunto latino e `lucide-react` são as duas dependências novas. O build carrega os arquivos empacotados. A folha da fonte ocupa 24,84 kB de WOFF2. A árvore de dependências do build manteve o aviso do Vite de chunk acima de 500 kB.

| Build de produção | Antes | Depois | Diferença |
| --- | ---: | ---: | ---: |
| Total de arquivos, kB | 1542.72 | 1614.86 | +72.14 |
| Total comprimido por arquivo, kB gzip | 484.96 | 525.47 | +40.51 |

A comparação inclui HTML, JavaScript, CSS, fonte e ícone. As capturas de documentação ficam fora do build. As funções de leitura `stateForGoalDisplay`, `isProfileChoice` e `initialCategory` atendem às telas. O vínculo de recebimento com cliente e atendimento é opcional para manter a leitura de backups antigos.

## Pendências de produto

**NOT READY**. Documentos e seguros tem espaço reservado em Meu veículo. Upload de documentos, APK e validação em aparelho físico ficam fora desta entrega. A auditoria automatizada cobre parte dos requisitos de acessibilidade. O histórico anterior não permite atribuir um recebimento anônimo a uma cliente.
