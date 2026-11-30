# Prompt para o GPT: redesenho profissional do AssistFin

Copie tudo a partir da linha abaixo.

---

Você vai redesenhar a interface inteira do **AssistFin**, um app Android de finanças pessoais em pt-BR (React 18 + TypeScript + Vite + Capacitor). O dono testou o app e achou tudo com **cara de app genérico, aleatório, sem identidade**. O objetivo é deixá-lo com cara de **produto profissional**, sem perder nenhuma função nem quebrar nenhuma regra de negócio. Você tem liberdade total no visual e pode **gerar imagens, ilustrações, ícones e animações** quando ajudarem.

## 1. Acesso ao código

- Repositório: `https://github.com/pedrohlsa/assistente_financeiro`.
- Parta da branch `feat/assistant-intelligence-v2`, no commit `de3188a` ou depois. Esse commit já inclui o perfil "Negócio próprio" (salão, agenda e clientes) que veio da branch `gpt/negocio`.
- Crie a branch `design/profissional` a partir dela. Entregue um push dessa branch e um pull request para `feat/assistant-intelligence-v2`. **Nunca para `main`.**
- Sem acesso ao GitHub? Entregue um `git bundle` de `de3188a..design/profissional`, como nas vezes anteriores.
- Proibido: merge em `main`, deploy na Vercel, gerar APK, chamada paga à DeepSeek, colocar segredo no frontend.

## 2. Leia antes de tocar em qualquer arquivo

1. `CLAUDE.md`, as regras permanentes, numeradas. Elas valem para você.
2. `CONTEXTO.md` e a última seção de `PROGRESS.md`.
3. `docs/PROPOSTA_FUNCOES_2026-11-30.md`, a revisão do app com os defeitos encontrados e as funções que faltam.
4. As telas em `src/screens/`, os componentes em `src/components/` (`ui.tsx`, `forms.tsx`, `nav.tsx`, `cardForms.tsx`) e o estilo em `src/styles/global.css`, com os tokens de cor em `:root` e o tema escuro.
5. `src/screens/More.tsx`, já redesenhado (commit `543f6ff`). É a referência do caminho certo: dado vivo do usuário no lugar de descrição fixa, ícones em traço e seções com propósito. O resto do app deve conversar com ele, e você pode melhorá-lo também.

## 3. Regras que o redesenho não pode quebrar

Os números entre parênteses são as regras do `CLAUDE.md`.

- **Só interface.** Não altere a lógica em `src/assistant/**`, `src/services/calc.ts`, `src/services/nlp.ts`, `src/services/cards.ts` nem `api/**`. Se uma tela precisar de um dado novo, crie uma função pequena de leitura e diga isso no PR.
- **Perfis.** O não-motorista nunca vê km, combustível, veículo, 99 ou meta diária (3). Use as funções de `src/services/profile.ts` (`isDriver`, `isBusiness`). Nada de comparar `profile ===` no meio do código.
- **Dinheiro.** Campo de valor é sempre `<MoneyInput>`, e a conversão é sempre `parseMoney` (12). Número na tela nunca é NaN, ∞ ou −0 (50).
- **Texto.** Sentence case em tudo (13). Resultado positivo do mês se chama "Sobra do mês"; negativo, "Déficit do mês". Meta alcançada só quando o dinheiro foi realmente guardado (21). Previsão nunca aparece como saldo (18).
- **Confirmações.** Ação destrutiva usa `<ConfirmDialog>`, nunca `window.confirm` (16).
- **Android WebView** (36). Não use API de navegador que não exista no WebView. O app é **offline**: nada de fonte ou ícone carregado de CDN em tempo de execução. Empacote tudo no build (por exemplo `@fontsource/...` e `lucide-react` com tree-shaking).
- **Layout** (50). Tudo funciona em 320 px de largura sem rolagem lateral. Coluna `1fr` precisa de `min-width: 0`.
- **Temas.** Claro e escuro sempre, pelos tokens de `:root`. Nenhuma cor fixa no componente. O app tem o próprio seletor de tema (Configurações → Tema): ele manda, não o tema do sistema.
- **Acessibilidade.** Contraste AA, alvo de toque de 44 px, foco visível (sem o retângulo preto padrão do navegador, que aparece hoje), `aria-label` nos botões só com ícone e `prefers-reduced-motion` respeitado.

