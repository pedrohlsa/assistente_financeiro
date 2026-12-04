// PLANNER LOCAL — pergunta em pt-BR → `AssistantQueryPlan`.
//
// A diferença estrutural em relação a `resolveLocal()` não é o tamanho: é a
// COMPOSIÇÃO. Lá, cada pergunta era uma regex que reconhecia a frase inteira, e
// período × categoria × agrupamento × comparação × exclusão é um produto
// cartesiano que nenhuma cadeia de `if` cobre.
//
// Aqui cada DIMENSÃO é reconhecida sozinha:
//
//     comparação   ← "comparado com", "em relação a", "aumentou", "caiu"
//     período      ← query/period.ts
//     métrica      ← o verbo e o substantivo da pergunta
//     fonte        ← o assunto (parcela, fatura, meta, km, projeção…)
//     agrupamento  ← "por categoria", "qual mês", "qual cartão"
//     filtros      ← categoria, texto livre, origem, cartão, exclusão, dia
//
// CADA RECONHECEDOR CONSOME O TRECHO QUE USOU. Sem isso os reconhecedores se
// atropelam: "qual gasto eu faço com mais FREQUÊNCIA" saía com o filtro de
// texto `"frequencia"` (o extrator de alvo lia o "com ..." que a métrica já
// tinha usado) e devolvia "não tenho nenhum lançamento" para quem tinha
// centenas. É a mesma ideia da segmentação por cláusula: posição preservada,
// nada lido duas vezes.
//
// O que este módulo NÃO faz: responder. Ele devolve um PLANO, que ainda passa
// por `validateQueryPlan()` e só então é executado por `query/engine.ts`.

import type { AppState } from '../../models/types'
import { CATEGORY_KEYWORDS, usableCategories, guessCategory } from '../../data/categories'
import { addDays, fmtBRL, fromISO, parseMoney, todayISO, toISO } from '../../utils/format'
import { normalizeName, sentenceCase, singularDoServico } from '../../utils/text'
import { isBusiness, isDriver } from '../../services/profile'
import { spokenPayerName } from '../clauses'
import { NUMBER_WORD_RE, wordsToNumber } from '../numbers'
import { buildPersonalModel, adaptiveEnabled } from '../personalModel'
import { pareceChegada, pedeProximaEntrada } from '../arrival'
import { COMBUSTIVEL_POR_DIA_TRABALHADO, DIAS_DE_CORRIDA, DIA_TIPICO, PEDE_ALVO, PEDE_DIAS_TRABALHADOS, PEDE_HODOMETRO, PEDE_HORARIO, PEDE_MINIMO_POR_KM, PEDE_PREJUIZO_DE_RODAR, PRECO_DO_LITRO } from '../driverInsights'
import { pedeCustoMensalDoVeiculo } from '../vehicleCost'
import { pedeAteOSalario, pedeFimDoMes, guardarEsteMes, pedeAntecipacaoDeFatura, pedeContaQueAperta, pedeContasAPagar, pedeContasFixas, pedeDividaTotal, pedeEntradasPrevistas, pedeSaldoFuturo, pedeFimDoParcelamento, pedeListaDeParcelamentos, pedeQuantoPossoGastar, pedeLimite, pedeMaiorParcela, pedeSobraSemCombustivel, pedeReservaDeCaixa, pedeTotalGuardado, perguntaDeFatura, perguntaDeManutencao, planoDeGuardar } from '../cashQuestions'
import {
  currentMonthToDate, mesAFrente, monthPeriod, nextMonths, parseFutureMonth, parsePeriod, previousPeriod,
} from './period'
import type {
  AssistantQueryPlan, QueryField, QueryFilter, QueryGroup, QueryMetric,
  QueryOrder, QueryPeriod, QuerySource,
} from './types'
import { QUERY_DSL_VERSION } from './types'
import { planBusinessQuery } from './business'