## 4. O que está ruim hoje

Isto vem dos prints do dono e da revisão.

1. **Emoji como ícone em todo lugar:** cabeçalhos de lista, categorias, ações do botão +, estados vazios (como o alvo 🎯 de Metas) e o tema (☀️ 🌙). É a principal causa da cara de genérico.
2. **Selects nativos crus:** "Tipo de perfil", "Categoria", "Com que frequência se repete?" e "Despesa/Receita" nas categorias personalizadas.
3. **Data nativa em inglês** ("mm/dd/yyyy") em Metas e Planejamento. Precisa de um campo de data próprio, em pt-BR (dd/mm/aaaa), com calendário em folha inferior.
4. **Formulários em folha** sem hierarquia. Todo campo é o mesmo bloco cinza, e o botão principal desbotado parece desativado.
5. **Movimentações no perfil de negócio** mostra os filtros "Salário" e "Aluguéis". Os filtros de categoria têm de vir das categorias que o perfil usa de verdade. No negócio: Atendimentos, Venda de produtos, Material e produtos, Despesas do salão.
6. **A dica do perfil de negócio** é genérica. As dicas e os exemplos ("ganhei 250 hoje") precisam ser do perfil: no salão, "fiz uma extensão de cílios 180", "comprei cola 45".
7. **Agenda e Clientes** parecem planilha:
   - a agenda é um calendário mensal cru, e os atendimentos aparecem como texto solto;
   - a lista de clientes tem só o nome e um botão "Editar".
8. **Metas:** estado vazio com clip-art e um botão "Criar minha primeira meta" genérico.
9. **Cadastro inicial (onboarding):** não pergunta nada sobre o trabalho de cada perfil, e a "prioridade" escolhida não é usada em lugar nenhum. A meta parte de um objetivo de **R$ 4.500 que ninguém informou**: no motorista, a meta diária sai dele; nos outros perfis, ele vira a "meta mensal para guardar". Veja os defeitos 1 e 2 na proposta.
10. **Barra de baixo:** item ativo sem estado claro e foco com retângulo preto. No perfil de negócio ela tem 6 itens e fica apertada.

## 5. Direção visual

A identidade é de um **assistente financeiro de confiança para quem trabalha por conta própria**: motorista de aplicativo, autônoma de salão e quem vive de aluguéis. Calmo, direto, com números grandes e legíveis. Nada de dashboard de banco genérico.

- **Cor:**
  - mantenha o verde floresta (`--accent: #1f5c48`) como marca e a base areia quente do tema claro;
  - defina uma escala completa (50 a 900) para o verde e para os neutros;
  - positivo, negativo e alerta ficam como estão hoje, ajustados para contraste AA nos dois temas.
- **Tipografia:**
  - uma família empacotada (sugestão: Inter ou Manrope), com escala definida (display, título, subtítulo, corpo e legenda);
  - números sempre `tabular-nums`; o valor principal de cada tela em destaque (28 a 34 px).
- **Ícones:**
  - **uma** família de ícones em traço (sugestão: `lucide-react`, com tree-shaking) para toda a interface;
  - as categorias padrão ganham um ícone por `id`, mapeado num arquivo só. Categoria criada pelo usuário usa a inicial num círculo colorido;
  - nenhum emoji na interface do app. O emoji só aparece se o usuário digitá-lo num nome.
- **Forma:** espaçamento em múltiplos de 4; dois raios (cartão e controle) e uma pílula; sombras suaves só onde há elevação real (folha inferior, botão flutuante).
- **Movimento:**
  - folha que sobe com mola leve;
  - barra de progresso que preenche;
  - número que conta ao abrir a tela (só na primeira vez);
  - um "check" animado ao confirmar um lançamento;
  - tudo em CSS ou SVG, desligado com `prefers-reduced-motion`.