export interface PlannedQuery {
  plan: AssistantQueryPlan
  /**
   * `high` = a frase traz algo que o roteador antigo comprovadamente não faz
   * (período fora das seis frases dele, agrupamento, comparação ou exclusão).
   * É o que autoriza a consulta a assumir a pergunta; com `medium` ela só entra
   * onde hoje sai o texto genérico de ajuda.
   */
  confidence: 'high' | 'medium'
  /** Trechos reconhecidos — entram na explicação "como você chegou nisso?". */
  recognized: string[]
  /**
   * Pedaço da pergunta que o planejador NÃO entendeu e que não é nome de nada
   * ("acima de 200 reais", "desde abril", "gasosa por km"). Com ele o plano
   * está INCOMPLETO: executá-lo responderia outra pergunta com número real. Quem
   * recebe isto não responde localmente — manda para quem sabe ler a frase.
   */
  incompleto?: string
  /** Pergunta específica que resolve uma ambiguidade sem chutar um número. */
  clarification?: { question: string; options: { label: string; value: string }[] }
  /**
   * Categoria que o HISTÓRICO dele associa ao nome procurado. Só é usada quando
   * a busca literal não acha nada — ver o comentário em `resolverCategoria`.
   */
  fallbackCategory?: string
  /**
   * O plano usa algo que o roteador antigo (`resolveLocal`) nao expressa. E o
   * unico caso em que a consulta toma a frente dele — ver `alemDoAntigo`.
   */
  beyondLegacy?: boolean
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Abreviações que o usuário REAL digita. */
const ABREV: [RegExp, string][] = [
  [/\bgasosa\b/g, 'gasolina'], [/\bqnt[oa]?\b/g, 'quanto'], [/\bqto\b/g, 'quanto'], [/\bqnd\b/g, 'quando'],
  // "oq mais pesou" — sem esta troca o "oq" ficava de fora de todo padrão de
  // ranking e a pergunta virava o total do mês.
  [/\boq\b/g, 'o que'],
  // "Essa SMN" é a semana; "cadê meu dinheiro" pergunta para onde ele foi.
  [/\bsm(?:n|na)\b/g, 'semana'], [/\bcade\b/g, 'onde foi parar'],
  [/\bq\b/g, 'que'], [/\bpq\b/g, 'porque'], [/\bvc\b/g, 'voce'],
  // "comparado cm semana passada": sem a troca o marcador de comparação não
  // casava e a semana passada virava o período principal.
  [/\bcm\b/g, 'com'], [/(?<![\wÀ-ÿ])c(?=\s+[a-zà-ú]{3,})/g, 'com'],
  [/\bhj\b/g, 'hoje'], [/\bontm\b/g, 'ontem'], [/\bmsm\b/g, 'mesmo'],
  [/\bmt\b/g, 'muito'], [/\btbm?\b/g, 'tambem'], [/\bta[h]?\b/g, 'esta'],
  [/\bto[u]?\b/g, 'estou'], [/\bpra\b/g, 'para'], [/\bpro\b/g, 'para'],
  [/\bnd\b/g, 'nada'], [/\bmes?es\b/g, 'meses'],
  // "d obra" é "de obra": sem a preposição, o extrator de alvo não achava o
  // assunto da pergunta e a resposta vinha com o total de tudo.
  [/\bd\b/g, 'de'],
]

const MESES_DA_CONSULTA = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/**
 * Mês digitado com UM erro ("agsto", "setembor", "otubro") depois de palavra de
 * data. Sem isto a pergunta virava filtro de texto ("não tenho nada com
 * 'agsto'"). Uma letra a mais, a menos, trocada ou duas vizinhas invertidas —
 * e só quando um mês, e só um, está tão perto.
 */
function mesDigitadoErrado(token: string): string | null {
  if (token.length < 4 || MESES_DA_CONSULTA.includes(token)) return null
  const perto = MESES_DA_CONSULTA.filter(m => {
    if (Math.abs(m.length - token.length) > 1) return false
    if (m.length === token.length) {
      const dif = [...m].map((c, i) => (c === token[i] ? -1 : i)).filter(i => i >= 0)
      if (dif.length === 1) return true
      return dif.length === 2 && dif[1] === dif[0] + 1 && m[dif[0]] === token[dif[1]] && m[dif[1]] === token[dif[0]]
    }
    const [curto, longo] = m.length < token.length ? [m, token] : [token, m]
    for (let i = 0; i < longo.length; i++) if (longo.slice(0, i) + longo.slice(i + 1) === curto) return true
    return false
  })
  return perto.length === 1 ? perto[0] : null
}

export function normalizeQuery(input: string): string {
  let t = semAcento(input).trim().replace(/^(?:me\s+)?(?:lembra|diz|fala|conta|mostra)\s+(?=(?:quanto|qnt[oa]?|qto|quando|qual|quais|como|onde)\b)/i, '')
  for (const [re, sub] of ABREV) t = t.replace(re, sub)
  t = t.replace(/\b(em|desde|ate|no\s+mes\s+de|mes\s+de)\s+([a-z]{4,10})\b/gi, (m, prep: string, w: string) => {
    const mes = mesDigitadoErrado(w.toLowerCase())
    return mes ? `${prep} ${mes}` : m
  })
  // "Qual FOI o mês mais apertado": no passado é o pior mês FECHADO, não a
  // projeção dos próximos meses (que respondia com parcelas futuras).
  t = t.replace(/\b(?:qual|que)\s+(?:foi|era)\s+(?:o\s+)?(?:meu\s+)?mes\s+mais\s+(?:apertado|pesado|dificil|ruim|complicado|puxado)\b/g, 'qual foi meu pior mes')
    .replace(/\b(?:o\s+)?mes\s+mais\s+(?:apertado|pesado|dificil|ruim|complicado|puxado)\s+(?:foi|que\s+(?:eu\s+)?(?:tive|passei))\b/g, 'meu pior mes foi')
  // "O que mais PESA no meu bolso?", "em que eu mais gasto?": o ranking das
  // categorias de gasto. A primeira respondia "Participação: 100%".
  t = t.replace(/^(?:e\s+)?(?:o\s+que|qual\s+coisa|qual\s+gasto)\s+(?:mais\s+)?(?:pesa|pesou|come|comeu|leva|levou)\s+(?:mais\s+)?(?:no|do|o)\s+(?:meu\s+)?(?:bolso|orcamento|dinheiro)\b/, 'onde eu mais gasto')
    .replace(/^(?:e\s+)?(?:em|com)\s+(?:que|o\s+que)\s+(?:eu\s+)?mais\s+gast(?:o|ei)\b/, 'onde eu mais gasto')
  // "Quanto SOBRA DEPOIS DE PAGAR TUDO": o resultado do mês (o que entrou menos
  // o que saiu). A frase inteira virava texto de busca.
  t = t.replace(/\bsobr(a|ou)\s+depois\s+de\s+pagar\s+(?:tudo|todas\s+as\s+contas|as\s+contas)\b/, 'sobr$1')
  // "FUI MELHOR essa semana OU na passada?": a escolha entre dois períodos é a
  // comparação de resultado (regra 56). Respondia o total gasto da semana.
  t = t.replace(/\b(?:(?:eu\s+)?(?:fui|fiquei|estive|andei)\s+)?(melhor|pior)\s+(?:n?ess[ae]|n?est[ae])\s+(semana|mes|quinzena)\s+ou\s+(?:n[ao]\s+)?(?:a\s+|o\s+)?(?:(?:semana|mes|quinzena)\s+)?(passad[ao]|anterior|retrasad[ao])\b/,
    (_m, cmp: string, unidade: string, qual: string) => `${unidade === 'mes' ? 'este' : 'esta'} ${unidade} foi ${cmp} que ${unidade === 'mes' ? 'o' : 'a'} ${unidade} ${qual}`)
  // "Quanto SOBROU tirando os gastos": a sobra já é entrada menos saída. Com
  // "gastos" na frase, a resposta virava o total gasto.
  if (/\bsobr(?:ou|a|aram|am|ando)\b/.test(t)) t = t.replace(/\s*,?\s*(?:tirando|descontando|depois\s+de\s+(?:tirar|descontar)|menos)\s+(?:todos?\s+)?(?:os\s+|as\s+)?(?:gastos|despesas|custos|contas|tudo)\b/g, '')
  // "Quanto DEU O MECÂNICO?", "quanto saiu a revisão": o assunto vem sem
  // preposição e se perdia — a resposta era o total gasto do mês INTEIRO.
  // Só quando o assunto é coisa de gasto conhecida: "quanto deu a semana" e
  // "quanto deu a uber" continuam como estavam.
  t = t.replace(/^(\s*(?:e\s+)?quanto\s+(?:que\s+)?)(?:deu|foi|saiu|custou|ficou)\s+(?:o|a|os|as)\s+([a-z][a-z ]{2,30}?)(?=\s*(?:\?|$|\b(?:hoje|ontem|anteontem|esse|essa|este|esta|nesse|nessa|neste|nesta|no|na|em|do|da|de|semana|mes|ano)\b))/,
    (m, ini: string, coisa: string) => guessCategory(coisa, 'expense') && !/^(?:semana|mes|dia|ano|uber|99|corridas?|viagens?)\b/.test(coisa) ? `${ini}gastei com ${coisa}` : m)
  // "Quanto falta PRA QUITAR o computador": o verbo ficava no filtro de texto,
  // e a resposta era "você não tem parcelamentos com 'quitar o computador'".
  t = t.replace(/\b(?:pra|para)\s+(?:quitar|terminar\s+de\s+pagar|acabar\s+de\s+pagar)\s+(o|a|os|as)\s+/g, (_m, art: string) => `d${art} `)
  // "Quanto CADA CASA me pagou", "qual CASA paga mais": a fonte do dinheiro é a
  // origem. Lida como texto, a consulta procurava "Cada Casa"; e "qual casa
  // paga mais" respondia o gasto por origem.
  // "Do dia 1 AO DIA 15": aqui "ao dia" fecha o intervalo, não é "por dia".
  t = t.replace(/\b(do|de)\s+dia\s+(\d{1,2})\s+ao\s+dia\s+(\d{1,2})\b/g, '$1 dia $2 ate o dia $3')
  // "EM QUAL dia EU rodei mais KM", "em que dia eu MAIS RODEI": a mesma
  // pergunta de "qual dia rodei mais". O "eu" e o "km" sobravam como resíduo,
  // e "mais rodei" virava consulta de gasto.
  t = t.replace(/\bem\s+(qual|que)\s+dia\b/g, 'qual dia')
    .replace(/\bmais\s+(rodei|andei|dirigi|trabalhei|faturei|ganhei|gastei)\b/g, '$1 mais')
    .replace(/\b(rodei|andei|dirigi)\s+mais\s+(?:km|kms|quilometros?)\b/g, '$1 mais')
    .replace(/\b(qual\s+dia)\s+eu\s+(?=(?:rodei|andei|dirigi|fiz|trabalhei|faturei|ganhei|gastei|recebi)\b)/g, '$1 ')
  // "Quantas CORRIDA eu fiz": no singular, virava a categoria e a resposta era dinheiro.
  t = t.replace(/\bquant(?:as|os)\s+(corrida|viagem)\b(?!s)/g, (_m, w: string) => `quantas ${w === 'viagem' ? 'viagens' : 'corridas'}`)
  const FONTE = String.raw`(?:casa|casas|imovel|imoveis|apartamento|apto|kitnet|cliente|clientes|inquilino|inquilinos|loja)`
  t = t.replace(new RegExp(String.raw`^(?:e\s+)?quanto\s+(?:cada|c\/)\s+${FONTE}\s+(?:me\s+)?(?:pagou|pagaram|rendeu|deu|deram)\b`), 'quanto recebi por origem')
    .replace(new RegExp(String.raw`\b(?:de|da|do)\s+cada\s+${FONTE}\b`), 'por origem')
    .replace(new RegExp(String.raw`^(?:e\s+)?(?:qual|que)\s+${FONTE}\s+(?:me\s+)?(?:paga|pagou|rende|rendeu|da|deu|traz|trouxe)\s+mais\b`), 'de quem recebi mais')
  return t.replace(/\s{2,}/g, ' ')
}

// ---------------------------------------------------------------------------
// A frase é uma CONSULTA de dados?
// ---------------------------------------------------------------------------

/** "Tô gastando muito?", "gastei demais com mercado?": desvio do próprio gasto. */
export const GASTANDO_MUITO = /\b(?:gastando|torrando|gastei|torrei|gasto|gastamos)\s+(?:muito|demais|bastante|um\s+monte)\b/

const PEDE_DADO = [
  // "Me FALA meu faturamento de agosto", "mostra meus gastos da semana": o
  // pedido imperativo também pede dado. Caía no menu de ajuda.
  /\b(?:me\s+)?(?:fala|diz|diga|mostra|mostre|passa|manda|ve|veja)\s+(?:a[ií]\s+)?(?:o\s+|a\s+|os\s+|as\s+)?(?:meu|minha|meus|minhas)\s+(?:faturamento|ganhos?|gastos?|despesas?|receitas?|entradas?|lucro|resultado|saidas?)\b/,
  /\bquant[oa]s?\b/, /\bqual\b/, /\bquais\b/, /\bmedia\b/, /\bmediana\b/,
  // "TEVE ALGUM gasto com pedágio?": pergunta de existência, respondida pelo total.
  /^(?:e\s+)?(?:teve|houve|tem)\s+(?:algum|alguma)\s+(?:gasto|despesa|lancamento|receita|entrada|compra)\b/,
  /\bmaior\b/, /\bmenor\b/, /\bmelhor\b/, /\bpior\b/, /\bmais\b/, /\bmenos\b/,
  /\bcompar[ao]/, /\bdiferenca\b/, /\baument(?:ou|aram|o)\b/, /\bcai(?:u|ram)\b/,
  /\bsubiu\b/, /\bdesceu\b/, /\bcresceu\b/, /\bdiminuiu\b/, /\bpiorou\b/,
  /\bmelhorou\b/, /\bfrequen/, /\btotal\b/, /\bsoma\b/, /\bproporcao\b/,
  /\bporcentagem\b/, /\brepresent/, /\btirando\b/, /\bexceto\b/,
  // "Meu nubank tá pesando muito meu mês?" — a pergunta sobre PESO, que é como
  // se pergunta de verdade se uma dívida está atrapalhando. Nenhuma palavra de
  // medida aparece na frase, então ela caía em `resolveLocal`, que respondia o
  // resumo do mês inteiro: número certo, pergunta outra. E como nada do cartão
  // ficava no foco, o "e o inter" seguinte não tinha em que se apoiar.
  /\b(?:ta|esta|anda|vem)\s+(?:me\s+)?(?:pesando|apertando|matando|fudendo|acabando|estourando|quebrando|sufocando|comendo)\b/,
  /\bpesa(?:ndo)?\b/, /\bcomprometid/,
  // "Como tá a meta do notebook" pergunta o progresso de uma meta pelo nome.
  /\bcomo\s+(?:esta|vai|anda)\s+(?:a\s+|minha\s+)?metas?\s+d[aeo]s?\s+\w/,
  // "Gastei fora do normal esse mês?" não tem palavra de medida e caía na ajuda.
  /\b(?:fora|acima)\s+d[oa]\s+(?:meu\s+|minha\s+)?(?:padrao|normal|comum|costume|media)\b/,
  // "Tô gastando muito com obra?", "gastei demais esse mês?": a mesma
  // pergunta de desvio, dita como se fala. Caía na ajuda — ou no ritmo do
  // gasto TOTAL, sem a categoria.
  GASTANDO_MUITO,
  // "Onde vazou meu dinheiro", "pra onde foi", "onde gastei": DESTINO do
  // dinheiro. Nenhuma palavra de medida aparece, e a frase nem chegava ao
  // planejador — o roteador antigo respondia o total, que diz QUANTO e não ONDE.
  /\b(?:para\s+)?a?onde\b/,
]

const NAO_E_CONSULTA = [
  // Cenário tem motor próprio: chegar aqui daria número REAL para hipótese.
  /\bse\s+eu\b/, /\bse\s+a\s+gente\b/, /\bsupondo\b/, /\be\s+se\b/,
  /\bestou\s+pensando\b/, /\bpretendo\b/, /\bvou\s+comprar\b/, /\bse\s+for\b/,
  // Explicação é local, determinística e tem módulo próprio.
  /\bpor\s*que\s+voce\b/, /\bo\s+que\s+voce\s+aprendeu\b/, /\bquantas\s+vezes\s+eu\s+fiz\s+isso\b/,
  // Meta do DIA ou do MÊS é a de lucro/guardar, que mora no roteador antigo —
  // não a meta de compra. "Quanto falta pra meta de hoje" respondia que não
  // havia meta de compra; "quanto falta pra bater a meta" procurava "bater a".
  /\bbat(?:er|i|eu|endo)\s+(?:a\s+)?(?:minha\s+)?meta\b/,
  /\bmeta\s+(?:de\s+hoje|do\s+dia|diaria|de\s+amanha|do\s+mes|deste\s+mes|desse\s+mes|mensal)\b/,
]

const faltaDaFatura = (t: string): RegExpMatchArray | null => /\bfaturas?\b/.test(t)
  ? t.match(/\bfaltam?(?:\s+(?:pagar|quitar))?\b|\bpendentes?\b|\bem\s+aberto\b/) : null

export function looksLikeDataQuestion(input: string): boolean {
  const t = normalizeQuery(input)
  if (NAO_E_CONSULTA.some(re => re.test(t))) return false
  // Relato no passado, com valor e sem nada de pergunta, é REGISTRO: quando o
  // parser não o lê, a resposta é pedir de outro jeito, nunca somar um total.
  // "Paguei a casa 2 e mais 100" respondia "não tenho lançamento".
  if (!input.includes('?') && /^(?:(?:eu|hoje|ontem|anteontem|agora|ja)\s+){0,2}(?:paguei|gastei|comprei|recebi|ganhei|dei|transferi|depositei|vendi|torrei)\b/.test(t)
    && /\d/.test(t) && !/\b(?:quanto|quanta|quantos|quantas|qual|quais|quando|onde|como|sera|sabe|lembra|ou|ultim[oa]s?)\b|\b(?:mais|menos)\s+(?:em|no|na|nos|nas|com|de|do|da|que)\b/.test(t)) return false
  // Caixa FUTURO: a DSL soma o passado, e estas perguntas olham o que ainda
  // vai vencer. O roteador antigo responde com `cashObligationsUntil()`.
  const fatura = perguntaDeFatura(t)
  const faturaDaJanela = fatura === 'falta' && !!parsePeriod(t)
  // O resumo da fatura de agora inclui os vencidos. Com período informado,
  // o plano restringe o pendente às faturas que venceram naquele recorte.
  // "O salário já caiu?", "a Casa 2 já pagou?": chegada de dinheiro, não
  // comparação — "caiu" lido pela DSL respondia "Não, subiu" com o GASTO.
  if (pareceChegada(input) || pedeProximaEntrada(input)) return false
  // "Como é meu dia típico?", "quanto eu faço num dia normal": o RITMO
  // diário, não o total do período — quem responde é o `driverInsight`.
  if (DIA_TIPICO.test(t)) return false
  // "Em quanto tempo eu compro o notebook": projeção da meta, no roteador.
  if (/\bem\s+quanto\s+tempo\b[^?]*\b(?:compro|consigo|junto|chego|atinjo|bato)\b/.test(t)) return false
  // "Em quantas horas eu faço 200": o ritmo dele contra um alvo — roteador.
  if (/\b(?:em\s+quantas\s+horas|quanto\s+tempo|quantas\s+horas)\b[^?]*\b(?:faco|tiro|faturo|fazer|tirar|faturar|ganho|ganhar)\s+(?:r\$\s*)?\d/.test(t)) return false
  if (/\bquanto\s+(?:ainda\s+)?falta\s+(?:pra|para)\s+(?:eu\s+)?(?:tirar|fazer|faturar|bater|chegar)\s+(?:em\s+|a\s+|nos?\s+)?(?:r\$\s*)?\d/.test(t)) return false
  // "Onde dá pra cortar gastos": pedido de orientação, respondido no roteador.
  if (/\b(?:onde|o\s+que|em\s+que)\b[^?]*\b(?:cortar|economizar|reduzir|enxugar|apertar)\b/.test(t)) return false
  // "Melhor horário pra rodar": o app não sabe a hora das corridas.
  if (/\b(?:melhor|pior)\s+(?:horario|hora|periodo|turno)\b/.test(t)) return false
  if (pedeCustoMensalDoVeiculo(input)) return false
  // "Gastei mais do que ganhei esse mês?" compara SAÍDA com ENTRADA do mesmo
  // período; a DSL lia "mais que" como comparação entre períodos e respondia
  // "Não, ficou igual" comparando o mês com ele mesmo.
  if (GASTO_CONTRA_GANHO.test(t)) return false
  // "Qual APP paga melhor", "vale a pena rodar de 99 ou uber?": a divisão por
  // plataforma do roteador. A DSL respondia o total gasto do mês.
  if ((/\b(?:apps?|aplicativos?|plataformas?)\b[^?]*\b(?:paga|rende|compensa|melhor)\b|\b(?:vale\s+a\s+pena|compensa)\b[^?]*\b(?:uber|99)\b[^?]*\bou\b/.test(t))
    && !/\bpor\s+(?:hora|km|viagem|corrida)\b/.test(t) && !parsePeriod(t)) return false
  // "Tô indo melhor que mês passado?", "tô rendendo bem?": o ritmo do mês
  // contra o anterior, respondido pelo roteador com a métrica do verbo. A DSL
  // procurava o texto "indo".
  if (/\b(?:estou|to|tou)\s+(?:indo|rendendo|lucrando)\s+(?:mais|melhor|pior|menos|bem|mal)\b/.test(t)) return false
  if (pedeAteOSalario(t) || pedeFimDoMes(t) || guardarEsteMes(t) !== null || pedeReservaDeCaixa(t) || pedeContaQueAperta(t) || pedeTotalGuardado(t) || (fatura && !faturaDaJanela) || pedeAntecipacaoDeFatura(t)
    || pedeContasAPagar(t) || pedeEntradasPrevistas(t) || pedeSaldoFuturo(t) || planoDeGuardar(t) || perguntaDeManutencao(t)
    || pedeContasFixas(t) || pedeSobraSemCombustivel(t) || pedeLimite(t)
    || pedeFimDoParcelamento(t) || pedeMaiorParcela(t) || pedeDividaTotal(t) || pedeListaDeParcelamentos(t)
    || pedeQuantoPossoGastar(t)) return false
  return PEDE_DADO.some(re => re.test(t))
}

const NAO_E_SERVICO = /^(?:reais|real|vezes|parcelas|lancamentos|registros|movimentacoes|dias|horas|viagens|corridas|entregas|semanas|meses|anos|gastos|despesas|saidas|atendimentos|clientes|servicos|procedimentos|quilometros|litros|vendas|pessoas|contas|metas|compras|coisas|vez)$/

/**
 * "Quantas manicures eu fiz", "quantas vezes fiz sobrancelha": a contagem de
 * UM serviço. Sem a preposição o leitor de alvo não via o serviço, e a
 * resposta contava todos os atendimentos do mês.
 */
function contagemDeServicoFeito(t: string): string {
  const quantos = t.match(/\bquant(?:os|as)\s+([a-z]{4,}(?:\s+de\s+[a-z]{4,})?)\s+(?:eu\s+)?(fiz|atendi|fizemos|realizei)\b/)
  if (quantos && !NAO_E_SERVICO.test(quantos[1].split(' ')[0])) {
    return t.replace(quantos[0], `quantas vezes ${quantos[2]} de ${singularDoServico(quantos[1])}`)
  }
  const vezes = t.match(/\bquantas\s+vezes\s+(?:eu\s+)?(fiz|atendi|realizei)\s+([a-z]{4,}(?:\s+de\s+[a-z]{4,})?)\b/)
  if (vezes && !NAO_E_SERVICO.test(vezes[2].split(' ')[0]) && !ESTRUTURAIS.has(vezes[2].split(' ')[0])
    && !VOCABULARIO_DA_PERGUNTA.test(vezes[2].split(' ')[0]) && !/^(?:mais|menos|isso|esse|essa|este|esta|hoje|ontem)$/.test(vezes[2].split(' ')[0])) {
    return t.replace(vezes[0], `quantas vezes ${vezes[1]} de ${singularDoServico(vezes[2])}`)
  }
  return t
}

// ---------------------------------------------------------------------------
// Consumo de trechos
// ---------------------------------------------------------------------------

/** Texto que ainda não foi usado por nenhum reconhecedor. */
class Restante {
  constructor(public texto: string) {}
  /** Marca o trecho como usado. Substitui por espaço para não colar palavras. */
  consome(frag?: string) {
    if (!frag) return
    const i = this.texto.indexOf(frag)
    if (i < 0) return
    this.texto = `${this.texto.slice(0, i)} ${this.texto.slice(i + frag.length)}`.replace(/\s{2,}/g, ' ')
  }
}

/** Primeira regra da tabela que casa, com o trecho literal casado junto. */
function primeira<T>(t: string, tabela: [RegExp, T][]): { valor: T; matched: string } | null {
  for (const [re, valor] of tabela) {
    const m = t.match(re)
    if (m) return { valor, matched: m[0] }
  }
  return null
}

// ---------------------------------------------------------------------------
// Métrica
// ---------------------------------------------------------------------------

interface MetricaLida {
  metric: QueryMetric
  txType?: ('income' | 'expense' | 'saving')[]
  order?: QueryOrder
  limit?: number
  group?: QueryGroup
  label: string
}

const GASTO = /\bgast(?:ei|o|ou|ando|os?|ar)\b|\bpag(?:uei|o|ou|amento)\b|\btorr(?:ei|o)\b|\bdespesas?\b|\bsai(?:u|ram|da)\b|\bcustos?\b|\bcomprometid|\b(?:indo|vai|foi|vao)\s+(?:para|pra)\b/
/**
 * Verbos de GANHAR na boca de quem trabalha por conta. "Quanto estou fazendo
 * por hora", "quanto eu faço no sábado", "qual me dá mais" e "quanto tirei
 * hoje" são todas perguntas de RECEITA — sem elas, a pergunta do motorista
 * sobre o próprio ganho era respondida com o total de DESPESA, e o número
 * saía com cara de certo.
 */
// "Vou receber", "vai entrar", "quanto ganha": o futuro e o infinitivo também
// são entrada. Sem eles, "quanto vou receber esse mês" dava o total GASTO.
const ENTRADA = /\bganh(?:ei|o|ou|ar|a|amos)\b|\breceb(?:i|o|er|e|eu|emos|endo)\b|\bentr(?:ou|ada|adas|aram|ar|a|am)\b|\bfatur(?:ei|o|amento|ou)\b|\breceitas?\b|\brenda\b|\bvend(?:i|as?)\b|\brend(?:e|eu|er|o|imento)\b|\b(?:pra|para)\s+(?:rodar|trabalhar)\b|\bfa(?:co|z(?:endo|er))\b|\bfiz\b|\btir(?:ei|o|ou)\b|\b(?:to|tou|tô|estou|ta|tá|esta|está|tava|estava|tamo|estamos)\s+(?:tirando|ganhando|faturando|lucrando|fazendo)\b|\bganhando\b|\bfaturando\b|\bd[aá]\s+mais\b|\bme\s+d(?:[aá]|eu)(?![\wÀ-ÿ])/
const GUARDADO = /\bguard(?:ei|o|ado|ar)\b|\bseparei\b|\breservei\b|\bpoup(?:ei|ou|ado|ar)\b|\beconomiz(?:ei|ou|amos|ado|ar)\b|\bjunt(?:ei|ou|amos|ado|ar)\b/
const CONTAGEM_DE_REGISTROS = /\bquant(?:os|as)\s+(?:lancamentos|registros|movimentacoes)\b/
const CONTAGEM_DE_ATENDIMENTOS = /\bquant(?:os|as)\s+(?:atendimentos?|procedimentos?|servicos?|clientes\s+(?:eu\s+)?atendi)\b/
const TICKET_MEDIO = /\bticket\s+medio\b|\bvalor\s+medio\s+(?:por|de\s+cada|do)\s+(?:atendimento|cliente|servico)\b|\bmedia\s+por\s+(?:atendimento|cliente|servico)\b/
const ROTULO_ATENDIMENTOS = 'Atendimentos'
const ROTULO_TICKET = 'Ticket médio por atendimento'
const ROTULO_POR_SERVICO = 'Recebido por serviço'
/** "Qual serviço dá mais dinheiro", "quanto rendeu cada serviço": ranking pelo que foi feito. */
const GRUPO_DE_SERVICO = /\b(?:qual|que)\s+(?:tipo\s+de\s+)?(?:servico|procedimento|atendimento)\b|\b(?:por|cada|de\s+cada)\s+(?:servico|procedimento)\b/
/** "Descontando os gastos" pede o LÍQUIDO; lido como exclusão, virava o filtro de texto "gastos". */
const DESCONTANDO_GASTOS = /\b(?:descontando|tirando|abatendo|menos|sem\s+contar|ja\s+descontad[oa]s?)\s+(?:[oa]s\s+)?(?:gastos|despesas|custos)(?:\s+(?:dela|dele|delas|deles|de\s+cada\s+uma?))?\b(?!\s+(?:de|do|da|dos|das|com|em|no|na)\b)/
const RESULTADO = /\blucr(?:ei|o|ou)\b|\bcompens(?:a|ou|am)\b|\blimp[oa]s?\b|\bsobr(?:ou|a|as|ando)\b|\bliquido\b|\bresultado\b|\bmelhor\s+mes\b|\bpior\s+mes\b|\bmelhor\s+semana\b|\bpior\s+semana\b|\bmelhor\s+dia\b|\bpior\s+dia\b/

/**
 * "Qual cliente ME PAGOU mais", "quem me paga melhor": o dinheiro veio para o
 * usuário. `pagou` está em GASTO (e está certo lá: "quanto eu paguei"), então
 * sem esta leitura a pergunta virava um ranking de DESPESAS por origem.
 */
const PAYER_VERB = String.raw`(?:pag(?:ou|aram|a|am|ava|avam)|mandou|mandaram|enviou|enviaram|transferiu|transferiram)`
export const PAYER_PRONOUN_QUERY = new RegExp(String.raw`^(\s*(?:e\s+)?quanto\s+(?:que\s+)?)(?:ele|ela|eles|elas)(\s+(?:j[áa]\s+)?(?:me|nos)\s+${PAYER_VERB}\b.*)$`, 'i')
const PIX_QUERY_METHOD = /\b(?:por|via)\s+pix\b/
const ME_PAGOU = new RegExp(String.raw`\b(?:me|nos)\s+${PAYER_VERB}\b|\bpag(?:ou|aram)\s+(?:pra|para)\s+mim\b`)

function tipoBaseDe(t: string): ('income' | 'expense' | 'saving')[] {
  if (ME_PAGOU.test(t)) return ['income']
  if (GUARDADO.test(t) && !GASTO.test(t)) return ['saving']
  if (ENTRADA.test(t) && !GASTO.test(t)) return ['income']
  return ['expense']
}

function lerMetrica(t: string, driver = false): { valor: MetricaLida; matched: string } {
  // "Lucro por km" é (entrou − saiu) / km. Sem isto, `tipoBaseDe` não achava
  // verbo de receita em "lucro" e a conta virava DESPESA por km — um número
  // seis vezes menor, com a mesma cara de resposta certa.
  // "Minha MÉDIA por km tá boa?": para o motorista, média por km sem palavra
  // de gasto é o que o km RENDE. Lida como despesa, respondia o custo por km.
  const tipo: ('income' | 'expense' | 'saving')[] =
    RESULTADO.test(t) && !GASTO.test(t) ? ['income', 'expense']
      : driver && /\bmedia\s+(?:por|de)\s+(?:km|quilometro|hora|viagem|corrida)\b/.test(t) && !GASTO.test(t) && !/\b(?:custo|custa|gasto|gasta)\b/.test(t) ? ['income']
        : tipoBaseDe(t)
  // Entrada menos saída dividida pela unidade: o rótulo diz que é LÍQUIDO,
  // senão "R$ 24,57 por viagem" se lê como o que a corrida paga.
  // "Por km: R$ 0,24/km" não dizia se era gasto ou ganho.
  const porUnidade = tipo.length > 1 ? 'Líquido por ' : tipo[0] === 'income' ? 'Recebido por ' : tipo[0] === 'saving' ? 'Guardado por ' : 'Gasto por '
  const rotuloBase = tipo.length > 1 ? 'Resultado'
    : tipo[0] === 'income' ? 'Total recebido' : tipo[0] === 'saving' ? 'Total guardado' : 'Total gasto'
  const direcaoDosRegistros = t.replace(/\b(?:fiz|fizemos|faco|fazemos|fazer|registrei|anotei|lancei)\b/g, '')
  const tiposDosRegistros: MetricaLida['txType'] = GASTO.test(direcaoDosRegistros) || ENTRADA.test(direcaoDosRegistros) || GUARDADO.test(direcaoDosRegistros)
    ? tipoBaseDe(direcaoDosRegistros) : ['income', 'expense', 'saving']

  const tabela: [RegExp, MetricaLida][] = [
    [/\b(?:com\s+)?(?:mais|maior)\s+frequencia\b|\bmais\s+frequente\b|\bque\s+(?:eu\s+)?mais\s+(?:faco|repito)\b|\b(?:qual|que)\s+(?:servico|procedimento|atendimento)\s+(?:eu\s+)?(?:mais\s+(?:faco|fiz|sai|saiu)|(?:faco|fiz|sai|saiu)\s+mais)\b/,
      { metric: 'count', txType: tipo, group: 'description', order: 'count-desc', limit: 5, label: 'Mais frequente' }],
    // "Quantas vezes eu fui no bar E QUANTO DEU": duas medidas. A soma
    // responde as duas — a resposta traz a contagem na linha da base —, e a
    // contagem sozinha deixava o "quanto deu" sem resposta.
    [/\bquantas?\s+vezes\b(?=.*\be\s+quanto\s+(?:deu|foi|gastei|saiu|custou|paguei)\b)/,
      { metric: 'sum', txType: tipo, label: rotuloBase }],
    [CONTAGEM_DE_REGISTROS, { metric: 'count', txType: tiposDosRegistros, label: 'Quantidade' }],
    // Salão: "quantos atendimentos fiz" é CONTAGEM de serviço, não o total em
    // reais — que era o que voltava, com o rótulo "Total recebido".
    [CONTAGEM_DE_ATENDIMENTOS, { metric: 'count', txType: ['income'], label: ROTULO_ATENDIMENTOS }],
    [TICKET_MEDIO, { metric: 'avg', txType: ['income'], label: ROTULO_TICKET }],
    [/\bquant(?:os|as)\s+(?:gastos|despesas|saidas)\b/, { metric: 'count', txType: ['expense'], label: 'Quantidade' }],
    [/\bquantas?\s+vezes\b/, { metric: 'count', txType: tipo, label: 'Quantidade' }],
    [/\bquantas?\s+parcelas\b/, { metric: 'count', txType: tipo, label: 'Parcelas' }],
    // "Quanto a gasolina COME do que eu faturo": a fatia, dita como gente fala.
    // "A gasolina tá PESANDO quanto NO meu faturamento": a fatia, também.
    [/\brepresent\w*\b|\bporcentagem\b|\bproporcao\b|\bpercentual\b|\bquantos?\s*%|\b(?:come|consome|leva|morde|engole|pesa|pesando|pesou)\b(?=[^?]*\b(?:d[aeo]|n[oa])\s+(?:que|meu|minha|meus|minhas)\b)/,
      { metric: 'share', txType: tipo, label: 'Participação' }],
    [/\bquanto\s+d[aeo]s?\s+(?:minhas?\s+|meus?\s+)?(?:receitas?|entradas?|renda|faturamento|ganhos)\b/,
      { metric: 'share', txType: tipo, label: 'Participação' }],
    [/\bmediana\b/, { metric: 'median', txType: tipo, label: 'Mediana' }],
    // A UNIDADE vem antes da média: "por corrida EM MÉDIA" é o valor por
    // corrida — o "em média" só reforça. Lido como média por LANÇAMENTO, o
    // "líquido por corrida" virava a média das receitas de corrida.
    [/\bpor\s+km\b|\bpor\s+quilometro\b|\bo\s+km\b|\bkm\s+sai\b/, { metric: 'per-km', txType: tipo, label: `${porUnidade}km` }],
    [/\bpor\s+hora\b|\ba\s+hora\b|\bhora\s+trabalhada\b/, { metric: 'per-hour', txType: tipo, label: `${porUnidade}hora` }],
    [/\bpor\s+(?:viagem|corrida)\b|\bcada\s+(?:viagem|corrida)\b/, { metric: 'per-trip', txType: tipo, label: `${porUnidade}viagem` }],
    // Hábito ("quanto COSTUMO gastar de suco por dia") é a pergunta que o
    // vocabulário aprendido responde, e fica antes do dia. Já "em média POR
    // DIA" pede o dia: lido como média, virava média por lançamento.
    [/\bnormalmente\b|\bcostum[oa]\b|\bgeralmente\b/, { metric: 'avg', txType: tipo, label: 'Média por lançamento' }],
    [/\bpor\s+dia\b|\bao\s+dia\b|\bdiari[oa]\b/, { metric: 'per-day', txType: tipo, label: `${porUnidade}dia` }],
    [/\b(?:em|na|por)\s+media\b|\bmedia\b/, { metric: 'avg', txType: tipo, label: 'Média por lançamento' }],
  ]

  const achou = primeira(t, tabela)
  if (achou) return achou

  if (RESULTADO.test(t) && !GASTO.test(t)) {
    return {
      valor: { metric: 'net', txType: ['income', 'expense'], label: 'Resultado' },
      matched: (t.match(RESULTADO) || [''])[0],
    }
  }
  const maior = t.match(/\bmaior\b|\bmais\s+car[oa]\b|\bmais\s+alt[oa]\b|\bpesou\s+mais\b/)
  if (maior) {
    return { valor: { metric: 'max', txType: tipo, order: 'value-desc', limit: 3, label: 'Maior valor' }, matched: maior[0] }
  }
  const menor = t.match(/\bmenor\b|\bmais\s+barat[oa]\b|\bmais\s+baix[oa]\b/)
  if (menor) {
    return { valor: { metric: 'min', txType: tipo, order: 'value-asc', limit: 3, label: 'Menor valor' }, matched: menor[0] }
  }
  return { valor: { metric: 'sum', txType: tipo, label: rotuloBase }, matched: '' }
}

// ---------------------------------------------------------------------------
// Fonte
// ---------------------------------------------------------------------------

interface FonteLida { source: QuerySource; field?: QueryField }

/** Nome escrito pelo usuário virando padrão de busca — regra 47. */
const escapaRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * "Parcelas da geladeira", "parcelamento do celular": o nome da compra depois
 * da parcela. Período ("do mês"), cartão ("do nubank") e fatura não são compra.
 * "Quanto falta DO computador" e "quanto ainda devo do computador" dizem o nome
 * do mesmo jeito; sem estes verbos o nome ficava sem leitor e a resposta somava
 * todos os parcelamentos como se fossem o computador.
 */
const ITEM_PARCELADO = /\b(?:parcelas?|parcelamentos?|prestac(?:ao|oes)|pagar|quitar|paguei|pagamos|quitei|faltam?|faltando|restam?|restando|devo|deve|devendo)\s+d[oa]s?\s+(?!(?:mes|meses|ano|semana|cartao|cartoes|fatura|faturas|total|valor|resto|restante|saldo|parcelas?|proxim[oa]s?|ultim[oa]s?|nubank|inter|itau|bradesco|santander|caixa|c6|next|pan|picpay|mercado\s+pago)\b)([a-z][a-z0-9\-]*(?:\s+(?!(?:e|ou|que|quanto|quantas?|esse|este|nesse|neste|ja|ainda|faltam?|faltando|restam?|restando|tem|tenho|pagar|paguei|pago|agora|hoje|ate|no|na|nos|nas|em|pelo|pela)\b)[a-z0-9][a-z0-9\-]*){0,2})/

function lerFonte(t: string, driver: boolean, metas: string[] = []): { valor: FonteLida; matched: string } | null {
  // "Quanto falta pra viagem?" — sem a palavra "meta". O usuário chama a meta
  // pelo NOME que ele mesmo deu, e é exatamente assim que se fala logo depois
  // de o app responder "Viagem — 80%". Sem esta leitura, "falta" caía em
  // parcelamento e a resposta era "você não tem parcelamentos em aberto com
  // viagem": específica, educada e sobre outra coisa.
  const meta = metas.find(n => new RegExp(`\\b${escapaRegex(n)}\\b`).test(t))
  if (meta && /\bfalta\b|\bfaltam\b|\bquanto\b|\bcomo\s+(?:ta|esta|vai)\b|\bperto\b/.test(t)) {
    // "Meta DO notebook": o artigo e a palavra "meta" saem junto com o nome.
    // Sobrando, "meta do" virava resíduo e a pergunta era recusada.
    const comMeta = t.match(new RegExp(String.raw`\b(?:(?:minha|a)\s+)?metas?\s+(?:d[aeo]s?\s+)?${escapaRegex(meta)}\b`))
    return { valor: { source: 'goals', field: 'remaining' }, matched: comMeta?.[0] || meta }
  }
  if (faltaDaFatura(t)) return { valor: { source: 'invoices', field: 'pending' }, matched: t.match(/\bfaturas?\b/)![0] }

  const tabela: [RegExp, FonteLida][] = [
    [/\bquantas?\s+parcelas\s+(?:faltam?|restam?|ainda)\b/, { source: 'installments' }],
    // A META vem ANTES de "quanto falta". "Quanto falta pra meta Moto?" caía em
    // parcelamento, e o app respondia "você não tem parcelamentos em aberto"
    // para quem perguntou por uma meta de compra que existe.
    [/\bmetas?\b(?!\s+(?:diaria|mensal|do\s+dia|do\s+mes))/, { source: 'goals', field: 'remaining' }],
    [/\bfalta\s+(?:pagar|quitar)\b|\bquanto\s+(?:ainda\s+)?falta\b/, { source: 'plans', field: 'remaining' }],
    // "Quanto ainda devo do computador": dívida de uma compra, não gasto do mês.
    [/\b(?:devo|devendo)\s+d[oa]s?\s+(?!(?:mes|meses|ano|semana|cartao|cartoes|fatura|faturas)\b)[a-z]/, { source: 'plans', field: 'remaining' }],
    [/\bparcelamentos?\b/, { source: 'plans', field: 'remaining' }],
    // "As parcelas DA GELADEIRA": a compra tem nome, e a pergunta é sobre o
    // parcelamento dela inteiro. Lido como "parcelas" soltas, a pergunta caía
    // no resumo dos cartões — o item sumia da resposta.
    [/\b(?:parcelas?|prestac(?:ao|oes))\s+d[oa]s?\s+(?!(?:mes|meses|ano|semana|cartao|cartoes|fatura|faturas|proxim[oa]s?|ultim[oa]s?)\b)[a-z]/,
      { source: 'plans', field: 'remaining' }],
    [/\bparcelas?\b/, { source: 'installments' }],
    [/\bfaturas?\b/, { source: 'invoices' }],
    [/\bprojecao\b|\bprevisao\b|\bproxim[oa]s?\s+meses\b|\bvai\s+(?:ficar|sobrar|pesar|apertar)\b|\bmes\s+mais\s+(?:pesado|apertado)\b/,
      { source: 'projections' }],
    [/\bcontas?\s+(?:fixas?|a\s+vencer|recorrentes?)\b|\bvencendo\b|\bvence\b/, { source: 'recurring' }],
  ]
  const achou = primeira(t, tabela)
  if (achou) return achou

  if (driver) {
    const dr: [RegExp, FonteLida][] = [
      [/\bquantos?\s+km\b|\bkm\s+(?:eu\s+)?rode[iu]\b|\bkm\s+(?:rodad|percorr)/, { source: 'work', field: 'km' }],
      // "Quanto rodei esse mês", "rodei quanto ontem?": para o motorista,
      // rodar é DISTÂNCIA — a resposta em reais era o total gasto.
      [/\bquanto\s+(?:(?:eu|que\s+eu|q\s+eu)\s+)?(?:rode[iu]|andei|dirigi|percorri)\b|\b(?:rodei|andei|dirigi|percorri)\s+quanto\b/, { source: 'work', field: 'km' }],
      [/\bquantas?\s+horas\b|\bhoras\s+(?:trabalhad|na\s+rua)/, { source: 'work', field: 'hours' }],
      [/\bquantas?\s+(?:viagens|corridas)\b/, { source: 'work', field: 'trips' }],
      [/\bsemana\s+(?:que\s+)?(?:eu\s+)?(?:mais\s+)?rode[iu]\b|\brode[iu]\s+mais\b/, { source: 'work', field: 'km' }],
      // "Qual dia eu rodo MAIS KM": a pergunta é de distância. Respondia em
      // reais, com o ranking do faturamento.
      [/\b(?:mais|menos)\s+(?:km|quilometros?)\b/, { source: 'work', field: 'km' }],
      [/\b(?:mais|menos)\s+horas\b/, { source: 'work', field: 'hours' }],
      [/\b(?:mais|menos)\s+(?:viagens?|corridas?)\b(?!\s+(?:d[ao]|n[ao])\s+(?:uber|99))/, { source: 'work', field: 'trips' }],
      // "Quanto meu carro faz POR LITRO" é consumo (km/L), não litros somados.
      [/(?<!\bpor\s|\bfaz\s|\bfazendo\s|\brende\s)\blitros?\b|\bconsumo\b|\bkm\s*\/\s*l\b/, { source: 'fuel', field: 'liters' }],
      // "Média de horas por dia", "média de km por dia": a medida do trabalho.
      // Sobrava "horas" como pedaço não entendido.
      [/\bmedia\s+de\s+horas\b/, { source: 'work', field: 'hours' }],
      [/\bmedia\s+de\s+(?:km|quilometros?)\b/, { source: 'work', field: 'km' }],
      [/\bmedia\s+de\s+(?:corridas|viagens)\b/, { source: 'work', field: 'trips' }],
    ]
    return primeira(t, dr)
  }
  return null
}

// ---------------------------------------------------------------------------
// Agrupamento
// ---------------------------------------------------------------------------

function lerGrupo(t: string, driver: boolean): { valor: QueryGroup; matched: string } | null {
  const tabela: [RegExp, QueryGroup][] = [
    [/\bdia\s+da\s+semana\b/, 'weekday'],
    [/\bdias?\s+do\s+mes\b(?!\s+(?:passado|que\s+vem|anterior))/, 'monthday'],
    // O "do mês" faz parte da expressão e precisa ser CONSUMIDO junto: sobrando
    // no texto, ele era lido como o período "este mês", e a pergunta comparava
    // as duas metades dentro de uma quinzena só.
    [/\bcomeco\s+ou\s+(?:no\s+)?(?:fim|final)(?:\s+d[oa]\s+mes)?\b|\b(?:fim|final)\s+ou\s+(?:no\s+)?comeco(?:\s+d[oa]\s+mes)?\b/, 'month-half'],
    [/\bpor\s+categoria\b|\bqual\s+categoria\b|\bque\s+categoria\b|\bem\s+que\s+categoria\b|\bcategorias?\b/, 'category'],
    // "Em cada mês" pede a lista: sem a forma, a pergunta virava o total deste mês.
    [/\b(?:em\s+)?qual\s+mes\b|\bque\s+mes\b|\bpor\s+mes\b|\bmes\s+a\s+mes\b|\b(?:em\s+)?cada\s+mes\b|\bmes\s+mais\b|\bmelhor\s+mes\b|\bpior\s+mes\b|\bmeses\s+(?:eu\s+)?(?:tenho|vou)\b/, 'month'],
    [/\b(?:em\s+)?qual\s+semana\b|\bpor\s+semana\b|\b(?:em\s+)?cada\s+semana\b|\bsemana\s+a\s+semana\b|\bmelhor\s+semana\b|\bpior\s+semana\b|\bsemana\s+(?:que\s+)?(?:eu\s+)?mais\b/, 'week'],
    // Presente HABITUAL pergunta pelo dia da semana: "qual dia eu mais ganho",
    // "melhor dia pra rodar". Com o passado ("ganhei", "foi") é uma data.
    [/\b(?:qual|que|melhor|pior)\s+(?:(?:o|e\s+o)\s+)?(?:(?:meu\s+)?(?:melhor|pior)\s+)?dia\b(?![^?]*\b(?:foi|ganhei|faturei|gastei|lucrei|rendeu|tive|fiz)\b)(?=[^?]*\b(?:ganho|faturo|gasto|lucro|rendo|rende|recebo|faco|rodo|trabalho|costum\w*|(?:pra|para)\s+(?:rodar|trabalhar|sair|rodar))\b)/, 'weekday'],
    [/\bqual\s+dia\b|\bmelhor\s+dia\b|\bpior\s+dia\b|\bdia\s+que\s+(?:eu\s+)?mais\b/, 'day'],
    [/\bqual\s+cartao\b|\bpor\s+cartao\b|\bcartao\s+(?:esta|mais)\b|\bqual\s+(?:dos\s+)?(?:meus\s+)?cartoes\b/, 'card'],
    [/\bde\s+(?:cada\s+pessoa|quem(?:\s+eu)?\s+(?:mais\s+)?receb(?:i|o))\b|\bquem\s+me\s+pag(?:ou|a)\s+mais\b/, 'origin'],
    [/\bqual\s+(?:casa|imovel|cliente|origem|fonte)\b|\bpor\s+(?:origem|imovel|cliente)\b/, 'origin'],
    // "Quanto rendeu CADA casa": devolvia o total de todas, sem separar.
    [/\b(?:(?:d[eo]|em|n[ao]|por|pra|para)\s+)?cada\s+(?:casa|imovel|apartamento|apto|kitnet|kitinete|cliente|inquilin[oa]|sala|loja)\b|\bpor\s+(?:casa|apartamento|inquilin[oa])\b|\bqual\s+(?:d[ao]s\s+)?(?:minhas\s+|meus\s+)?(?:casas|imoveis|apartamentos|clientes|inquilin[oa]s)\b/, 'origin'],
    [GRUPO_DE_SERVICO, 'description'],
    [/\bqual\s+meta\b|\bpor\s+meta\b|\bmeta\s+(?:esta\s+)?mais\s+per/, 'goal'],
    // "O que mais aumentou?" pede um RANKING por categoria. Sem esta regra o
    // agrupamento ficava em `none`, a ordenação por diferença não tinha o que
    // ordenar e a resposta virava um total solto — que não responde "o quê".
    // "O que aumentou mais esse mês" diz o verbo antes do "mais"; sem esta
    // forma a pergunta comparava só os dois totais.
    [/\bo\s+que\s+(?:mais\s+)?(?:aumentou|subiu|cresceu|pesou|caiu|diminuiu|desceu)\b/, 'category'],
    // DISTRIBUIÇÃO: "onde vazou", "pra onde foi meu dinheiro", "onde gastei
    // mais". "Onde" pergunta pelo destino, e a resposta é um ranking por
    // categoria — não o total, que responde "quanto". "De onde" é a pergunta
    // contrária (de onde VEM o dinheiro) e fica de fora.
    [/(?<!\bde\s)\b(?:para\s+)?a?onde\b(?=[^?]*\b(?:gast\w*|vaz\w*|foi|foram|vai|sai\w*|pes\w*|escorr\w*|torr\w*|dinheiro|grana)\b)/, 'category'],
    // MUDANÇA: "maior mudança", "o que mais mudou". É comparação entre dois
    // períodos, ranqueada pela diferença — não o maior valor do mês.
    [/\bmaior(?:es)?\s+mudancas?\b|\bo\s+que\s+(?:mais\s+)?mudou\b|\bmudou\s+mais\b/, 'category'],
    // "Tem alguma coisa que eu tô gastando muito mais que antes?" é a mesma
    // pergunta dita do jeito que a pessoa fala. Sem agrupar, a resposta era o
    // total do mês — verdadeira e sem relação com o que foi perguntado.
    [/\btem\s+(?:alguma\s+coisa|algo|alguma)\b[^?]*\bmais\b/, 'category'],
    [/\bqual\s+despesa\b|\bqual\s+gasto\s+(?:esta|ta)\b/, 'category'],
    [/\bqual\s+(?:foi\s+)?(?:o\s+)?(?:meu\s+)?(?:maior|menor)\s+(?:gasto|despesa|compra|receita|entrada)\b|\bo\s+que\s+(?:eu\s+)?mais\s+(?:gasto|gastei)\b|\bqual\s+gasto\b/, 'description'],
  ]
  const achou = primeira(t, tabela)
  if (achou) return achou
  if (driver) {
    const dr: [RegExp, QueryGroup][] = [
      // "Quanto ganhei na uber E NA 99", "ganhei mais na uber ou na 99?": as
      // duas plataformas lado a lado. Só "uber ou 99" colado era lido; com a
      // preposição no meio, a 99 sumia e a resposta era o total da Uber.
      // "Quanto fiz EM CADA APP esse mês" respondia o total do mês.
      [/\bqual\s+plataforma\b|\bpor\s+plataforma\b|\b(?:em|de|n[oa]|pra|para)?\s*cada\s+(?:app|aplicativo|plataforma)\b|\bpor\s+(?:app|aplicativo)\b|(?<!\b(?:tirando|sem|exceto|fora|excluindo|menos)\s+(?:[ao]\s+)?)\buber\b[^?]{0,25}?\b(?:e|ou|x|versus|vs)\s+(?:(?:n|d|pel)?[ao]\s+)?99\b|(?<!\b(?:tirando|sem|exceto|fora|excluindo|menos)\s+(?:[ao]\s+)?)\b99\b[^?]{0,25}?\b(?:e|ou|x|versus|vs)\s+(?:(?:n|d|pel)?[ao]\s+)?uber\b/, 'platform'],
    ]
    return primeira(t, dr)
  }
  return null
}

// ---------------------------------------------------------------------------
// Comparação
// ---------------------------------------------------------------------------

// O "que" só compara depois de um comparativo ("mais QUE o mês passado"). Solto,
// ele abre qualquer oração: "qnto q foi d obra nos ultimo 3 mes" tinha o período
// inteiro lido como o termo de COMPARAÇÃO, e a resposta vinha sobre este mês.
const MARCADOR_CMP = /\b(?:comparad[oa]\s+(?:com|ao|a)|comparando\s+com|compar[ao]\s+com|em\s+relacao\s+a[o]?|versus|vs|(?:mais|menos|maior|menor|melhor|pior)\s+(?:do\s+)?que)\s+(?:o\s+|a\s+|os\s+|as\s+)?([^?,.!]{2,40})/
/** Marca "comparado com o anterior": o período de comparação é o imediatamente anterior. */
const ANTERIOR = 'periodo-anterior'
// "Tô pior de gasolina?" pergunta por mudança, como "piorou": sem isto a
// resposta era só o total do mês.
// "Fora do meu padrão" é desvio do que ele costuma gastar — comparação, não a
// exclusão "fora o aluguel".
const FORA_DO_PADRAO = /\b(?:fora|acima)\s+d[oa]\s+(?:meu\s+|minha\s+)?(?:padrao|normal|comum|costume|media)\b/
export const GASTO_CONTRA_GANHO = /\b(?:gastando|gasto|gastei|gastou|torrei|saiu|sai|saindo)\s+mais\s+(?:do\s+)?que\s+(?:eu\s+)?(?:ganho|ganhei|recebo|recebi|entra|entrou|faturo|faturei|ganhando|recebendo|entrando)\b|\b(?:ganhei|ganho|recebi|recebo|entrou|entra|faturei)\s+menos\s+(?:do\s+)?que\s+(?:eu\s+)?(?:gasto|gastei|saiu|sai|paguei)\b/
const CMP_IMPLICITA = /\b(?:pagando|rendendo|dando|pagou|rendeu)\s+(?:menos|mais|pior|melhor)\b|\b(?:gastando|torrando|gastei|torrei|gasto|gastamos)\s+(?:muito|demais|bastante|um\s+monte)\b|\b(?:fora|acima)\s+d[oa]\s+(?:meu\s+|minha\s+)?(?:padrao|normal|comum|costume|media)\b|\b(?:estou|esta|ando|anda|tou)\s+(?:pior|melhor)\s+(?:de|em|com|no|na)\b|\baument(?:ou|aram|o)\b|\bcai(?:u|ram)\b|\bsubiu\b|\bdesceu\b|\bcresceu\b|\bdiminuiu\b|\bpiorou\b|\bmelhorou\b|\bdiferenca\b|\bmudou\b|\bmudancas?\b|\bque\s+antes\b|\bdo\s+que\s+antes\b|\bmais\s+(?:do\s+)?que\s+(?:eu\s+)?(?:gastava|ganhava|fazia)\b/

/** "3 meses atrás" dentro de uma comparação = a MESMA janela, deslocada. */
function deslocaPeriodo(p: QueryPeriod, n: number, unidade: string): QueryPeriod {
  if (/^mes/.test(unidade)) {
    const a = fromISO(p.from), b = fromISO(p.to)
    const from = toISO(new Date(a.getFullYear(), a.getMonth() - n, a.getDate()))
    const to = toISO(new Date(b.getFullYear(), b.getMonth() - n, b.getDate()))
    return { from, to, label: `${n} ${n === 1 ? 'mês' : 'meses'} atrás`, grain: p.grain }
  }
  if (/^ano/.test(unidade)) {
    const a = fromISO(p.from), b = fromISO(p.to)
    return {
      from: toISO(new Date(a.getFullYear() - n, a.getMonth(), a.getDate())),
      to: toISO(new Date(b.getFullYear() - n, b.getMonth(), b.getDate())),
      label: `${n} ${n === 1 ? 'ano' : 'anos'} atrás`, grain: p.grain,
    }
  }
  const dias = /^semana/.test(unidade) ? n * 7 : n
  return {
    from: addDays(p.from, -dias), to: addDays(p.to, -dias),
    label: `${n} ${unidade} atrás`, grain: p.grain,
  }
}

// ---------------------------------------------------------------------------
// Alvo e exclusão
// ---------------------------------------------------------------------------

/** Palavras que nunca são o alvo — são estrutura da pergunta. */
const ESTRUTURAIS = new Set([
  'quanto', 'quantos', 'quantas', 'qual', 'quais', 'quando', 'onde', 'como',
  'eu', 'meu', 'minha', 'meus', 'minhas', 'o', 'a', 'os', 'as', 'um', 'uma',
  'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas', 'em', 'com', 'por',
  // Interjeição de fala ("…mês passado HEIN") nunca é nome de nada.
  'hein', 'ne', 'viu', 'uai',
  // "por dia MESMO", "quanto MESMO": muleta, virava "Gasolina mesmo".
  'mesmo', 'mesma',
  'para', 'que', 'e', 'ou', 'mais', 'menos', 'muito', 'total', 'media', 'mediana',
  'mes', 'meses', 'semana', 'semanas', 'dia', 'dias', 'ano', 'anos', 'hoje',
  'ontem', 'passado', 'passada', 'este', 'esta', 'esse', 'essa', 'neste', 'nesse',
  'ultimos', 'ultimas', 'ultimo', 'ultima', 'proximo', 'proximos', 'atras',
  'gastei', 'gasto', 'gastos', 'gasta', 'paguei', 'recebi', 'ganhei', 'ganho',
  'faturei', 'lucrei', 'sobrou', 'sobra', 'guardei', 'guardado', 'foi', 'sao',
  'estou', 'tenho', 'tem', 'vou', 'ainda', 'ja', 'nao', 'sim', 'reais', 'valor',
  'dinheiro', 'realmente', 'mesmo', 'entao', 'agora', 'frequencia', 'frequente',
  'vezes', 'maior', 'menor', 'melhor', 'pior', 'comeco', 'inicio', 'fim', 'final',
  'consegui', 'costumo', 'normalmente', 'geralmente', 'representa', 'comprometido',
  'pesado', 'terminar', 'perto', 'faltam', 'falta', 'parcelas', 'parcela',
  'compras', 'comprei', 'categoria', 'categorias', 'aumentaram', 'aumentou',
  'caiu', 'cairam', 'despesas', 'despesa', 'receitas', 'receita', 'entradas',
  'renda', 'me', 'minhas', 'meus', 'cada', 'todos', 'toda', 'todas', 'algum',
  'rodar', 'trabalhar', 'compensa', 'costuma', 'render', 'rende',
  'trabalho', 'trabalhei',
])

const soUteis = (frase: string): string | undefined => {
  // Dígito único pode ser a parte que distingue uma entidade real: Casa 1 e
  // Casa 2. Removê-lo fazia "tirando a Casa 1" excluir todas as casas.
  const palavras = frase.trim().split(/\s+/).filter(w => (/^\d+$/.test(w) || w.length > 1) && !ESTRUTURAIS.has(w))
  return palavras.length ? palavras.join(' ') : undefined
}

const PARADA = String.raw`(?=\s*(?:\?|$|,|\.|!|\be\b|\bou\b|\bnos?\b|\bnas?\b|\bneste\b|\bnesse\b|\bem\b|\bcomparad|\bcompar|\bultim|\bpassad|\bmes\b|\bmeses\b|\bsemana\b|\bdia\b|\bano\b|\bhoje\b|\bontem\b|\bpor\b|\btirando\b|\bsem\b|\bexceto\b|\bquanto\b|\bqual\b))`

/**
 * O QUÊ da pergunta.
 *
 * Devolve DUAS leituras do mesmo trecho: `valor` sem as palavras de estrutura
 * (é ela que casa com nome de categoria) e `literal`, como o usuário escreveu
 * (é ela que procura no histórico). Guardar só a primeira quebrava a busca por
 * lugar: "no Zé DA esquina" virava "ze esquina", que não é substring de "Zé da
 * esquina" — e o lugar com três lançamentos aparecia como inexistente.
 */
/**
 * Vocabulário da PERGUNTA, não de lançamento. Um nome de lugar ("Zé da
 * esquina", "restaurante do Amarelo") nunca é feito disto; a sobra de uma
 * pergunta mal lida ("200 reais", "500 eu fiz desde", "ultima quinzena",
 * "gasosa rodado", "dezembro") sempre tem.
 */
const VOCABULARIO_DA_PERGUNTA = /\b(?:reais?|conto|contos|pila|desde|ate|ultim[ao]s?|quinzenas?|semanas?|fins?|mes|meses|dias?|anos?|rodad[oa]s?|acima|abaixo|maior(?:es)?|menor(?:es)?|eu|fiz|faco|rodo|trabalho|gastei|paguei|recebi|ganhei|mais|menos|hein|vezes|km|horas?|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/

/** A sobra do planejador é pedaço de pergunta que ele não entendeu? */
export function ehResiduo(literal: string): boolean {
  const t = normalizeName(literal)
  return /\d/.test(t) || VOCABULARIO_DA_PERGUNTA.test(t) || /(?:^|\s)(?:de|do|da|e|em|no|na)$/.test(t)
}

function extrairAlvo(t: string): { valor: string; literal: string; matched: string } | undefined {
  const m = t.match(new RegExp(String.raw`\b(?:com|de|em|no|na|nos|nas|para|pra)\s+([a-z0-9çãõáéíóúâêô][a-z0-9\s\-çãõáéíóúâêô]{1,40}?)${PARADA}`))
  if (!m) return undefined
  const valor = soUteis(m[1])
  if (!valor) return undefined
  // O trecho tem que ser MAJORITARIAMENTE conteúdo. "De onde vem mais dinheiro"
  // deixa uma palavra útil em quatro — e virava o filtro de texto
  // `"onde vem mais dinheiro"`, que não existe em lançamento nenhum e fazia o
  // app responder "não tenho nada com esse nome" a quem tem centenas.
  const total = m[1].trim().split(/\s+/).length
  const uteis = valor.split(/\s+/).length
  if (uteis * 2 < total) return undefined
  // A busca usa o LITERAL: a interjeição do fim da fala sai dele, senão "no bar
  // hein" procurava o texto "bar hein" e não achava nada.
  return { valor, literal: m[1].trim().replace(/(?:\s+(?:hein|ne|viu|uai|mesmo|mesma))+$/, ''), matched: m[0] }
}

/**
 * Nome de categoria dito SOLTO, sem preposição: "meu combustível aumentou?",
 * "alimentação subiu?". Só entra quando nenhum alvo foi encontrado antes.
 */
function categoriaSolta(state: AppState, t: string, tipo: 'income' | 'expense'): { id: string; nome: string } | undefined {
  for (const c of usableCategories(state.categories || [])) {
    if (c.type !== tipo) continue
    const n = normalizeName(c.name)
    if (n.length < 4) continue
    if (new RegExp(`(^|\\s)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(t)) return { id: c.id, nome: c.name }
  }
  // A palavra-chave da categoria dita solta: "obra 3 meses quanto". Só palavra
  // INTEIRA com quatro letras ou mais — termo curto ("bar", "app") casa em frase
  // demais — e só termo simples: radical como "gasolin" não é palavra dita.
  for (const [id, palavras] of Object.entries(CATEGORY_KEYWORDS)) {
    const c = usableCategories(state.categories || []).find(x => x.id === id && x.type === tipo)
    if (!c) continue
    for (const p of palavras) {
      const chave = normalizeName(p)
      if (chave.length < 4 || /\s/.test(chave)) continue
      // Radical longo no COMEÇO de uma palavra é a palavra dita: "minha
      // gasolina aumentou?" perdia o assunto porque o termo é "gasolin".
      const fim = chave.length >= 6 ? String.raw`[a-z]*(\s|$)` : String.raw`(\s|$)`
      const dita = t.match(new RegExp(`(^|\\s)${escapaRegex(chave)}${fim}`))
      if (dita) return { id: c.id, nome: dita[0].trim() }
    }
  }
  return undefined
}

/** Todas as categorias explicitamente ditas, na ordem da frase. */
function categoriasCitadas(
  state: AppState, t: string, tipo: 'income' | 'expense',
): { id: string; matched: string; at: number }[] {
  const achadas: { id: string; matched: string; at: number }[] = []
  const cats = usableCategories(state.categories || []).filter(c => c.type === tipo)
  for (const c of cats) {
    const candidatos = [c.name, ...(CATEGORY_KEYWORDS[c.id] || [])]
    let melhor: { matched: string; at: number } | undefined
    for (const nome of candidatos) {
      const n = normalizeName(nome)
      if (n.length < 4 || /\s/.test(n) && n.length < 6) continue
      // O "aluguel" dentro de "aluguel do carro" não cita a categoria Casa.
      const vehicleRental = c.id === 'casa' && n === 'aluguel' ? String.raw`(?!\s+d[aeo]\s+(?:carro|moto|veiculo)\b)` : ''
      const m = new RegExp(`(^|\\s)(${escapaRegex(n)})${vehicleRental}(?=\\s|$)`).exec(t)
      if (m && (!melhor || m.index < melhor.at)) melhor = { matched: m[2], at: m.index + m[1].length }
    }
    if (melhor) achadas.push({ id: c.id, ...melhor })
  }
  return achadas.sort((a, b) => a.at - b.at).filter((v, i, a) => a.findIndex(x => x.id === v.id) === i)
}

function extrairExclusao(t: string): { valor: string; matched: string } | undefined {
  // "Sem CONTAR o cimento", "sem considerar a obra": o verbo não é o que se
  // exclui. Sem pular o verbo, o texto excluído era "contar o cimento", que não
  // casa com nada — e o total saía igual, com cara de total sem o cimento.
  const m = t.match(new RegExp(String.raw`\b(?:tirando|sem|fora|exceto|desconsiderando|descontando)\s+(?:contar\s+|considerar\s+|incluir\s+|botar\s+|por\s+)?(?:o\s+|a\s+|os\s+|as\s+)?([a-z0-9çãõáéíóúâêô][a-z0-9\s\-çãõáéíóúâêô]{1,30}?)${PARADA}`))
  if (!m) return undefined
  // "Quanto sobrou TIRANDO TUDO": excluir tudo não é filtro, é ênfase do
  // resultado líquido. O rótulo saía "Resultado sem tudo".
  if (/^(?:tudo|todos?|todas?|tudo\s+isso|as\s+despesas|os\s+gastos|gastos|despesas)$/.test(m[1].trim())) return undefined
  const valor = soUteis(m[1])
  return valor ? { valor, matched: m[0] } : undefined
}

/** Lista explícita depois de “tirando/sem/exceto”: “Uber e 99”. */
function extrairExclusoes(t: string): { valores: string[]; matched: string } | undefined {
  const m = t.match(/\b(?:tirando|sem|fora|exceto|desconsiderando|descontando)\s+(?:contar\s+|considerar\s+|incluir\s+|botar\s+|por\s+)?(?:o\s+|a\s+|os\s+|as\s+)?(.+?)(?=\s+(?:quanto|qual|quais|o\s+que|esse|essa|este|esta|neste|nesta|nos\s+ultimos|nas\s+ultimas)\b|[?,.!]|$)/)
  if (!m || !/\s+(?:e|ou)\s+/.test(m[1])) return undefined
  const valores = m[1].split(/\s+(?:e|ou)\s+/).map(soUteis).filter((v): v is string => !!v)
  return valores.length > 1 ? { valores, matched: m[0] } : undefined
}

/** Substantivos de FONTE — os mesmos de `clauses.ts`, menos os que são categoria. */
const ORIGEM_NOUNS = 'casa|cliente|empresa|loja|apart(?:amento)?|kitnet|kitinete|sala|ponto|unidade|inquilin[oa]|contrato'

function extrairOrigem(t: string, nouns: string): { valor: string; matched: string } | undefined {
  const re = new RegExp(String.raw`\b(?:d?[ao]s?\s+)?((?:${nouns})\s+([\w\d]+))`, 'i')
  const m = t.match(re)
  if (!m) return undefined
  // O identificador precisa identificar: número, ou palavra própria. Sem isso,
  // "quanto gastei em casa este mês" viraria a origem "casa este".
  const id = m[2]
  if (!/\d/.test(id) && (ESTRUTURAIS.has(id) || id.length < 3)) return undefined
  return { valor: m[1], matched: m[0] }
}

const RECEBIDO_DE = /\b(?:receb(?:i|o|emos)|entrou|caiu|pingou|veio)(?:\s+(?:mesmo|exatamente|quanto|mais)){0,2}\s+((?:d[aoe]\s+)[^.!?]+)/
const PAYER_SUBJECT = new RegExp(String.raw`^\s*(?:e\s+)?(?:quanto\s+(?:que\s+)?)?(?:[ao]\s+)?([^.!?;,]+?)\s+(?:ja\s+)?(?:me|nos)\s+${PAYER_VERB}\b`)
const PAYER_OPTIONS = new RegExp(String.raw`\b(?:quem|qual\s+dos\s+dois)\s+me\s+${PAYER_VERB}\s+mais\s*:\s*([^.!?]+)`)
const NAMED_PART_END = /\s+(?:d[eo]\s+(?:pix|aluguel|salario|freela|comissao)|via\s+pix|por\s+pix|junt[ao]s?|somad[ao]s?|ao\s+todo|separad[ao]s?|separadamente|mesmo|hein|ne)\b/

function exactPayers(state: AppState, text: string): { names: string[]; consumed: string[] } | undefined {
  const list = text.match(PAYER_OPTIONS)?.[1] || text.match(RECEBIDO_DE)?.[1]
  const subject = list ? undefined : text.match(PAYER_SUBJECT)?.[1]
  const candidate = list || subject
  if (!candidate) return undefined
  // "Quanto recebi de BÔNUS", "de gorjeta": é o tipo do ganho, não quem pagou.
  // Lido como origem "Bonus", não achava o lançamento "Bônus".
  if (/^(?:d[aoe]\s+)?(?:gorjetas?|b[oô]nus|promo[cç](?:[aã]o|oes)|incentivos?|taxas?\s+de\s+\w+)\b/.test(candidate.trim())) return undefined
  const parts = candidate.trim().split(/\s*,\s*(?:(?:e|ou)\s+)?|\s+(?:e|ou)\s+/)
    .map(p => p.split(NAMED_PART_END)[0].trim())
    .filter(p => p && !/^(?:junt[ao]s?|somad[ao]s?|separad[ao]s?|separadamente|ao\s+todo)$/.test(p))
  if (!parts.length || parts.length > 10) return undefined
  const names = parts.map(said => {
    const name = said.replace(/^(?:(?:d[aoe]|[ao])\s+)/, '').trim()
    if (!name || ESTRUTURAIS.has(name) || /^(?:ele|ela|eles|elas|uber|99|indrive|in drive|banco|cartao|conta|pix)$/.test(name)) return undefined
    const known = state.transactions.find(tx => tx.type === 'income' && normalizeName(tx.origin) === name)?.origin
    if (known) return known
    // "Quanto recebi DE MANICURE": o serviço que ele grava na descrição, não
    // uma pagadora chamada Manicure — que não existia, e a resposta era "nada".
    const servico = new RegExp(`(?:^|\\s)${escapaRegex(singularDoServico(name))}`)
    if (state.transactions.some(tx => tx?.type === 'income' && servico.test(normalizeName(tx.description)))) return undefined
    return spokenPayerName(name)
  })
  return names.every((name): name is string => !!name)
    ? { names: [...new Set(names)], consumed: parts } : undefined
}

// ---------------------------------------------------------------------------
// Resolução de nomes contra os dados REAIS do usuário
// ---------------------------------------------------------------------------

/**
 * Resolve um nome para uma categoria REAL do usuário: o nome da categoria ou a
 * lista genérica de palavras-chave.
 *
 * O histórico pessoal fica FORA daqui de propósito. Registrar e consultar
 * puxam para lados opostos: no registro, saber que "Zé da esquina" é
 * Alimentação é exatamente o que se quer; na consulta, "quanto gastei no Zé da
 * esquina?" vira o total de Alimentação inteira — R$ 283,00 no lugar dos
 * R$ 83,00 que ele gastou lá. Quem pergunta por um LUGAR quer o lugar. O
 * aprendizado volta como SEGUNDA tentativa (`fallbackCategory`), só quando a
 * busca literal não achou nada — que é o caso do motorista que fala "suco" e
 * tem "Combustível" gravado na descrição.
 */
/**
 * A categoria que uma EXCLUSÃO tira. "Tirando cimento" com lançamentos chamados
 * Cimento tira o cimento: a lista genérica (cimento → Obra) tirava a categoria
 * inteira, com areia e tijolo junto. O nome da categoria ("tirando obra") e a
 * palavra que não nomeia lançamento nenhum ("tirando comida") continuam
 * tirando a categoria.
 */
function categoriaDaExclusao(state: AppState, valor: string, tipo: 'income' | 'expense'): string | undefined {
  const cat = resolverCategoria(state, valor, tipo)
  if (!cat) return undefined
  const alvo = normalizeName(valor)
  const nome = normalizeName((state.categories || []).find(c => c.id === cat)?.name)
  if (nome === alvo || (alvo.length >= 4 && (nome.includes(alvo) || alvo.includes(nome)))) return cat
  const palavra = new RegExp(`\\b${alvo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  return (state.transactions || []).some(x => palavra.test(normalizeName(x.description))) ? undefined : cat
}

function classeDeCombustivel(state: AppState, nome: string, tipo: 'income' | 'expense'): string | undefined {
  const cat = resolverCategoria(state, nome, tipo, false, true)
  return cat === 'combustivel' ? cat : undefined
}

function resolverCategoria(
  state: AppState, nome: string, tipo: 'income' | 'expense', lugar = false, prefixo = false,
): string | undefined {
  const alvo = normalizeName(nome)
  if (!alvo) return undefined
  const cats = usableCategories(state.categories || []).filter(c => c.type === tipo)

  const exata = cats.find(c => normalizeName(c.name) === alvo)
  // "Mercado" é um LUGAR, mesmo com a categoria Mercado da lista curta: quem
  // pergunta pelo lugar quer o lugar (ver acima), e é a busca pelo nome que
  // acha também o histórico gravado como Alimentação. O rótulo de um
  // lançamento sem descrição é o nome da categoria, então o novo entra junto.
  if (exata && exata.id === 'mercado') return undefined
  if (exata) return exata.id
  const parcial = cats.find(c => alvo.length >= 4
    && (normalizeName(c.name).includes(alvo) || alvo.includes(normalizeName(c.name))))
  if (parcial) return parcial.id
  // "Fui NO bar", "gastei NA padaria": com a preposição de lugar o usuário
  // nomeou um ESTABELECIMENTO, e a palavra da lista genérica não o transforma
  // na categoria inteira — "no bar" contando cinema, show e festa responde
  // outra pergunta. O nome da categoria dito por extenso continua valendo
  // (acima), e o histórico dele é a segunda tentativa (`categoriaAprendida`).
  if (lugar) return undefined

  for (const [id, palavras] of Object.entries(CATEGORY_KEYWORDS)) {
    if (!cats.some(c => c.id === id)) continue
    for (const p of palavras) {
      const chave = normalizeName(p)
      if (!chave) continue
      // Com `prefixo`, a mesma regra do `guessCategory`: a palavra-chave é o
      // INÍCIO de uma palavra ("gasolin" cobre "gasolina"), e a que termina em
      // espaço é a palavra inteira. Só na terceira tentativa — ver o chamador.
      if (prefixo && !chave.includes(' ')) {
        const inteira = p.endsWith(' ')
        const palavrasAlvo = alvo.split(/\s+/)
        if (!palavrasAlvo.some(w => (inteira ? w === chave : w.startsWith(chave)))) continue
        const resto = palavrasAlvo.filter(w => !(inteira ? w === chave : w.startsWith(chave)))
          .filter(w => w.length > 2 && !FUNCIONAIS_ALVO.has(w))
        if (!resto.length) return id
        continue
      }
      if (alvo !== chave && !alvo.includes(` ${chave}`) && !alvo.startsWith(`${chave} `)) continue
      // A palavra-chave só define a categoria quando ela é PRATICAMENTE todo o
      // alvo. "Restaurante do Amarelo" começa com "restaurante", mas o usuário
      // nomeou um lugar — responder com o total de Alimentação inteira é o
      // mesmo defeito de "Zé da esquina". Sobrando nome próprio, o filtro é de
      // TEXTO, e a categoria vira só a segunda tentativa.
      const resto = alvo.replace(chave, ' ').split(/\s+/).filter(w => w.length > 2 && !FUNCIONAIS_ALVO.has(w))
      if (!resto.length) return id
    }
  }
  return undefined
}

const MARCAS = /^(?:ifood|i food|mcdonalds?|mc donalds?|mequi|burger king|bk|subway|habibs?|netflix|spotify|amazon|disney|hbo|globoplay|uber eats|rappi|99 food|shopee|mercado livre|magalu)$/

/** Palavras que não acrescentam identidade a um alvo ("mercado DO bairro"). */
const FUNCIONAIS_ALVO = new Set([
  'do', 'da', 'dos', 'das', 'de', 'no', 'na', 'nos', 'nas', 'em', 'com',
  'meu', 'minha', 'seu', 'sua', 'esse', 'essa', 'este', 'esta', 'todo', 'toda',
])

/** Categoria que o HISTÓRICO dele associa a este nome. Só como segunda tentativa. */
function categoriaAprendida(
  state: AppState, nome: string, tipo: 'income' | 'expense', hoje: string,
): string | undefined {
  if (!adaptiveEnabled(state)) return undefined
  const p = buildPersonalModel(state, hoje).categoryFor(nome, tipo)
  return p && (p.strength === 'strong' || p.strength === 'overriding') ? p.value : undefined
}

/** Cartões citados pelo nome, entre os que o usuário tem. */
function cartoesCitados(state: AppState, t: string): string[] {
  const out: string[] = []
  for (const c of state.cards || []) {
    if (c.archived) continue
    const n = normalizeName(c.name)
    if (n.length >= 3 && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t)) out.push(c.name)
  }
  return out
}

// ---------------------------------------------------------------------------
// Montagem
// ---------------------------------------------------------------------------

export interface PlanContext { today?: string }

/** Janela padrão quando o agrupamento pede várias fatias e ninguém disse quando. */
function janelaParaGrupo(group: QueryGroup, hoje: string): QueryPeriod | null {
  const d = fromISO(hoje)
  switch (group) {
    case 'month':
      return { from: toISO(new Date(d.getFullYear(), d.getMonth() - 5, 1)), to: hoje, label: 'nos últimos 6 meses', grain: 'month' }
    case 'week':
      return { from: addDays(hoje, -83), to: hoje, label: 'nas últimas 12 semanas', grain: 'week' }
    case 'day':
      return { from: addDays(hoje, -29), to: hoje, label: 'nos últimos 30 dias', grain: 'day' }
    case 'weekday':
      return { from: addDays(hoje, -59), to: hoje, label: 'nos últimos 60 dias', grain: 'day' }
    case 'month-half':
      return { from: toISO(new Date(d.getFullYear(), d.getMonth() - 2, 1)), to: hoje, label: 'nos últimos 3 meses', grain: 'month' }
    case 'monthday':
      return { from: toISO(new Date(d.getFullYear(), d.getMonth() - 2, 1)), to: hoje, label: 'nos últimos 3 meses', grain: 'month' }
    default:
      return null
  }
}

/**
 * Estado ATUAL (meta, parcelamento): não é recorte de tempo, é "tudo que vale".
 * Ainda assim precisa caber no teto de `validateQueryPlan` — um intervalo de
 * vinte anos era recusado por `period-too-long` e a pergunta morria com um erro
 * técnico que não dizia nada ao usuário.
 */
const janelaAberta = (hoje: string): QueryPeriod =>
  ({ from: addDays(hoje, -1800), to: addDays(hoje, 1800), label: 'até agora', grain: 'range' })

// Vocabulário mínimo de dinheiro, tempo ou registro. Sem nenhum termo daqui e
// sem nada reconhecido pelo planejador, "qual o nome do meu cachorro?" virava
// "Total gasto este mês (dado real)" — um número certo respondendo outra coisa.
const VOCABULARIO_DE_DINHEIRO = /\b(?:gast\w*|despes\w*|receb\w*|receit\w*|entr(?:ou|ada|adas|aram)|sai(?:u|da|das|ram)|lucr\w*|sobr\w*|ganh\w*|fatur\w*|pag\w*|compr\w*|vend\w*|dinheiro|reais|grana|saldo|contas?|cart(?:ao|oes)|parcel\w*|meta\w*|guard\w*|reserva|economi\w*|divid\w*|categori\w*|corrida\w*|viage\w*|km|combust\w*|gasolina|etanol|abastec\w*|aluguel\w*|salario|cliente\w*|atendiment\w*|lancament\w*|movimenta\w*|registr\w*)\b|r\$|\d/
// Pergunta de mundo que usa palavra de dinheiro por acaso: lugar, clima, idade,
// preço de coisa que não é do usuário. Sem plano reconhecido, não é consulta.
const PERGUNTA_DE_MUNDO = /^(?:e\s+)?onde\s+(?:fica|tem|e|eh|acho|encontro|compro)\b|\b(?:telefone|endereco|site|e-?mail|contato|suporte|whatsapp)\b|\b(?:que|qual)\s+(?:o\s+)?dia\s+(?:e\s+)?(?:de\s+)?hoje\b|\b(?:preco|valor|cotacao)\s+d[oa]\s+(?:gasolina|etanol|diesel|gnv|alcool|dolar|euro)\b|\bprevisao\s+do\s+tempo\b|\b(?:vai\s+chover|clima|temperatura)\b|\bquantos\s+anos\s+tem\b|\bquanto\s+(?:custa|custaria|sai|vale|ta|esta)\s+(?:um|uma|o|a)\s+(?!(?:minha|meu)\b)/

/** O texto cita um cartão, meta, categoria ou origem que o usuário tem? Também é assunto de dinheiro. */
function citaNomeDoUsuario(state: AppState, t: string): boolean {
  const nomes = [...(state.cards || []).map(c => c.name), ...state.goals.map(g => g.name),
    ...state.categories.map(c => c.name), ...state.transactions.map(x => x.origin || '')]
  return nomes.some(n => {
    const k = normalizeQuery(n || '')
    return k.length >= 2 && new RegExp(`(?<![a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(t)
  })
}

const SALARY_RECEIPT_VERB = String.raw`(?:recebi|ganhei|entrou|caiu|foi\s+(?:pago|depositado))`
const SALARY_TOPIC = String.raw`(?:de\s+|do\s+(?:meu\s+)?)salario\b`
const SALARY_AMOUNT_QUESTION = new RegExp(
  String.raw`^((?:e\s+)?)(?:quanto\s+(?:que\s+)?(?:(?:eu\s+)?${SALARY_RECEIPT_VERB}\s+${SALARY_TOPIC}|${SALARY_TOPIC}\s+${SALARY_RECEIPT_VERB})|(?:qual\s+(?:foi\s+)?o\s+)?total\s+${SALARY_TOPIC}\s+recebido)\b`,
)
const EXPLICIT_SHARE_QUESTION = /\b(?:represent\w*|proporcao|percentual|porcentagem)\b|%/

const RENT_RANK_VERB = String.raw`(?:rende|rendeu|rendem|renderam|deu|deram|trouxe|trouxeram|recebi)`
const RENT_RANK_QUESTION = new RegExp(String.raw`^((?:e\s+)?)(?:qual|quais|que)\s+(?:(?:foi\s+)?(?:o|os|dos|dentre\s+os)\s+)?alugue(?:l|is)\s+(?:(?:que|eu|me)\s+)*(?:${RENT_RANK_VERB}\s+(?:a\s+)?(mais|menos)|(mais|menos)\s+(?:me\s+)?${RENT_RANK_VERB})\b`)
const RENT_RANK_CATEGORY = /^((?:e\s+)?de\s+quem\s+(?:eu\s+)?recebi\s+(?:mais|menos)\s+de\s+)aluguel\b(?!\s+d[aeo]\s+)/
const RENT_EACH_PROPERTY = /^((?:e\s+)?quanto(?:\s+que)?)\s+(?:rendeu\s+cada\s+(?:casa|imovel|apartamento)|cada\s+(?:casa|imovel|apartamento)\s+rendeu)\b/

const RENT_TOTAL_CATEGORY = /^((?:e\s+)?quanto\s+(?:que\s+)?(?:eu\s+)?(?:recebi|recebemos|ganhei|entrou|entraram)\s+de\s+)aluguel\b(?!\s+d[aeo]s?\s+)/

const PROPERTY_KIND = String.raw`(?:casa|apartamento|apto|kitnet|kitinete|imovel)`
const NUMBERED_PROPERTY = new RegExp(String.raw`^${PROPERTY_KIND}\s+\d{1,4}$`)

export const isNumberedProperty = (origin: string): boolean => NUMBERED_PROPERTY.test(normalizeName(origin))

const PROPERTY_NUMBER_END = String.raw`(?=\s*(?:[?.!,;]|$)|\s+(?:n[oe]ss[eo]|n[oe]st[eo]|est[ea]|ess[ea]|hoje|ontem|anteontem|no\s+mes|mes\s+passado|em|e\s+(?:d[aoe]|quanto|qual)|me\s+rendeu|rendeu|caiu|entrou)\b)`
const SPOKEN_PROPERTY_NUMBER = new RegExp(String.raw`\b(${PROPERTY_KIND})\s+(?:numero\s+)?(\d{1,4}|${NUMBER_WORD_RE.source}(?:\s+e\s+${NUMBER_WORD_RE.source}){0,2})${PROPERTY_NUMBER_END}`, 'gi')
const PROPERTY_RECEIPT_QUESTION = new RegExp(String.raw`^((?:e\s+)?quanto(?:\s+que)?)\s+(?:[oa]|d[ao])\s+(${PROPERTY_KIND}\s+\d{1,4})\s+(?:(?:me\s+)?rendeu|caiu|entrou)\b`)
const RENT_FROM_PROPERTY = new RegExp(String.raw`^((?:e\s+)?quanto(?:\s+que)?)(?:\s+eu)?\s+(?:recebi|recebemos|entrou|entraram|ganhei|caiu)\s+de\s+alugue(?:l|is)\s+(?=d[ao]\s+${PROPERTY_KIND}\s+[\p{L}\d])`, 'u')

/** Só troca por algarismo quando o histórico confirma a origem numerada. */
export function normalizePropertyNumber(state: AppState, text: string): string {
  if (text.search(SPOKEN_PROPERTY_NUMBER) < 0) return text
  const origins = new Set(state.transactions.filter(t => t.type === 'income' && t.origin).map(t => normalizeName(t.origin)))
  return text.replace(SPOKEN_PROPERTY_NUMBER, (said, kind: string, number: string) => {
    if (origins.has(normalizeName(said))) return said
    const value = /^\d+$/.test(number) ? Number(number) : wordsToNumber(number.split(/\s+/))
    const origin = `${kind} ${value}`
    return value && origins.has(origin) ? origin : said
  })
}

const RENT_LIST_LEAD = String.raw`(?:qual|quais|que)(?:\s+(?:o|os|dos|de))?|(?:ainda\s+)?(?:tem|ha|existe[m]?)(?:\s+algu(?:m|ns))?`
const RENT_LIST_SUBJECT = String.raw`alugue(?:l|is)\s+(?:que\s+)?(?:(?:esta|estao|ta|tao|ficou|ficaram)\s+)?`
const RENT_NOT_RECEIVED = String.raw`(?:ainda\s+)?(?:nao|n)\s+(?:recebi|recebemos|caiu|cairam|entrou|entraram)(?:\s+ainda)?`
const PENDING_RENT_QUERY = new RegExp(String.raw`^(?:e\s+)?(?:(?:${RENT_LIST_LEAD})\s+)?${RENT_LIST_SUBJECT}(?:(?<expected>a\s+receber|(?:ainda\s+)?faltam?(?:\s+(?:receber|entrar|cair))?)|pendentes?|em\s+aberto|${RENT_NOT_RECEIVED})\b`)

const OVERDUE_RENT_QUERY = new RegExp(String.raw`^(?:e\s+)?(?:(?:${RENT_LIST_LEAD}|quanto\s+(?:tem|ha|tenho)\s+de|qual\s+(?:o\s+)?valor\s+d(?:o|os|e))\s+)?${RENT_LIST_SUBJECT}(?:atrasados?|em\s+atraso|vencidos?(?:\s+(?:sem\s+receber|que\s+${RENT_NOT_RECEIVED}))?|pass(?:ou|aram)\s+do\s+vencimento|vence(?:u|ram)\s+e\s+${RENT_NOT_RECEIVED})\b`)

export function planPendingRent(input: string, today: string): PlannedQuery | undefined {
  if (!/\balugu(?:el|[eé]is)\b/i.test(input)) return undefined
  const text = normalizeQuery(input)
  const overdue = text.match(OVERDUE_RENT_QUERY)
  const pending = overdue || text.match(PENDING_RENT_QUERY)
  if (!pending) return undefined
  const tail = text.slice(pending[0].length).replace(/[?.!]+$/, '').trim()
  const parsed = parsePeriod(tail, today)
  const remaining = parsed ? tail.replace(normalizeName(parsed.span || parsed.matched), ' ').trim() : tail
  if (remaining && !/^(?:n[oa]|em)$/.test(remaining)) return undefined
  const recent: QueryPeriod = { from: addDays(today, -62), to: today, label: 'nos últimos 62 dias', grain: 'range' }
  const period = overdue && (!parsed || tail === 'hoje') ? recent : parsed?.period || currentMonthToDate(today)
  const expected = !!pending.groups?.expected
  const withinCurrentMonth = period.grain === 'month' && period.from.slice(0, 7) === today.slice(0, 7)
  const window = expected && withinCurrentMonth ? { ...period, to: monthPeriod(today, 0, today).to }
    : !expected && period.from <= today && period.to > today ? { ...period, to: today } : period
  return {
    plan: {
      version: QUERY_DSL_VERSION, source: 'recurring', field: 'amount', period: window,
      filter: { txType: ['income'], categories: ['aluguel'], plannedOnly: true, minAmount: 0.01, ...(overdue ? { status: ['overdue'] } : {}) },
      metric: 'sum', group: 'origin', limit: 8,
      label: overdue ? 'Aluguéis em atraso' : expected ? 'Aluguéis a receber' : 'Aluguéis pendentes',
    },
    recognized: [overdue ? 'aluguéis vencidos em aberto' : 'previsão de aluguéis em aberto'], confidence: 'high', beyondLegacy: true,
  }
}

export function planQuery(state: AppState, input: string, ctx: PlanContext = {}): PlannedQuery | null {
  const planned = planQueryInner(state, input, ctx)
  if (!planned) return null
  const t = normalizeQuery(input)
  if (!planned.recognized.length && (!(VOCABULARIO_DE_DINHEIRO.test(t) || citaNomeDoUsuario(state, t)) || PERGUNTA_DE_MUNDO.test(t))) return null
  if (PERGUNTA_DE_MUNDO.test(t) && !/\b(?:gastei|paguei|recebi|ganhei|meu|minha|meus|minhas)\b/.test(t)) return null
  return planned
}

function planQueryInner(state: AppState, input: string, ctx: PlanContext = {}): PlannedQuery | null {
  const hoje = ctx.today || todayISO()
  if (state.settings.profile === 'autonomo') {
    const pendingRent = planPendingRent(input, hoje)
    if (pendingRent) return pendingRent
  }
  const businessText = isBusiness(state.settings) ? normalizeQuery(input) : undefined
  if (businessText) {
    const business = planBusinessQuery(businessText, hoje)
    if (business) return business
  }
  if (!looksLikeDataQuestion(input)) return null

  const driver = isDriver(state.settings)
  let normalized = businessText ?? normalizeQuery(input)
  // “De salário” identifica a categoria quando a pergunta pede o crédito recebido.
  const salaryAsCategory = state.settings.profile === 'clt' && !EXPLICIT_SHARE_QUESTION.test(normalized)
    && SALARY_AMOUNT_QUESTION.test(normalized)
  if (salaryAsCategory) normalized = normalized.replace(SALARY_AMOUNT_QUESTION, '$1quanto recebi de salario')
  const rentalByName = state.settings.profile === 'autonomo' && RENT_FROM_PROPERTY.test(normalized)
  if (rentalByName) normalized = normalized.replace(RENT_FROM_PROPERTY, '$1 recebi ')
  if (state.settings.profile === 'autonomo') {
    if (!DESCONTANDO_GASTOS.test(normalized)) normalized = normalized.replace(RENT_EACH_PROPERTY, '$1 recebi de alugueis por origem')
    normalized = normalizePropertyNumber(state, normalized).replace(PROPERTY_RECEIPT_QUESTION,
      (_match, lead: string, origin: string) => `${lead} recebi ${/^(?:casa|kitnet|kitinete) /.test(origin) ? 'da' : 'do'} ${origin}`)
    if (!GASTO.test(normalized)) normalized = normalized.replace(RENT_RANK_QUESTION,
      (_match, lead: string, after?: string, before?: string) => `${lead}de quem recebi ${after || before} de alugueis`)
      .replace(RENT_RANK_CATEGORY, '$1alugueis')
    if (/\b(?:recebi|entrou|entraram|caiu|ganhei)\b/.test(normalized)) {
      normalized = normalized.replace(/\bde\s+cada\s+aluguel\b/, 'de alugueis por origem')
        .replace(RENT_TOTAL_CATEGORY, '$1alugueis')
    }
  }
  if (state.settings.profile === 'clt' && /\b(?:paguei|gastei)\b/.test(normalized)) {
    const fixedNames = new Set((state.recurring || []).filter(r => r.kind !== 'income').map(r => normalizeName(r.name)))
    normalized = normalized.replace(/\b(?:a\s+)?conta\s+d[aeo]\s+(luz|agua|energia|internet)\b/g, (match, name: string) =>
      fixedNames.has(name) ? name : match)
  }
  // Dinheiro em espécie e saldo da carteira do app não são lançamentos.
  if (/\bquanto\b/.test(normalized) && /\bcarteira\s+d[ao]\s+(?:uber|99|in\s*driv)/.test(normalized)) return null
  if (/\bquanto\b/.test(normalized) && /\b(?:tenho|sobrou|resta|ficou|tem)\b/.test(normalized)
    && /\b(?:dinheiro\s+(?:vivo|em\s+maos?|na\s+mao|fisico|em\s+especie)|em\s+especie|na\s+carteira(?!\s+d[ao]\s+(?:uber|99|in\s*driv))|no\s+bolso)\b/.test(normalized)) return null
  if (driver && (DIAS_DE_CORRIDA.test(normalized) || COMBUSTIVEL_POR_DIA_TRABALHADO.test(normalized) || PRECO_DO_LITRO.test(normalized) || PEDE_HORARIO.test(normalized) || PEDE_HODOMETRO.test(normalized) || PEDE_DIAS_TRABALHADOS.test(normalized) || PEDE_ALVO.test(normalized)
    || (/\btaxas?\b/.test(normalized) && /(?<![\d.,])99(?![\d.,])/.test(normalized)) || PEDE_MINIMO_POR_KM.test(normalized)
    // A comissão do app não está nos lançamentos: "quanto a Uber ficou de mim".
    || (/\bcomissao\b/.test(normalized) && /\b(?:uber|99|in\s*driver?)\b/.test(normalized)) || /\b(?:uber|99|in\s*driver?)\s+(?:me\s+)?(?:ficou|fica|tirou|tira|comeu|come|levou|leva|pegou|pega|reteve|retem)\s+(?:com\s+)?(?:de\s+mim|comigo)\b/.test(normalized) || PEDE_PREJUIZO_DE_RODAR.test(normalized)
    // "Quanto falta pra fechar o dia" é a meta do dia, não parcelamento a fechar.
    || /\b(?:fechar|bater)\s+o\s+(?:dia|mes)\b|\bquantos\s+dias\s+(?:(?:de\s+trabalho|uteis)\s+)?(?:faltam|falta|restam)\b/.test(normalized))) return null
  const allRideApps = /\bem\s+todas\s+as\s+plataformas(?:\s+juntas?)?\b/
  let t0 = driver && !GASTO.test(normalized) && /\b(?:por\s+(?:hora|km|quilometro|viagem|corrida)|a\s+hora|hora\s+trabalhada)\b/.test(normalized)
    ? normalized.replace(/\b(?:no\s+volante|dirigindo|rodando|em\s+todas\s+as\s+plataformas(?:\s+juntas?)?)\b/g, ' ')
      .replace(/\b(km|quilometro)\s+rodado\b/g, '$1').replace(/\s+/g, ' ').trim()
    : normalized
  // "Gastei MAIS de gasolina esse mês QUE no mês passado?": o "mais" e o "que"
  // ficam separados pelo assunto e pelo período, e o marcador de comparação
  // só reconhecia "mais que" junto. A pergunta respondia só o mês passado.
  const cmpSeparado = /\b(?:mais|menos)\b/.test(t0)
    ? t0.match(/\b((?:n?esse|n?este|nest[ae]|n?essa|n?esta|hoje)(?:\s+(?:mes|semana|ano))?)\s+(?:do\s+)?que\s+(?:n[oa]s?\s+|o\s+|a\s+)?((?:(?:mes|semana|ano)\s+(?:passad[oa]|retrasad[oa]|anterior))|passad[oa]|anterior|ontem|(?:em\s+)?(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))\b/)
    : null
  // "MINHA semana foi melhor que A PASSADA?": a semana dele é esta, e "a
  // passada" é a semana passada. Sem isto o período era o mês e a comparação,
  // com o mês anterior.
  t0 = t0.replace(/\b(?:minha|nossa)\s+(semana|mes|ano)\b/, (_m, u) => u === 'semana' ? 'esta semana' : u === 'mes' ? 'este mes' : 'este ano')
  // "Quais gastos ACIMA DE 50", "algum gasto acima de 99,90", "compras abaixo
  // de 20 reais": limite por LANÇAMENTO. Era ignorado, e a resposta era o total
  // do mês inteiro. Só com o substantivo do lançamento antes: "gastei mais de
  // 500?" pergunta pelo total e continua como estava.
  let limiteValor: { min?: number; max?: number; texto: string } | undefined
  {
    const NUMV = String.raw`(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:reais|conto?s?))?`
    const m = t0.match(new RegExp(String.raw`\b(?:gastos?|despesas?|compras?|lancamentos?|receitas?|entradas?|ganhos?|pagamentos?)\b[^?]{0,20}?\b((?:acima|mais|maior(?:es)?|passaram|passou|passa|passando|superior(?:es)?)\s+(?:de|que|do\s+que|a)|(?:abaixo|menos|menor(?:es)?|inferior(?:es)?)\s+(?:de|que|do\s+que|a))\s+${NUMV}`))
    if (m) {
      const v = parseMoney(m[2])
      if (v > 0) {
        limiteValor = /^(?:abaixo|menos|menor|inferior)/.test(m[1]) ? { max: Math.round((v - 0.01) * 100) / 100, texto: `abaixo de ${fmtBRL(v)}` } : { min: Math.round((v + 0.01) * 100) / 100, texto: `acima de ${fmtBRL(v)}` }
        t0 = t0.replace(m[0].slice(m[0].indexOf(m[1])), ' ').replace(/\s+/g, ' ').trim()
      }
    }
  }
  {
    const unidade = /\bsemana\b/.test(t0) ? 'a semana passada' : /\bano\b/.test(t0) ? 'o ano passado' : /\bmes\b/.test(t0) ? 'o mes passado' : undefined
    if (unidade) t0 = t0.replace(/\b(mais|menos|melhor|pior|maior|menor)\s+(?:do\s+)?que\s+(?:a|o|na|no)\s+(?:passad[ao]|anterior)\b/, `$1 que ${unidade}`)
  }
  // "A gasolina tá PESANDO quanto NO meu faturamento" é "representa quanto DO
  // meu faturamento": a mesma fatia, com a base que a leitura de fatia conhece.
  t0 = t0.replace(/\b(?:pesa|pesando|pesou)\b(\s+quanto)?\s+n([oa])\s+(meu|minha|meus|minhas)\s+/, 'representa$1 d$2 $3 ')
  if (cmpSeparado) {
    // "Essa semana que NA PASSADA": a unidade elíptica vem do período dito antes.
    const unidade = /\bsemana\b/.test(cmpSeparado[1]) ? 'semana passada' : /\bano\b/.test(cmpSeparado[1]) ? 'ano passado' : 'mes passado'
    const outro = /^(?:passad[oa]|anterior)$/.test(cmpSeparado[2]) ? unidade : cmpSeparado[2]
    t0 = t0.replace(cmpSeparado[0], `${cmpSeparado[1]} comparado com ${outro}`)
  }
  t0 = t0.replace(DESCONTANDO_GASTOS, 'liquido')
  if (!driver) t0 = contagemDeServicoFeito(t0)
  const recognized: string[] = []
  const rest = new Restante(t0)
  const periodoVago = /\b(?:nos?\s+)?ultimos\s+meses\b/.test(t0)
  const inicioSemData = /\bdesde\s+que\s+(?:eu\s+)?(?:comecei|iniciei|abri|entrei)\b/.test(t0)
  let entidadesAmbiguas = false

  // ---- 1) comparação: consumida ANTES do período ------------------------
  // "comparando com mês passado" tem um período dentro dela. Sem consumir esse
  // trecho primeiro, ele era lido como o período PRINCIPAL — e a pergunta
  // comparava o mês passado com ele mesmo.
  let textoComparacao: string | undefined
  /** "Gasolina comparado com o mês passado": o assunto vem sem preposição. */
  let sujeitoDaComparacao: string | undefined
  // "Compara julho com junho" traz os dois períodos na mesma construção;
  // o marcador genérico só entende "comparado com junho".
  const doisMeses = t0.match(/\bcompar[ao]\s+((?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+20\d{2})?)\s+com\s+((?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+20\d{2})?)\b/)
  const periodoComparadoDireto = doisMeses ? parsePeriod(doisMeses[1], hoje)?.period : undefined
  const marcador = doisMeses ? null : t0.match(MARCADOR_CMP)
  if (doisMeses && periodoComparadoDireto && parsePeriod(doisMeses[2], hoje)) {
    textoComparacao = doisMeses[2]
    rest.consome(doisMeses[0])
  } else if (marcador && parsePeriod(marcador[1], hoje)) {
    textoComparacao = marcador[1]
    rest.consome(marcador[0])
    sujeitoDaComparacao = soUteis(t0.slice(0, marcador.index))
  } else if (!marcador && /\b(?:mais|menos|melhor|pior|maior|menor)\b/.test(t0)
    // "No começo ou no fim do mês" é agrupamento por metade do mês, não escolha
    // entre dois períodos.
    && !/\b(?:comeco|inicio|meio|fim|final|primeira|segunda)\b[^?]*\bou\b|\bou\s+(?:n[oa]\s+)?(?:comeco|inicio|meio|fim|final)\b/.test(t0)
    && t0.match(/\bou\s+(?:n[oa]\s+|o\s+|a\s+)?([^?,.!]{2,30})/)
    && parsePeriod(t0.match(/\bou\s+(?:n[oa]\s+|o\s+|a\s+)?([^?,.!]{2,30})/)![1], hoje)) {
    // "Ganhei mais essa semana OU semana passada?": a escolha entre dois
    // períodos é uma comparação. Lida sem o "ou", a resposta trazia só o
    // segundo período.
    const ou = t0.match(/\bou\s+(?:n[oa]\s+|o\s+|a\s+)?([^?,.!]{2,30})/)!
    textoComparacao = ou[1]
    rest.consome(ou[0])
  } else if (marcador && /^(?:ess[ae]|est[ae]|(?:[ao]\s+)?atual)\s*$/.test(marcador[1].trim())
    && /\b(?:semana|mes|ano)\s+passad[oa]\b|\b(?:mes|semana|ano)\s+anterior\b/.test(t0)) {
    // "Semana passada comparado com ESSA": o demonstrativo é o período atual da
    // mesma unidade. Sem período legível, a resposta trazia só a semana passada.
    const unidade = /\bsemana\b/.test(t0) ? 'esta semana' : /\bano\b/.test(t0) ? 'este ano' : 'este mes'
    textoComparacao = unidade
    rest.consome(marcador[0])
  } else if (marcador && /^(?:o\s+|a\s+)?(?:passad[oa]|anterior)\s*$/.test(marcador[1].trim())) {
    // "Comparado com o passado" / "com a anterior": o período imediatamente
    // anterior ao principal. Sem período legível a frase saía da consulta e
    // virava o resumo do mês, que não compara nada.
    textoComparacao = ANTERIOR
    rest.consome(marcador[0])
  }
  const pedeComparacao = !!textoComparacao || CMP_IMPLICITA.test(t0)
  // Consumido aqui para o leitor de exclusão não ler "fora do meu padrão" como
  // "exceto padrão" — virava o filtro `excludeText: "padrao"`.
  const desvio = t0.match(FORA_DO_PADRAO)
  if (desvio) rest.consome(desvio[0])
  const muito = t0.match(/\b(?:muito|demais|bastante|um\s+monte)\b/)
  if (muito && GASTANDO_MUITO.test(t0)) rest.consome(muito[0])

  // ---- 1b) denominador da proporção, consumido ANTES do verbo ------------
  // "quanto DAS MINHAS RECEITAS está indo para combustível" tem dois lados: o
  // denominador ("receitas") e o numerador ("combustível"). Deixar o
  // denominador no texto fazia o leitor de verbo classificar a pergunta inteira
  // como receita — e a resposta era 100%, aritmeticamente impecável e inútil.
  // "Do que eu FATURO", "do que eu ganho": o mesmo denominador, dito com verbo.
  const baseProporcao = salaryAsCategory ? null : t0.match(/\bd[aeo]s?\s+(?:minhas?\s+|meus?\s+)?(?:receitas?|entradas?|renda|faturamento|ganhos|salario)\b|\bd[aeo]\s+que\s+(?:eu\s+)?(?:faturo|ganho|recebo|tiro|fa[cç]o)\b/)
  if (baseProporcao) rest.consome(baseProporcao[0])

  // ---- 2/3/4) métrica, fonte e agrupamento -------------------------------
  // Os três LEEM o mesmo texto (sem a comparação, que já saiu) e cada um
  // consome o trecho que usou. Detectar em cadeia estragava o vizinho: a
  // métrica consumia "maior" e o agrupamento não reconhecia mais "qual foi meu
  // maior gasto" — a pergunta perdia o "por lançamento" e devolvia só um número
  // solto, sem dizer QUAL foi o gasto.
  const base = rest.texto
  const metrica = lerMetrica(base, driver)
  const fonteLida = lerFonte(base, driver, (state.goals || [])
    .filter(g => !g.done)
    .map(g => normalizeName(g.name))
    .filter(n => n.length >= 3))
  const grupoLido = lerGrupo(base, driver)

  rest.consome(metrica.matched)
  if (metrica.matched) recognized.push(metrica.matched.trim())
  if (fonteLida) { rest.consome(fonteLida.matched); recognized.push(fonteLida.matched.trim()) }
  if (fonteLida?.valor.field === 'pending') rest.consome(faltaDaFatura(base)?.[0] || '')
  if (grupoLido) { rest.consome(grupoLido.matched); recognized.push(grupoLido.matched.trim()) }

  let source: QuerySource = fonteLida?.valor.source || 'transactions'
  let group: QueryGroup = grupoLido?.valor || metrica.valor.group || 'none'
  let metric: QueryMetric = metrica.valor.metric

  // O denominador foi consumido lá em cima, então a frase deixou de conter o
  // "das minhas receitas" que sinalizava proporção. O sinal veio junto — é ele
  // que manda, e não o texto que já não existe mais.
  if (baseProporcao) {
    if (metric === 'sum') { metric = 'share'; metrica.valor.label = 'Participação' }
    // O NUMERADOR é o que sobrou da frase. "Quanto das minhas receitas está
    // INDO PARA combustível" mede uma saída; "quanto a Casa 1 representa da
    // minha renda" mede uma entrada. Sem separar os dois, consumir "da minha
    // renda" deixava a segunda sem verbo nenhum e ela virava despesa — a Casa 1
    // aparecia como "sem lançamento" para quem recebe dela todo mês.
    if (metric === 'share' && !GUARDADO.test(base)) {
      metrica.valor.txType = GASTO.test(base) ? ['expense'] : ['income']
    }
  }

  // "qual mês foi o pior?" sem verbo de dinheiro pergunta pelo RESULTADO do
  // mês, não pelo total gasto. Com verbo explícito ("qual mês gastei mais") o
  // que ele disse manda — o usuário sempre ganha do palpite.
  const semVerbo = !GASTO.test(base) && !ENTRADA.test(base) && !GUARDADO.test(base)
  // "Tô melhor que semana passada?" é a mesma pergunta sem ranking: melhor no
  // RESULTADO. Lida como gasto, a resposta comparava despesas.
  // O marcador da comparação já saiu de `base`; a construção é lida na frase.
  // "E comparado com semana passada", sem verbo nem assunto, também é "como
  // estou indo": sobra só palavra de estrutura e de período.
  // "Compara julho com junho" é outra construção, com contrato próprio (gasto).
  const soComparacao = !!marcador && !!textoComparacao && !base
    .replace(/(?<![\wÀ-ÿ])(?:e|eu|estou|esta|como|foi|ficou|meu|minha|o|a|os|as|de|do|da|em|no|na|nesse|neste|essa|esse|esta|este|mes|semana|hoje|ano|dia|entao|ai|hein|ne)(?![\wÀ-ÿ])/g, '')
    .replace(/[?!.,\s]+/g, '')
  const melhorQue = pedeComparacao && (soComparacao
    || /\b(?:melhor|pior)\s+(?:do\s+)?que\b|\bcomo\s+(?:foi|esta|anda|vai|ficou)\b/.test(t0))
  if (semVerbo && metric === 'sum' && (melhorQue || (/\b(?:melhor|pior)\b/.test(base)
    && (group === 'month' || group === 'week' || group === 'day')))) {
    metric = 'net'
    metrica.valor.txType = ['income', 'expense']
    metrica.valor.label = 'Resultado'
  }

  // "Quanto DEU essa semana?", no motorista, é o faturamento (regra 34): sem
  // verbo de gasto nem coisa de gasto como assunto. Respondia o total gasto.
  if (driver && semVerbo && metric === 'sum' && /\bquanto\s+(?:que\s+)?(?:deu|rendeu|fechou)\b/.test(t0)
    && !guessCategory(rest.texto, 'expense') && !categoriaSolta(state, rest.texto, 'expense')) {
    metrica.valor.txType = ['income']
    metrica.valor.label = 'Total recebido'
  }

  // Dois cartões citados numa pergunta é comparação entre eles, não filtro por
  // um: "nubank ou inter, qual tá mais pesado?".
  const cartoes = cartoesCitados(state, rest.texto)
  if (cartoes.length > 1) group = 'card'

  // Agrupar por cartão em `transactions` não devolve nada: lançamento não tem
  // cartão (regra 10 — compra parcelada não vira Transaction). A fonte certa é
  // a dívida ou a fatura, e qual delas depende do que se perguntou.
  if (group === 'card' && source === 'transactions') {
    source = /\bcomprometid|\bpesad|\bdivida|\bdevo\b|\bdevendo\b|\bfalta\b/.test(t0) ? 'plans' : 'invoices'
  }
  // Plataforma (Uber, 99, inDrive) é de onde o dinheiro VEM. Sem verbo de gasto
  // explícito, "uber ou 99, qual me dá mais?" é pergunta de receita — comparar
  // as duas pelo que se GASTA nelas não responde nada.
  if (group === 'platform') {
    source = 'transactions'
    if (!GASTO.test(t0)) metrica.valor.txType = ['income']
  }

  // "Quanto vou pagar DE CARTÃO em dezembro": o cartão em geral, sem nome, é a
  // fatura. Em lançamentos ele virava a busca pelo texto "cartao".
  const cartaoGeral = source === 'transactions' && cartoes.length === 0
    && /\b(?:pagar|pago|pagando|vence|vencem|vou\s+pagar)\b/.test(t0)
    ? rest.texto.match(/\b(?:de|no|em|com|nos)\s+(?:meus?\s+)?cart(?:ao|oes)\b/) : null
  if (cartaoGeral) {
    source = 'invoices'
    rest.consome(cartaoGeral[0])
  }
  // "Pra pagar", "a pagar", "vence" descrevem a parcela e a fatura, não um
  // nome. Sobrando, viravam a busca por "para pagar", e a resposta dizia que
  // não havia nada — ou mandava cadastrar um cartão a quem tem dois.
  if (source === 'installments' || source === 'invoices' || source === 'plans') {
    for (const m of rest.texto.match(/\b(?:(?:para|pra|a)\s+pagar|vencem|vence|vencendo|vencer)\b/g) || []) rest.consome(m)
  }

  // ---- 5) período --------------------------------------------------------
  const lido = parsePeriod(rest.texto, hoje)
  let period: QueryPeriod
  let periodoExplicito = false

  if (source === 'projections') {
    const futuro = parseFutureMonth(rest.texto, hoje)
    // O mês lido é CONSUMIDO: sobrando no texto, "dezembro" virava o alvo da
    // busca e a projeção procurava lançamentos chamados "dezembro".
    if (futuro) {
      const mesDito = rest.texto.match(/\b(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b(?:\s+de\s+20\d{2})?/)
      if (mesDito) rest.consome(mesDito[0])
    }
    const nMeses = rest.texto.match(/\bproxim[oa]s?\s+(\d{1,2})\s+meses\b/)
    period = futuro || nextMonths(nMeses ? Math.min(Number(nMeses[1]), 12) : 6, hoje)
    periodoExplicito = !!futuro || !!nMeses
    if (group === 'none') group = 'month'
  } else if (source === 'goals' || source === 'plans') {
    period = janelaAberta(hoje)
  } else if (lido || periodoComparadoDireto) {
    period = lido?.period || periodoComparadoDireto!
    if (lido && (source === 'invoices' || source === 'installments')) period = mesAFrente(lido, t0, hoje) || period
    else if (lido && source === 'transactions') period = mesAFrente(lido, t0, hoje, true) || period
    if (source === 'invoices' && fonteLida?.valor.field === 'pending' && lido?.matched === 'este mês') {
      const dia = fromISO(hoje)
      period = { ...period, to: toISO(new Date(dia.getFullYear(), dia.getMonth() + 1, 0)) }
    }
    periodoExplicito = true
    if (lido) { rest.consome(lido.span ?? lido.matched); recognized.push(lido.matched) }
    // “Caiu ou subiu desde junho?” pede a série desde o marco dito, não uma
    // janela anterior inventada com a mesma duração.
    if (/^desde\s/.test(period.label) && pedeComparacao && group === 'none') group = 'month'
  } else {
    // "qual dos próximos meses eu tenho mais parcelas": parcela REAL, janela
    // futura. Sem isto a resposta olhava só o mês corrente e dizia "1 parcela".
    const futuroPedido = /\bproxim[oa]s?\s+meses\b|\bqual\s+(?:dos\s+)?(?:proximos\s+)?meses\b|\bmeses\s+(?:eu\s+)?(?:tenho|vou)\b|\bmes\s+mais\s+(?:pesado|apertado)\b/.test(t0)
    if (futuroPedido) {
      period = nextMonths(6, hoje)
      group = group === 'none' ? 'month' : group
      periodoExplicito = true
    } else {
      // "quanto eu gasto EM MÉDIA com mercado" é pergunta sobre hábito, não
      // sobre o mês corrente: três lançamentos não descrevem costume nenhum.
      const habito = (metric === 'avg' || metric === 'median') && group === 'none'
      period = janelaParaGrupo(group, hoje)
        || (habito ? { from: addDays(hoje, -89), to: hoje, label: 'nos últimos 90 dias', grain: 'day' as const } : currentMonthToDate(hoje))
      if (habito) periodoExplicito = true
      // "Qual casa me dá mais", "qual serviço rende mais": hábito, não o mês
      // corrente. No começo do mês o ranking coroava quem pagou primeiro.
      const rankingDeFonte = (group === 'origin' || (group === 'description' && GRUPO_DE_SERVICO.test(t0)))
        && /\b(?:mais|menos|melhor|pior|maior|menor)\b|\bme\s+da\b|\brende\b|\bpaga\b|\btraz\b|\bcompensa\b/.test(t0)
      if (rankingDeFonte) {
        const d = fromISO(hoje)
        period = { from: toISO(new Date(d.getFullYear(), d.getMonth() - 2, 1)), to: hoje, label: 'nos últimos 3 meses', grain: 'month' }
        periodoExplicito = true
      }
      if (group === 'month' || group === 'week' || group === 'day' || group === 'weekday' || group === 'month-half' || group === 'monthday') {
        // Janela ampliada por causa do agrupamento: perguntar "qual mês foi o
        // pior" olhando só o mês atual devolveria um ranking de um item só.
        periodoExplicito = true
      }
    }
  }

  // Receita futura vem do calendário de recorrências, nunca do realizado.
  const previsaoDeReceita = source === 'transactions' && metrica.valor.txType?.length === 1
    && metrica.valor.txType[0] === 'income'
    && (/\b(?:vou|vamos|vai|vao|irei|ira)\s+(?:receber|entrar|ganhar)\b/.test(t0)
      || !!period.future && !/\b(?:recebi|ganhei|entrou|entraram|faturei)\b/.test(t0))
  let previsaoNoPassado = false
  if (previsaoDeReceita) {
    source = 'recurring'
    // "Esta semana" é retrospectiva para receita realizada, mas a previsão
    // precisa de sete dias a partir de hoje; recortar a janela passada em hoje
    // deixava só um dia e ocultava vencimentos de amanhã.
    if (lido?.matched === 'esta semana' && period.to === hoje) {
      period = { ...period, from: hoje, to: addDays(hoje, 6), label: 'nos próximos 7 dias', future: true }
    }
    if (period.to === hoje && (period.grain === 'month' || period.grain === 'year')) {
      const h = fromISO(hoje)
      const fim = period.grain === 'year' ? `${h.getFullYear()}-12-31`
        : toISO(new Date(h.getFullYear(), h.getMonth() + 1, 0))
      period = { ...period, to: fim, label: period.grain === 'year' ? 'até o fim deste ano' : 'até o fim deste mês' }
    }
    previsaoNoPassado = period.to < hoje
    if (!previsaoNoPassado) period = { ...period, from: period.from < hoje ? hoje : period.from, future: true }
  }

  // Gasto num período INTEIRAMENTE futuro ("mês que vem", "próximos 7 dias")
  // é o que está cadastrado para vencer: procurar lançamento feito respondia
  // "não tenho nenhum lançamento" a quem tem conta fixa vencendo.
  const previsaoDeGasto = source === 'transactions' && metrica.valor.txType?.length === 1
    && metrica.valor.txType[0] === 'expense' && !!period.future && period.from >= hoje
    && !/\b(?:gastei|paguei|comprei|saiu|torrei)\b/.test(t0)
  if (previsaoDeGasto) source = 'recurring'

  // ---- 6) período de comparação ------------------------------------------
  let comparePeriod: QueryPeriod | undefined
  if (pedeComparacao) {
    if (textoComparacao && textoComparacao !== ANTERIOR) {
      const atras = textoComparacao.match(/(\d{1,3})\s+(dias?|semanas?|mes(?:es)?|anos?)\s+atras/)
      const priorDays = Number(textoComparacao.trim().match(/^([1-9]\d{0,2})\s+dias?\s+anteriores?$/)?.[1])
      if (priorDays > 0) comparePeriod = {
        from: addDays(period.from, -priorDays), to: addDays(period.from, -1), grain: 'range',
        label: priorDays === 1 ? 'no dia anterior ao período' : `nos ${priorDays} dias anteriores ao período`,
      }
      else if (atras) comparePeriod = deslocaPeriodo(period, Number(atras[1]), atras[2])
      else comparePeriod = parsePeriod(textoComparacao, hoje)?.period
      // "Gastei mais que o mês passado?" no dia 15: o mês passado INTEIRO
      // contra 15 dias deste dava "Não, caiu (-52%)" por construção. Quando o
      // período citado é exatamente o anterior, compara o mesmo pedaço.
      const anterior = previousPeriod(period)
      if (comparePeriod && comparePeriod.grain === 'month' && period.grain === 'month'
        && comparePeriod.from === anterior.from && anterior.to < comparePeriod.to) comparePeriod = anterior
    }
    if (!comparePeriod) comparePeriod = previousPeriod(period)
    // "Comparado com a semana passada" sem período principal dito compara com
    // ESTA semana. O padrão era o mês corrente, e a resposta punha 27 dias de
    // gasto contra 7 — "+861%" sobre períodos de tamanhos diferentes.
    if (comparePeriod && !periodoExplicito && group === 'none' && comparePeriod.grain !== period.grain) {
      const mesmoTamanho = comparePeriod.grain === 'week' ? 'nos ultimos 7 dias'
        : comparePeriod.grain === 'day' ? 'hoje' : comparePeriod.grain === 'year' ? 'este ano' : undefined
      const atual = mesmoTamanho ? parsePeriod(mesmoTamanho, hoje)?.period : undefined
      if (atual) period = atual
    }
    if (comparePeriod) recognized.push(`comparação com ${comparePeriod.label}`)
  }

  // ---- 7) filtros --------------------------------------------------------
  const filter: QueryFilter = {}
  if (previsaoDeReceita || previsaoDeGasto) filter.plannedOnly = true
  if (source === 'transactions' || source === 'recurring') {
    filter.txType = metric === 'net' ? ['income', 'expense'] : metrica.valor.txType
  }
  // "Quanto A GASOLINA come do que eu faturo", "quanto o combustível representa
  // das minhas receitas": o numerador não tem verbo, e era lido como receita —
  // a resposta saía "100%". Uma categoria de GASTO dita no numerador decide.
  if (metric === 'share' && baseProporcao && filter.txType?.length === 1 && filter.txType[0] === 'income'
    && !ENTRADA.test(rest.texto) && (categoriaSolta(state, rest.texto, 'expense') || guessCategory(rest.texto, 'expense'))
    // "Quanto a Casa 1 representa da minha renda": uma ORIGEM de receita.
    && !state.transactions.some(x => x.type === 'income' && x.origin?.trim() && ` ${normalizeName(rest.texto)} `.includes(` ${normalizeName(x.origin)} `))) {
    filter.txType = ['expense']
  }
  const tipoAlvo: 'income' | 'expense' = filter.txType?.[0] === 'income' ? 'income' : 'expense'

  const excluirLista = extrairExclusoes(rest.texto)
  const excluir = excluirLista ? undefined : extrairExclusao(rest.texto)
  if (excluirLista) {
    rest.consome(excluirLista.matched)
    const cats = excluirLista.valores.map(v => categoriaDaExclusao(state, v, tipoAlvo))
    const cards = excluirLista.valores.map(v => cartoesCitados(state, v)[0])
    const plataformas = driver && excluirLista.valores.every(v => /^(?:uber|99|indrive|in\s*drive)$/.test(normalizeName(v)))
    if (plataformas) filter.excludeTexts = excluirLista.valores
    else if (cats.every((v): v is string => !!v)) filter.excludeCategories = [...new Set(cats)]
    else if (cards.every((v): v is string => !!v)) filter.excludeCardNames = [...new Set(cards)]
    else filter.excludeTexts = excluirLista.valores
    recognized.push(`sem ${excluirLista.valores.join(', ')}`)
  } else if (excluir) {
    rest.consome(excluir.matched)
    const cartao = cartoesCitados(state, excluir.valor)[0]
    const cat = cartao ? undefined : categoriaDaExclusao(state, excluir.valor, tipoAlvo)
    if (cartao) filter.excludeCardNames = [cartao]
    else if (cat) filter.excludeCategories = [cat]
    else filter.excludeText = excluir.valor
    recognized.push(`sem ${excluir.valor}`)
  }

  const autonomousIncome = state.settings.profile === 'autonomo' && source === 'transactions' && tipoAlvo === 'income'
  const originNouns = autonomousIncome ? `${ORIGEM_NOUNS}|apto|imovel` : ORIGEM_NOUNS
  const origem = extrairOrigem(rest.texto, originNouns)
  const payerText = autonomousIncome && periodoExplicito ? rest.texto.replace(/\s+(?:no|na|em)\s*$/, '') : rest.texto
  const payerNames = source === 'transactions' && tipoAlvo === 'income' ? exactPayers(state, payerText) : undefined
  const numberedProperty = autonomousIncome && !!origem && isNumberedProperty(origem.valor)
  const saidPayers = !numberedProperty && payerNames?.names.length === 1 && normalizeName(payerNames.names[0]) === origem?.valor
    ? undefined : payerNames
  const origens = [...rest.texto.matchAll(new RegExp(String.raw`\b(?:d?[ao]s?\s+)?((?:${originNouns})\s+[\w\d]+)`, 'gi'))]
    .map(m => ({ valor: m[1], matched: m[0] }))
    .filter((v, i, a) => a.findIndex(x => normalizeName(x.valor) === normalizeName(v.valor)) === i)
  if (saidPayers) {
    for (const part of saidPayers.consumed) rest.consome(part)
    filter.origins = saidPayers.names
    if (saidPayers.names.length > 1 && !/\b(?:junt[ao]s?|somad[ao]s?|ao\s+todo)\b/.test(t0)) group = 'origin'
    recognized.push(`origens ${saidPayers.names.join(', ')}`)
    const pix = rest.texto.match(PIX_QUERY_METHOD)
    if (pix) {
      rest.consome(pix[0])
      filter.text = 'pix'
      recognized.push('por Pix')
    }
  } else if (origens.length > 1) {
    for (const o of origens) rest.consome(o.matched)
    filter.origins = origens.map(o => o.valor)
    group = 'origin'
    recognized.push(`origens ${origens.map(o => o.valor).join(', ')}`)
  } else if (origem) {
    rest.consome(origem.matched)
    if (numberedProperty) filter.origins = [sentenceCase(origem.valor)]
    else filter.origin = origem.valor
    recognized.push(`origem ${origem.valor}`)
  }

  // Meta citada pelo nome. Sem isto, "quanto falta pra viagem" devolvia a soma
  // de TODAS as metas ("Metas até agora: R$ 4.000,00"), que é uma resposta que
  // ninguém pediu e some com a meta perguntada no meio das outras.
  if (source === 'goals') {
    const alvo = (state.goals || []).find(g => !g.done && normalizeName(g.name).length >= 3
      // `t0`, não `rest.texto`: quem detectou a fonte já consumiu o nome da
      // meta, e procurar no que sobrou nunca acharia nada.
      && new RegExp(`\\b${escapaRegex(normalizeName(g.name))}\\b`).test(t0))
    if (alvo) {
      filter.goalName = alvo.name
      recognized.push(`meta ${alvo.name}`)
      rest.consome(normalizeName(alvo.name))
    }
  }

  const semExcluidos = cartoes.filter(c => !filter.excludeCardNames?.includes(c))
  if (semExcluidos.length === 1 && group !== 'card') {
    filter.cardNames = semExcluidos
    recognized.push(`cartão ${semExcluidos[0]}`)
    rest.consome(normalizeName(semExcluidos[0]))
  }

  // O plural é como se pergunta de um período inteiro: "nos FINS de semana dos
  // últimos 60 dias". Sem ele, "fins de" sobrava e virava texto de busca, e o
  // app afirmava que não havia lançamento nenhum.
  const FIM_DE_SEMANA = /\bf(?:im|ins)\s+de\s+semana\b|\bfina(?:l|is)\s+de\s+semana\b|\bsabado\s+e\s+domingo\b/
  if (FIM_DE_SEMANA.test(rest.texto)) {
    filter.weekdays = [0, 6]
    rest.consome((rest.texto.match(FIM_DE_SEMANA) || [''])[0])
    recognized.push('fim de semana')
  } else if (/\bdias?\s+uteis\b|\bdurante\s+a\s+semana\b/.test(rest.texto)) {
    filter.weekdays = [1, 2, 3, 4, 5]
    recognized.push('dias úteis')
  }

  if (group !== 'month-half') {
    const meia = rest.texto.match(/\b(?:comeco|inicio|primeira\s+(?:metade|quinzena))\s+(?:d[oa]\s+)?mes\b/)
      || rest.texto.match(/\b(?:segunda\s+(?:metade|quinzena))\s+(?:d[oa]\s+)?mes\b/)
    if (meia) {
      filter.monthHalf = /comeco|inicio|primeira/.test(meia[0]) ? 'first' : 'second'
      rest.consome(meia[0])
      recognized.push(filter.monthHalf === 'first' ? 'começo do mês' : 'fim do mês')
    }
  }

  if (driver && group !== 'platform') {
    const plat = rest.texto.match(/\b(uber|99|indrive|in\s*drive)\b/)
    if (plat) {
      filter.platform = /in\s*drive/.test(plat[1]) ? 'inDrive' : plat[1]
      rest.consome(plat[0])
      recognized.push(`plataforma ${filter.platform}`)
      // Plataforma é de onde o dinheiro VEM (a mesma regra do agrupamento por
      // plataforma): "uber comparado com semana passada" procurava gasto na
      // Uber e respondia que não havia lançamento.
      if (!GASTO.test(t0) && filter.txType?.length === 1 && filter.txType[0] === 'expense') {
        filter.txType = ['income']
        metrica.valor.label = metrica.valor.label === 'Total gasto' ? 'Total recebido'
          : metrica.valor.label.replace(/^Gasto por /, 'Recebido por ')
      }
    }
  }

  // O alvo é o ÚLTIMO: ele lê o que sobrou depois de todo o resto ter tirado
  // a sua parte.
  const categorias = categoriasCitadas(state, rest.texto, tipoAlvo)
  if (categorias.length > 1) {
    filter.categories = categorias.map(c => c.id)
    for (const c of categorias) rest.consome(c.matched)
    const separadas = /\bou\b|\bseparad[oa]s?\b|\bqual\b[^?]*\b(?:mais|menos|maior|menor)\b/.test(t0)
    if (separadas) {
      group = 'category'
      if (!metrica.valor.order) metrica.valor.order = 'value-desc'
    }
    const juntas = /\bjunt[oa]s?\b|\bsomad[oa]s?\b|\bao\s+todo\b|\btotal\b/.test(t0)
    entidadesAmbiguas = !separadas && !juntas
    recognized.push(`categorias ${categorias.map(c => c.id).join(', ')}`)
  }
  // Sem preposição o leitor de alvo não via o assunto, que sumia da consulta:
  // "gasolina comparado com o mês passado" comparava TODOS os gastos.
  const sujeito = sujeitoDaComparacao && !filter.categories?.length && !filter.origin && !filter.origins
    && new RegExp(`(?:^|\\s)${escapaRegex(sujeitoDaComparacao)}(?:\\s|$)`).test(rest.texto)
    ? { valor: sujeitoDaComparacao, literal: sujeitoDaComparacao, matched: sujeitoDaComparacao } : undefined
  const alvo = extrairAlvo(rest.texto) || sujeito
  let fallbackCategory: string | undefined
  let incompleto: string | undefined = previsaoNoPassado ? 'recebimento futuro em período que já terminou'
    : periodoVago ? 'últimos meses — quantos meses?' : undefined
  // "Quanto ISSO representa do meu faturamento": "isso" é o resultado de outra
  // pergunta, que o planejador não tem. Sem esta trava a proporção saía como
  // "participação na Uber", um número certo sobre outra conta.
  if (metric === 'share' && /\b(?:isso|disso|aquilo|esse\s+valor|desse\s+valor|esse\s+total|desse\s+total)\b/.test(t0)) {
    incompleto = 'isso — o valor de outra pergunta'
  }
  // "No CARTÃO nubank": com o cartão já reconhecido, a palavra repete o que foi
  // lido e não filtra nada. Virava texto de busca "cartao", e o app mandava
  // cadastrar um cartão que existe.
  const repeteCartao = !!alvo && (filter.cardNames?.length || filter.excludeCardNames?.length)
    && /^cart(?:ao|oes)$/.test(normalizeName(alvo.valor))
  if (alvo && repeteCartao) {
    rest.consome(alvo.matched)
  } else if (alvo && ehResiduo(alvo.literal)) {
    // Sobra que é pedaço da PERGUNTA, não nome de lugar: o plano ficou
    // incompleto. Filtrar por esse texto afirmava "não tenho lançamento" ou
    // "R$ 0,00 (dado real)" sobre uma pergunta que ninguém entendeu.
    rest.consome(alvo.matched)
    incompleto = alvo.literal
  } else if (alvo) {
    rest.consome(alvo.matched)
    // No CLT, “foi para o mercado” identifica o mesmo destino que “no mercado”.
    // Preserve o artigo quando ele faz parte de um nome no histórico.
    const destinoComArtigo = state.settings.profile === 'clt' && source === 'transactions' && tipoAlvo === 'expense'
      && /^(?:para|pra)\s+(?:o|a|os|as)\s+/.test(alvo.matched)
    let literal = alvo.literal
    if (destinoComArtigo) {
      const nomeComArtigo = new RegExp(`(?:^|\\s)${escapaRegex(literal)}(?=\\s|$)`)
      const temNomeCompleto = state.transactions.some(tx => tx.type === tipoAlvo
        && (nomeComArtigo.test(normalizeName(tx.description)) || nomeComArtigo.test(normalizeName(tx.origin))))
      if (!temNomeCompleto) literal = literal.replace(/^(?:o|a|os|as)\s+/, '')
    }
    // Nome de CONTA FIXA cadastrada é entidade, não palavra de categoria:
    // "quanto gastei de luz esse ano" respondia o total de Casa (a reforma do
    // telhado) porque "luz" está na lista genérica de Casa. Os pagamentos
    // confirmados da conta levam o nome dela na descrição.
    const contaFixa = (state.recurring || []).some(r => r && r.kind !== 'income' && normalizeName(r.name) === normalizeName(alvo.valor))
    const porLista = contaFixa ? undefined : resolverCategoria(state, alvo.valor, tipoAlvo,
      destinoComArtigo || /^(?:no|na|nos|nas)\s/.test(alvo.matched.trim()))
    // "Quanto gastei de IFOOD": a palavra está na lista de Alimentação, mas o
    // usuário nomeou o que ele mesmo grava na descrição. Com o nome no
    // histórico dele, o filtro é de texto (regra 41) e a categoria fica de
    // segunda tentativa — antes vinha o total de Alimentação, mercado junto.
    const nomeDaCategoria = porLista && usableCategories(state.categories || [])
      .some(c => c.id === porLista && normalizeName(c.name) === normalizeName(alvo.valor))
    const escrito = new RegExp(`(?<![\\wÀ-ÿ])${normalizeName(alvo.valor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\wÀ-ÿ])`)
    const noHistorico = !!porLista && !nomeDaCategoria
      && (state.transactions || []).some(x => x && escrito.test(normalizeName(`${x.description || ''} ${x.origin || ''}`)))
    // Marca é estabelecimento, não CLASSE (regra 41): sem iFood no histórico,
    // "quanto gastei de ifood" não é o total de Alimentação.
    const marca = !!porLista && MARCAS.test(normalizeName(alvo.valor))
    // "Gasolina", "combustível", "abastecimento" são a CLASSE: o abastecimento
    // registrado pelo app grava "Abastecimento" na descrição, e a busca pelo
    // texto "gasolina" deixava de fora todo abastecimento sem essa palavra —
    // inclusive o da proposta em "contando com esse".
    const classeInteira = !contaFixa && /^(?:ga[sz]olina|gasosa|combustiveis?|abastecimentos?)$/.test(normalizeName(alvo.valor))
      && classeDeCombustivel(state, alvo.valor, tipoAlvo) === 'combustivel'
    const cat = classeInteira ? 'combustivel' : noHistorico || marca ? undefined : porLista
    if (cat) {
      filter.categories = [cat]
      recognized.push(`categoria ${alvo.valor}`)
    } else {
      // A busca vai pelo LITERAL que o usuário escreveu, não pela versão
      // podada — ver o comentário em `extrairAlvo`.
      filter.text = literal
      // Segunda tentativa, só se a busca literal não achar nada, e SÓ com
      // evidência no histórico dele: o motorista que fala "suco" tem
      // "Combustível" gravado na descrição.
      //
      // A lista genérica de palavras-chave NÃO entra aqui. Ela transformaria
      // "quanto gastei no Restaurante do Amarelo?" — um lugar que não existe no
      // histórico — no total de Alimentação inteira, que é o mesmo defeito do
      // "Zé da esquina" pelo outro lado. Sem o lugar, a resposta certa é dizer
      // que não há lançamento com esse nome.
      fallbackCategory = categoriaAprendida(state, alvo.valor, tipoAlvo, hoje)
        // Terceira tentativa, ainda só quando o texto não achar nada: a palavra
        // que É inteira uma palavra-chave da categoria. "Quanto gastei de
        // gasolina" com o abastecimento gravado como "Abastecimento" respondia
        // "não tenho lançamento". Nome próprio junto ("Restaurante do
        // Amarelo") continua sem categoria.
        // Só para palavra de CLASSE (gasolina, etanol → Combustível). Nome de
        // conta ou item ("IPTU", "luz") é texto: lido pela categoria, "quanto
        // paguei de IPTU" mostrava a reforma do telhado como "o último".
        || (contaFixa ? undefined : noHistorico ? porLista : classeDeCombustivel(state, alvo.valor, tipoAlvo))
      recognized.push(`texto "${literal}"`)
    }
  } else if (source === 'transactions' && !filter.origin && !filter.origins) {
    const solta = categoriaSolta(state, rest.texto, tipoAlvo)
    if (solta) {
      filter.categories = [solta.id]
      rest.consome(normalizeName(solta.nome))
      recognized.push(`categoria ${solta.nome}`)
    }
  }

  if (rentalByName && source === 'transactions') {
    if (filter.origin || filter.origins?.length) {
      filter.categories = ['aluguel']
      recognized.push('categoria Aluguéis')
    } else {
      incompleto = 'origem do aluguel'
    }
  }

  // A reserva É o tipo `saving`, não uma categoria: o depósito pode estar em
  // qualquer uma (o legado gravava "Outros"), e é assim que a resposta de
  // "quanto tenho na reserva" conta. Filtrada pela categoria, "quanto guardei
  // na reserva" dizia "não tenho lançamento" para quem guardou R$ 500,00 no
  // mês, e "mandei pra reserva" ainda virava gasto.
  const naReserva = source === 'transactions' && !!filter.categories?.includes('reserva')
  if (naReserva) {
    filter.categories = filter.categories!.filter(c => c !== 'reserva')
    if (!filter.categories.length) delete filter.categories
    filter.txType = ['saving']
    metrica.valor.label = metrica.valor.label.replace(/^Total (?:gasto|recebido|guardado)\b/, 'Guardado na reserva')
  }

  if (source === 'installments' && /\bfaltam?\b|\brestam?\b|\bpendentes?\b|\bem\s+aberto\b/.test(t0)) {
    filter.status = ['pending']
    // Parcela que FALTA é toda a que ainda vai vencer, não a deste mês. Sem
    // ampliar a janela, "quantas parcelas faltam?" respondia "1".
    if (!periodoExplicito) {
      period = { from: hoje, to: addDays(hoje, 1095), label: 'daqui para a frente', grain: 'range', future: false }
    }
  }
  // Cartão citado (incluído ou excluído) em `transactions` não filtra nada:
  // lançamento não carrega cartão. A pergunta é sobre dívida ou fatura.
  if (source === 'transactions' && (filter.cardNames?.length || filter.excludeCardNames?.length)) {
    source = /\bcomprometid|\bpesad|\bdivida|\bdevo\b|\bdevendo\b|\bfalta\b|\bparcelad/.test(t0) ? 'plans' : 'invoices'
    delete filter.txType
    if (source === 'plans') period = janelaAberta(hoje)
  }
  if (source === 'goals' && !/\bconclui|\bterminad|\btodas\b/.test(t0)) filter.status = ['open']

  // Atendimento é receita da categoria Atendimentos: venda de produto não é
  // serviço, e o ranking de serviço não pode coroar "Venda de esmalte".
  const servicoFeito = metrica.valor.label === ROTULO_ATENDIMENTOS || metrica.valor.label === ROTULO_TICKET
    || (group === 'description' && GRUPO_DE_SERVICO.test(t0))
  if (servicoFeito && source === 'transactions' && !GASTO.test(t0)) {
    filter.txType = ['income']
    if (metric === 'sum') metrica.valor.label = group === 'description' ? ROTULO_POR_SERVICO : 'Total recebido'
    if (!filter.text && !filter.categories?.length
      && usableCategories(state.categories || []).some(c => c.id === 'atendimentos' && c.type === 'income')) filter.categories = ['atendimentos']
  }

  // A compra citada pelo nome ("parcelas da geladeira") é o filtro do
  // parcelamento. Cartão com esse nome já foi lido acima e não é compra.
  // "Quanto já paguei do computador": o nome é de um PARCELAMENTO cadastrado.
  // Sem um plano com esse nome, "paguei do aluguel" continua sendo lançamento.
  if (source === 'transactions' && !filter.text && !filter.categories?.length) {
    const pago = t0.match(/\b(?:paguei|pagamos|quitei)\s+d[oa]s?\s+([a-z][a-z0-9-]*)/)
    const nome = pago ? normalizeName(pago[1]) : ''
    if (nome && (state.installmentPlans || []).some(p => p.status !== 'cancelled'
      && normalizeName(p.description).split(/\s+/).includes(nome))) {
      source = 'plans'
      delete filter.txType
      if (!periodoExplicito) period = janelaAberta(hoje)
    }
  }
  const itemParcelado = (source === 'plans' || source === 'installments') && !filter.text ? t0.match(ITEM_PARCELADO) : null
  if (itemParcelado && cartoesCitados(state, itemParcelado[1]).length) {
    // "As parcelas do <cartão que ele batizou>": é o cartão, lido acima — a
    // pergunta continua sendo sobre as parcelas dele, como sempre foi.
    if (fonteLida && /^(?:parcelas?|prestac)/.test(fonteLida.matched.trim())) {
      source = 'installments'
      fonteLida.valor = { source: 'installments' }
    }
  } else if (itemParcelado) {
    // "Quantas parcelas faltam do computador": a contagem é do PARCELAMENTO
    // citado. Parcela solta não carrega o nome da compra.
    if (source === 'installments') {
      source = 'plans'
      delete filter.status
      if (!periodoExplicito) period = janelaAberta(hoje)
    }
    filter.text = itemParcelado[1].trim()
    rest.consome(itemParcelado[0])
    recognized.push(`parcelamento "${filter.text}"`)
  }

  // Média agrupada por mês é a média dos TOTAIS mensais (ver `runQuery`), não
  // por lançamento — o rótulo antigo dizia uma coisa e o número outra.
  // "Média por mês" sem dizer DE QUÊ: o tipo assumido (gasto, receita) vai
  // no rótulo. "Média por mês: R$ 1.505,43" não dizia que eram gastos.
  if (metric === 'avg' && (group === 'month' || group === 'week') && metrica.valor.label === 'Média por lançamento') {
    const tipo = metrica.valor.txType || []
    metrica.valor.label = tipo.length !== 1 ? 'Média' : tipo[0] === 'income' ? 'Média de receitas' : tipo[0] === 'saving' ? 'Média guardada' : 'Média de gastos'
  }

  // ---- 8) campo e ordem --------------------------------------------------
  let field: QueryField = fonteLida?.valor.field
    || (source === 'goals' ? 'remaining' : source === 'plans' ? 'remaining'
      : source === 'projections' ? projField(t0) : 'amount')
  if (source === 'goals' && /\bmais\s+per|\bperto\s+de\s+terminar|\bfalta\s+menos\b|\bquase\b/.test(t0)) field = 'pct'
  if (source === 'plans' && /\bquantas\s+parcelas\b/.test(t0)) {
    field = 'remainingCount'
    // "Quantas" pede a SOMA das parcelas restantes. Contar linhas respondia
    // "1" — o número de parcelamentos — para quem tem cinco parcelas a pagar.
    if (metric === 'count') metric = 'sum'
  }
  // "Quanto eu JÁ PAGUEI da geladeira": o que saiu, não o que falta. Na
  // fatura também: "quanto paguei de fatura esse ano" dava o faturado.
  if ((source === 'plans' || source === 'invoices') && /\b(?:ja\s+)?(?:paguei|pagamos|quitei)\b/.test(t0) && !/\bfalta\b|\bfaltam\b/.test(t0)) field = 'paid'
  // A meta também: "quanto DEPOSITEI na viagem" é o que já foi guardado. A
  // resposta dava o que falta (R$ 1.200,00 de uma meta com R$ 4.800,00 dentro).
  if (source === 'goals' && field === 'remaining' && !/\bfalta\b|\bfaltam\b/.test(t0)
    && /\b(?:depositei|depositamos|coloquei|colocamos|guardei|guardamos|juntei|juntamos|poupei|economizei|mandei|botei|pus|transferi|acumulei)\b|\bja\s+(?:tenho|foi)\b|\btenho\s+(?:guardado|juntado)\b/.test(t0)) field = 'saved'
  if (source === 'goals' && field === 'saved' && lido) {
    period = lido.period
    periodoExplicito = true
  }
  // "Qual o valor das minhas metas" é o alvo, não o que falta.
  if (source === 'goals' && field === 'remaining' && !/\bfalta\b|\bfaltam\b/.test(t0)
    && /\bvalor\s+(?:total\s+)?d[ao]s?\s+(?:minhas?\s+)?metas?\b|\bquanto\s+(?:e|sao|custa|custam)\s+(?:a|as)\s+(?:minhas?\s+)?metas?\b/.test(t0)) field = 'target'

  let order: QueryOrder | undefined = metrica.valor.order
  if (comparePeriod && group !== 'none') {
    // "Gastando muito mais que antes" e "fora do meu padrão" pedem o que mais
    // SUBIU. Lidas pelo "mais" solto, viravam o maior gasto do mês.
    if (/\baument(?:ou|aram|o)\b|\bsubiu\b|\bcresceu\b|\bpiorou\b|\bpesou\s+mais\b|\bmudancas?\b|\bmudou\b|\bmais\s+(?:do\s+)?que\s+antes\b|\bgastando\s+(?:muito\s+)?mais\b/.test(t0)
      || FORA_DO_PADRAO.test(t0)) {
      order = 'delta-desc'
      // "Qual foi a MAIOR mudança": o "maior" é da diferença, não do
      // lançamento. Sem isto a métrica virava `max` e a resposta era o maior
      // valor do mês — número real, pergunta outra.
      if (metric === 'max') metric = 'sum'
    }
    else if (/\bcai(?:u|ram)\b|\bdiminuiu\b|\bdesceu\b|\bmelhorou\b|\bbaixou\b/.test(t0)) order = 'delta-asc'
  }
  if (!order && group !== 'none') {
    // "Pior" e "melhor" invertem de sentido conforme o que se está medindo: o
    // pior mês de RESULTADO é o menor, o pior mês de GASTO é o maior. Tratar os
    // dois igual respondia "o maior foi junho" para "qual mês foi o pior?".
    const olhaParaCima = metric === 'net' || filter.txType?.[0] === 'income' || filter.txType?.[0] === 'saving'
    if (/\bpior\b/.test(t0)) order = olhaParaCima ? 'value-asc' : 'value-desc'
    else if (/\bmelhor\b/.test(t0)) order = olhaParaCima ? 'value-desc' : 'value-asc'
    else if (source === 'goals' && field === 'pct') order = 'value-desc'
    else if (source === 'goals' && field === 'remaining') order = 'value-asc'
    else if (/\bmaior\b|\bmais\b/.test(t0)) order = 'value-desc'
    else if (/\bmenor\b|\bmenos\b/.test(t0)) order = 'value-asc'
  }

  const salaryShare = state.settings.profile === 'clt' && source === 'transactions' && metric === 'share'
    && /\bsalario$/.test(baseProporcao?.[0] || '')
  const shareBase: AssistantQueryPlan['shareBase'] = salaryShare ? 'salary' : baseProporcao ? 'income' : 'same'

  let limiteLista: number | undefined
  if (limiteValor) {
    if (limiteValor.min !== undefined) filter.minAmount = limiteValor.min
    if (limiteValor.max !== undefined) filter.maxAmount = limiteValor.max
    recognized.push(limiteValor.texto)
    // "QUAIS gastos acima de 500", "os 3 MAIORES gastos acima de 200": a
    // pergunta pede os lançamentos, não a soma deles.
    const topo = t0.match(/\b(\d{1,2})\s+(maiores|menores)\b/)
    if (group === 'none' && metric === 'sum' && (/\bquais\b/.test(t0) || topo)) {
      group = 'description'
      order = topo?.[2] === 'menores' ? 'value-asc' : 'value-desc'
      if (topo) limiteLista = Number(topo[1])
    }
  }
  const plan: AssistantQueryPlan = {
    version: QUERY_DSL_VERSION,
    source, field, period, comparePeriod, filter,
    metric,
    group, order,
    limit: limiteLista || metrica.valor.limit || (group === 'none' ? 1 : Math.max(8, filter.origins?.length || 0)),
    shareBase,
    ...(source === 'invoices' && (field === 'amount' || field === 'total') && metric === 'sum' && group === 'none'
      && !comparePeriod && /\b(?:gastei|gastos?|comprei|compras?)\b/.test(t0) ? { showCardPurchases: true } : {}),
    // Sobra repetida ou não entendida não é assunto: "Faturas - cartao do
    // Nubank" repetia no rótulo a palavra que o filtro já tinha descartado.
    label: rotulo(metrica.valor, repeteCartao || incompleto || naReserva ? undefined : alvo?.valor, filter, state, source, field)
      + (limiteValor ? ` ${limiteValor.texto}` : ''),
  }

  // Período assumido, não dito: a resposta vazia pode apontar o último
  // lançamento fora dele. Comparação e agrupamento já ampliam a janela e não
  // precisam disso.
  if (!periodoExplicito && !comparePeriod && group === 'none') plan.period = { ...plan.period, implicit: true }

  const confidence: PlannedQuery['confidence'] =
    (periodoExplicito || !!comparePeriod || group !== 'none' || !!excluir || !!excluirLista
      || metric === 'share' || metric === 'median'
      || source === 'plans' || source === 'projections' || source === 'goals'
      || !!filter.weekdays || !!filter.monthHalf || !!filter.origin || !!filter.origins?.length)
      ? 'high' : 'medium'

  return {
    plan, confidence, recognized, fallbackCategory,
    beyondLegacy: plan.showCardPurchases || (driver && plan.group === 'platform' && !!lido)
      || (driver && (plan.metric === 'per-km' || plan.metric === 'per-hour') && (!!lido || !!filter.txType?.includes('income')))
      || (driver && plan.metric === 'per-trip' && (!!lido || allRideApps.test(normalized))) || alemDoAntigo(plan, !!lido || !!periodoComparadoDireto,
      /\bpor\s+lancamentos?\b/.test(t0)),
    ...(PAYER_PRONOUN_QUERY.test(t0) ? {
      clarification: { question: 'De quem você quer consultar os recebimentos? Diga o nome da pessoa.', options: [] },
    } : periodoVago ? {
      clarification: {
        question: 'Quando você diz “últimos meses”, quer olhar quantos meses?',
        options: [
          { label: '3 meses', value: '3 meses' },
          { label: '6 meses', value: '6 meses' },
          { label: '12 meses', value: '12 meses' },
        ],
      },
    } : inicioSemData ? {
      clarification: {
        question: 'Não tenho uma data confiável para esse começo. A partir de qual mês ou data você quer calcular?',
        options: [],
      },
    } : entidadesAmbiguas ? {
      clarification: {
        question: 'Você quer o total dessas categorias juntas ou cada uma separada?',
        options: [
          { label: 'Total juntas', value: 'juntas' },
          { label: 'Separadas', value: 'separadas' },
        ],
      },
    } : {}),
    ...(incompleto ? { incompleto } : {}),
  }
}

/**
 * Períodos que `periodFromText()` (o roteador antigo, em `src/services/ai.ts`)
 * sabe produzir. São SEIS, e qualquer outra coisa caía no default dele —
 * "últimos 7 dias" — respondendo a pergunta errada com cara de certa.
 */
const PERIODOS_ANTIGOS = new Set([
  'hoje', 'ontem', 'este mês', 'no mês passado', 'nos últimos 7 dias', 'na semana passada',
])

/** O assunto é o app, não um lugar: cartão, fatura, parcela, conta, meta, saldo. */
const VOCABULARIO_DO_APP = /^(?:(?:meu|minha|meus|minhas|o|a|os|as)\s+)?(?:cart(?:ao|oes)|faturas?|parcel(?:a|as|amentos?)|contas?|metas?|saldo|limite|reserva)$/

/**
 * Agrupamentos que `resolveLocal()` não sabe montar de jeito nenhum.
 *
 * `description`, `card`, `platform` e `day` ficam de FORA de propósito: para
 * essas perguntas ele tem resposta própria e boa ("de onde vem mais dinheiro,
 * Uber ou 99?" é respondida pelo ritmo do motorista, medido no histórico dele).
 * Tomar a frente ali trocaria uma resposta melhor por uma pior.
 */
const GRUPOS_NOVOS = new Set(['category', 'month', 'week', 'weekday', 'month-half', 'monthday', 'origin', 'goal', 'plan'])

/**
 * O plano usa algo que o roteador antigo COMPROVADAMENTE não expressa?
 *
 * Este é o gate que decide quem responde, e ele é ESTREITO de propósito.
 * `resolveLocal()` continua dono das perguntas que já respondia — são elas que
 * o corpus assegura, frase por frase, e várias delas (o ritmo do motorista, o
 * hábito medido no vocabulário do usuário) são MELHORES que uma consulta
 * genérica. Alargar este gate sem rodar o corpus é a maneira mais rápida de
 * trocar uma resposta boa por uma pior.
 *
 * `periodoDito` é a distinção que faltava: só conta o período que o USUÁRIO
 * disse. As janelas que o planner deriva sozinho (90 dias para hábito, 6 meses
 * para agrupar por mês) não provam nada sobre o roteador antigo — foi assim que
 * "quanto eu costumo gastar de suco por dia?" deixou de ser respondida pelo
 * histórico dele e virou uma média genérica.
 */
function alemDoAntigo(plan: AssistantQueryPlan, periodoDito: boolean, porLancamento: boolean): boolean {
  // (A) Período dito e fora das seis frases do roteador antigo. Este é o caso
  // em que ele responde a pergunta errada com cara de certa.
  if (periodoDito && !PERIODOS_ANTIGOS.has(plan.period.label)) return true
  // (B) Estruturas que ele não tem como expressar.
  if (plan.comparePeriod) return true
  if (GRUPOS_NOVOS.has(plan.group)) return true
  const f = plan.filter
  if (f.excludeCategories?.length || f.excludeText || f.excludeTexts?.length || f.excludeCardNames?.length) return true
  if (f.weekdays?.length || f.monthHalf || f.origin || f.origins?.length) return true
  // Plataforma dita ("essa semana NA 99"): o roteador antigo somava todas as
  // plataformas e respondia o faturamento inteiro como se fosse só da 99.
  if (f.platform) return true
  if (plan.metric === 'share' || plan.metric === 'median') return true
  // O roteador antigo trata "média por lançamento" como nome de despesa.
  // Hábito de um item nomeado continua com ele (ex.: suco por dia).
  if (plan.metric === 'avg' && porLancamento && !f.text) return true
  if (plan.source === 'plans' || plan.source === 'projections') return true
  if (plan.source === 'recurring' && plan.filter.plannedOnly) return true
  // O que foi PAGO nas faturas: o roteador antigo só tem o resumo dos cartões.
  if (plan.source === 'invoices' && (plan.field === 'paid' || plan.field === 'pending')) return true
  // (C) Pergunta sobre UM cartão. O roteador antigo responde o mês inteiro —
  // certo como número, errado como resposta, e sem deixar o cartão no foco.
  if (f.cardNames?.length) return true
  // (D) Nome dito NESTA pergunta. O total antigo de "quanto gastei" não tem
  // filtro nenhum: "no Restaurante do Amarelo" era ignorado e a resposta era o
  // total da semana inteira, com "(dado real)". Filtro que ele não aplica é
  // pergunta que ele não sabe responder. O hábito fica com ele: "quanto eu
  // costumo gastar de suco" é lido no vocabulário do usuário, e é melhor lá.
  // Palavra do PRÓPRIO app ("de cartão", "da fatura") não é nome dito pelo
  // usuário: para ela o roteador antigo tem resposta dedicada.
  if (f.text && plan.metric !== 'avg' && !VOCABULARIO_DO_APP.test(normalizeName(f.text))) return true
  // (E) As contas "por viagem" e "por hora" do roteador antigo são FIXAS: os
  // últimos 7 dias, e por viagem é a receita BRUTA. "Líquido por corrida esse
  // mês" recebia a receita bruta da semana — outra conta, com cara de certa.
  if (plan.metric === 'per-trip' || plan.metric === 'per-hour') {
    if (periodoDito && plan.period.label !== 'nos últimos 7 dias') return true
    if (plan.metric === 'per-trip' && ((f.txType?.length || 0) > 1 || f.platform || plan.group === 'platform')) return true
  }
  return false
}

function projField(t: string): QueryField {
  if (/\bentradas?\b|\breceitas?\b|\brenda\b/.test(t)) return 'incomes'
  if (/\bsaldo\b|\bsobrar\b|\bvai\s+sobrar\b/.test(t)) return 'balance'
  if (/\bcontas?\b/.test(t)) return 'bills'
  if (/\bliquido\b|\bresultado\b/.test(t)) return 'net'
  return 'installments'
}

/** Rótulos por fonte: "Total gasto" não descreve uma fatura nem uma meta. */
const ROTULO_FONTE: Partial<Record<QuerySource, string>> = {
  installments: 'Parcelas',
  invoices: 'Faturas',
  plans: 'Falta pagar',
  goals: 'Metas',
  recurring: 'Contas previstas',
  projections: 'Projeção',
  work: 'Trabalho',
  fuel: 'Combustível',
  maintenance: 'Manutenção',
}

function rotulo(
  m: MetricaLida, alvo: string | undefined, filter: QueryFilter,
  state: AppState, source: QuerySource, field: QueryField,
): string {
  // "Falta pagar" em cima do que JÁ FOI pago é o número certo com o nome do
  // outro: o parcelamento tem três campos, e o rótulo diz qual deles é.
  const base = source === 'transactions'
    ? m.label
    : field === 'pct' ? 'Progresso das metas'
      : source === 'plans' && field === 'paid' ? 'Já pago'
        : source === 'invoices' && field === 'paid' ? 'Pago nas faturas'
        : source === 'invoices' && field === 'pending' ? 'Pendente nas faturas'
        : source === 'plans' && field === 'total' ? 'Valor total'
          // "Falta pagar: 8" parecia R$ 8; é a QUANTIDADE de parcelas.
          : source === 'plans' && field === 'remainingCount' ? 'Parcelas restantes'
          // "Metas: R$ 4.000,00" não dizia se é o que falta ou o que já tem.
          : source === 'goals' && field === 'remaining' ? 'Falta para as metas'
          : source === 'goals' && field === 'saved' ? 'Guardado nas metas'
          : source === 'goals' && field === 'target' ? 'Valor das metas'
          : source === 'recurring' && filter.txType?.length === 1 && filter.txType[0] === 'income' ? 'Entradas previstas'
          : source === 'recurring' && filter.txType?.length === 1 && filter.txType[0] === 'expense' && filter.plannedOnly ? 'Contas previstas'
          // "Trabalho: 95" não dizia se eram viagens, km ou horas.
          : source === 'work' && field === 'trips' ? 'Viagens'
          : source === 'work' && field === 'km' ? 'Km rodados'
          : source === 'work' && field === 'hours' ? 'Horas trabalhadas'
          : ROTULO_FONTE[source] || m.label
  // "Quanto gastei de gasolina" soma a categoria Combustível, mas o rótulo usa
  // a palavra dele: quem perguntou de gasolina lê "Gasolina".
  const cat = filter.categories?.length
    ? filter.categories[0] === 'combustivel' && alvo && /^(?:ga[sz]olina|gasosa)$/.test(normalizeName(alvo)) ? 'Gasolina'
      : (state.categories || []).find(c => c.id === filter.categories![0])?.name
    : undefined
  // O texto buscado chega sem acento (a pergunta é normalizada); o rótulo usa a
  // grafia dos próprios lançamentos — "Zé da esquina", não "Ze da esquina".
  const comoEle = (texto: string) => {
    const k = normalizeName(texto)
    const x = (state.transactions || []).find(t => normalizeName(t.description) === k || normalizeName(t.origin) === k)
    return x ? (normalizeName(x.description) === k ? x.description! : x.origin!) : sentenceCase(texto)
  }
  const exact = filter.origins?.map(comoEle).join(', ')
  const nome = [exact, cat].filter(Boolean).join(' · ') || (filter.origin ? comoEle(filter.origin) : undefined)
    || (filter.text ? comoEle(filter.text) : undefined) || alvo
  // Filtro que MUDA o número tem que aparecer no texto. "Total recebido na
  // semana passada: R$ 1.433" somava só a Uber, e "Total gasto nos últimos 60
  // dias: R$ 3.340" só os fins de semana — número certo, lido como outro.
  const extras: string[] = []
  if (filter.platform) extras.push(`na ${/^uber$/i.test(filter.platform) ? 'Uber' : filter.platform}`)
  const dias = (filter.weekdays || []).join(',')
  if (dias === '0,6') extras.push('nos fins de semana')
  else if (dias === '1,2,3,4,5') extras.push('nos dias úteis')
  // A exclusão também muda o número: "tirando cimento" respondia "Total gasto
  // este mês", lido como o gasto do mês inteiro.
  // Cartão é nome próprio e fica como foi cadastrado; o resto vai em minúscula.
  const fora = [
    ...[
      ...(filter.excludeCategories || []).map(id => (state.categories || []).find(c => c.id === id)?.name || id),
      ...(filter.excludeText ? [filter.excludeText] : []), ...(filter.excludeTexts || []),
    ].map(v => v.trim().toLowerCase()),
    ...(filter.excludeCardNames || []),
  ]
  if (fora.length) extras.push(`sem ${fora.length > 1 ? `${fora.slice(0, -1).join(', ')} e ${fora[fora.length - 1]}` : fora[0]}`)
  // O rótulo do salão já diz "atendimento": "Atendimentos - Atendimentos" repetia.
  const doSalao = m.label === ROTULO_ATENDIMENTOS || m.label === ROTULO_TICKET || m.label === ROTULO_POR_SERVICO
  const servicoContado = source === 'transactions' && m.label === 'Quantidade' && filter.txType?.length === 1 && filter.txType[0] === 'income'
    && !!filter.text && (state.transactions || []).some(t => t?.category === 'atendimentos' && normalizeName(t.description).includes(normalizeName(singularDoServico(filter.text!))))
  const cabeca = servicoContado ? `Atendimentos de ${nome!.toLowerCase()}`
    : doSalao && (!nome || nome === cat) ? base
      : nome ? `${base} - ${nome}` : base
  return extras.length ? `${cabeca} ${extras.join(' ')}` : cabeca
}

export { previousPeriod, parsePeriod, monthPeriod }