## 6. Componentes (crie primeiro, use em todas as telas)

Ficam em `src/components/`, documentados no topo de cada arquivo.

- `Field`: rótulo, campo, ajuda e erro, com estados de foco, erro e desativado bem distintos.
- `DateField`: pt-BR, dd/mm/aaaa, com calendário em folha e os atalhos "hoje", "ontem" e "dia N".
- `Picker`: substitui o `<select>`. Com até 4 opções, vira controle segmentado. Com mais, uma folha com lista pesquisável, ícone e descrição em cada opção.
- `ProfileCard`: escolha de perfil com ilustração, título e o que o perfil mostra. Usado no onboarding e nas Configurações.
- `Chip` e `ChipRow`: filtros com rolagem horizontal e o estado selecionado claro.
- `StatTile`: valor, legenda e variação.
- `ListRow`: ícone, título, subtítulo, valor e chevron. A base de Movimentações, Clientes e Configurações.
- `EmptyState`: ilustração, frase do perfil e uma ação concreta, que nunca seja "criar minha primeira X".
- `Sheet`: título, botão de fechar, rodapé fixo com a ação principal e estado de carregando.
- `Button`: primário, secundário, fantasma e perigo, com tamanhos e o estado desativado visivelmente diferente do normal.
- `Avatar`: iniciais com cor estável pelo nome.

## 7. Telas

Para cada tela: antes e depois, nos temas claro e escuro, a 360 × 780 e a 412 × 915.

- **Onboarding:**
  - perfis em `ProfileCard`, com ilustração;
  - depois do perfil, 3 a 5 perguntas curtas e puláveis do próprio perfil (proposta 1 do documento). No motorista: carro próprio, financiado ou alugado, seguro, apps usados, objetivo de lucro e dias de trabalho. No negócio: tipo de serviço e dias de atendimento;
  - **o objetivo de lucro ou de guardar só existe se o usuário o informar.** Sem resposta, a Home mostra "Defina seu objetivo", nunca os R$ 4.500;
  - a prioridade escolhida muda a Home. Por exemplo, "Sair das dívidas" destaca as parcelas e faturas.
- **Home**, por perfil. O número que importa hoje em destaque:
  - motorista: meta do dia e quanto falta;
  - negócio: atendimentos de hoje e lucro do salão no mês;
  - autônomo, CLT e outro: sobra do mês e meta mensal.
  Depois vêm os próximos vencimentos e um atalho para o assistente, com exemplos do perfil.
- **Movimentações:** busca no topo, período em `ChipRow`, categorias **do perfil** em `ChipRow`, resumo (receitas, despesas e resultado) e a lista agrupada por dia, com o total do dia. Ao tocar numa linha, abre o detalhe (regra 17).
- **Metas:** a meta mensal com anel ou barra e o valor em destaque. Os objetivos de compra como cartões com progresso e prazo. Estado vazio com ilustração e sugestões do perfil (motorista: "reserva para os pneus"; salão: "cadeira nova").
- **Planejamento:** a linha do tempo dos próximos 30 dias, com entradas e saídas previstas. O formulário de conta usa `Picker` e `DateField`, e a prévia "Todo dia 29 · próximas: …" fica em destaque.
- **Cartões:** cartão visual com a cor do banco escolhida pelo usuário, a fatura aberta, o limite e as parcelas.
- **Agenda** (perfil de negócio):
  - faixa da semana no topo e a linha do dia por horário;
  - cada atendimento é um cartão com o horário, a cliente (avatar), o serviço, o valor e a cor do status (agendado, concluído, cancelado);
  - ao concluir, oferece registrar a entrada já preenchida, com confirmação (regra 8).
- **Clientes:** busca, `Avatar`, a última visita, o total gasto e a quantidade de atendimentos. O telefone abre o WhatsApp (`https://wa.me/55…`) e a ficha mostra o histórico de atendimentos da cliente.
- **Assistente:** balões com hierarquia (a resposta em texto, o número em destaque), sugestões do perfil em `ChipRow`, os cartões de proposta (Confirmar/Cancelar) com os avisos de duplicidade e de valor fora do padrão bem visíveis, e o estado "pensando".
- **Configurações:** lista agrupada (Perfil, Trabalho, Notificações, Privacidade e assistente, Dados e backup), com o perfil em `ProfileCard` e o tema em segmentado com ícones. As categorias personalizadas têm um formulário com `Picker`, uma prévia do ícone e a lista com arquivar e desarquivar.
- **Meu veículo** (motorista): o custo por km em destaque, as manutenções como cartões com barra de vida útil e o espaço para a futura aba "Documentos e seguros" (proposta 2).
- **Barra de baixo:** item ativo com pílula e ícone preenchido e o botão do assistente central. Sempre 5 itens. A barra guarda só o que se usa todo dia.
  - Perfil de negócio: **Início · Agenda · ✦ · Movim. · Mais**. A aba Cartões que existe hoje na barra do negócio sai dela e volta para "Mais", onde o bloco de Cartões já mostra a fatura aberta. Metas também fica em "Mais" nesse perfil.
  - Demais perfis: como hoje (Início · Movim. · ✦ · Metas · Mais).
  - Decisão do dono: cartão é coisa de uso semanal, e a agenda é de uso diário.

## 8. Imagens e animações que você pode gerar

**Estilo único** para todas as ilustrações:

- vetorial plano, duas ou três cores da paleta (verde floresta, areia e um tom de destaque);
- traço fino, personagens sem rosto detalhado e diversos;
- **sem texto dentro da imagem**;
- fundo transparente, legível nos temas claro e escuro.

Lista:

1. Onboarding, uma por perfil: motorista de app ao volante, autônomo, CLT, profissional de salão aplicando cílios e "outro".
2. Estados vazios: Movimentações, Metas, Planejamento, Cartões, Agenda e Clientes.
3. Sucesso ao concluir um lançamento ou uma meta.
4. Ícone do app (1024 × 1024 e o foreground adaptativo do Android) e a splash.

Formato:

- prefira **SVG** escrito à mão ou otimizado (menos de 15 KB cada), porque ele herda as cores do tema;
- se for raster, use WebP ou PNG transparente com menos de 60 KB, em 1x e 2x;
- guarde tudo em `src/assets/illustrations/`, com um `index.ts` que exporta os arquivos por nome.

Animações: CSS ou SVG (sem dependência pesada). Lottie só com JSON abaixo de 30 KB e só se trouxer ganho real.

## 9. Processo e entrega

1. Primeiro os componentes da seção 6, com uma página interna de prévia (rota `/#/dev/componentes`, só em desenvolvimento) que mostre todos nos dois temas.
2. Depois as telas, **uma por commit**. Cada mensagem diz o que mudou, e a seção nova do `PROGRESS.md` traz as capturas de antes e depois (em `docs/design/`).
3. Portões antes de cada commit, todos verdes:
   - `npm test`;
   - `node node_modules/typescript/bin/tsc --noEmit`;
   - `npm run typecheck:api`;
   - `npm run build`.
   No primeiro e no último commit, rode também `npm run test:calendario`, a matriz de 8 datas. A integração em `de3188a` passou no `npm test`, mas a matriz foi interrompida e ainda precisa rodar.
4. Se um teste de interface (`tests/navigation.ts`) quebrar por mudança proposital, atualize o teste e diga isso no PR. Nunca apague um teste para passar.
5. No fim, abra o PR para `feat/assistant-intelligence-v2` com:
   - a lista de telas;
   - as capturas;
   - as dependências novas e o peso que acrescentam ao build;
   - o que ficou de fora e por quê.

Comece pelos componentes, depois Onboarding, Home e Movimentações, porque são as telas que o usuário vê primeiro.
