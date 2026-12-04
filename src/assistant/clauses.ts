import { normalizeSpokenCalendarDays } from './dates'
// Segmentação da mensagem em CLÁUSULAS, com posição preservada.
//
// A falha estrutural da arquitetura antiga era tratar a mensagem como uma coisa
// só: achar uma ação encerrava a interpretação e o resto se perdia. Aqui cada
// trecho é analisado separadamente e carrega o próprio veredito — é isso que
// permite dizer "entendi esta parte, não entendi aquela" em vez de chutar.

import { expandDriverReport, readPricedRideGroups } from './semantic/driverDay'
import type { ParsedAction } from '../models/types'
import type { AssistantConfidence, AssistantIntent, FinancialEvent } from './contracts'
import { BUSINESS_CATEGORIES } from '../services/profile'
import { guessCategory } from '../data/categories'
import { alternateBalances, businessPaymentRecipient, isSalonCount, isSalonMaterial, isSalonPackage, cleanDescription, contagemDeItens, marcoDaRevisao, tanqueCheio, valorPorCorrida, abastecimentosRepetidos, totalComDoisPontos, partesDoDia, DECIMO_TERCEIRO, GIRIA_DE_COMBUSTIVEL, PAGO_NO_DEBITO, somaEscrita, vendaPorUnidade, voltaSemUnidade, DISTANCE_ON_FOOT, financedCardMentions, gruposDeCorrida, readIncomePlatformPrefix, looksRecurring, parseBusinessEntry, parseSalonDeposit, parseBusinessNetReceipt, parseBusinessServiceUnit, parseNaturalFull, NEXT_RIDE_DISTANCE, RIDE_COMPARISON_REQUEST, RIDE_CONDITIONAL, RIDE_EVALUATION_REQUEST, RIDE_OFFER_NOTICE, UMA_CORRIDA_NOMEADA, UNIT_PURCHASE_DEPOSIT_UNCLEAR, UNIT_PURCHASE_PENDING, UNIT_SALE_PENDING, withoutPaymentBalanceContext } from '../services/nlp'
import { findAllDates, findDate, findUnresolvedTemporalHint, dateLabel, readPaidBillReference } from './dates'
import type { DateResolution } from './dates'
import { findNumberWords, normalizeNumberWords } from './numbers'
import { addDays, fmtBRL, MESES_PT_BR, nowTime, parseMoney, todayISO, toISO } from '../utils/format'
import { normalizeName, sentenceCase } from '../utils/text'
import { suspicionReasons } from './semantic/confidence'
import { readShiftPause, spokenClock, workDuration } from './semantic/clock'
import type { SuspicionReason } from './semantic/confidence'
import { isInvoicePaymentStatement, readInvoiceReference } from './invoicePayment'
import { RESERVE_WITHDRAWAL_REPLY, retiraDaReserva } from './cashQuestions'

export interface AnalyzedClause {
  id: string
  /** Trecho literal, como o usuário escreveu. */
  text: string
  start: number
  end: number
  intent: AssistantIntent
  handled: boolean
  confidence: AssistantConfidence
  actions: ParsedAction[]
  /** Data interpretada para esta cláusula, quando houver. */
  date?: string
  dateLabel?: string
  /** Pergunta de desambiguação levantada pelo parser (ex.: gás). */
  ambiguity?: { question: string; field?: string; pendingActions?: ParsedAction[]; queryTemplate?: string; financialEvent?: FinancialEvent;
    dateWindow?: { from: string; to: string };
    options: { label: string; value?: string; actions: ParsedAction[]; reply?: string }[] }
  /** Data ambígua: precisa de escolha antes de virar lançamento. */
  dateAmbiguity?: { question: string; options: { label: string; value: string }[] }
  /**
   * Expressão temporal reconhecida que NÃO pode datar um fato já ocorrido.
   * Existe para que nada seja descartado em silêncio: quem recebe isto tem que
   * perguntar ou explicar, jamais gravar com a data de hoje.
   */
  temporal?: TemporalSignal
  /**
   * Intencao declarada: o verbo de dinheiro esta no INFINITIVO, governado por
   * modal ("vou gastar", "posso guardar", "pretendo colocar"). O movimento foi
   * removido; quem recebe isto EXPLICA em vez de registrar.
   */
  intention?: boolean
  /** O trecho descreve um fato que quase aconteceu ou um plano abandonado. */
  unrealized?: boolean
  localExplanation?: string
  approximateAmount?: boolean
  /**
   * Leituras locais DESCARTADAS por baixa confiança (ver semantic/confidence.ts).
   * A cláusula que as tinha fica em aberto — é isso que deixa a consulta local e
   * o modelo remoto participarem em vez de a ação errada fechar a frase.
   */
  suspicious?: SuspicionReason[]
  /** Valor dito de uma corrida explicitamente não recebida: não é dinheiro faltando. */
  unpaidRideAmount?: number
  /** Taxa já descontada do recebimento que o salão descreveu. */
  withheldBusinessFee?: number
  businessDepositNumbers?: number[]
}

export interface TemporalSignal {
  /** Futuro, intervalo sem dia certo ou expressão de calendário impossível. */
  kind: 'future' | 'period' | 'invalid' | 'unknown'
  /** Trecho literal que o usuário escreveu ("daqui a 3 dias", "mês passado"). */
  text: string
  label: string
  /** Data calculada, quando a expressão aponta para um dia único. */
  date?: string
  /** Janela do período, quando não há dia único. */
  from?: string
  to?: string
  /** Contada a partir de hoje ("daqui a 3 dias") em vez de dita ("10/08"). */
  relative?: boolean
  /** Período futuro sem um dia exato ("próxima semana", "mês que vem"). */
  imprecise?: boolean
  /** Pergunta pronta para corrigir uma data inválida. */
  question?: string
  /**
   * Verbo no passado + data futura: "gastei 50 daqui a 3 dias". A frase se
   * contradiz, então o assistente PERGUNTA em vez de escolher uma das leituras.
   */
  conflict?: boolean
  /** Intenção declaradamente futura: "vou gastar 50 daqui a 3 dias". */
  plan?: boolean
  /** Ações que a frase descrevia, guardadas para depois da resposta. */
  actions: ParsedAction[]
}

export interface MessageAnalysis {
  originalText: string
  /** Texto com números por extenso convertidos — só para alimentar os regex. */
  normalizedText: string
  clauses: AnalyzedClause[]
  actions: ParsedAction[]
  unansweredQuestions: AnalyzedClause[]
  unresolvedClauses: AnalyzedClause[]
  /** 0..1 — fração do texto útil que o motor local entendeu. */
  coverage: number
}

// ---------------------------------------------------------------------------
// Detecção de intenção
// ---------------------------------------------------------------------------

/**
 * Perguntas coloquiais. NÃO basta procurar "?" ou "quanto": em conversa real o
 * usuário escreve "e agora sobra quanto", "dá pra pagar?", "tô bem esse mês?".
 * Cada padrão aqui nasceu de uma frase que a versão anterior ignorava.
 */
const QUESTION_PATTERNS: RegExp[] = [
  /\?/,
  /\b(?:quanto|quantos|quantas|qual|quais|quando|onde)\b/i,
  // Como se digita no celular. Sem estas, "qnto q foi d obra" não era pergunta,
  // e o número do período da frase podia virar lançamento.
  /\b(?:qnto|qnta|qntos|qntas|qnt|qto|qta|qts|qnd|qndo)\b/i,
  /\bcomo\s+(?:est[aáo]|foi|fica|t[aá]|anda|vai)\b/i,
  /\b(?:sobra|sobrou|sobrar[áa]?|resta|restou|restar[áa]?)(?![\wÀ-ÿ])/i,
  /\bd[áa]\s+(?:pra|para)\b/i,
  /\bvai\s+(?:faltar|sobrar|pesar|dar|apertar)\b/i,
  /\b(?:t[ôo]|tou|estou|to)\s+(?:bem|bom|mal|ruim|apertad|indo|gastando|lucrando)/i,
  /\bt[áa]\s+(?:pesad|caro|apertad|ok|tranquil|folgad)/i,
  /\b(?:compensa|vale\s+a\s+pena)\b/i,
  /\bo\s+que\s+(?:voc[êe]|vc)\s+acha\b/i,
  /^\s*e\s+(?:agora|depois|no\s+pr[óo]ximo|mês\s+que\s+vem|m[eê]s\s+que\s+vem)\b/i,
  /\b(?:posso|consigo|devo|preciso|dever[ií]a)\b/i,
  /\bcobr[eo]m?\b/i,
  /\bd[íi]vida\s+(?:t[áa]|est[áa])(?![\wÀ-ÿ])/i,
  /\bmelhor(?:ou)?\b/i,
  /\bpior(?:ou)?\b/i,
]

/** Avisos e conversa — precisam ganhar de "posso"/"quanto" na ordem. */
const CONVERSATION_PATTERNS: RegExp[] = [
  /\b(?:vou|posso|quero)\s+(?:te\s+)?(?:passar|falar|dizer|mandar|contar)\b/i,
  /^\s*(?:oi|ol[áa]|e\s*a[íi]|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem)\b/i,
  /^\s*(?:obrigad[oa]|valeu|beleza|blz|ok|okay|show|top)\b\s*[.!]?\s*$/i,
]

/** Correções, negações e remoções sobre algo já proposto ou registrado. */
const CORRECTION_PATTERNS: RegExp[] = [
  /\bn[ãa]o\s+(?:foi|era|é|e)\b/i,
  /\bn[ãa]o\s+(?:registra|registre|salva|salve|quero\s+registrar|era\s+pra)\b/i,
  /\b(?:troca|trocar|troque|muda|mudar|mude|altera|alterar|corrige|corrigir|ajusta|ajustar)\b/i,
  /\b(?:remove|remover|remova|tira|tirar|retira|retirar|apaga|apagar|exclui|excluir|cancela|cancelar)\b/i,
  /\b(?:desfaz|desfazer|desfaça)\b/i,
  /\bera\s+(?:ontem|hoje|anteontem|no|na|de|do|da)\b/i,
  // "Na verdade foi 200" é conserto do que está na tela, não lançamento novo:
  // `foi` é verbo de despesa no parser, e sem isto a frase criava um gasto de
  // R$ 200 do nada.
  /\b(?:na\s+verdade|na\s+real|pensando\s+bem|quis\s+dizer|queria\s+dizer)\b/i,
  /\b(?:errei|me\s+enganei|enganei|foi\s+mal|desculpa)\b/i,
  /\b[ée]\s+gnv\b/i,
]

/**
 * Negação de um relato: "não gastei 100", "nao foi 99", "não quero guardar 150".
 *
 * Sem esta guarda o parser via o verbo e o valor e propunha a ação POSITIVA —
 * o usuário dizia que NÃO gastou e o app oferecia registrar o gasto. É o erro
 * mais perigoso possível num app de dinheiro.
 */
const COMPLETED_FORMS = {
  gastar: 'gastei', gastando: 'gastei', pagar: 'paguei', pagando: 'paguei',
  receber: 'recebi', recebendo: 'recebi', comprar: 'comprei', comprando: 'comprei',
  ganhar: 'ganhei', ganhando: 'ganhei', transferir: 'transferi', transferindo: 'transferi',
  enviar: 'enviei', enviando: 'enviei', mandar: 'mandei', mandando: 'mandei',
} as const
const COMPLETED_MONEY = String.raw`(?:acabei|terminei)\s+(?:de\s+)?(?:${Object.keys(COMPLETED_FORMS).join('|')})`
const RECORD_VERB = 'anot[ae]|registr[ae]|lan[cç][ae]|salv[ae]'
const RECORD_TYPE = 'despesa|gasto|receita|entrada'
const RECORD_NUMBER = String.raw`(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?`
const REFUEL_KIND = String.raw`(?:etanol|[áa]lcool|gasolina|gasosa|diesel|gnv|combust[íi]vel)`
const REFUEL_KIND_FIRST = new RegExp(String.raw`^(?:(abasteci)\s+(?:com\s+)?)?(${REFUEL_KIND})\s+(${RECORD_NUMBER})[.!]*$`, 'i')
const CASH_PAIR_VALUE = String.raw`(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+(?:reais?|contos?|pila))?`
const NEGATIVE_MONEY_STATEMENT = new RegExp(String.raw`\b(?:fiz|recebi|ganhei|faturei|caiu|entrou|gastei|paguei|abasteci)\s+(?:r\$\s*)?(?:[-−]\s*|menos\s+)${CASH_PAIR_VALUE}(?!\d|[.,]\d|\s*(?:km|quil[oô]metros?|h|hrs?|horas?|corridas?|viagens?|litros?)\b)`, 'i')
const CASH_PAIR_PLACE = 'mercado|supermercado|padaria|farm[áa]cia|a[cç]ougue|feira|[ôo]nibus|metr[ôo]|almo[cç]o|lanche|jantar|caf[ée]|estacionamento'
const PLACE_FIRST = new RegExp(String.raw`^(?:(?:o|a|no|na|em|com)\s+)?(${CASH_PAIR_PLACE})\s+(${CASH_PAIR_VALUE})$`, 'i')
const ORIGIN_FIRST = new RegExp(String.raw`^(d[ao]s?)\s+(.+?)\s+(${CASH_PAIR_VALUE})(?:\s+de\s+(aluguel|comiss[ãa]o|freela|freelance|sal[áa]rio))?$`, 'i')
const REFUND_THIRD = 'devolveu|devolveram|estornou|estornaram|reembolsou|reembolsaram'
const REFUND_FIRST = 'devolvi|devolvemos|estornei|estornamos'
const REFUND_VERB = new RegExp(String.raw`\b(?:${REFUND_THIRD}|${REFUND_FIRST})\b`, 'i')
const CREDIT_RETURN = new RegExp(String.raw`\b(?:cashback|estorno|reembolso|${REFUND_THIRD})\b`, 'i')
const CREDIT_POSTED_TO_INVOICE = /(?<!\b(?:n[ãa]o|nem)\s)\b(?:caiu|entrou|voltou|foi\s+(?:abatid[oa]|creditad[oa]|lan[cç]ad[oa]))\s+(?:como\s+cr[ée]dito\s+)?n[ao]\s+(?:minha\s+)?fatura\b/i
const CARD_NOT_PIX = String.raw`cart[ãa]o\s*,?\s+(?:mas\s+)?n[ãa]o\s+foi\s+(?:via\s+)?pix\b`
const CREDIT_RETURN_DESTINATION = new RegExp(String.raw`\b(?:cashback|estorno|reembolso|${REFUND_THIRD})\b(?:(?!\s+e\s+(?:paguei|gastei|comprei|recebi|ganhei|abasteci)\b)[^.;!?]){0,70}?\s+e\s+(?:caiu|entrou|voltou)\s+(?:como\s+cr[ée]dito\s+)?n[ao]\s+(?:(?:meu|minha|noss[ao])\s+)?(?:${CARD_NOT_PIX}|pix\b|conta\b|cart[ãa]o\b|fatura\b)`, 'gi')
const CREDIT_CARD_NOT_PIX = new RegExp(String.raw`\b(?:caiu|entrou|voltou)\s+no\s+${CARD_NOT_PIX}`, 'i')
const THIRD_PERSON_REFUND = new RegExp(String.raw`\b(?:${REFUND_THIRD}|estorno)\b`, 'i')
const OUTGOING_REFUND = new RegExp(String.raw`\b(?:${REFUND_FIRST})\b`, 'i')
const REFUND_DENIED = new RegExp(String.raw`(?<![\p{L}\p{M}])(?:n[ãa]o|nem|[nñ])\s+(?:(?:me|nos)\s+)?(?:${REFUND_THIRD}|${REFUND_FIRST})\b`, 'iu')
const PIX_REQUEST = /\b(?:pediu|pediram|solicitou|solicitaram)\b[^.;!?]*\bpix\b|\bpix\b[^.;!?]*\b(?:pediu|pediram|solicitou|solicitaram)\b/i
const PIX_SENDING = 'mandei|enviei|transferi'
const PIX_INCOMING = 'mandaram|enviaram|transferiram|mandou|enviou|transferiu'
// "Minha mãe me DEU 50", "o patrão me PASSOU 200": dinheiro que chega de
// alguém. Caíam na ajuda genérica — só "pagou" e os verbos de Pix eram lidos.
const GAVE_TO_ME = 'deu|deram|passou|passaram'
const RECIPIENT_OF_PAYMENT = new RegExp(String.raw`\b(?:me|nos)\s+(?:pagou|pagaram|${PIX_INCOMING}|${GAVE_TO_ME})\b`, 'i')
const PAYMENT_NOT_RECEIVED = /^(?:(?:o\s+)?(?:pix|dinheiro|pagamento)\s+)?(?:ainda\s+)?(?:n[ãa]o|nem|[nñ])\s+(?:caiu|entrou|foi\s+creditado)\b/i
const SALON_PAYMENT_CLAIM = /^(?:(?:hoje|hj|ontem|anteontem|ja|tipo|eh)\s+)*(?:(?:a|o)\s+)?(?:cliente\s+)?[\p{L}][\p{L}'’ -]{1,50}?\s+(?<denied>(?:ainda\s+)?(?:nao|n|nem)\s+)?(?:me\s+)?pagou\b[^.;!?]*\b(?:manutencao|atendimentos?|extensao\s+de\s+cilios|alongamento\s+de\s+cilios|design\s+de\s+sobrancelhas?)\b/u
const SALON_CREDIT_MISSING = /^(?:eu\s+)?(?:ainda\s+)?(?:n[ãa]o|n|nem)\s+(?:recebi|vi\s+na\s+conta|apareceu\s+no\s+caixa)\b/i
const SALON_PAY_LATER = /\b(?:(?:ela|ele|a\s+cliente|o\s+cliente)\s+(?:me\s+paga|vai\s+me\s+pagar|ficou\s+de\s+(?:me\s+)?pagar)|(?:o\s+)?pagamento\s+fic(?:a|ou)\s+(?:pra|para)|(?:pra|para)\s+pagar)\b/

function salonServiceAwaitingPayment(text: string): boolean {
  const normalized = normalizeName(text)
  const promise = normalized.match(SALON_PAY_LATER)
  if (!promise) return false
  const performed = normalized.slice(0, promise.index)
  if (/\b(?:recebi|entrou|caiu|pagou|adiantou)\b/.test(performed)) return false
  if (isSalonPackage(performed)) return true
  return performed.split(/\b(?:fiz|atendi)\s+(?:(?:uma?|o|a)\s+)?/).slice(1).some(isSalonCount)
}

const SALON_SERVICE_CUE = /\b(?:cilios|unhas?|sobrancelhas?|manicures?|pedicures?|extensao|atendi|atendimentos?|clientes?)\b/
const SALON_DEFERRED_PAYMENT = /\b(?:(?:ficou|ficaram)\s+de\s+(?:me\s+)?pagar|(?:prometeu|prometeram)\s+(?:me\s+)?pagar|(?:ela|elas|ele|eles)\s+(?:(?:falou|falaram|disse|disseram)\s+que\s+)?(?:vai|vao|so)\s+(?:me\s+)?paga(?:r|m)?|(?:falou|disse)\s+que\s+(?:me\s+)?paga|(?:maquininha|cartao|operadora)\s+vai\s+(?:repassar|depositar))\b/
const SALON_ACTUAL_CREDIT = /\b(?:recebi|recebemos|me\s+pagou|me\s+pagaram|entrou|caiu)\b/

function salonDeferredPayment(said: string): boolean {
  return SALON_DEFERRED_PAYMENT.test(said) && !SALON_ACTUAL_CREDIT.test(said) && !DIFFERENT_SALON_ACCOUNT.test(said)
}

const SALON_CARD_CHANNEL = /\b(?:cartao|credito|maquininha)\b/
const SALON_CARD_SALE = /^(?:(?:eu|hoje|hj|ontem|anteontem|ja)\s+)*(?:vendi|faturei|passei|(?:(?:a|o)\s+)?(?:cliente\s+)?[\p{L}][\p{L}'’ -]{1,45}?\s+(?:me\s+)?pagou)\b/u
const SALON_CARD_UNPAID = /\b(?:(?:repasse|credito|pagamento)\s+(?:ainda\s+)?(?:pendente|em\s+aberto)|repasse\s+(?:so\s+)?(?:vai\s+cair|cai\s+(?:segunda|terca|quarta|quinta|sexta|sabado|domingo))|(?:ainda\s+)?(?:nao|n|nem)\s+(?:caiu|entrou|recebi|depositou|repassou|foi\s+creditado|(?:vi|apareceu)\s+(?:o\s+valor\s+)?na\s+(?:minha\s+)?conta)\b(?!\s+(?:a\s+cobranca|a\s+fatura|o\s+cartao)))/
const SALON_CARD_QUALIFIER = /^(?:(?:e|mas|porem)\s+)?(?:(?:o|a)\s+)?(?:repasse|credito|pagamento|dinheiro|valor|maquininha|operadora|ainda|nao|n|nem)\b/

const DIFFERENT_SALON_ACCOUNT = /\b(?:aluguel|salario|freela|emprestimo|reembolso|pix\s+(?:d[aeo]\s+)?(?:outr[oa]|minh[ao]|seu|sua))\b/

function salonCardUnpaid(said: string): boolean {
  const marker = said.match(SALON_CARD_UNPAID)
  if (!marker || marker.index === undefined) return false
  const lead = said.slice(0, marker.index).split(/\b(?:e|mas|porem)\b/).pop() || ''
  const tail = said.slice(marker.index + marker[0].length)
  return !DIFFERENT_SALON_ACCOUNT.test(lead) && !DIFFERENT_SALON_ACCOUNT.test(tail)
}

function salonCardSale(said: string): boolean {
  const head = said.match(SALON_CARD_SALE)?.[0]
  if (!head || !SALON_CARD_CHANNEL.test(said)) return false
  return !head.endsWith('passei') || /\b(?:vendas?|produtos?|atendimentos?|cilios|servicos?)\b/.test(said)
}
const NAMED_PAYMENT_PENDING = /\b(?:pix|dinheiro|pagamento)\s+(?:ainda\s+)?n[ãa]o\s+(?:caiu|entrou|foi\s+creditado)\b/i
// "A casa 3 ainda não pagou", "o cliente João não pagou": a fonte do usuário
// ainda deve. Caía no menu de ajuda.
const SOURCE_NOT_PAID = /^\s*(?:(?:a|o)\s+)?(?:casa|kitnet|apartamento|apto|loja|sala|inquilin[oa]|cliente)\b[^.;!?]{0,30}?\b(?:ainda\s+)?(?:n[ãa]o|nem)\s+(?:me\s+)?pag(?:ou|aram)\b(?:\s+(?:ainda|o\s+aluguel|esse\s+m[eê]s|este\s+m[eê]s))*\s*[.!]*$/i
// Fiado: "a Carla ficou me devendo 60", "o inquilino tá me devendo 200". O
// dinheiro NÃO entrou — e lido como frase comum virava DESPESA de R$ 60.
const RESTO_DEPOIS = String.raw`(?:e\s+|mas\s+)?(?:o\s+)?(?:resto|restante|que\s+falta)\s+(?:(?:ele|ela|eles|elas|o\s+inquilino|a\s+inquilina|o\s+cliente|a\s+cliente)\s+)?(?:(?:me\s+)?(?:paga|vai\s+pagar|v[aã]o\s+pagar|deposita|manda|passa)|fic(?:a|ou)\s+(?:pra|para)|vem|entra|cai)\b[^.;!?]*`
const RESTO_DEPOIS_NO_RELATO = new RegExp(String.raw`(?:\s*[,;]\s*|\s+(?:e|mas)\s+)(${RESTO_DEPOIS})`, 'iu')
/** Sem busca para trás de tamanho variável: ela ficava cúbica em texto longo. */
function separaRestoDepois(text: string): string {
  if (!/(?<![\p{L}])(?:resto|restante|que\s+falta)(?![\p{L}])/iu.test(text)) return text
  const m = text.match(RESTO_DEPOIS_NO_RELATO)
  if (!m || m.index === undefined) return text
  const antes = text.slice(0, m.index)
  const frase = antes.slice(Math.max(antes.search(/[^.;!?]*$/), 0))
  if (!/\d/.test(frase) || !/(?<![\p{L}])(?:recebi|ganhei|me\s+pagou|pagou|caiu|entrou)(?![\p{L}])/iu.test(frase)) return text
  return `${antes}. ${m[1]}${text.slice(m.index + m[0].length)}`
}
const RESTO_DEPOIS_SOZINHO = new RegExp(String.raw`^\s*${RESTO_DEPOIS}\s*[.!]?\s*$`, 'iu')
const OWED_TO_ME = /(?<![\p{L}\p{M}])(?:(?:ficou|fic[oa]u|t[áa]|est[áa]|continua|vai\s+ficar)\s+(?:me\s+)?devendo|me\s+deve|pendurou|deixou\s+(?:pendurado|fiado)|fiado)(?![\p{L}\p{M}])/iu
// "Fiquei devendo 60 pro mecânico": também não saiu dinheiro nenhum ainda.
const I_OWE = /(?<![\p{L}\p{M}])(?:fiquei|t[ôo]|estou|vou\s+ficar)\s+devendo(?![\p{L}\p{M}])/iu
const PAID_INVOICE_PART = new RegExp(String.raw`\b(?:paguei|quitei)\s+(?:s[oó]\s+)?${CASH_PAIR_VALUE}\s+(?:d[ae]|na)\s+(?:minha\s+)?fatura\b`, 'i')
const RENTAL_DEPOSIT = new RegExp(String.raw`\b(?:recebi|entrou|caiu|deixou|depositou|me\s+deu)\s+(?:${CASH_PAIR_VALUE}\s+(?:d[ae]|como)\s+cau[çc][ãa]o\b|(?:a\s+)?cau[çc][ãa]o\s+de\s+${CASH_PAIR_VALUE})`, 'i')
const RENTAL_DEPOSIT_CONTEXT = /\b(?:inquilin[oa]|locat[áa]ri[oa]|apartamento|apto|kitnet|im[óo]vel|casa|alugu[eé]l)\b/i
const PAYMENT_DENIED = new RegExp(String.raw`(?<![\p{L}\p{M}])(?:n[ãa]o|nem|[nñ]|ningu[eé]m)\s+(?:me|nos)\s+(?:pagou|pagaram|${PIX_INCOMING}|${GAVE_TO_ME})\b`, 'iu')
const OWN_ACCOUNTS = /\bentre\s+(?:as\s+)?(?:(?:minhas|nossas)\s+(?:duas\s+)?contas|contas\s+pr[óo]prias)\b|\b(?:da|de)\s+(?:minha|nossa)\s+conta\b[^.;!?]{0,55}\b(?:para|pra)\s+(?:a\s+)?(?:minha|nossa)\s+conta\b|\bde\s+uma\s+conta\s+(?:minha|nossa)\s+(?:pra|para)\s+(?:a\s+)?outra\b/i
const TO_OWN_ACCOUNT = new RegExp(String.raw`^(?:(?:eu|hoje|hj|ontem|anteontem|j[áa])\s+){0,4}(?:(?:transferi|mandei|enviei)\s+(?:(?:um\s+)?pix(?:\s+de)?\s+)?|fiz\s+(?:um\s+)?pix(?:\s+de)?\s+)${RECORD_NUMBER}(?:\s+d[aeo]\s+(?:nubank|inter|ita[uú]|bradesco|santander|caixa|picpay|banco\s+do\s+brasil|(?:meu|minha)\s+[\p{L}][\p{L}\s]{1,25}?))?\s+(?:pra|para)\s+(?:mim(?:\s+mesm[oa])?|(?:a\s+)?(?:minha|nossa)\s+(?:(?:outra|pr[óo]pria)\s+)?conta(?:\s+d[aeo]\s+[\p{L}][\p{L}\s]{1,25}?)?)(?!\s+(?:e|ou)\s+(?:pra|para)\b)(?=\s*(?:[,;.!]|$|e\s*$|(?:hoje|ontem|anteontem)\b))`, 'iu')
/**
 * "Recebi 450 mas foi adiantamento do cartão, vou ter que devolver": entrou,
 * mas é dívida. Gravado como receita, inflava o mês e o lucro. O adiantamento
 * de salário (vale) é receita de verdade, por isso só com devolução, empréstimo
 * ou cartão/banco dito.
 */
const DEBT_INFLOW = /\b(?:(?:vou|tenho|terei|preciso|vai)\s+(?:ter\s+)?(?:que|de)\s+devolver|emprestad[oa]s?|(?:me\s+)?emprest(?:ou|aram)|empr[ée]stimo|adiantamento\s+d[oa]\s+(?:cart[ãa]o|banco|nubank|inter|cr[ée]dito)|saque\s+(?:n|d)o\s+cart[ãa]o)\b/i
/** "Gasolina 6,20 o litro" é cotação: virava uma despesa de R$ 6,20. */
const PRICE_PER_LITER = /^\s*(?:(?:a|o)\s+)?(?:ga[sz]olina|etanol|[áa]lcool|diesel|gnv)\s+(?:(?:t[aá]|est[aá]|a|por)\s+)?(?:r\$\s*)?\d{1,2}(?:[.,]\d{1,3})?\s*(?:reais\s+)?(?:o|por|cada|\/)\s*(?:litro|l|m3|m³)\b[^\d]*$/i
// "A gasolina SUBIU PRA 6,19", "o etanol tá 4,29": o preço mudou, sem a palavra
// "litro". Virava uma despesa de R$ 6,19 chamada "Gasolina subiu" (regra 69).
// O valor tem centavos e cabe num litro: "a gasolina foi 150" é pagamento.
const PRICE_CHANGE = /^\s*(?:(?:a|o)\s+)?(?:ga[sz]olina|etanol|[áa]lcool|diesel|gnv)\s+(?:(?:j[áa]\s+)?(?:subiu|caiu|baixou|aumentou|abaixou|foi|voltou)\s+(?:de\s+(?:r\$\s*)?\d{1,2}[.,]\d{1,3}\s+)?(?:pra|para|a)|t[aá]|est[aá])\s+(?:r\$\s*)?\d{1,2}[.,]\d{1,3}\b[^\d]*$/i
const INCOMING_CASH = /^(?:(?:eu|hoje|ontem|anteontem|j[áa]|agora)\s+){0,3}(?:recebi|caiu|entrou|pingou|me\s+(?:pagaram|enviaram|mandaram))\b/i
const NET_QUALIFIER = String.raw`(?:l[íi]quid[oa]s?|limp[oa]s?)(?![\wÀ-ÿ])`
const RIDE_SOURCE = String.raw`(?:n[ao]|d[ao]|pel[ao])\s+(uber|99|in\s*drive[r]?)(?![\wÀ-ÿ])`
const STATED_NET_CASH = new RegExp(String.raw`(?<![\wÀ-ÿ\d.,])(?:r\$\s*)?(?<before>\d+(?:[.,]\d+)*)(?:\s+(?:reais?|contos?))?(?:\s+${RIDE_SOURCE})?\s+${NET_QUALIFIER}|(?<![\wÀ-ÿ])${NET_QUALIFIER}\s+(?:de\s+)?(?:r\$\s*)?(?<after>\d+(?:[.,]\d+)*)`, 'gi')
const RIDE_AFTER_NET = new RegExp(String.raw`\b${NET_QUALIFIER}\s+${RIDE_SOURCE}`, 'i')
const LOAN_SOURCE = /\b(?:empr[ée]stimo|dinheiro\s+emprestado)\b/i
const OWN_CASH_SOURCE = /\bda\s+(?:minha|nossa)\s+(?:outra|pr[óo]pria)\s+conta\b/i
const RESERVE_SOURCE = /\bda\s+(?:(?:minha|nossa)\s+)?(?:reserva|poupan[çc]a)\b/i
const CARD_CREDIT_SOURCE = /\b(?:do\s+cart[ãa]o\s+(?:de\s+cr[ée]dito|via\s+pix)|do\s+limite\s+(?:do\s+)?cart[ãa]o)\b/i
const CASH_LIST_ITEM = new RegExp(String.raw`^${CASH_PAIR_VALUE}\s+(?:d[aeo]s?|via|na|no|em)\s+\p{L}`, 'iu')
const INTERNAL_TRANSFER_REPLY = 'O dinheiro passou entre contas próprias. Isso mantém o total em caixa.'
const LOAN_REPLY = 'Esse valor veio de um empréstimo. O chat registra entradas financiadas pelo cartão.'

function inflowGuard(text: string, carriesInflow = false): string | undefined {
  if (/\b(?:n[ãa]o|nem|ningu[eé]m)\s+me\s+emprestou\b/i.test(text)) return 'O empréstimo ainda não entrou no caixa.'
  if (/\bme\s+emprestou\b|\bpeguei\b[^.;!?]*\bempr[ée]stimo\b/i.test(text)) return LOAN_REPLY
  if (retiraDaReserva(normalizeName(text))) return RESERVE_WITHDRAWAL_REPLY
  if (!carriesInflow && !INCOMING_CASH.test(text)) return undefined
  if (RESERVE_SOURCE.test(text)) return RESERVE_WITHDRAWAL_REPLY
  if (OWN_CASH_SOURCE.test(text)) return INTERNAL_TRANSFER_REPLY
  if (LOAN_SOURCE.test(text)) return LOAN_REPLY
  if (CARD_CREDIT_SOURCE.test(text)) return 'Se foi uma entrada financiada, diga o valor cobrado no cartão, o valor que entrou, o cartão e em quantas parcelas vai pagar.'
  return undefined
}
const PROSPECTIVE_RIDE = /^(?:essa|esta|outra|uma\s+outra)\s+corrida\b/i
const EXAMPLE_CUE = String.raw`(?:(?:por\s+)?exemplo|(?:s[oó]\s+)?(?:um\s+)?teste|(?:t[oô]|estou)\s+testando|isso\s+[ée]\s+(?:s[oó]\s+)?(?:um\s+)?(?:exemplo|teste))\s*[:,—–-]\s*`
const EXAMPLE_START = new RegExp(String.raw`^\s*(?:${EXAMPLE_CUE}|(?:s[oó]\s+)?quero\s+testar\s+(?:a|uma)\s+frase[\s:]+)`, 'i')
const EXAMPLE_LABEL = /^\s*(?:a\s+)?frase\s+["“‘'][^\n]+?["”’']\s+[ée]\s+(?:s[oó]\s+)?(?:um\s+)?exemplo[.!]*$/i
const REPORTED_SPEECH = /^(?:(?:eu\s+)?(?:falei|disse)|(?:me|nos)\s+(?:falaram|disseram)|(?:(?:o|a|meu|minha|uma?)\s+)?[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+)?\s+(?:falou|disse|afirmou|avisou|escreveu|dizia|diz))\s*(?:que\b|[:"“‘'])/iu
const EXAMPLE_WORDS = /\b(?:exemplo|teste|testar|testando|praticando|simular|simulando|brincadeira|falar|disser|escrever|fale|diga|escreva)\b/i
const FORWARDED_WORDS = /\b(?:copiad[oa]|whatsapp|mensagem|msg|notifica[çc][ãa]o|escreveram|legenda)\b/i
const EXAMPLE_PHRASES = [
  /^(?:(?:anota|anote)\s+que\s+)?(?:(?:isso|esse|essa|este|esta)(?:\s+frase)?\s+)?(?:a\s+frase\s+)?e\s+(?:so\s+)?(?:(?:um|outro)\s+)?exemplo\b/,
  /^(?:(?:essa|esta|a)\s+)?frase\s+de\s+exemplo\b/,
  /^(?:e\s+)?(?:so\s+)?(?:uma\s+)?frase\s+(?:pra|para)\s+testar\b|^e\s+(?:uma\s+)?pergunta\s+de\s+teste\b/,
  /^(?:eu\s+)?(?:to|estou|tava|estava)\s+(?:so\s+)?(?:testando\s+(?:uma|a)\s+frase|praticando\s+o\s+audio|simulando\s+(?:se\s+eu\s+(?:falar|disser|escrever)|e\s+agora\b))/,
  /^(?:so\s+)?(?:pra|para)\s+simular\s+a\s+transcricao\b|^foi\s+brincadeira\s+(?:eu\s+)?(?:falar|dizer)\s+que\b/,
  /^(?:se\s+eu\s+(?:falar|disser|escrever)|supondo\s+que\s+alguem\s+(?:fale|diga|escreva))\s+(?:que\b|["“‘'])/,
  /^se\s+vier\s+(?:(?:um|o)\s+)?texto\s+(?:dizendo\s+)?["“‘'][^\r\n]+?\s+e\s+(?:so\s+)?exemplo\b/,
]
const FORWARDED_SPEECH = /^(?:(?:texto|(?:a\s+)?mensagem)\s+copiad[oa]\b|(?:a\s+)?(?:msg|mensagem)\s+d[eo]\s+grupo\s+(?:foi|dizia|diz)\b|(?:a\s+)?notificacao\s+(?:dizia|diz|falava|informou)\b|escreveram\s+no\s+grupo\s+que\b)/
const THIRD_PARTY = /^(?:(?:hoje|ontem|anteontem|j[áa])\s+)?(?:meu|minha|nosso|nossa|o|a)\s+(?:irm[ãa]o|irm[ãa]|marido|esposa|m[ãa]e|pai|filh[oa]|colega|cliente|gerente|amig[oa]|s[óo]ci[oa]|loja|empresa)\s+(?:j[áa]\s+)?(?:gastou|pagou|comprou|recebeu|ganhou|guardou)\b/i
const NAMED_THIRD_PARTY = /^(?:(?:ontem|hoje|anteontem|j[áa])\s+)?(?:[oa]\s+)?(?!quant[oa]s?\b|quem\b|quando\b|onde\b|como\b|por\b|que\b|eu\b|foi\b|era\b|se\b|quanto\b)([\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,2}?)\s+(?:j[áa]\s+)?(?:gastou|pagou|comprou|recebeu|ganhou|guardou)\s+(?:r\$\s*)?\d/iu
const PAID_ELSEWHERE = /\bpag(?:ou|aram)\s+(?:r\$\s*)?\d+(?:[.,]\d+)*\s+(?:reais?\s+)?(?:par[ao]|pr[ao]s?)\s+(?!mim\b|n[óo]s\b)/i

// "O cliente PAGOU 300", "a empresa pagou 3000": quem paga o usuário, com o
// valor logo depois do verbo — o dinheiro entrou para ele. "Meu irmão pagou
// 50 da conta" e "o cliente pagou 200 NO MERCADO" continuam sendo de outra
// pessoa: o lugar depois do valor diz onde ELE gastou.
const FONTE_PAGOU = /^(?:(?:hoje|ontem|anteontem|j[áa])\s+)?(?:o|a|meu|minha)\s+(?:cliente|empresa|patr[ãa]o)(?:\s+[\p{Lu}][\p{L}\p{M}]+)?\s+(?:j[áa]\s+)?pag(?:ou|aram)\s+(?:r\$\s*)?\d+(?:[.,]\d+)*(?![\d.,])(?!\s*(?:reais\s+)?(?:n[oa]s?|em)\s)/iu
function thirdPartyReference(text: string): boolean {
  if (FONTE_PAGOU.test(text) && !PAID_ELSEWHERE.test(text)) return false
  // "O João ME pagou 300": o pronome diz que o dinheiro veio para o usuário.
  // O sujeito lido era "joão me", e a receita sumia como coisa de outra pessoa.
  if (/(?<![\wÀ-ÿ])(?:me|nos)\s+(?:j[áa]\s+)?(?:pagou|pagaram|deu|deram|mandou|mandaram|transferiu|transferiram|devolveu|devolveram)(?![\wÀ-ÿ])/i.test(text) && !PAID_ELSEWHERE.test(text)) return false
  const subject = normalizeNumberWords(text).text.match(NAMED_THIRD_PARTY)?.[1]
  return THIRD_PARTY.test(text) || !!spokenPayerName(subject)
}
const PIX_CONTEXT_HEAD = /^(?:(?:eu|j[áa]|ainda|n[ãa]o|nem|[nñ])\s+){0,3}(?:mandei|enviei|transferi|acabei\s+(?:de\s+)?(?:mandar|enviar|transferir|mandando|enviando|transferindo))\b/i
const PIX_CONTEXT_DENIED = new RegExp(String.raw`^(?:(?:eu|ainda)\s+){0,2}(?:n[ãa]o|nem|[nñ])\s+(?:${PIX_SENDING})(?:\s+(?:o\s+)?pix|\s+${CASH_PAIR_VALUE})?\s*[,;.!]*$`, 'i')
const PIX_CONTEXT_SENT = new RegExp(String.raw`^(?:(?:eu|j[áa])\s+){0,2}(?:${PIX_SENDING})\s+(?:(?:o\s+|um\s+)?pix\s+(?:de\s+)?)?(?:(?:s[oó]|apenas)\s+)?(${CASH_PAIR_VALUE})(?:\s+(?:via|por|no|pelo)\s+pix)?(?:\s+(?:para|pra|pro)\s+[\p{L}\p{M}\s]{2,45})?[,;.!]*$`, 'iu')
const RECORD_DIRECTIVE = String.raw`(?:${RECORD_VERB})\s+(?:(?:[oa]\s+)?(?:${RECORD_TYPE})|${RECORD_NUMBER}\s+de\s+(?:${RECORD_TYPE}))`
const EMPHATIC_PAYMENT = String.raw`foi\s+(${RECORD_NUMBER})\s+que\s+(?:eu\s+)?(gastei|paguei|recebi|ganhei)\b`

const NEGATED_VERBS =
  'gastei|gastou|paguei|pagou|pagamos|quitei|quitamos|antecipei|adiantei|recebi|recebeu|ganhei|ganhou|comprei|comprou|guardar|guardei|separei|abasteci|coloquei|botei|rodei|trabalhei|fiz|tocou|chamou|apareceu|foi|foram|era|eram|quero|vou|registra|registre|registrar|salva|salve|anota|anote|anotar'
  // Qualquer verbo de dinheiro no passado pode ser NEGADO. A lista acima
  // esquecia troquei, instalei, vendi, depositei e outros — e "nao troquei o
  // oleo por 280" registrava a manutencao mesmo assim.
  + `|troquei|instalei|vendi|depositei|investi|apliquei|parcelei|passei|tirei|retirei|faturei|lucrei|andei|dirigi|percorri|voltei|saiu|sa[ií]ram|entrou|entraram|caiu|ca[ií]ram|sobrou|custou|${PIX_SENDING}|${PIX_INCOMING}|${REFUND_FIRST}|${REFUND_THIRD}|${COMPLETED_MONEY}|${RECORD_VERB}`

/**
 * A vírgula depois do "não" é o jeito mais comum de negar em fala real: "não,
 * eu não gastei 190". Exigir espaço logo depois do "não" fazia a frase inteira
 * escapar da guarda e o gasto negado virava lançamento. "Nem" é a outra forma
 * ("nem gastei isso").
 */
const NEGATION_HEAD = String.raw`(?:n[ãa]o|nem|nunca|jamais)\b[\s,;!]*(?:\S+[\s,]+){0,3}?(?:${NEGATED_VERBS})(?![a-zà-ú])`
const SHORT_NEGATION_HEAD = String.raw`[nñ]\s+(?:(?:eu|ainda)\s+){0,2}(?:${NEGATED_VERBS})(?![a-zà-ú])`
const NEGATED_STATEMENT = new RegExp(
  String.raw`^\s*(?:(?:mas|e|ah|olha|eu|ainda|hoje|hj|ontem|anteontem)\b[\s,]+){0,3}(?:${NEGATION_HEAD}|${SHORT_NEGATION_HEAD})`,
  'i',
)

const DENIED_PLATFORM_PAYMENT = /^\s*(?:[\p{Extended_Pictographic}\uFE0F\s]+)?(?:[ao]\s+)?(?:uber|99|in\s*driver?)\s+(?:ainda\s+)?(?:n[ãa]o|nem|[nñ])\s+(?:(?:me|nos)\s+)?(?:caiu|ca[ií]ram|entrou|entraram|pagou|depositou|repassou|descontou|reteve|cobrou)\b/iu

// "Nada de estacionamento 30" nega o item sem verbo nenhum: o valor dito é o
// que NÃO saiu. Sem isso, a lista de itens gravava os R$ 30 negados.
const DENIED_ITEM = /^\s*(?:(?:e|mas)\s+)?(?:(?:hoje|hj|ontem|anteontem)\s+)?(?:nada|zero|0)\s+de\s+\p{L}/iu

const DRIVER_NEGATION_LEAD = String.raw`(?:eu|e|mas|hoje|hj|ontem|anteontem|ainda|cedo|mais\s+cedo|outra\s+hora|(?:de|pela|na|[àa])\s+(?:manh[ãa]|tarde|noite|madrugada)|(?:n[ao]|pel[ao])\s+(?:uber|99|in\s*drive[r]?))`
const DRIVER_NEGATED_STATEMENT = new RegExp(
  String.raw`^\s*(?:${DRIVER_NEGATION_LEAD}[\s,]+){1,5}(?:${NEGATION_HEAD}|${SHORT_NEGATION_HEAD})`, 'i',
)

export const looksNegated = (t: string, driver?: boolean): boolean =>
  NEGATED_STATEMENT.test(t) || DENIED_PLATFORM_PAYMENT.test(t) || DENIED_ITEM.test(t)
  || (!!driver && DRIVER_NEGATED_STATEMENT.test(t))

const CONTRAST_VERB = 'paguei|gastei|comprei|recebi|ganhei|faturei|abasteci|saiu|entrou|caiu'
const CONTRAST_TIME = String.raw`(?<lead>(?:(?:eu|hoje|hj|ontem|ont|anteontem)\s+){0,3})`
const CONTRAST_DETAIL = String.raw`(?:d[ao]|n[ao]|em|com|pel[ao])\s+(?:(?!(?:e|n[ãa]o|nem|ou|se)\s)\p{L}[\p{L}\p{M}-]*\s+){1,4}`
const CONFIRMED_FIRST = new RegExp(
  String.raw`^${CONTRAST_TIME}(?<before>${CONTRAST_DETAIL})?(?<verb>${CONTRAST_VERB})\s+(?<after>${CONTRAST_DETAIL})?(?<actual>${CASH_PAIR_VALUE})[,;]?\s+(?:e\s+)?(?:n[ãa]o|n)\s+(?<denied>${CASH_PAIR_VALUE})(?=\s|[.!;,]|$)(?!\s*(?:km|h|horas?|viagens?|corridas?|litros?|parcelas?)\b)(?<tail>.*)$`,
  'iu',
)
const CONFIRMED_AFTER_DENIAL = new RegExp(
  String.raw`^${CONTRAST_TIME}(?:n[ãa]o|n)\s+(?<verb>${CONTRAST_VERB})\s+(?:${CASH_PAIR_VALUE}|nada)(?<item>\s+[^\d,;.!?]+?)?[,;]?\s+(?:e\s+sim|s[óo]|apenas|somente|(?:na\s+verdade\s+)?(?:foi|foram|era|eram))\s+(?<actual>${CASH_PAIR_VALUE})(?!\s*(?:km|h|horas?|viagens?|corridas?|litros?|parcelas?)\b)(?=\s|[.!;,]|$)(?<tail>.*)$`,
  'iu',
)

/** Mantém o valor afirmado em um contraste e deixa a descrição comum com ele. */
export function normalizeAmountContrast(message: string): string {
  if (!/\b(?:n[ãa]o|n)\b/i.test(message) || /[?]|\b(?:se|talvez|supostamente)\b/i.test(message)) return message
  const text = normalizeNumberWords(message).text.trim()
  const contrast = (text.match(CONFIRMED_FIRST) || text.match(CONFIRMED_AFTER_DENIAL))?.groups
  if (!contrast) return message
  const { lead, verb, actual, before, after, tail, denied, item } = contrast
  // "Não gastei 90 DE GÁS, foi 70,50": o item negado é o mesmo do valor certo.
  const ownItem = /^\s+(?:reais\s+)?(?:d[aeo]|n[ao]|em|com)\s/i.test(tail)
  const place = (before || after || (ownItem ? '' : item) || '').trim()
  if (place && /^\s+(?:d[aeo]|n[ao]|em|com|via)\s/i.test(tail)) return message
  const affirmative = !denied && /^saiu$/i.test(verb) ? 'gastei' : verb
  return [lead.trim(), affirmative, actual, place, tail.trim()].filter(Boolean).join(' ')
}

/**
 * Verbo de dinheiro no PASSADO. É o que separa "gastei 50 daqui a 3 dias"
 * (contradição — o usuário afirma um fato consumado numa data que não chegou)
 * de "vou gastar 50 daqui a 3 dias" (plano declarado). As duas situações têm
 * respostas diferentes, e nenhuma delas é gravar na data de hoje.
 */
const PAST_MONEY_VERBS =
  `gastei|gastou|gastamos|paguei|pagou|pagamos|quitei|quitamos|antecipei|adiantei|recebi|recebeu|recebemos|ganhei|ganhou|ganhamos|comprei|comprou|compramos|parcelei|passei|abasteci|coloquei|botei|guardei|separei|depositei|investi|apliquei|tirei|retirei|vendi|faturei|lucrei|rodei|andei|dirigi|percorri|trabalhei|fiz|fizemos|troquei|instalei|entrou|caiu|sobrou|reembolsaram|reembolsou|${PIX_SENDING}|${PIX_INCOMING}`

const PAST_STATEMENT = new RegExp(String.raw`\b(?:${PAST_MONEY_VERBS}|${COMPLETED_MONEY}|${RECORD_DIRECTIVE})\b`, 'i')

export const looksPast = (t: string): boolean => PAST_STATEMENT.test(t)

function quotedOrExample(text: string): string | undefined {
  if (EXAMPLE_START.test(text) || EXAMPLE_LABEL.test(text) || (EXAMPLE_WORDS.test(text) && matchesExamplePhrase(text))) {
    return 'Entendi o trecho como exemplo. Para registrar um valor real, diga o que aconteceu.'
  }
  const spokenCommand = /\b(?:foi|era|cancela|cancelar|desfaz|desfazer|apaga|apagar|corrige|corrigir|muda|troca|registra|anota)\b/i.test(text)
  if ((FORWARDED_WORDS.test(text) && FORWARDED_SPEECH.test(normalizeName(text)))
    || (REPORTED_SPEECH.test(text) && (looksPast(text) || spokenCommand))) {
    return 'Esse trecho cita o que alguém disse. Para registrar, confirme o que aconteceu na sua conta.'
  }
  return undefined
}

function matchesExamplePhrase(text: string): boolean {
  const normalized = normalizeName(text)
  return EXAMPLE_PHRASES.some(pattern => pattern.test(normalized))
}

const QUOTED_SPAN = String.raw`(?:"[^"]*(?:"|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|(?<![\p{L}\p{N}])'[^']*(?:'|$))`
const QUOTED_SPANS = new RegExp(QUOTED_SPAN, 'gu')
const SPEECH_SENTENCE_PARTS = new RegExp(String.raw`${QUOTED_SPAN}|(?<=[.!?;])\s+`, 'gu')
const ACTUAL_AFTER_QUOTE = new RegExp(String.raw`(?:[,;]\s*|\s+(?:mas|e)\s+)(?:(hoje|ontem|anteontem)\s+)?(?:(?:de\s+verdade|na\s+real|na\s+pr[aá]tica)\s*,?\s+|agora\s+(?=(?:eu\s+)?(?:${PAST_MONEY_VERBS})\s+mesmo\b))(?=(?:eu\s+)?(?:${PAST_MONEY_VERBS})\b)`, 'i')
const ACTUAL_AT_START = new RegExp(String.raw`^\s*(?:de\s+verdade|na\s+real)\s*,?\s+(?=(?:eu\s+)?(?:${PAST_MONEY_VERBS})\b)`, 'i')
const PAST_EMPHATIC = new RegExp(String.raw`^((?:eu\s+)?(?:${PAST_MONEY_VERBS}))\s+mesmo\s+(?=(?:r\$\s*)?\d)`, 'i')

function speechSentences(message: string): string[] {
  const sentences: string[] = []
  let start = 0
  for (const part of message.matchAll(SPEECH_SENTENCE_PARTS)) {
    if (part[0].trim()) continue
    sentences.push(message.slice(start, part.index))
    start = part.index + part[0].length
  }
  sentences.push(message.slice(start))
  return sentences
}

/** Texto efetivamente dirigido ao assistente, para decidir comandos e correções. */
export function speechForCommands(message: string, today: string): { command: string; context: string[] } {
  if (!EXAMPLE_WORDS.test(message) && !FORWARDED_WORDS.test(message)
    && !/\b(?:falei|disse|disseram|falou|falaram|afirmou|avisou|escreveu|dizia|diz)\b/i.test(message)) {
    return { command: message, context: [] }
  }
  const remaining: string[] = []
  const context = new Set<string>()
  for (const sentence of speechSentences(message)) {
    const note = quotedOrExample(sentence)
    if (note) {
      context.add(note)
      // As mesmas palavras entre aspas continuam fazendo parte da citação.
      const outsideQuotes = sentence.replace(QUOTED_SPANS, span => ' '.repeat(span.length))
      const actual = outsideQuotes.match(ACTUAL_AFTER_QUOTE)
      if (actual) {
        const fact = sentence.slice(actual.index + actual[0].length).trim().replace(PAST_EMPHATIC, '$1 ')
        remaining.push([actual[1], fact].filter(Boolean).join(' '))
      }
      continue
    }
    for (const part of segment(sentence, today)) {
      const partialNote = quotedOrExample(part.text)
      if (partialNote) context.add(partialNote)
      else remaining.push(part.text.replace(ACTUAL_AT_START, ''))
    }
  }
  return { command: context.size ? remaining.join(' ') : message, context: [...context] }
}

function spokenMoney(text: string): string {
  const verbOf = (type: string) => /^(?:receita|entrada)$/i.test(type) ? 'recebi' : 'gastei'
  return text
    .replace(new RegExp(String.raw`^\s*${EMPHATIC_PAYMENT}`, 'i'), '$2 $1')
    .replace(new RegExp(String.raw`^\s*(?:${RECORD_VERB})\s+que\s+(?:eu\s+)?(?=(?:${PAST_MONEY_VERBS}|${COMPLETED_MONEY})\b)`, 'i'), '')
    .replace(new RegExp(String.raw`^\s*(?:${RECORD_VERB})\s+(?:[oa]\s+)?(${RECORD_TYPE})\s+(?:no\s+valor\s+de\s+|de\s+)?(?=${RECORD_NUMBER})`, 'i'),
      (_m, type: string) => `${verbOf(type)} `)
    .replace(new RegExp(String.raw`^\s*(?:${RECORD_VERB})\s+(${RECORD_NUMBER})\s+de\s+(${RECORD_TYPE})\b`, 'i'),
      (_m, value: string, type: string) => `${verbOf(type)} ${value}`)
    .replace(new RegExp(String.raw`\b(?:acabei|terminei)\s+(?:de\s+)?(${Object.keys(COMPLETED_FORMS).join('|')})\b`, 'gi'),
      (_m, form: keyof typeof COMPLETED_FORMS) => COMPLETED_FORMS[form.toLowerCase()])
    .replace(new RegExp(String.raw`\b(${PAST_MONEY_VERBS})\s+(?:exatamente|precisamente|certinh[oa]s?)\s+(?=(?:r\$\s*)?\d)`, 'gi'), '$1 ')
    .replace(new RegExp(String.raw`(\b(?:${PAST_MONEY_VERBS})\s+(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?)\s+(?:exat[oa]s?|certinh[oa]s?)\b`, 'gi'), '$1')
}

type CashPair = { kind: 'income' | 'expense'; command: string; amount: number; name: string }

function cashPair(text: string): CashPair | undefined {
  const cleaned = text.trim().replace(/[,;.!?]+$/, '').trim()
  const place = cleaned.match(PLACE_FIRST)
  if (place) return { kind: 'expense', command: `gastei ${place[2]} em ${place[1]}`, amount: parseFirstAmount(place[2]), name: place[1] }
  const source = cleaned.match(ORIGIN_FIRST)
  if (source) {
    const original = `${source[1]} ${source[2]}`
    const origin = extractOrigins(original)[0]?.value
    if (origin && normalizeName(origin) === normalizeName(source[2])) {
      const detail = source[4] ? ` de ${source[4]}` : ''
      return { kind: 'income', command: `recebi ${source[3]}${detail} ${original}`, amount: parseFirstAmount(source[3]), name: origin }
    }
  }
  return undefined
}

function cashPairCommand(text: string, inherited?: 'income' | 'expense'): string {
  const first = text.match(/^(?:eu\s+)?(gastei|paguei|recebi|ganhei)\s+/i)
  const direction = first ? /^(?:gastei|paguei)$/i.test(first[1]) ? 'expense' : 'income' : inherited
  if (!direction) return text
  const pair = cashPair(first ? text.slice(first[0].length) : text)
  return pair?.kind === direction ? pair.command : text
}

function cashPairDirection(pair: CashPair, date?: string, dateMissing = false): AnalyzedClause['ambiguity'] {
  const detail = pair.kind === 'income' ? { origin: pair.name } : { description: cleanDescription(pair.name) }
  return {
    field: 'money-direction',
    question: `Os ${fmtBRL(pair.amount)} de ${pair.name} foram uma entrada ou uma saída?${dateMissing ? ' Informe também a data.' : ''}`,
    options: dateMissing ? [] : [
      { label: 'Entrada', actions: [{ kind: 'income', amount: pair.amount, category: 'outros-in', ...detail, date }] },
      { label: 'Saída', actions: [{ kind: 'expense', amount: pair.amount, category: guessCategory(pair.name, 'expense'), ...detail, date }] },
    ],
  }
}

const hasAny = (t: string, list: RegExp[]) => list.some(r => r.test(t))

export const looksLikeQuestion = (t: string): boolean =>
  !hasAny(t, CONVERSATION_PATTERNS) && hasAny(t, QUESTION_PATTERNS)

export const looksLikeCorrection = (t: string): boolean => hasAny(t, CORRECTION_PATTERNS)

/**
 * Frases que SÓ existem para consertar algo já dito. Diferente da lista geral
 * de correção, nenhuma delas cabe num registro de primeira vez: ninguém abre a
 * conversa com "na verdade foi 200".
 *
 * A distinção importa porque a lista geral tem palavras que aparecem em
 * registro legítimo ("comprei uma TROCA de óleo"), e barrar por ela cortaria
 * lançamento de verdade.
 */
const RETRACTION_PATTERNS: RegExp[] = [
  /\b(?:na\s+verdade|na\s+real|pensando\s+bem|quis\s+dizer|queria\s+dizer)\b/i,
  /\b(?:errei|me\s+enganei|enganei|foi\s+mal)\b/i,
  /\bn[ãa]o\s+(?:foi|era)\b/i,
]

export const looksLikeRetraction = (t: string): boolean => hasAny(t, RETRACTION_PATTERNS)

/**
 * O usuário está discordando do que ESTÁ NA TELA.
 *
 * Deliberadamente mais largo que `looksLikeRetraction`, e por isso só pode ser
 * usado quando existe proposta pendente: ali o custo de errar se inverte. Sem
 * proposta, um falso positivo engoliria um registro legítimo — com proposta,
 * ele apenas faz o app perguntar, e o falso NEGATIVO é que é caro: era ele que
 * transformava "não cara, tá errado isso aí" num segundo lançamento enquanto o
 * primeiro continuava confirmável logo acima.
 */
const CONTEST_PATTERNS: RegExp[] = [
  ...RETRACTION_PATTERNS,
  /^\s*n[ãa]o\b/i,
  /^\s*n\s+(?:foi|era|fui)\b/i,
  /\b(?:est[áa]|ta|tah)\s+errad[oa]\b/i,
  /\b(?:errad[oa]|engano|enganado)\b/i,
  /\bn[ãa]o\s+(?:[ée]|eh)\s+(?:isso|assim|bem\s+assim)\b/i,
]

export const contestsProposal = (t: string): boolean => hasAny(t, CONTEST_PATTERNS)

/**
 * Conta que SE REPETE — "pago 90 de internet todo mês", "minha luz é 150 por
 * mês". Isso é PREVISÃO, não movimentação realizada (regra 18): registrar como
 * despesa de hoje inflava o mês com dinheiro que ainda não saiu.
 *
 * O assistente não cadastra recorrência (não existe ação para isso no
 * catálogo), então o certo é não registrar nada e mandar para a tela que
 * cadastra de verdade.
 *
 * A lista mora em `nlp.ts`: este módulo importa aquele, então o contrário seria
 * ciclo, e o parser precisa da mesma checagem para não confundir "todo dia 10"
 * (vencimento) com o resultado do dia do motorista.
 */
export { looksRecurring }

export const looksLikeConversation = (t: string): boolean => hasAny(t, CONVERSATION_PATTERNS)

/**
 * Verbo de dinheiro no INFINITIVO, governado por modal ou intenção.
 *
 * "Vou gastar 80 no mercado", "posso guardar 200?", "pretendo colocar 100 de
 * gasolina" — nenhuma delas afirma um fato consumado, e as três viravam
 * lançamento. As regras temporais só pegavam a variante COM data ("vou gastar
 * 50 daqui a 3 dias"); sem data não havia sinal nenhum e o dinheiro entrava.
 *
 * É a mesma família da regra 33: perguntar não é movimentar dinheiro, e
 * pretender não é ter feito. O verbo no infinitivo é o que identifica a classe
 * inteira — nenhuma lista de verbo conjugado a barra.
 *
 * NÃO zera meta: "quero comprar um celular de 5000 em 6 meses" é justamente
 * como se cria um objetivo de compra, e ali a intenção é o ponto.
 */
// "Vai cair", "vai entrar", "deve entrar" são o FUTURO de quem espera dinheiro:
// o sujeito é o dinheiro, não a pessoa, e por isso não estavam aqui. "Vai cair
// 1800 do aluguel" virava uma DESPESA realizada de 1800 — o leitor sem verbo
// achava o valor e o substantivo, e nada dizia que aquilo ainda não aconteceu.
const MODAIS = 'posso|poderia|devo|deveria|quero|queria|pretendo|penso\\s+em|planejo|vou|vamos|vai|v[ãa]o|ia|iria|irei|ir[áa]|ir[ãa]o|deve|devem|preciso|precisava|tenho\\s+que|tenho\\s+de|d[áa]\\s+pra|d[áa]\\s+para|consigo|gostaria\\s+de|to\\s+querendo|estou\\s+querendo'
const INFINITIVOS_DINHEIRO = 'gastar|pagar|receber|ganhar|comprar|guardar|separar|colocar|botar|abastecer|investir|depositar|tirar|vender|parcelar|juntar|poupar|torrar|meter|trocar|instalar|rodar|trabalhar|faturar|lucrar|aplicar|quitar'
  + '|cair|entrar|pingar|sair|vencer|debitar|descontar|cobrar'
  // "Vou assinar a netflix de 39,90" virava despesa de hoje com a frase inteira
  // como descrição; mandar, transferir e emprestar são o mesmo dinheiro futuro.
  + '|assinar|contratar|financiar|transferir|mandar|enviar|emprestar|doar|alugar'

const INTENCAO = new RegExp(
  String.raw`\b(?:${MODAIS})\s+(?:\S+\s+){0,2}?(?:${INFINITIVOS_DINHEIRO})\b`,
  'i',
)

export const declaresIntention = (t: string): boolean => INTENCAO.test(t)

const STILL_TO_PAY = String.raw`ainda\s+vou\s+(?:ter\s+(?:de|que)\s+)?(?:pagar|gastar|quitar)\b`
const DRIVER_PAYMENT_PLAN = new RegExp('^' + STILL_TO_PAY, 'i')
const FUTURE_RECEIPT_START = String.raw`(?:ainda\s+)?(?:s[óo]\s+)?(?:vou\s+receber|recebo)\s+(?:r\$\s*)?\d`
const DRIVER_RECEIPT_PLAN = new RegExp('^' + FUTURE_RECEIPT_START, 'i')
const TRAILING_DATED_AMOUNT = new RegExp(String.raw`(?:,\s+(?:e\s+)?|\s+e\s+)(?:s[óo]\s+)?(?:mais\s+)?${RECORD_NUMBER}(?:\s+(?:d[aeo]|n[ao]|em)(?:\s+[\p{L}\p{M}-]+){1,6})?\s*$`, 'iu')
const DRIVER_EXTRA_PROMISE = /^(?=(?:[^.!?;]|\.(?=\d))*\b(?:gorjeta|b[oô]nus)\b)(?:(?:[ao]\s+)?(?:passageir[oa]|uber|99|in\s*drive[r]?)\s+(?:prometeu\s+|(?:falou|disse|avisou)\s+que\s+(?:(?:vai|ia)\s+(?:me\s+)?(?:mandar|pagar|enviar|depositar|dar)|(?:me\s+)?(?:manda|paga|envia|deposita))\s+)|talvez\s+(?:caia|entre)\s+)/i


/** Pedido de apagar um lançamento salvo — o assistente não apaga por conversa. */
export const PEDE_APAGAR = /^\s*(?:por\s+favor\s+)?(?:apaga|apague|apagar|exclui|exclua|excluir|deleta|delete|deletar|remove|remova|remover)\s+(?:o|a|os|as|esse|essa|aquele|aquela|meu|minha)?\s*(?:gasto|despesa|lancamento|lançamento|receita|entrada|registro)s?\b/i

// ---------------------------------------------------------------------------
// Segmentação com offsets
// ---------------------------------------------------------------------------

const COMMAND_VERBS =
  `ganhei|ganhou|recebi|recebeu|faturei|lucrei|entrou|caiu|gastei|gastou|paguei|pagou|comprei|comprou|parcelei|passei|troquei|instalei|abasteci|coloquei|botei|rodei|andei|dirigi|percorri|trabalhei|quero|queria|vou|vamos|vai|pretendo|fiz|guardei|guarda|guardar|separei|separa|separar|depositei|investi|tirei|retirei|sobrou|sobra|vendi|apliquei|(?:me\\s+)?oferece(?:u|ram)|${COMPLETED_MONEY}|${RECORD_DIRECTIVE}|(?:${RECORD_VERB})\\s+que\\s+(?:eu\\s+)?(?:${PAST_MONEY_VERBS}|${COMPLETED_MONEY})`

const DATE_BEFORE_REPORT_VERB = new RegExp(String.raw`^\s+(?:eu\s+)?(?:${PAST_MONEY_VERBS})\b`, 'i')
const DATE_MARKER = /\b(?:hoje|hj|ontem|anteontem|dia|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)\b|\d[/-]\d/gi
const WISH_ABANDONED = /\b(?:queria\s+comprar|pensei\s+que|achei\s+que)\b/i
const ABANDONING = /^\s*(?:eu\s+)?(?:desisti|deixei\s+pra\s+l[áa]|mudei\s+de\s+ideia)\b/i
const ALMOST_HAPPENED = new RegExp(String.raw`^\s*(?:(?:eu|s[oó]|ainda)\s+)*quase\s+(?:${PAST_MONEY_VERBS}|${INFINITIVOS_DINHEIRO})\b`, 'i')

const CONNECTORS = '(?:e\\s+)?(?:logo\\s+)?(?:depois|em\\s+seguida|mais\\s+tarde|tamb[ée]m|ent[ãa]o|a[íi])\\s+'

/**
 * Pontos de corte da mensagem. O texto ORIGINAL nunca é alterado — só marcamos
 * onde cortar, para cada cláusula manter posição real e poder ser citada de
 * volta ao usuário.
 */
/**
 * Trechos que NÃO podem ser cortados: a frase inteira é uma unidade só.
 * "passei 2000 em 5 vezes e recebi 1850" tem um verbo de comando no meio, mas
 * cortar ali destrói a entrada financiada e cria uma receita de 1850 — que é
 * exatamente o erro que a regra 11 proíbe.
 */
/**
 * Marcadores de correção DENTRO da mesma mensagem: "gastei 100 no mercado quer
 * dizer 80". A segunda metade não é um lançamento novo — é o valor certo do
 * primeiro. Antes, virava uma despesa a mais (ou pior, uma despesa de 1850 numa
 * frase que falava de receita).
 */
const INTRA_CORRECTION =
  String.raw`(?:(?:quer\s+dizer|na\s+verdade|na\s+real|ou\s+melhor|melhor\s+dizendo|digo|perd[ãa]o|desculpa|n[ãa]o[\s,]+(?:espera|pera[íi]?)|pera[íi]?|corrigindo|ops|minto|mentira|esquece\s+(?:essa|isso))(?![a-zà-ú])|n[ãa]o\s*,(?=\s*(?:foi|era)\b))`
const CORRECTION_START = new RegExp(String.raw`^\s*(?:${INTRA_CORRECTION}|era\b)`, 'i')
const CORRECTION_CONTRAST = /^\s*n[ãa]o\s+(?:foi|era)\s+[^.!?]+?\s+(?:foi|era)\s+([^.!?]+)[.!?]*$/i
const CORRECTED_AMOUNT = /^(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s*(?:reais?|contos?)\b)?/i
const CUBIC_METERS = String.raw`(?:m[³3]|m\^3|metros?\s+c[uú]bicos?)(?![\wÀ-ÿ])`
const GNV_VOLUME = String.raw`(?<volume>\d+(?:[.,]\d+)*)\s*${CUBIC_METERS}\s+(?:de\s+)?gnv\b`
const GNV_UNIT_PRICE = String.raw`(?:\s+a\s+(?<price>${RECORD_NUMBER})(?:\s+(?:por|o)\s+${CUBIC_METERS})?)?`
const REFUEL_METHOD = String.raw`(?:\s+(?:no\s+(?:pix|d[ée]bito)|em\s+dinheiro))?`
const GNV_PAID_VERB = String.raw`(?:\s*,\s*|\s+)(?:e\s+)?(?:j[áa]\s+)?paguei`
const GNV_TOTAL = String.raw`(?:(?:\s+por|${GNV_PAID_VERB})\s+(?<paid>${RECORD_NUMBER})${REFUEL_METHOD})?`
const CUBIC_GNV = new RegExp(GNV_VOLUME, 'i')
const GNV_PAYMENT_TAIL = String.raw`(?=\s*(?:$|[.!?,;]|(?:e|hoje|hj|ontem|anteontem|amanh[ãa]|dia|daqui|isso|valeu?)(?![\wÀ-ÿ])))`
const CUBIC_GNV_PAYMENT = new RegExp(String.raw`${GNV_VOLUME}${GNV_UNIT_PRICE}${GNV_PAID_VERB}\s+${RECORD_NUMBER}${REFUEL_METHOD}(?![\d.,]*\d)${GNV_PAYMENT_TAIL}`, 'gi')
const CUBIC_GNV_REFUEL = new RegExp(String.raw`^(?:eu\s+)?(?:j[áa]\s+)?(?:abasteci|botei|coloquei|pus|completei\s+com)\s+${GNV_VOLUME}${GNV_UNIT_PRICE}${GNV_TOTAL}[.!]*$`, 'i')
const CUBIC_GNV_DESCRIPTION = /^GNV \([\d.,]+ m³\)$/

const PROTECTED: RegExp[] = [
  CREDIT_RETURN_DESTINATION,
  /comprei[^.;!?]*?\b(?:em|x)\s*\d+\s*(?:vez(?:es)?|x|parcelas?)/gi,
  /"[^"\n]{1,512}"|“[^”\n]{1,512}”|‘[^’\n]{1,512}’/g,
  new RegExp(String.raw`(?:^|[.!?;]\s+)${EXAMPLE_CUE}(?:[^.!?]|\.(?!\s|$)){1,512}`, 'gi'),
]

const DIA_RELATIVO = /\b(?:n[ao]\s+)?(?:dia\s+seguinte|outro\s+dia|(?:um|1|dois|2|tr[êe]s|3)\s+dias?\s+(?:depois|antes)|dia\s+anterior|v[ée]spera)\b/i

export function segment(text: string, today = todayISO(), driver?: boolean): { text: string; start: number; end: number }[] {
  const guarded: [number, number][] = financedCardMentions(text).map(m => [m.index!, m.index! + m[0].length])
  for (const re of PROTECTED) {
    for (const m of text.matchAll(re)) {
      if (m.index !== undefined) guarded.push([m.index, m.index + m[0].length])
    }
  }
  if (driver) {
    for (const m of text.matchAll(CUBIC_GNV_PAYMENT)) guarded.push([m.index, m.index + m[0].length])
  }
  const inside = (i: number) => guarded.some(([a, b]) => i > a && i < b)

  const cuts = new Set<number>([0])
  const push = (i: number) => { if (i > 0 && i < text.length && !inside(i)) cuts.add(i) }

  const deniedAmount = text.match(new RegExp(String.raw`^\s*(?:n[ãa]o|n)\s+foi\s+${RECORD_NUMBER}[,;]\s*(?=${EMPHATIC_PAYMENT})`, 'i'))
  if (deniedAmount) push(deniedAmount[0].length)

  // Fim de frase.
  for (const m of text.matchAll(/[.!?;]+\s+/g)) push((m.index || 0) + m[0].length)
  // Vírgula ou " e " logo antes de um verbo de comando (a vírgula decimal não
  // casa porque exigimos um verbo depois, nunca um dígito).
  for (const m of text.matchAll(new RegExp(String.raw`[,;]\s*(?:${CONNECTORS})?(?:e\s+)?(?=(?:${COMMAND_VERBS})\b)`, 'gi'))) {
    push((m.index || 0) + m[0].length)
  }
  for (const m of text.matchAll(new RegExp(String.raw`\s+e\s+(?:j[áa]\s+)?(?=(?:${COMMAND_VERBS})\b)`, 'gi'))) {
    // "A conta de luz veio 180 E PAGUEI": o "paguei" sem valor fecha o mesmo
    // fato. Cortado, a primeira metade era só uma conta que chegou.
    if (/\b(?:veio|chegou)\b/i.test(text.slice(0, m.index)) && /^\s*e\s+(?:j[áa]\s+)?(?:paguei|quitei)(?:\s+(?:ela|tamb[ée]m|hoje|ontem))?\s*[.!]*$/i.test(text.slice(m.index))) continue
    push((m.index || 0) + m[0].length)
  }
  if (driver) {
    for (const m of text.matchAll(/(?:[,;]\s*(?:e\s+)?|\s+e\s+)/gi)) {
      const after = m.index + m[0].length
      const tail = text.slice(after)
      if (DRIVER_PAYMENT_PLAN.test(tail) || DRIVER_EXTRA_PROMISE.test(tail)
        || (DRIVER_RECEIPT_PLAN.test(tail) && findAllDates(tail.split(/[;?!]/)[0], today).some(date => date.kind === 'future'))) push(after)
    }
  }
  // Uma baixa anterior continua válida quando a segunda parte é negada.
  const beforeNegation = new RegExp(String.raw`(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?=(?:(?:eu|ainda)\s+){0,2}(?:${NEGATION_HEAD}|${SHORT_NEGATION_HEAD}))`, 'gi')
  for (const m of text.matchAll(beforeNegation)) push((m.index || 0) + m[0].length)
  for (const m of text.matchAll(/(?:[,;]\s*(?:e\s+)?|\s+e\s+)/gi)) {
    const after = m.index + m[0].length
    if (DENIED_PLATFORM_PAYMENT.test(text.slice(after)) || DENIED_ITEM.test(text.slice(after))) push(after)
  }
  // "99 n caiu 150, uber caiu 220, etanol 90": a negação abre a frase e o resto
  // é outra lista. Sem o corte, a frase inteira virava correção e os R$ 220 e
  // o etanol sumiam. A continuação precisa abrir com app ou verbo de dinheiro:
  // item solto ("não paguei mercado 55, farmácia 21") ainda está sob a negação,
  // e "só 100", "foi 80" e "e sim" continuam ligados a ela.
  for (const m of text.matchAll(/[,;]\s*(?:e\s+)?/g)) {
    const after = (m.index || 0) + m[0].length
    const previous = Math.max(...[...cuts].filter(cut => cut <= (m.index || 0)))
    const rest = text.slice(after)
    if (!looksNegated(text.slice(previous, m.index)) || !/\d/.test(rest)
      || /^(?:s[óo]|apenas|somente|sim|foi|foram|era|eram|mas|na\s+verdade)\b/i.test(rest)) continue
    if (new RegExp(String.raw`^(?:(?:a|o|na|no)\s+)?(?:uber|99|in\s*driver?)\b|^(?:eu\s+)?(?:${PAST_MONEY_VERBS})\b`, 'iu').test(rest)) push(after)
  }
  // A ressalva afirmativa tem escopo próprio: “não gastei 100, só paguei 20”.
  const affirmativeVerbs = driver ? `${PAST_MONEY_VERBS}|rodei|trabalhei|dirigi|andei|percorri` : PAST_MONEY_VERBS
  for (const m of text.matchAll(new RegExp(String.raw`\s+(?:s[óo]|apenas|somente)\s+(?=(?:eu\s+)?(?:${affirmativeVerbs})\b)`, 'gi'))) {
    const previous = Math.max(...[...cuts].filter(cut => cut <= m.index))
    if (looksNegated(text.slice(previous, m.index), driver)) push(m.index + m[0].length)
  }
  // Duas PERGUNTAS na mesma frase: "quanto gastei com combustível…, e quanto
  // isso representa do faturamento?". Juntas, o planejador lia uma consulta
  // só, com a segunda metade virando filtro, e respondia "não tenho lançamento"
  // para um número que existia. Cada pergunta é uma cláusula.
  if (/\b(?:quanto|quantos|quantas|qual|quais|quando|onde|como)\b/i.test(text)) {
    for (const m of text.matchAll(/[,;]?\s+e\s+(?=(?:quanto|quantos|quantas|qual|quais|quando|onde|como|por\s+que|pq)\b)/gi)) {
      if (/\b(?:quanto|quantos|quantas|qual|quais|quando|onde|como)\b/i.test(text.slice(0, m.index))) push((m.index || 0) + m[0].length)
    }
  }
  // A âncora de saldo não começa com verbo de comando. Sem esta divisão,
  // parseClause encontra o saldo e retorna antes de registrar a movimentação
  // que o usuário acabou de declarar na mesma frase.
  for (const m of text.matchAll(/\s+e\s+(?=(?:(?:meu|o)\s+)?saldo\b)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  for (const m of text.matchAll(/\s+e\s+(?=fiquei\s+com\s+(?:r\$\s*)?[-−]?\d[\d.,]*\s+(?:(?:reais?|negativ[oa])\s+)?(?:na\s+conta|no\s+banco|de\s+saldo)\b)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  for (const m of text.matchAll(/\s+(?:agora\s+)?(?=(?:(?:meu|o)\s+)?saldo\s*(?:(?:atual|agora)\s*)?(?:[ée]|:)?\s*(?:r\$\s*)?(?:[-−]|menos\s+)?\s*\d)/gi)) {
    if (/\d/.test(text.slice(0, m.index))) push((m.index || 0) + m[0].length)
  }
  // Dois valores com datas calendáricas explícitas. Retire as datas antes
  // de procurar dinheiro para que o número de um dia não conte como valor.
  if (/\bdia\s+\d[^.!?]*\bdia\s+\d/i.test(text)) {
    const spokenNumbers = findNumberWords(text)
    const datedValue = (part: string) => {
      const date = findDate(part, today)
      if (!date || date.kind !== 'date') return false
      const withoutDate = part.slice(0, date.start) + ' ' + part.slice(date.end)
      return /\d/.test(normalizeNumberWords(withoutDate).text)
    }
    for (const join of text.matchAll(/(?:(?<!\d),\s*(?:e\s+)?|,\s+(?:e\s+)?|;\s*(?:e\s+)?|\s+e\s+)(?=\S)/gi)) {
      const end = join.index + join[0].length
      if (spokenNumbers.some(number => end > number.start && end < number.end)) continue
      const start = Math.max(...[...cuts].filter(cut => cut <= join.index))
      const left = text.slice(start, join.index)
      const right = text.slice(end).split(/[.!?;]\s+/)[0]
      if (!looksPast(left) && !/^\s*(?:(?:no|em)\s+)?dia\s+\d/i.test(left)) continue
      if (/\b(?:n[ãa]o|nem|se|talvez|ou)\b|\?/i.test(left + ' ' + right)) continue
      if (datedValue(left) && datedValue(right)) push(end)
    }
  }
  // Ditado sem pontuação: "fiz 20 reais gastei 40 ... furando o pneu foi
  // mais 30" contém fatos separados mesmo sem "e". Sem estes cortes o parser
  // escolhia um único valor e os demais desapareciam dentro da descrição.
  for (const m of text.matchAll(/\s+(?=(?:ganhei|recebi|gastei|paguei|fiz|furando|furou|furei|tocou)\b)/gi)) {
    const prefix = text.slice(0, m.index || 0)
    const fragment = prefix.slice(Math.max(...[...cuts].filter(cut => cut <= prefix.length)))
    if (driver && readIncomePlatformPrefix(fragment + text.slice(m.index), driver)) continue
    const date = /^(?:\s*(?:em|no|na)\s+)?\s*(?:dia\s+\d|\d{1,4}[/-])/i.test(fragment) ? findDate(fragment, today) : null
    const onlyDate = date && /^\s*(?:(?:em|no|na)\s*)?$/i.test(fragment.slice(0, date.start))
      && /^[\s,]*$/.test(fragment.slice(date.end))
    // Nunca deixe a negação no fragmento anterior: "não gastei" é uma unidade.
    // Nem a pergunta: "quanto gastei de alimentação" era cortado em "quanto" +
    // "gastei de alimentação", e nenhuma das metades tinha resposta.
    if (!onlyDate && /\d/.test(fragment) && !/(?<![\wÀ-ÿ])(?:e|dps|n[ãa]o|n|nunca|jamais|nem(?:\s+sequer)?|e\s+j[áa])\s*$/i.test(prefix)
      && !/\b(?:quanto|quantos|quantas|qual|quais|quando|onde|como|que)\b(?:\s+[^\s\d,;.!?]+){0,3}\s*$/i.test(prefix)) {
      push((m.index || 0) + m[0].length)
    }
  }
  // Pedido, corrida oferecida e gasto avulso após vírgula são proposições
  // próprias. A modalidade de uma não pode contaminar a outra.
  for (const m of text.matchAll(/[,;]\s*(?=(?:(?:minha|meu|a|o)\s+\w+\s+)?(?:pediu|pediram|tocou|furando|furou|furei)\b)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  if (!driver) {
    for (const m of text.matchAll(/(?:[,;]\s*(?:e\s+)?|\s+(?:e|mas)\s+)(?=(?:ainda\s+)?fiquei\s+devendo\b)/gi)) {
      const after = m.index + m[0].length
      const start = Math.max(...[...cuts].filter(cut => cut <= m.index))
      const paid = text.slice(start, m.index)
      const debt = text.slice(after).split(/[.!;]\s+/)[0]
      if (!looksLikeQuestion(paid) && !looksNegated(paid) && !debt.includes('?')
        && PAID_INVOICE_PART.test(normalizeNumberWords(paid).text)) push(after)
    }
  }
  for (const m of text.matchAll(/\s+e\s+(?=(?:(?:minha|meu|a|o)\s+\w+\s+)?(?:pediu|pediram|tocou|furando|furou|furei)\b)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  for (const m of text.matchAll(/\s+(?=(?:minha|meu|a|o)\s+\w+\s+(?:pediu|pediram|tocou)\b)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  // Depois de "quer dizer 45", "e 30 no pneu" é um segundo gasto — não
  // parte do valor corrigido. Não mexe em enumerações sem correção.
  for (const m of text.matchAll(/[,;]\s*e\s+(?=\d+(?:[.,]\d+)*\s+(?:no|na|de|em)\b)/gi)) {
    if (new RegExp(String.raw`${INTRA_CORRECTION}|[,;—–]\s*era\b`, 'i').test(text.slice(Math.max(0, (m.index || 0) - 70), m.index))) {
      push((m.index || 0) + m[0].length)
    }
  }
  for (const m of text.matchAll(/\s+e\s+(?=\d+(?:[.,]\d+)*\s+(?:no|na|de|em)\b)/gi)) {
    if (new RegExp(String.raw`${INTRA_CORRECTION}|[,;—–]\s*era\b`, 'i').test(text.slice(Math.max(0, (m.index || 0) - 70), m.index))) {
      push((m.index || 0) + m[0].length)
    }
  }
  // Dois DIAS na mesma mensagem: "ontem fiz 280 e hoje 320". Sem este corte a
  // frase virava uma cláusula só, a data do primeiro dia valia para tudo, e o
  // segundo dia era perdido em silêncio — o usuário achava que tinha lançado os
  // dois. Exige um número depois da palavra de dia: "trabalhei ontem e hoje"
  // não descreve dois lançamentos e não pode ser cortado.
  // O valor pode vir por extenso no ditado: "ontem fiz quinhentos e trinta e
  // hoje trezentos e dez". Só com dígito, o corte faltava no texto original e
  // a segunda metade se perdia.
  const temValorDepois = (from: number) => {
    const trecho = text.slice(from).split(/[,;.!?]/)[0]
    return /\d/.test(trecho) || findNumberWords(trecho).some(w => w.value >= 3)
  }
  for (const m of text.matchAll(/[,;]?\s+e\s+(?=(?:hoje|hj|ontem|anteontem|(?:depois\s+de\s+)?amanh[ãa])(?=\s|$))/gi)) {
    if (temValorDepois((m.index || 0) + m[0].length)) push((m.index || 0) + m[0].length)
  }
  // O mesmo com dia da semana: "terça entrei 200 na Uber E QUARTA 130 na 99",
  // "domingo não rodei, SEGUNDA fiz 300". Sem o corte, a segunda metade ficava
  // com o dia da primeira — os R$ 300 de segunda iam para o domingo.
  for (const m of text.matchAll(/(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?=(?:n[ao]\s+)?(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?(?!\s+(?:parcela|via|vez|casa|metade|quinzena|semana))(?![\p{L}\d]))/giu)) {
    const after = (m.index || 0) + m[0].length
    const antes = text.slice(0, m.index)
    if (/\b(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|hoje|hj|ontem|anteontem)\b/i.test(antes) && temValorDepois(after)) push(after)
  }
  // Ditado sem pontuação: "fiz 300 ONTEM ANTEONTEM 280". Um dia colado no outro,
  // com valor antes e depois, são dois relatos — o segundo valor sumia.
  for (const m of text.matchAll(/(?<![\p{L}\d])(?:hoje|hj|ontem|anteontem)\s+(?=(?:hoje|hj|ontem|anteontem)(?![\p{L}\d]))/giu)) {
    const after = (m.index || 0) + m[0].length
    const antes = text.slice(0, m.index)
    if ((/\d/.test(antes) || findNumberWords(antes).some(w => w.value >= 3)) && temValorDepois(after)) push(after)
  }
  // "...anteontem E 1750 da casa 2 NO DIA SEGUINTE": a segunda metade tem data
  // própria, relativa à primeira. Sem o corte, as duas ficavam com a mesma.
  for (const m of text.matchAll(/(?:[,;]\s*(?:e\s+)?|\s+e\s+)/gi)) {
    const after = (m.index || 0) + m[0].length
    const trecho = text.slice(after).split(/[,;.!?]|\s+e\s+/)[0]
    if (DIA_RELATIVO.test(trecho) && temValorDepois(after)) push(after)
  }
  // O mesmo com vírgula ("ontem 30 de lanche, anteontem 20 de padaria") e com
  // o dia DEPOIS de cada item ("30 de lanche ontem e 20 de padaria anteontem").
  // Sem o corte, o primeiro dia valia para tudo e a padaria entrava na data
  // errada. O segundo caso só corta quando CADA metade tem o seu dia: em "30 de
  // lanche e 20 de padaria ontem" o dia é dos dois.
  for (const m of text.matchAll(/[,;]\s*(?=(?:hoje|hj|ontem|anteontem)\b[^,;.!?]*\d)/gi)) {
    push((m.index || 0) + m[0].length)
  }
  const DIA = /\b(?:hoje|hj|ontem|anteontem|dia\s+\d{1,2})\b/i
  for (const m of text.matchAll(new RegExp(String.raw`\s+e\s+(?=\d|${REFUEL_KIND}\s+${RECORD_NUMBER})`, 'gi'))) {
    const antes = text.slice(0, m.index || 0)
    const after = (m.index || 0) + m[0].length
    const tail = text.slice(after)
    const depois = tail.split(/[;!?]|(?<!\d)[,.]|[,.](?!\d)|\s+e\s+/i)[0]
    if (DIA.test(antes.split(/[;!?]|(?<!\d)[,.]|[,.](?!\d)/).pop() || '') && DIA.test(depois)) push(after)
    // A natureza de cada valor deve ser lida antes da categoria da receita.
    const left = antes.split(/[.;!?]\s+/).pop()?.trim() || ''
    const right = tail.split(/[;!?]|[,.](?!\d)|\s+e\s+/i)[0]
    if (INCOMING_CASH.test(left) && CASH_LIST_ITEM.test(right) && (inflowGuard(left) || inflowGuard(right, true))) push(after)
  }
  // Conector explícito começando uma nova ideia — só quando um verbo de comando
  // vem logo depois. Sem essa exigência, "gastei 190 reais DEPOIS comprando
  // cimento" era cortado no meio e a descrição se perdia.
  for (const m of text.matchAll(new RegExp(String.raw`[,;]?\s+${CONNECTORS}(?=(?:${COMMAND_VERBS})\b)`, 'gi'))) {
    push((m.index || 0) + m[0].length)
  }
  // Um gasto ou ganho realizado pode anteceder uma pergunta sobre outra corrida.
  for (const m of text.matchAll(/(?:,\s*(?:e\s+)?|\s+(?:e|mas)\s+)(?=\p{L})/giu)) {
    const after = m.index + m[0].length
    const left = text.slice(0, m.index).split(/[.!?;]\s+/).pop() || ''
    const right = text.slice(after).split(/[.!?;]\s+/)[0]
    if (!looksPast(left)) continue
    const requestsEvaluation = RIDE_EVALUATION_REQUEST.test(right) || RIDE_COMPARISON_REQUEST.test(right)
    if (RIDE_CONDITIONAL.test(right)
      || (requestsEvaluation && (PROSPECTIVE_RIDE.test(right) || (NEXT_RIDE_DISTANCE.test(right) && /\bcorrida\b/i.test(left))
        || (RIDE_COMPARISON_REQUEST.test(right) && /\bcorridas?\b/i.test(right))))) push(after)
  }
  // Em uma enumeração, “mercado 55, farmácia 21” pode usar o verbo que
  // abriu a frase. Cada par precisa ter valor e destino próprios.
  for (const m of text.matchAll(/(?:,\s*(?:e\s+)?|\s+e\s+)(?=\p{L})/giu)) {
    const after = m.index + m[0].length
    const left = text.slice(0, m.index).split(/[.!?;]\s+/).pop() || ''
    const right = text.slice(after).split(/[!?;]|,(?!\d)|\s+e\s+/i)[0]
    if (PIX_REQUEST.test(left) && PIX_CONTEXT_HEAD.test(right)) push(after)
    if (!looksPast(left) || looksLikeQuestion(left) || looksNegated(left)) continue
    const platformPrefix = readIncomePlatformPrefix(right, driver)
    if (driver && platformPrefix) cuts.delete(after + platformPrefix[0].length)
    if (cashPair(normalizeNumberWords(right).text) || platformPrefix
      || /^(?:o\s+)?(?:sal[áa]rio|freela|freelance|comiss[ãa]o)\s+(?:entrou|caiu|pingou)\s+(?:r\$\s*)?\d/i.test(right)
      || thirdPartyReference(right) || REFUND_VERB.test(right.slice(0, 55)) || RECIPIENT_OF_PAYMENT.test(right.slice(0, 55))) push(after)
  }
  // O verbo seguinte pode estar ilegível. Quando há outro valor seguido de
  // uma origem explícita, a fonte à direita não pertence ao primeiro relato.
  for (const m of text.matchAll(/[,;]?\s+e\s+(?=(?:(?:[nñ]|n[ãa]o|nem)\s+)?[\p{L}\p{M}]{4,}\s+(?:r\$\s*)?\d+(?:[.,]\d+)*\s+d[ao]s?\s)/giu)) {
    const after = m.index + m[0].length
    const start = Math.max(...[...cuts].filter(cut => cut <= m.index))
    const tail = text.slice(after).split(/[,;!?]|\s+e\s+/i)[0]
    if (looksPast(text.slice(start, m.index)) && extractOrigins(tail).length) push(after)
  }
  // "mas", "porém" e "só que" separam registro de pergunta.
  for (const m of text.matchAll(/[,;]?\s+(?:mas|por[ée]m|s[óo]\s+que)\s+/gi)) {
    const after = (m.index || 0) + m[0].length
    const prior = text.slice(Math.max(...[...cuts].filter(cut => cut <= m.index)), m.index)
    if (/^(?:sem|tirando|exceto)\b/i.test(text.slice(after)) && looksLikeQuestion(prior)) continue
    push(after)
  }
  // Palavra interrogativa começando uma pergunta colada ao registro:
  // "gastei 80 de mercado QUANTO sobrou" — sem este corte a pergunta virava
  // parte da descrição ("Mercado quanto") e nunca era respondida.
  // "Como foi" também: "hj deu 300 uber como foi" ficava uma frase só, e o
  // registro sumia em "não tenho certeza do que registrar".
  for (const m of text.matchAll(/\s+(?=(?:e\s+)?(?:(?:quanto|quantos|quantas|qual|quais|quando)\b|como\s+(?:foi|t[aá]|est[aá]|ficou)(?![\wà-ú])))/gi)) {
    // O espaço entre "e" e "quanto" não é outro corte: o "e" ficava sozinho.
    if (/(?<![\wÀ-ÿ])e$/i.test(text.slice(0, m.index || 0))) continue
    const prior = expandWeekdayAlternatives(text.slice(Math.max(...[...cuts].filter(cut => cut <= m.index)), m.index))
    if (/^\s*(?:me\s+)?(?:lembra|diz|fala|conta|mostra)\s*$/i.test(prior)) continue
    // "Minha dívida tá EM quanto?", "foi DE quanto?": a palavra interrogativa
    // é objeto da preposição, e a frase é UMA pergunta. Cortada, "quanto?"
    // sozinho era respondido com o resumo dos cartões.
    if (/(?<![\wÀ-ÿ])(?:em|de|do|da|por|pra|pro|para|com|at[ée]|no|na|a)\s*$/i.test(prior)) continue
    // "E ontem, como foi?": o dia sozinho é o assunto da pergunta. Cortado, o
    // "como foi?" ficava sem dia e respondia sobre HOJE.
    if (/^\s*(?:e\s+)?(?:(?:no|na)\s+)?(?:hoje|hj|ontem|anteontem|domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado)(?:[-\s]feira)?\s*[,;]?\s*$/i.test(prior)) continue
    const dates = /\bou\b/i.test(prior) ? alternativeDates(prior, datesMentioned(prior, today)) : undefined
    if (dates && /^\s*(?:(?:no|na|em)\s*)?[,; ]*$/i.test(prior.slice(0, dates.start) + prior.slice(dates.end))) continue
    push((m.index || 0) + m[0].length)
  }
  // Marcador de correção dentro da própria mensagem.
  for (const m of text.matchAll(new RegExp(String.raw`\s+(${INTRA_CORRECTION})`, 'gi'))) {
    push((m.index || 0) + m[0].length - m[1].length)
  }
  for (const m of text.matchAll(/[,;—–]\s*(?=era\b)/gi)) push((m.index || 0) + m[0].length)

  // "Sexta fiz 300, SÁBADO fiz 350": o dia que abre a segunda metade é dela.
  // O corte antes do verbo deixava "sábado" na primeira metade, e os 350
  // herdavam a sexta. O corte vai para ANTES do dia, e o de antes do verbo sai.
  const DIA_QUE_ABRE = String.raw`(?:(?:n[ao]\s+)?(?:segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?(?:\s+(?:passad[ao]|retrasad[ao]))?|ontem|anteontem|hoje|hj)`
  const proximoRelato = new RegExp(String.raw`(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?<day>${DIA_QUE_ABRE})\s+(?=(?:${COMMAND_VERBS})\b|${RECORD_NUMBER})`, 'gi')
  for (const m of text.matchAll(proximoRelato)) {
    const before = text.slice(0, m.index)
    const after = m.index + m[0].length
    if (!/\d/.test(before) || (/^(?:r\$\s*)?\d/i.test(text.slice(after)) && !looksPast(before))) continue
    const dayStart = m.index + m[0].indexOf(m.groups.day)
    if (inside(dayStart)) continue
    push(dayStart)
    cuts.delete(after)
  }

  // "Ontem paguei 10 hoje paguei 20": o novo dia pode abrir o próximo
  // relato sem vírgula. Exige dois dias explícitos e um fato em cada parte.
  if (driver && (text.match(DATE_MARKER)?.length ?? 0) > 1) {
    const dates = findAllDates(text, today)
    for (let i = 1; i < dates.length; i++) {
      const previous = dates[i - 1]
      const next = dates[i]
      if (previous.kind !== 'date' || next.kind !== 'date' || previous.date === next.date || inside(next.start)) continue
      const verb = text.slice(next.end).match(DATE_BEFORE_REPORT_VERB)
      if (!verb) continue
      const start = Math.max(...[...cuts].filter(cut => cut <= next.start))
      if (previous.start < start) continue
      const left = text.slice(start, next.start)
      if (!looksPast(left) || looksLikeQuestion(left) || looksNegated(left, driver)
        || readPaidBillReference(text.slice(start, next.end), today)) continue
      const withoutDate = text.slice(start, previous.start) + ' ' + text.slice(previous.end, next.start)
      if (!/\d/.test(withoutDate) && !findNumberWords(withoutDate).length) continue
      push(next.start)
      for (const cut of cuts) {
        if (cut > next.start && cut < next.end + verb[0].length) cuts.delete(cut)
      }
    }
  }

  const sorted = [...cuts].sort((a, b) => a - b)
  const out: { text: string; start: number; end: number }[] = []
  let start = sorted[0]
  for (let i = 0; i < sorted.length; i++) {
    const end = i + 1 < sorted.length ? sorted[i + 1] : text.length
    const slice = text.slice(start, end)
    // O contexto em "ontem às 20h gastei..." qualifica o fato seguinte.
    if (i + 1 < sorted.length && looksPast(text.slice(end, sorted[i + 2] ?? text.length))) {
      const clock = spokenClock(slice)
      if (clock.time || clock.invalid || clock.range) {
        let context = clock.remaining
        for (const date of findAllDates(context, today).reverse()) context = context.slice(0, date.start) + context.slice(date.end)
        if (!context.replace(/\b(?:agora\s+(?:h?[áa]\s+)?pouco|h[áa]\s+pouco|agorinha)\b/gi, '').replace(/[\s,]+/g, '')) continue
      }
    }
    if (slice.trim()) out.push({ text: slice.trim(), start, end })
    start = end
  }
  return out.length ? out : [{ text: text.trim(), start: 0, end: text.length }]
}

// ---------------------------------------------------------------------------
// Origem explícita — nunca inferida
// ---------------------------------------------------------------------------

/** Substantivos que, seguidos de identificador, são fonte e não descrição. */
const ORIGIN_NOUNS = 'casa|cliente|empresa|loja|apart(?:amento)?|kitnet|kitinete|sala|ponto|unidade|obra|inquilin[oa]|contrato'

/**
 * TODAS as origens explícitas do trecho, com posição. Dois sinais são aceitos,
 * e nenhum deles é dedução:
 *   1. "da Casa 1", "do Cliente João" — substantivo de fonte + identificador;
 *   2. "da Empresa X" com Inicial Maiúscula no original (nome próprio).
 * "gastei 190 de cimento" nunca vira origem: "cimento" não é nome próprio nem
 * substantivo de fonte.
 */
export function extractOrigins(originalClause: string): { value: string; at: number; end: number }[] {
  const out: { value: string; at: number; end: number }[] = []
  const taken: [number, number][] = []
  const add = (v: string, start: number, end: number) => {
    if (taken.some(([a, b]) => start < b && end > a)) return
    if (/\b(?:na|em)\s+(?:uma\s+)?conta\s*$/i.test(originalClause.slice(0, start))) return
    if (/^(?:uber|99|in\s*driver?)(?:\s+\d+(?:[.,]\d+)?)?$/i.test(v.trim())) return // plataforma é descrição, e o número depois dela é o valor
    taken.push([start, end])
    out.push({ value: v.replace(/\s+/g, ' ').trim(), at: start, end })
  }

  // O identificador pode vir ligado por preposição: "kitnet DO fundo", "casa DO
  // meio", "loja DE roupas". Sem aceitar esse conector o casamento parava na
  // própria preposição e a origem virava "kitnet do" — um nome truncado que
  // ainda por cima não bate com a grafia guardada no histórico, fazendo o mesmo
  // imóvel existir duas vezes.
  // "Casa da DONA Maria": o pronome de tratamento não é o nome — parar nele
  // gravava a origem "casa da dona".
  for (const m of originalClause.matchAll(new RegExp(String.raw`\bd[ao]s?\s+((?:${ORIGIN_NOUNS})\s+(?:d[aeo]s?\s+)?(?:(?:dona|seu|sr|sra|dr|dra)\.?\s+)?(?!(?:que|onde|aonde)(?![\wçãõáéíóúâê]))[\wçãõáéíóúâê\d]+)`, 'gi'))) {
    if (m.index !== undefined) add(m[1], m.index, m.index + m[0].length)
  }
  // "Material NA casa 1", "tinta PRA casa 2": o imóvel com identificador é a
  // fonte do gasto. Só com número ou nome próprio — "na casa da minha mãe" e
  // "pra casa" sozinhos não são origem nenhuma.
  for (const m of originalClause.matchAll(/\b(?:n[ao]s?|pr[ao]|para\s+[ao])\s+((?:[cC]asa|[aA]partamento|[aA]pto|[kK]itnet|[kK]itinete|[lL]oja|[sS]ala|[iI]m[óo]vel)\s+(?:\d{1,3}|[A-ZÀ-Ý][\wçãõáéíóúâê]+))(?![\wçãõáéíóúâê])/g)) {
    // "Uma corrida PRA Casa 2" é o destino da viagem, não a fonte.
    if (m.index !== undefined && !/\b(?:corridas?|viagens?|entregas?|fretes?|carretos?|levei|deixei|busquei)\b[^,.;]*$/i.test(originalClause.slice(0, m.index))) add(m[1], m.index, m.index + m[0].length)
  }
  // A fonte como SUJEITO de quem pagou: "a Casa 1 pagou 1800".
  for (const m of originalClause.matchAll(new RegExp(String.raw`^\s*(?:[aA]|[oO])\s+((?:[cC]asa|[kK]itnet|[aA]partamento|[aA]pto|[lL]oja|[sS]ala)\s+[\wçãõáéíóúâê\d]+|[cC]liente\s+[A-ZÀ-Ý][\wçãõáéíóúâê]+)(?=\s+(?:j[áa]\s+)?(?:me\s+)?pag(?:ou|aram)\b)`, 'g'))) {
    if (m.index !== undefined) add(m[1], m.index, m.index + m[0].length)
  }
  for (const m of originalClause.matchAll(
    /\bd[ao]s?\s+((?:[A-ZÀ-ÖØ-Þ][\wçãõáéíóúâêô]+)(?:\s+(?:[A-ZÀ-ÖØ-Þ][\wçãõáéíóúâêô]+|\d+))*)/g,
  )) {
    if (m.index !== undefined) add(m[1], m.index, m.index + m[0].length)
  }
  return out.sort((a, b) => a.at - b.at)
}

function owedReply(text: string): string {
  const quem = text.match(/^\s*(?:(?:a|o)\s+)?(?:cliente\s+)?([\p{L}][\p{L}'’-]+)\s+(?:ficou|t[áa]|est[áa]|continua|vai|me|pendurou|deixou)/iu)?.[1]
    || text.match(/(?<![\p{L}])(?:n[ao]|d[ao]|pr[ao])\s+(\p{Lu}[\p{L}'’-]+)/u)?.[1]
  const nome = quem && spokenPayerName(quem)
  const valor = text.match(/\d+(?:[.,]\d+)*/)?.[0]
  const exemplo = nome ? `"${nome} pagou${valor ? ` ${valor}` : ''}"` : `"recebi${valor ? ` ${valor}` : ''}"`
  return `Não registrei nada: esse dinheiro ainda não entrou. Quando ${nome || 'a pessoa'} pagar, diga ${exemplo} que eu lanço a entrada.`
}

/** Compatibilidade: a primeira origem do trecho. */
export const extractOrigin = (t: string): string | undefined => extractOrigins(t)[0]?.value

const SPOKEN_PAYER_END = /\s+(?:onde|aonde|que\s+eu|em\s+que|ontem|anteontem|hoje|amanh[ãa]|agora|cedo|tarde|noite|[àa]s|j[áa]|via|por|pra|para|pelo|pela|porque|mas|depois|viu|mesmo|certo|na\s+conta|no\s+banco|no\s+pix|em\s+dinheiro|e\s+(?:mais|\d|eu|paguei|gastei|recebi|ganhei|trabalhei|rodei)|d[ao]\s+(?:aluguel|sal[áa]rio|freela))\b|[;,!?]/i
const NON_NAME = /^(?:minh[ao]|meu|noss[ao]|seu|su[ao]|a|o|os|as|ele|ela|eles|elas|alguem|ninguem|nada|quem|todo|toda|um|uma|me|nos|banco|pix|conta|cartao|credito|debito|bolso|reembolso|estorno|emprestimo|financiamento|reserva|extrato|total|agora|hoje|ontem|ontm|anteontem|dinheiro|pagamento|saldo|trabalho|dia|mes|semana|ano|cliente|empresa|patrao|inquilino|cobra[nd][co]a?)$/

/** Nome dito junto a uma indicação explícita de quem pagou. */
export function spokenPayerName(text?: string): string | undefined {
  const name = text?.trim().split(SPOKEN_PAYER_END, 1)[0].trim().replace(/[.]+$/, '').replace(/\s+e$/i, '')
  if (!name || !/^[\p{L}\p{M}][\p{L}\p{M}'’\-]+(?:\s+(?:(?:d[aeo]s?)\s+)?[\p{L}\p{M}][\p{L}\p{M}'’\-]+){0,2}$/iu.test(name)) return undefined
  const first = normalizeName(name).split(' ')[0]
  if (NON_NAME.test(first) || guessCategory(first, 'income')) return undefined
  return name.replace(/(^|\s)([\p{L}\p{M}'’\-]+)/gu, (_word, space: string, token: string) =>
    space + (space && /^d[aeo]s?$/i.test(token) ? token.toLowerCase() : sentenceCase(token)))
}

const DEFERRED_SALON_SERVICE = /\b(?:ficou\s+de\s+(?:me\s+)?pagar|ficou\s+(?:me\s+)?devendo|(?:disse|falou)\s+que\s+(?:ia|iria|vai)\s+(?:me\s+)?pagar|(?:ia|iria|prometeu)\s+(?:me\s+)?pagar)\b/iu
const SETTLED_SALON_SERVICE = /\b(?:atendi|cilios|unhas?|sobrancelhas?|extensao|alongamento|manicures?|pedicures?|atendimentos?)\b/u
const SALON_RECEIPT_NAME = String.raw`[\p{L}][\p{L}\p{M}'’-]*(?:\s+[\p{L}][\p{L}\p{M}'’-]*){0,2}?`
const SALON_RECEIPT_VERB = String.raw`(?:recebi|entrou|caiu|(?:(?:a|o)\s+)?(?:(?<payer>${SALON_RECEIPT_NAME})\s+)?(?:me\s+)?(?:pagou|depositou|transferiu))`
const SALON_RECEIPT_JOIN = new RegExp(String.raw`\s*(?:[,;]\s*)?\b(?:mas|por[ée]m|e)\s+(?=${SALON_RECEIPT_VERB}\b)`, 'iu')
const SALON_RECEIPT_AFTER = /(?:[,;.!]\s*(?:e\s+)?|\s+e\s+)(?=(?:paguei|gastei|comprei|vendi|atendi|recebi|quanto|qnto|qto|qual|quais)\b)/iu
const SALON_NEW_SERVICE = /(?:[,;.!]\s*(?:e\s+)?|\s+e\s+)(?=(?:(?:hoje|hj|ontem|anteontem|eu)\s+){0,3}(?:fiz|atendi)\b)/giu
const SALON_SETTLEMENT = new RegExp(String.raw`^${SALON_RECEIPT_VERB}\s+(?:(?<firstDate>hoje|hj|ontem|anteontem)\s+)?(?:(?:s[oó]|apenas|somente)\s+)?(?:r\$\s*)?(?<amount>\d+(?:[.,]\d+)*)(?![\d.,]\d)(?:\s+reais?)?\s*(?<detail>.*)$`, 'iu')
const SALON_SERVICE_OWNER = new RegExp(String.raw`\b(?:d[ao]|n[ao])\s+(${SALON_RECEIPT_NAME})$`, 'iu')
const SALON_ATTENDED_OWNER = new RegExp(String.raw`^(?:eu\s+)?atendi\s+(?:(?:a|o)\s+)?(${SALON_RECEIPT_NAME})(?:\s+(?:n[ao]|pel[ao])\s+|$)`, 'iu')

/** Resolve a promessa e o pagamento do mesmo atendimento antes de separar as cláusulas. */
export function readSettledSalonService(input: string, today: string): { text?: string; note?: string } | undefined {
  const promise = input.match(DEFERRED_SALON_SERVICE)
  if (!promise || /^\s*(?:se|caso|supondo)\b/i.test(input)) return undefined
  const head = input.slice(0, promise.index)
  const beforeService = [...head.matchAll(SALON_NEW_SERVICE)].pop()
  if (beforeService) {
    const at = beforeService.index || 0
    const rewritten = readSettledSalonService(input.slice(at + beforeService[0].length), today)
    return rewritten ? { ...rewritten, text: [input.slice(0, at).trim(), rewritten.text].filter(Boolean).join('; ') } : undefined
  }
  if (/\b(?:paguei|gastei|comprei|vendi|recebi|entrou|caiu)\b/i.test(head)) return undefined
  const afterPromise = input.slice((promise.index || 0) + promise[0].length)
  const join = afterPromise.match(SALON_RECEIPT_JOIN)
  if (!join) return undefined
  const prior = input.slice(0, (promise.index || 0) + promise[0].length + (join.index || 0))
  if (!SETTLED_SALON_SERVICE.test(normalizeName(prior)) || prior.includes('?')) return undefined
  const body = afterPromise.slice((join.index || 0) + join[0].length)
  const next = body.match(SALON_RECEIPT_AFTER)
  const rest = next ? body.slice((next.index || 0) + next[0].length).trim() : ''
  const receiptText = body.slice(0, next?.index).trim().replace(/[.!]+$/, '')
  if (receiptText.includes('?')) return undefined
  const actual = normalizeNumberWords(receiptText).text.match(SALON_SETTLEMENT)?.groups
  if (!actual || !(parseMoney(actual.amount) > 0)) return undefined
  const detail = normalizeName(actual.detail)
  if (/\b(?:n[ao]\s+(?:conta|pix)\s+d[ao]|(?:pra|para)\s+outr[ao])\b/.test(detail)) {
    return { text: rest || undefined, note: 'O pagamento foi descrito na conta de outra pessoa. Diga se algum valor entrou no seu caixa.' }
  }
  const suffix = actual.detail.replace(/\b(?:(?:no|via|pelo)\s+pix|em\s+dinheiro|na\s+minha\s+conta)\b/gi, '').trim()
  const date = suffix ? findDate(suffix, today) : null
  if (suffix && (!date || date.start !== 0 || date.end !== suffix.length)) return undefined
  if (actual.firstDate && suffix && normalizeName(actual.firstDate) !== normalizeName(suffix)) return undefined
  const service = normalizeNumberWords(head.trim()).text
    .replace(/\s*(?:[,;]\s*)?(?:(?:e\s+)?(?:ela|ele|a\s+cliente|o\s+cliente))?[,;\s]*$/i, '')
    .replace(/\b(?:hoje|hj|ontem|anteontem)\b/gi, ' ')
    .replace(/\s+(?:(?:por|de|a)\s+)?(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?\s*$/i, '').trim()
  const named = service.match(SALON_ATTENDED_OWNER)?.[1] || service.match(SALON_SERVICE_OWNER)?.[1]
  const customer = named && !isSalonCount(named) ? spokenPayerName(named) : undefined
  const payer = spokenPayerName(actual.payer)
  if (customer && payer && normalizeName(customer) !== normalizeName(payer)) return undefined
  const origin = payer || customer
  const when = actual.firstDate || suffix
  const payment = origin ? `${origin} me pagou ${actual.amount} pelo atendimento` : `atendi por ${actual.amount}`
  return { text: [[when, payment].filter(Boolean).join(' '), rest].filter(Boolean).join('; ') }
}

export function explicitSpokenPayer(text: string): string | undefined {
  return spokenPayerName(text.trim().match(/^d[ao]\s+(.+)$/i)?.[1])
}

function payerAfterAmount(text: string): string | undefined {
  const tail = text.match(/^\d+(?:[.,]\d+)*(?:\s+(?:reais?|contos?|pila))?(?:\s+(?:de|por|via|no|pelo)\s+pix)?\s+(d[ao]\s+.+)$/i)?.[1]
  return tail ? explicitSpokenPayer(tail) : undefined
}

// ---------------------------------------------------------------------------
// Futuro referido por outra cláusula
// ---------------------------------------------------------------------------

const MOVIMENTO_REFERIVEL = new Set(['income', 'expense', 'saving'])
const ARTIGO_REF = '(?:a|o|as|os|da|do|na|no|pela|pelo)'
const escapa = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Como a cláusula futura pode chamar este lançamento: origem inteira, o identificador dela, ou a descrição. */
function nomesDe(a: ParsedAction): RegExp[] {
  const out: RegExp[] = []
  const origem = normalizeName(String((a as any).origin || ''))
  if (origem) {
    out.push(new RegExp(String.raw`\b${escapa(origem)}\b`))
    const ultimo = origem.split(' ').pop()!
    if (ultimo && ultimo !== origem) out.push(new RegExp(String.raw`\b${ARTIGO_REF}\s+${escapa(ultimo)}\b`))
  }
  const desc = normalizeName(String((a as any).description || ''))
  if (desc && desc.split(' ').length <= 2) out.push(new RegExp(String.raw`\b${ARTIGO_REF}\s+${escapa(desc)}\b`))
  return out
}

function moveFuturoReferido(clauses: AnalyzedClause[], today: string): void {
  for (let i = 1; i < clauses.length; i++) {
    const c = clauses[i]
    if (c.actions.length || c.temporal?.actions?.length) continue
    if (c.intent === 'question' || c.intent === 'conversation' || looksNegated(c.text)) continue
    const futura = findAllDates(c.text, today).find(isFutureDate)
    const intencao = !looksPast(c.text) ? c.text.match(INTENCAO) : null
    if (!futura && !intencao) continue

    const texto = normalizeName(c.text)
    const movidas: ParsedAction[] = []
    for (let j = 0; j < i; j++) {
      const e = clauses[j]
      const ficam: ParsedAction[] = []
      for (const a of e.actions) {
        if (MOVIMENTO_REFERIVEL.has(a.kind) && nomesDe(a).some(re => re.test(texto))) movidas.push(a)
        else ficam.push(a)
      }
      if (ficam.length !== e.actions.length) e.actions = ficam
    }
    if (!movidas.length) continue

    const sinal: TemporalSignal = c.temporal?.kind === 'future'
      ? c.temporal
      : futura
        ? { kind: 'future', text: futura.text, label: futura.label, date: futura.date, relative: futura.relative, imprecise: futura.imprecise, actions: [] }
        : { kind: 'future', text: intencao![0], label: intencao![0], imprecise: true, actions: [] }
    sinal.actions = [...sinal.actions, ...movidas]
    // Sem verbo no passado na cláusula futura, é o plano declarado.
    if (looksPast(c.text)) sinal.conflict = true
    else sinal.plan = true
    c.temporal = sinal
    c.intent = 'record'
    c.handled = true
    // A cláusula de onde o lançamento saiu não ficou "não entendida": o que ela
    // dizia foi lido, só que é futuro.
    for (let j = 0; j < i; j++) {
      const e = clauses[j]
      if (!e.actions.length && e.intent === 'record' && !e.temporal) { e.temporal = sinal; e.handled = true }
    }
  }
}

// ---------------------------------------------------------------------------
// Análise
// ---------------------------------------------------------------------------

const DATABLE = new Set(['income', 'expense', 'saving', 'work', 'fuel', 'maintenance', 'card-payment', 'card-purchase'])
const ORIGINABLE = new Set(['income', 'expense'])

// Predicados explícitos: sob `strict: false` o TypeScript não estreita união
// discriminada dentro de `find()` sem eles (ver CLAUDE.md, regra 24).
const isFutureDate = (d: DateResolution): d is Extract<DateResolution, { kind: 'future' }> => d.kind === 'future'
const isPeriodDate = (d: DateResolution): d is Extract<DateResolution, { kind: 'period' }> => d.kind === 'period'
const isInvalidDate = (d: DateResolution): d is Extract<DateResolution, { kind: 'invalid' }> => d.kind === 'invalid'
const isRelativeFuture = (d: DateResolution): boolean => isFutureDate(d) && d.relative === true

let seq = 0
const clauseId = () => `c${++seq}`

/**
 * Onde, no texto, está escrito o valor desta ação. Serve para ligar cada
 * lançamento à origem que o usuário citou logo depois dele.
 * Devolve -1 quando o valor não aparece de forma reconhecível.
 */
function amountPosition(text: string, amount: number | undefined, occurrence = 0, dates: DateResolution[] = []): number {
  if (!(amount > 0)) return -1
  // Persegue a ocorrência do valor, inclusive quando valores iguais foram
  // escritos de formas diferentes (R$ 120,50 e R$ 120,5).
  const matches = [...text.matchAll(/(?<![\d.,-])\d+(?:[.,]\d+)*(?!\d|[.,]\d)/g)].flatMap(m => {
    const at = m.index
    if (Math.abs(parseMoney(m[0]) - amount) >= 0.005 || dates.some(d => at >= d.start && at < d.end)) return []
    const before = text.slice(0, at)
    const after = text.slice(at + m[0].length)
    if (m[0] === '99' && /\b(?:da|na|pela|via)\s*$/i.test(before)
      && !/^\s*(?:reais?|contos?|pila)\b/i.test(after)) return []
    return [at]
  })
  return matches[occurrence] ?? matches[matches.length - 1] ?? -1
}

/** Primeiro valor monetário de um trecho — usado só pela correção intramensagem. */
function parseFirstAmount(text: string): number {
  const m = text.match(/(\d+(?:[.,]\d+)*)/)
  return m ? parseMoney(m[1]) : NaN
}

const PIX_INFLOW_HEAD = String.raw`(?:(?:eu|j[áa])\s+){0,2}(?:recebi|(?:me|nos)\s+(?:${PIX_INCOMING}))`
const PIX_AMOUNT_BOUND = String.raw`(?:(quase|mais\s+de|menos\s+de|pelo\s+menos|no\s+m[áa]ximo)\s+)?(${CASH_PAIR_VALUE})(?!\d|[.,]\d)`
const RECEIVED_BY_PIX = [
  new RegExp(String.raw`^${PIX_INFLOW_HEAD}\s+(?:(?:um|o)\s+)?pix\s+(?:(?:de|no\s+valor\s+de)\s+)?${PIX_AMOUNT_BOUND}`, 'i'),
  new RegExp(String.raw`^${PIX_INFLOW_HEAD}\s+${PIX_AMOUNT_BOUND}\s+(?:reais\s+)?(?:via|por|no|pelo|de|em)\s+pix\b`, 'i'),
]
const PAID_TO_ME = new RegExp(String.raw`^(?:me|nos)\s+(?:pagou|pagaram|${PIX_INCOMING}|${GAVE_TO_ME})\s+${PIX_AMOUNT_BOUND}`, 'i')

function actualPayer(text: string): { body: string; origin?: string } {
  const verb = text.match(RECIPIENT_OF_PAYMENT)
  if (!verb?.index) return { body: text }
  const subject = text.slice(0, verb.index).trim().replace(/^(?:o|a|meu|minha|nosso|nossa)\s+/i, '')
  const generic = subject.match(/^(cliente|patr[ãa]o|empresa|inquilin[oa]|m[ãa]e|pai|irm[ãa]o|irm[ãa]|sogr[ao]|ti[ao]|av[óô]|v[óô]|filh[ao]|espos[ao]|marido|namorad[ao]|amig[ao]|vizinh[ao]|chefe)(?:\s+(.*))?$/iu)
  if (generic) {
    const label = /^\d+$/.test(generic[2] || '') ? generic[2] : spokenPayerName(generic[2])
    return { body: text.slice(verb.index), origin: label ? `${cleanDescription(generic[1])} ${label}` : undefined }
  }
  const origin = spokenPayerName(subject)
  if (origin) return { body: text.slice(verb.index), origin }
  return { body: text }
}

const RECEIPT_PAYER_BEFORE_AMOUNT = new RegExp(
  String.raw`^(?:eu\s+)?recebi\s+(d[ao]\s+\p{L}[\p{L}\p{M}'’ -]{0,44}?)\s+(${CASH_PAIR_VALUE})(?![\d.,])(?:\s+reais?)?\s+((?:pela|pelo|por)\s+.+)$`, 'iu',
)

function payerBeforeAmount(text: string): string {
  const receipt = text.match(RECEIPT_PAYER_BEFORE_AMOUNT)
  if (!receipt) return text
  const name = explicitSpokenPayer(receipt[1])
  return name ? `${name} me pagou ${receipt[2]} ${receipt[3]}` : text
}

function spokenPixPaid(text: string): string {
  return text.replace(/\b(?:(n[ãa]o|nem|nunca|n)\s+)?me\s+fez\s+(?=(?:um|o)\s+pix\b)/i,
    (spoken, denied) => denied ? spoken : 'me mandou ')
}

function readReceivedPayment(text: string): { action: IncomeAction; uncertain: boolean; creditSource: boolean; pix: boolean } | undefined {
  const payer = actualPayer(text)
  const viaPix = RECEIVED_BY_PIX.map(re => payer.body.match(re)).find(Boolean)
  const received = viaPix || payer.body.match(PAID_TO_ME)
  const amount = received ? parseFirstAmount(received[2]) : NaN
  if (!(amount > 0)) return undefined
  const tail = payer.body.slice(received[0].length).trim()
  // "O carro me deu 200 DE PREJUÍZO": o "me deu" é de prejuízo, não de dinheiro.
  if (/^(?:reais\s+)?de\s+(?:preju[ií]zo|despesa|gasto|multa|trabalho|dor\s+de\s+cabe[çc]a|problema)/i.test(tail)) return undefined
  const uncertainty = /^(?:[,\s]*ou\s+(?:talvez\s+)?(?:r\$\s*)?\d|e\s+(?:poucos?|uns\s+(?:quebrados|trocados|centavos)|alguns\s+centavos)\b)/i.test(tail)
  const detail = tail.split(/(?:^|\s+)(?:e\s+(?:mais\s+)?|mais\s+)(?=(?:r\$\s*)?\d)/i)[0]
  const source = extractOrigins(detail)[0]?.value || detail.match(/^de\s+([\p{Lu}][\p{L}\p{M}]+(?:\s+[\p{Lu}][\p{L}\p{M}]+)*)/u)?.[1] || payer.origin
  const incomeType = /\b(?:sal[áa]rio|aluguel|freela|freelance|comiss[ãa]o|vendas?|corridas?|uber|indrive|da\s+99)\b/i.test(detail)
    ? guessCategory(detail, 'income') : undefined
  const isRefund = /\breembolso\b/i.test(detail)
  // "O inDrive me pagou 80": o app como quem pagou é repasse de corrida, com
  // a plataforma na descrição, como "a Uber me pagou 80".
  const app = !isRefund && !viaPix && source && /^(?:uber|99|in\s*driver?)$/i.test(source.trim()) ? source.trim() : undefined
  if (app) {
    const description = /^uber$/i.test(app) ? 'Uber' : app === '99' ? '99' : 'inDrive'
    return { action: { kind: 'income', amount, category: 'corridas', description }, uncertain: !!received[1] || uncertainty, creditSource: false, pix: false }
  }
  return {
    action: { kind: 'income', amount, category: isRefund ? 'outros-in' : incomeType || 'outros-in',
      description: isRefund ? 'Reembolso' : viaPix ? 'Pix recebido'
        : new RegExp(String.raw`^(?:me|nos)\s+(?:${GAVE_TO_ME})\b`, 'i').test(payer.body) ? 'Dinheiro recebido'
          : new RegExp(String.raw`^(?:me|nos)\s+(?:${PIX_INCOMING})\b`, 'i').test(payer.body) ? 'Transferência recebida'
            : 'Pagamento recebido', ...(source ? { origin: source } : {}) },
    uncertain: !!received[1] || uncertainty,
    creditSource: /\b(?:do\s+cart[ãa]o|limite\s+do\s+cart[ãa]o|no\s+cr[ée]dito|empr[ée]stimo)\b/i.test(detail),
    pix: !!viaPix,
  }
}

export function financialEventActions(event: FinancialEvent, amount: number, driver: boolean): ParsedAction[] {
  if (!(amount > 0)) return []
  if (event === 'ride') return [
    { kind: 'income', amount, category: driver ? 'corridas' : undefined, description: 'Corrida' },
    ...(driver ? [{ kind: 'work' as const, trips: 1 }] : []),
  ]
  return [{ kind: 'expense', amount, category: 'outros-out', description: event === 'pix' ? 'Pix enviado' : 'Devolução' }]
}

const RIDE_REJECTION = String.raw`(?:recusei|dispensei|cancelei|deixei\s+passar|(?:n[ãa]o|nem|[nñ])\s+(?:aceitei|peguei|fiz))\b`
const DECLINED_RIDE = new RegExp(String.raw`(?<![\p{L}\p{M}])${RIDE_REJECTION}`, 'iu')
const DECLINED_NEXT = new RegExp(String.raw`^(?:eu\s+)?(?:ainda\s+)?${RIDE_REJECTION}`, 'i')
const SENT_ANOTHER_RIDE = /^(?:tocou|chamou|apareceu|caiu)\s+outra(?=\s+(?:de|por|no\s+valor\s+de)\b)/i

function offeredRideAmount(text: string, cue: RegExp): number {
  const offer = text.match(cue)
  if (!offer) return NaN
  const terms = text.slice(offer.index + offer[0].length)
  const numbers = [...terms.matchAll(/(?<![\w.,])(?<currency>r\$\s*)?(?<number>\d+(?:[.,]\d+)*)(?![\d.,]\d)(?<unit>\s*(?:reais?|contos?|km|quil[oô]metros?|min(?:utos?)?|horas?|h|metros?|m|viagens?|corridas?))?\b/gi)]
  const prices = numbers.filter(({ groups, index }) => {
    const unit = groups.unit?.trim() || ''
    if (unit && !/^(?:reais?|contos?)$/i.test(unit)) return false
    const before = terms.slice(0, index)
    return groups.currency || unit || /^(?:\s|:)*$|\b(?:de|por|valor\s+de)\s*$/i.test(before)
  })
  if (prices.length !== 1 || /\bou\s+(?:talvez\s+)?(?:r\$\s*)?\d/i.test(terms)) return NaN
  return parseMoney(prices[0].groups.number)
}

const SHORT_WEEKDAYS: Record<string, string> = { seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta', sex: 'sexta', sab: 'sábado', dom: 'domingo' }

export function weekdayChoiceWord(text: string): string {
  const word = normalizeName(text).replace(/[.!?]+$/, '').trim()
  return /^(?:seg|ter|qua|qui|sex|sab|dom)$/.test(word) ? SHORT_WEEKDAYS[word] : text
}

function expandWeekdayAlternatives(text: string): string {
  const days = 'segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|seg|ter|qua|qui|sex|s[áa]b|dom'
  return text.replace(new RegExp(String.raw`(?<![\p{L}\p{M}])(${days})(\s+ou\s+)(${days})(?![\p{L}\p{M}])`, 'giu'),
    (_m, left: string, separator: string, right: string) => weekdayChoiceWord(left) + separator + weekdayChoiceWord(right))
}

export function datesMentioned(text: string, today: string, query = false): DateResolution[] {
  const dates = findAllDates(text, today)
  return dates.flatMap(date => {
    if (!/\bdia\s+\d{1,2}$/i.test(date.text)) return [date]
    const interval = query && /\b(?:de|entre)\s*$/i.test(text.slice(0, date.start))
    const shorthand = interval
      ? /^(\s+(?:a|at[ée]|e)\s+)(\d{1,2})(?!\d|[.,/-]\d|\s+(?:reais?|contos?|centavos?|km|litros?|parcelas?)\b)(?=\s|$|[,;.!?])/i
      : query
      ? /^(\s+(?:e|ou)\s+|\s*,\s*(?:e\s+)?)(\d{1,2})(?!\d|[.,/-]\d|\s+(?:reais?|contos?|centavos?|km|litros?|parcelas?)\b)(?=\s|$|[,;.!?])/i
      : /^(\s+ou\s+)(\d{1,2})(?!\d|[.,]\d|\s+(?:reais?|contos?|km|litros?|parcelas?)\b)(?=\s|$|[,;.!?])/i
    const expanded = [date]
    let cursor = date.end
    for (let short = text.slice(cursor).match(shorthand); short; short = text.slice(cursor).match(shorthand)) {
      const other = findDate(`dia ${short[2]}`, today)
      if (!other) break
      const start = cursor + short[1].length
      cursor = start + short[2].length
      expanded.push({ ...other, start, end: cursor })
      if (!query || interval) break
    }
    return expanded
  })
}

function alternativeDates(text: string, dates: DateResolution[]) {
  if (dates.length < 2 || !/\bou\b/i.test(text)) return undefined
  const ordered = [...dates].sort((a, b) => a.start - b.start)
  const joined = (a: DateResolution, b?: DateResolution) => !!b && /^\s*,?\s*ou(?:\s+talvez)?\s*$/i.test(text.slice(a.end, b.start))
  const first = ordered.findIndex((date, i) => joined(date, ordered[i + 1]))
  if (first < 0) return undefined
  let last = first + 1
  while (joined(ordered[last], ordered[last + 1])) last++
  const choices = ordered.slice(first, last + 1).flatMap(d => d.kind === 'ambiguous' ? d.options
    : (d.kind === 'date' || d.kind === 'future') && d.date ? [{ label: d.label, value: d.date }] : [])
  const options = [...new Map(choices.map(o => [o.value, o])).values()]
  if (options.length < 2) return undefined
  return { question: 'Em qual dessas datas o lançamento aconteceu?', options, start: ordered[first].start, end: ordered[last].end }
}

export function readDateAlternatives(text: string, today: string) {
  return alternativeDates(text, datesMentioned(text, today))
}

function alternativeAmounts(text: string, driver: boolean | undefined, date?: string, origin?: string): AnalyzedClause['ambiguity'] {
  const re = /(?<![\w.,])(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+(?:reais?|contos?))?\s+ou(?:\s+talvez)?\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?![\d.,])/gi
  const match = [...text.matchAll(re)].find(m => /r\$/i.test(m[0])
    // "Gastei UNS 30 ou 40": a palavra de aproximação entre o verbo e o valor
    // escondia a alternativa, e a frase virava DUAS despesas (30 "Ou" e 40).
    || new RegExp(String.raw`\b(?:${PAST_MONEY_VERBS}|valor)\b\s*(?:foi\s+|de\s+)?(?:(?:uns|umas|tipo|quase|cerca\s+de|aproximadamente|mais\s+ou\s+menos|por\s+volta\s+de|entre)\s+)?$`, 'i').test(text.slice(0, m.index)))
  if (!match) return undefined
  if (/^\s*(?:km|quil[oô]metros?|parcelas?|vezes|litros?|horas?|dias?|viagens?|corridas?)\b/i.test(text.slice(match.index + match[0].length))) return undefined
  const options = [...new Set([parseMoney(match[1]), parseMoney(match[2])])].flatMap(value => {
    if (!(value > 0)) return []
    const alternate = `${text.slice(0, match.index)}${value.toFixed(2).replace('.', ',')}${text.slice(match.index + match[0].length)}`
    const parsed = parseNaturalFull(alternate, { driver })
    const money = parsed.actions.filter(a => a.kind !== 'work')
    if (parsed.ambiguity || money.length !== 1 || !('amount' in money[0]) || money[0].amount !== value) return []
    return [{ label: fmtBRL(value), actions: parsed.actions.map(a => ({ ...a,
      ...(date && DATABLE.has(a.kind) ? { date } : {}), ...(origin && ORIGINABLE.has(a.kind) ? { origin } : {}),
    })) }]
  })
  return { field: 'amount-choice', question: options.length === 2 ? 'Qual dos dois valores foi o valor exato?' : 'Qual foi o valor exato?',
    options: options.length === 2 ? options : [] }
}

function incompleteAmount(text: string, driver: boolean | undefined, date?: string, origin?: string): AnalyzedClause['ambiguity'] {
  const tail = /(?<![\w.,])(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?\s+e\s+(?:poucos?|alguns\s+(?:quebrados|trocados|centavos)|uns\s+(?:quebrados|trocados|(?:\d+\s+)?centavos))\b/i
  const bound = /\b(?:quase|mais\s+de|menos\s+de|pelo\s+menos|no\s+m[áa]ximo)\s+(?:r\$\s*)?\d+(?:[.,]\d+)*(?![\d.,])/i
  const match = text.match(tail) || text.match(bound)
  // "Gastei UNS trinta e poucos": a aproximação pode vir entre o verbo e o valor.
  if (!match || !new RegExp(String.raw`\b(?:${PAST_MONEY_VERBS})\s*(?:(?:uns|umas|tipo|algo\s+como)\s+)*$`, 'i').test(text.slice(0, match.index))) return undefined
  const suffix = text.slice(match.index + match[0].length)
  if (/^\s+(?:km|quil[oô]metros?|parcelas?|vezes|litros?|horas?|dias?|viagens?|corridas?)\b/i.test(suffix)) return undefined
  const placeholder = parseFirstAmount(match[0])
  const sample = `${text.slice(0, match.index)}${placeholder.toFixed(2).replace('.', ',')}${suffix}`
  const parsed = parseNaturalFull(sample, { driver })
  const cash = parsed.actions.filter(a => a.kind !== 'work')
  const [action] = cash
  if (parsed.ambiguity || cash.length !== 1 || !(action.kind === 'income' || action.kind === 'expense' || action.kind === 'saving')
    || action.amount !== placeholder) {
    return { question: 'Qual foi o valor exato? Diga também o que aconteceu para eu preparar o lançamento certo.', options: [] }
  }
  const pendingActions = parsed.actions.map(a => ({ ...a,
    ...(date && DATABLE.has(a.kind) ? { date } : {}), ...(origin && ORIGINABLE.has(a.kind) ? { origin } : {}),
  }))
  return { field: 'exact-amount', question: 'Qual foi o valor exato, incluindo os centavos?', options: [], pendingActions }
}

const APPROXIMATE_AMOUNT = /\b(?:uns|umas|mais\s+ou\s+menos|cerca\s+de|por\s+volta\s+de|aproximadamente)\s+(?:r\$\s*)?\d/i

/** Um número numa origem (Casa 2) ou numa data não substitui o valor do registro. */
export function revisedAction(action: ParsedAction, body: string, today: string): ParsedAction | undefined {
  const dates = findAllDates(body, today)
  const [date] = dates
  if (dates.length > 1 || (date && date.kind !== 'date')) return undefined
  const exactDate = date?.kind === 'date' ? date.date : undefined
  const details = (date ? `${body.slice(0, date.start)} ${body.slice(date.end)}` : body).trim()
  const payload = details.replace(/[,\s]+n[ãa]o\s+(?:r\$\s*)?\d+(?:[.,]\d+)*\s*[.!?]*$/i, '')
  const normalized = normalizeNumberWords(payload).text
  const value = normalized.match(CORRECTED_AMOUNT)
  const amount = value ? parseMoney(value[1]) : undefined
  if (value && !(amount > 0)) return undefined
  let place = normalized.slice(value?.[0].length ?? 0).replace(/^[\s,:;]+|[\s,.!?;]+$/g, '')
  if (/^(?:talvez|acho|mais\s+ou\s+menos|uns|umas)\b/i.test(place)) return undefined
  if (action.kind === 'expense' || action.kind === 'income') {
    const v = amount ?? action.amount
    // No ditado, o mesmo valor pode voltar depois do lugar como ênfase.
    const repeated = place.match(/,\s*(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s|$)/i)
    if (repeated) {
      if (Math.abs(parseMoney(repeated[1]) - v) >= 0.005) return undefined
      place = place.slice(0, repeated.index).trim()
    }
    if (!place && amount === undefined && !exactDate) return undefined
    if (!place) return { ...action, amount: v, ...(exactDate ? { date: exactDate } : {}) }
    const origins = extractOrigins(payload)
    if (origins.length > 1) return undefined
    const verb = action.kind === 'expense' ? 'gastei' : 'recebi'
    const parsed = parseNaturalFull(`${verb} ${v.toFixed(2).replace('.', ',')} ${place}`, { driver: false })
    const [replacement] = parsed.actions
    if (parsed.ambiguity || parsed.actions.length !== 1 || replacement?.kind !== action.kind) return undefined
    const origin = origins[0]?.value || (action.kind === 'income' ? explicitSpokenPayer(place) : undefined)
    if (action.kind === 'income' && replacement.kind === 'income') {
      const ride = replacement.category === 'corridas' && RIDE_REFERENCE.test(place)
      const nonRideSource = !ride && (origin || NON_RIDE_RECEIPT.test(place))
      if (!nonRideSource && !replacement.description && !replacement.category) return undefined
      if (ride || nonRideSource) {
        const category = replacement.category || (action.category && action.category !== 'corridas' ? action.category : 'outros-in')
        return { ...action, ...replacement, amount: v, category, origin: ride ? undefined : origin,
          description: replacement.description, is99: ride ? replacement.is99 : undefined,
          ...(exactDate ? { date: exactDate } : {}) }
      }
    }
    if (!origin && !replacement.description && !replacement.category) return undefined
    return { ...action, ...replacement, amount: v,
      description: replacement.description || (origin && normalizeName(action.description) === normalizeName(action.origin) ? undefined : action.description),
      origin: origin || (replacement.description ? undefined : action.origin), ...(exactDate ? { date: exactDate } : {}) }
  }

  if (action.kind === 'card-purchase' && exactDate && amount === undefined && !place) return { ...action, date: exactDate }
  if (place || exactDate || amount === undefined) return undefined
  if ('amount' in action) return { ...action, amount }
  if ('total' in action) return { ...action, total: amount }
  if ('cost' in action) return { ...action, cost: amount }
  return undefined
}

/** Números monetários ainda não representados, sem confundir data, medida e fonte. */
/**
 * "Fiz 12 corridas E ganhei 260": cortada, a metade da receita inferia sozinha
 * 1 viagem, e a mensagem registrava 13. A quantidade DITA numa cláusula vale
 * para a mensagem: as viagens que as outras cláusulas inferiram da receita
 * saem (o trabalho sem km nem horas sai junto).
 */
// "às 9 e 30 na padaria": hora + número + lugar. Só número em algarismo ou
// por extenso; "e meia" é sempre minuto e não entra aqui.
const MINUTO_OU_VALOR = /(?<![\p{L}\p{M}])((?:[àa]s)\s+(\d{1,2}|uma|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s+e\s+(\d{1,2}|dez|quinze|vinte|trinta|quarenta|cinquenta))(?=\s+(?:n[oa]s?|em|pr[ao]|pel[ao])\s+(?!(?:cart[aã]o|pix|d[eé]bito|cr[eé]dito|dinheiro|esp[eé]cie|boleto|conta|app|aplicativo)\b)[\p{L}\p{M}])/iu
const TURNO_VERB = /\b(?:trabalhei|rodei|dirigi|fiquei\s+rodando|fiz\s+(?:o\s+)?turno|peguei\s+(?:no\s+)?(?:volante|turno)|fiquei\s+na\s+rua|tava\s+rodando|estava\s+rodando)\b/i
const QUANTIDADE_DE_VIAGENS = /\b\d+\s+(?:corridas|viagens|corrida|viagem)\b/i
const RIDE_REFERENCE = /\b(?:corridas?|uber|indrive[r]?)\b|\b(?:na|pela|da|do|de)\s+99\b/i
const RIDE_PLATFORM_NAME = /^(?:uber|99|indrive[r]?)$/i
// Dinheiro recebido DE UMA PESSOA ("do joão", "da minha mãe") não é corrida
// presumida: no perfil motorista a viagem implícita contava um Pix do irmão
// como trabalho. A origem continua não inferida (regra do `origin`); só a
// viagem e a categoria de corridas deixam de ser chutadas.
const NON_RIDE_RECEIPT = /\b(?:no\s+caixa|(?:na\s+conta|do\s+banco)|d[ao]\s+(?:im[oó]vel|sobrado|apartamento|kitnet|loja|inquilin[oa]|empresa))\b|\b(?:d[ao])\s+(?:meu\s+|minha\s+)?(?!(?:uber|99|indrive[r]?|corridas?|viagens?|passageir[oa]s?|app|aplicativo|plataforma|dia|m[eê]s|semana|ano|pix|banco|conta|cart[aã]o|caixa|hoje|ontem|valor|total)\b)[a-zà-ú][a-zà-ú]{2,}\b/i
function semViagemInferida(actions: ParsedAction[], text: string): ParsedAction[] {
  if (QUANTIDADE_DE_VIAGENS.test(text)) return actions
  return actions.flatMap(a => {
    if (a.kind !== 'work' || !a.trips) return [a]
    const { trips: _inferida, ...resto } = a
    return resto.km || resto.hours ? [resto] : []
  })
}

/**
 * "Fiz UMA CORRIDA, ganhei 150": a corrida nomeada ficou numa cláusula sem
 * valor e a receita na seguinte. A viagem é a que foi dita, então ela passa
 * para a receita logo depois — e só para ela (regra 34).
 */
function corridaNomeadaAntesDoValor(clauses: AnalyzedClause[], driver: boolean): void {
  if (!driver) return
  for (let i = 0; i + 1 < clauses.length; i++) {
    const nomeada = clauses[i], seguinte = clauses[i + 1]
    if (nomeada.actions.length || !/\b(?:fiz|peguei|tive|rodei|levei)\b/i.test(nomeada.text)) continue
    if ((nomeada.text.match(UMA_CORRIDA_NOMEADA) || []).length !== 1) continue
    if (seguinte.text.match(UMA_CORRIDA_NOMEADA)) continue
    const receitas = seguinte.actions.filter(a => a.kind === 'income' && a.category === 'corridas')
    if (receitas.length !== 1 || seguinte.actions.some(a => a.kind === 'work' && a.trips !== undefined)) continue
    const work = seguinte.actions.find(a => a.kind === 'work') as Extract<ParsedAction, { kind: 'work' }> | undefined
    if (work) work.trips = 1
    else seguinte.actions.push({ kind: 'work', trips: 1 })
  }
}

/**
 * "Fiz uma FAXINA e recebi 180": o serviço ficou na cláusula sem valor, e a
 * receita da seguinte caía em Outros. A cláusula anterior empresta categoria e
 * descrição — só para uma receita genérica, e só quando a palavra é de uma
 * categoria de renda.
 */
function servicoAntesDaReceita(clauses: AnalyzedClause[]): void {
  for (let i = 0; i + 1 < clauses.length; i++) {
    const antes = clauses[i], depois = clauses[i + 1]
    if (antes.actions.length || /\d/.test(antes.text)) continue
    const m = antes.text.match(/^\s*(?:eu\s+)?(?:hoje\s+|ontem\s+)?(?:fiz|terminei|entreguei|dei)\s+(?:uma?\s+|o\s+|a\s+)?([\p{L}][\p{L}\s]{2,30}?)[\s,]*(?:e)?\s*$/iu)
    if (!m) continue
    const receitas = depois.actions.filter(a => a.kind === 'income') as Extract<ParsedAction, { kind: 'income' }>[]
    if (receitas.length !== 1 || (receitas[0].category && receitas[0].category !== 'outros-in') || receitas[0].description) continue
    const cat = guessCategory(m[1], 'income')
    if (!cat || cat === 'outros-in' || cat === 'corridas') continue
    receitas[0].category = cat
    receitas[0].description = cleanDescription(m[1])
  }
}

function semViagemInferidaComQuantidadeDita(clauses: AnalyzedClause[]): void {
  if (!clauses.some(c => QUANTIDADE_DE_VIAGENS.test(c.text) && c.actions.some(a => a.kind === 'work' && a.trips))) return
  for (const c of clauses) c.actions = semViagemInferida(c.actions, c.text)
}

type IncomeAction = Extract<ParsedAction, { kind: 'income' }>
const VALOR_REEMBOLSO = String.raw`(?:r\$\s*)?([-+]?\d+(?:[.,]\d+)*)(?:\s+(?:real|reais))?`
const VALOR_DEVOLVIDO = new RegExp(String.raw`\b(?:${REFUND_FIRST})\b[^\d.;!?]{0,30}${VALOR_REEMBOLSO}\b`, 'i')
const RECEBI_REEMBOLSO = [
  new RegExp(String.raw`^(?:eu\s+)?(?:recebi|recebemos)\s+de\s+volta\s+${VALOR_REEMBOLSO}\b`, 'i'),
  new RegExp(String.raw`^(?:eu\s+)?(?:recebi|recebemos)\s+(?:mais\s+)?${VALOR_REEMBOLSO}\s+de\s+reembolso\b`, 'i'),
  new RegExp(String.raw`^(?:me\s+)?reembolsaram\s+${VALOR_REEMBOLSO}\b`, 'i'),
  new RegExp(String.raw`^(?:o\s+)?reembolso\s+de\s+${VALOR_REEMBOLSO}(?:\s+(?<referencia>d[aeo]s?\s+[^\d?!;,.]+?))?\s+(?:caiu|entrou)(?:\s+na\s+conta)?[.!]*$`, 'i'),
  new RegExp(String.raw`\b(?:estorno|reembolso)\s+de\s+${VALOR_REEMBOLSO}\s+(?:e\s+)?(?:caiu|entrou)(?=\s+n[ao]\s+(?:(?:meu|minha|noss[ao])\s+)?(?:pix|conta)\b)`, 'i'),
]
const ME_DEVOLVERAM = [
  // "Me devolveu OS 100": o artigo retoma um valor já conhecido.
  new RegExp(String.raw`\b(?:me|nos)\s+(?:${REFUND_THIRD})\s+(?:(?:os|as|o|a)\s+)?${VALOR_REEMBOLSO}\b`, 'i'),
  new RegExp(String.raw`\b(?:${REFUND_THIRD})\s+${VALOR_REEMBOLSO}\s+(?:pra|para)\s+mim\b`, 'i'),
  new RegExp(String.raw`\b(?:${REFUND_THIRD})\s+${VALOR_REEMBOLSO}\s+na\s+(?:minha|nossa)\s+conta\b`, 'i'),
  new RegExp(String.raw`^(?:eu\s+)?recebi\s+(?:o\s+)?estorno\s+(?:de\s+)?${VALOR_REEMBOLSO}\b`, 'i'),
]
const REEMBOLSO_NA_CONTA = /(?:^|\s+)(?:(?:via|por|pelo|no)\s+(?:(?:meu|nosso)\s+)?(?:pix|transfer[êe]ncia)|na\s+(?:(?:minha|nossa)\s+)?conta(?:\s+banc[áa]ria)?)\s*$/i
const ORIGINAL_REFUND_PRICE = new RegExp(String.raw`(?:\s+que\s+custou\s+${VALOR_REEMBOLSO}|\b((?:gasto|compra|pagamento))\s+de\s+${VALOR_REEMBOLSO})(?=\s*(?:e|mas)?[.!;,]*$)`, 'i')
const REFUND_REASON = /(?:^|\s+)porque\s+(?:me\s+)?cobraram\s+a\s+mais[.!]*$/i
const REEMBOLSO_ADICIONAL = new RegExp(String.raw`(?:,\s*mais\s+|\be\s+(?:mais\s+)?)${VALOR_REEMBOLSO}\s+de\s+reembolso\b`, 'i')
const REEMBOLSO_INCLUIDO = new RegExp(String.raw`(?:\b(?:sendo|dos\s+quais|dess[ea]s?)\s+${VALOR_REEMBOLSO}\s+(?:(?:foi|foram|era|eram)\s+)?(?:de\s+)?reembolso|(?:[,;]\s*|\b(?:mas|porem|so\s+que)\s+)${VALOR_REEMBOLSO}\s+(?:foi|foram|era|eram)\s+(?:de\s+)?reembolso)\b`)
const PEDIU_REEMBOLSO = /\b(?:pedi|pedimos|solicitei|solicitamos)\s+(?:um\s+|o\s+)?reembolso\b/i
const REEMBOLSO_HIPOTETICO = /\bse\s+(?:(?:me\s+|nos\s+)?reembols(?:ar|arem|asse|assem)|(?:(?:eu|a\s+gente)\s+)?receber\s+[^\d.!?]{0,20}(?:r\$\s*)?\d[\d.,]*\s+de\s+reembolso|(?:o\s+)?reembolso\b[^.!?]*\b(?:cair|entrar))\b/i
const REEMBOLSO_PENDENTE = /^(?:o\s+)?reembolso\b[^.!?]*\b(?:n[aã]o\s+(?:entrou|caiu)|ainda\s+vai\s+(?:entrar|cair)|pendente)\b/i
const AINDA_NAO_CAIU = /^(?:(?:mas|porem|so\s+que)\s+)?(?:ainda\s+)?nao\s+(?:caiu|entrou)(?:\s+na\s+conta)?[.!?]*$/
const ESCLARECE_REEMBOLSO_PENDENTE = 'O reembolso já entrou? Se caiu, me diga o valor recebido e a data para preparar o lançamento.'

function entradaDeReembolso(amount: number, detalhe = ''): IncomeAction {
  return { kind: 'income', category: 'outros-in', amount, description: detalhe ? `Reembolso ${detalhe}` : 'Reembolso' }
}

export function isRefundInflow(action: ParsedAction): boolean {
  return action.kind === 'income' && action.category === 'outros-in' && /^reembolso\b/i.test(action.description || '')
}

function reembolsoRecebido(match: RegExpMatchArray, frase: string): IncomeAction | undefined {
  const detalhe = match.groups?.referencia || frase.slice((match.index ?? 0) + match[0].length).replace(/[.!]+$/, '')
    .trim().replace(REEMBOLSO_NA_CONTA, '').replace(ORIGINAL_REFUND_PRICE, '$2').replace(REFUND_REASON, '').trim()
  if (detalhe && !/^(?:d[aeo]s?|por|referente\s+a)\s+[^\d?!;,]+$/i.test(detalhe)) return undefined
  if (/\b(?:n[aã]o|mas|recebi|gastei|paguei)\b/i.test(detalhe)) return undefined
  const valor = parseMoney(match[1])
  return valor > 0 ? entradaDeReembolso(valor, detalhe) : undefined
}

/** Resolve reembolsos cuja composição ou situação é explicada em outra cláusula. */
function esclareceReembolsos(clauses: AnalyzedClause[], original: string, today: string): void {
  if (!/\breembols\w*\b/i.test(original)) return
  for (let i = 0; i < clauses.length; i++) {
    const registro = clauses[i]
    const outra = clauses[i + 1]
    if (outra && !outra.actions.length && AINDA_NAO_CAIU.test(normalizeName(outra.text))
      && registro.actions.some(isRefundInflow)) {
      registro.actions = registro.actions.filter(a => !isRefundInflow(a))
      registro.ambiguity = { question: ESCLARECE_REEMBOLSO_PENDENTE, options: [] }
      outra.handled = true
    }
    if (registro.intent !== 'record' || !/\b(?:recebi|recebemos|ganhei)\b/i.test(registro.text)) continue
    const entradas = (registro.temporal?.actions.length ? registro.temporal.actions : registro.actions)
      .filter((a): a is IncomeAction => a.kind === 'income')
    if (!entradas.length) continue

    const textoDoRegistro = normalizeName(normalizeNumberWords(registro.text).text)
    const mesmoTrecho = textoDoRegistro.match(REEMBOLSO_INCLUIDO)
    const continua = !mesmoTrecho && outra && outra.start >= registro.end && !outra.actions.length && /\breembolso\b/i.test(outra.text)
    const textoCompleto = continua ? normalizeName(normalizeNumberWords(original.slice(registro.start, outra.end)).text) : textoDoRegistro
    const leitura = mesmoTrecho || textoCompleto.match(REEMBOLSO_INCLUIDO)
    if (!leitura) continue

    const renda = entradas[0]
    const reembolso = parseMoney(leitura[1] || leitura[2])
    registro.actions = semViagemInferida(registro.actions.filter(a => a.kind !== 'income'), registro.text)
    if (continua) {
      outra.handled = true
      outra.intent = 'unknown'
      outra.ambiguity = undefined
    }

    const datas = findAllDates(textoCompleto, today)
    const dataIncerta = registro.dateAmbiguity || registro.temporal || (continua && outra.dateAmbiguity)
      || datas.some(d => d.kind !== 'date' || d.date !== registro.date)
    const depois = textoCompleto.slice((leitura.index ?? 0) + leitura[0].length)
    const pendente = /\b(?:pendente|a\s+receber|ainda\s+(?:vai|deve)\s+(?:cair|entrar)|nao\s+(?:entrou|caiu))\b/.test(depois)
    const proxima = clauses[i + (continua ? 2 : 1)]
    const corrigiuNaProxima = !!proxima && looksLikeRetraction(proxima.text) && /\breembolso\b/i.test(proxima.text)
    const corrigiu = looksLikeRetraction(depois) || corrigiuNaProxima
    if (corrigiuNaProxima) {
      proxima.actions = []
      proxima.ambiguity = undefined
      proxima.handled = true
      proxima.intent = 'clarification'
    }
    if (registro.temporal) {
      registro.temporal.actions = semViagemInferida(registro.temporal.actions.filter(a => a.kind !== 'income'), registro.text)
      if (!registro.temporal.actions.length) registro.temporal = undefined
    }
    const valorTotal = fmtBRL(renda.amount)
    const valorReembolso = fmtBRL(reembolso)
    let question: string | undefined
    if (dataIncerta) question = 'Em que dia entrou o valor com reembolso? Diga a data exata, o total recebido e quanto desse total foi reembolso.'
    else if (corrigiu) question = 'Qual foi o total que entrou após a correção e quanto dele era reembolso?'
    else if (pendente) question = 'Qual valor já entrou? Você mencionou um reembolso pendente. Me diga se alguma parte dele foi recebida.'
    else if (entradas.length > 1) question = `Qual das entradas inclui os ${valorReembolso} de reembolso? Diga o valor e a origem de cada entrada.`
    else if (!(reembolso > 0) || reembolso > renda.amount) {
      question = `Você informou ${valorTotal} recebidos e ${valorReembolso} de reembolso. Qual foi o total que entrou e quanto dele era reembolso?`
    }
    if (question) {
      registro.ambiguity = { options: [], question }
      continue
    }

    const restante = Math.round((renda.amount - reembolso) * 100) / 100
    const devolucao = { ...entradaDeReembolso(reembolso), date: renda.date }
    const actions = restante > 0 ? [{ ...renda, amount: restante }, devolucao] : [devolucao]
    registro.ambiguity = {
      field: 'financial-event',
      question: restante > 0
        ? `Dos ${valorTotal} que entraram, posso preparar ${fmtBRL(restante)} como receita e ${valorReembolso} como reembolso na categoria Outros?`
        : `Posso preparar os ${valorTotal} que entraram como reembolso na categoria Outros?`,
      options: [
        { label: 'Sim', actions },
        { label: 'Não', actions: [], reply: 'Qual foi o total recebido e quanto dele era reembolso?' },
      ],
    }
  }
}

const ANO_DE_COMPETENCIA = new RegExp(String.raw`\b(?:${MESES_PT_BR.map(normalizeName).join('|')})\s+de\s*$`, 'i')
const INVOICE_EXTRA_AMOUNT = /\s+e\s+(?:mais\s+)?((?:r\$\s*)?\d+(?:[.,]\d+)*)(?:\s+reais?)?\s+(?=(?:no|na|em|de|do|da)\s+[a-zà-ú])/gi
const INVOICE_CONTEXT = /\b(?:faturas?|cart[aã]o|cr[eé]dito|parcelas?|juros|tarifas?|descontos?|pix)\b/i
const PAID_INSTALLMENT_COUNT = /^(?:(?:eu|hoje|hj|ontem|anteontem|j[áa])\s+){0,4}(?:paguei|quitei)\s+(?:\d+|a\s+primeira|a\s+segunda|a\s+terceira)\s+(?:de|das)\s+\d+\s+parcelas?\b/i
const PAID_FIRST_INSTALLMENT = /^(?:j[áa]\s+)?paguei\s+(?:a\s+primeira(?:\s+parcela)?|(?:as\s+)?\d+(?:\s+parcelas?)?)[.!]*$/i

function unaccountedMoney(clause: AnalyzedClause, today: string, driver?: boolean): number[] {
  if (clause.ambiguity || clause.temporal || clause.intention || clause.intent === 'question'
    || clause.intent === 'conversation' || clause.intent === 'correction'
    || /\bse\s+eu\b|\b(?:supondo|imagina)\b|%/.test(clause.text)) return []
  const clock = spokenClock(clause.text)
  const shiftPause = driver && clock.span ? readShiftPause(clock.remaining) : undefined
  const text = normalizeNumberWords(shiftPause?.remaining ?? clock.remaining).text.replace(/\s+e\s*$/i, '')
  const bill = readPaidBillReference(text, today, { dueOnly: !driver })
  const withoutClock = bill?.paymentText ?? text
  const distance = clause.actions.some(a => a.kind === 'work' && a.km) ? explicitDriverDistance(withoutClock) : withoutClock
  const spoken = workDuration(distance).remaining
  const normalized = clause.actions.some(isRefundInflow)
    ? spoken.replace(REEMBOLSO_NA_CONTA, '').replace(ORIGINAL_REFUND_PRICE, '$2') : spoken
  if (clause.actions.some(a => a.kind === 'card-payment')) {
    const amounts = clause.actions.filter(a => a.kind === 'expense').map(a => a.amount)
    return [...normalized.matchAll(INVOICE_EXTRA_AMOUNT)].flatMap(m => {
      const amount = parseMoney(m[1])
      const matched = amounts.findIndex(v => Math.abs(v - amount) < 0.005)
      if (matched < 0) return amount > 0 ? [amount] : []
      amounts.splice(matched, 1)
      return []
    })
  }
  if (clause.actions.some(a => !['income', 'expense', 'fuel', 'maintenance', 'saving', 'work'].includes(a.kind))) return []
  // A leitura de GNV em m³ exige uma cláusula inteira. O volume e o preço
  // unitário já foram usados na leitura e não são outras despesas.
  const [only] = clause.actions
  if (driver && clause.actions.length === 1 && only?.kind === 'expense' && only.category === 'combustivel'
    && CUBIC_GNV_DESCRIPTION.test(only.description || '')) return []
  // Sem leitura local, a frase segue para o planejador remoto. A guarda só
  // impede que uma ação PARCIAL feche a cláusula e esconda outro valor.
  if (!clause.actions.length) return []
  // O preço do litro também é valor dito e representado: "40 litros a 5,89"
  // vira um abastecimento de R$ 235,60, e os 5,89 estão nele.
  const represented = clause.actions.flatMap(a => {
    const v: any = a
    // O hodômetro também é número dito e guardado ("o hodômetro tá 85.400").
    return [v.amount ?? v.cost, v.pricePerLiter, v.odometer, v.value]
  }).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (clause.unpaidRideAmount !== undefined) represented.push(clause.unpaidRideAmount)
  if (clause.withheldBusinessFee !== undefined) represented.push(clause.withheldBusinessFee)
  if (clause.businessDepositNumbers) represented.push(...clause.businessDepositNumbers)
  // "3 corridas de 40 e uma de 25": quantidade e valor de cada grupo estão no
  // produto registrado (R$ 120,00 e R$ 25,00); não são valores soltos.
  const grupos = gruposDeCorrida(normalized).filter(g => represented.some(v => Math.abs(v - g.n * g.v) < 0.005))
  const origins = extractOrigins(normalized)
  const dates = clause.date ? findAllDates(normalized, today) : []
  const missing: number[] = []
  const atendimento = clause.actions.some(a => a.kind === 'income' && a.category === BUSINESS_CATEGORIES.service)
  if (atendimento) {
    const withoutDates = dates.reduceRight((rest, date) => rest.slice(0, date.start) + ' ' + rest.slice(date.end), normalized)
    const unitService = parseBusinessServiceUnit(withoutDates)
    if (unitService?.kind === 'income' && clause.actions.some(a =>
      a.kind === 'income' && a.category === BUSINESS_CATEGORIES.service && a.amount === unitService.amount)) return []
  }
  for (const m of normalized.matchAll(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?![\d.,])/g)) {
    const at = m.index || 0
    if (grupos.some(g => at >= g.start && at < g.end) || origins.some(o => at >= o.at && at < o.end)
      || dates.some(date => at >= date.start && at < date.end)) continue
    const before = normalized.slice(Math.max(0, at - 24), at)
    const after = normalized.slice(at + m[0].length, at + m[0].length + 24)
    if (atendimento && (/^\s+clientes?\b/i.test(after) || isSalonCount(after))) continue
    // "Fiz 4 sobrancelhas, 35 CADA": o preço de cada está no total registrado.
    const qtdSalao = atendimento && /^\s*(?:reais\s+)?cada\b/i.test(after) ? normalized.match(/\b(?:fiz|atendi)\s+(\d{1,2})\s/i) : null
    if (qtdSalao && represented.some(v => Math.abs(v - Number(qtdSalao[1]) * parseMoney(m[0])) < 0.005)) {
      represented.splice(represented.findIndex(v => Math.abs(v - Number(qtdSalao[1]) * parseMoney(m[0])) < 0.005), 1)
      continue
    }
    // "Na 99", "pela 99": é a plataforma, não R$ 99,00.
    const plataforma99 = m[0] === '99' && /\b(?:na|no|pela|pelo|da|do|de|a)\s*$/i.test(before) && !/^\s*(?:reais|real|conto|contos|pila)\b/i.test(after)
    const anoDeCompetencia = /^(?:19|20)\d{2}$/.test(m[0]) && ANO_DE_COMPETENCIA.test(normalizeName(before))
    if (plataforma99 || anoDeCompetencia || /[\-/]$/.test(before) || /^[\-/]/.test(after)
      || /\b(?:dia|casa|apto|apartamento|numero|número|aro|tamanho|placa|modelo)\s*$/i.test(before)
      || /^\s*(?:x|vezes|parcelas?|km|quil[oô]metros?|m(?![\wÀ-ÿ])|metros?\b|litros?|h(?![\wÀ-ÿ])|hrs?(?![\wÀ-ÿ])|horas?|min(?![\wÀ-ÿ])|minutos?\b|viagens?|corridas?|dias?|semanas?|meses?|anos?|%|k(?![\wÀ-ÿ]))/i.test(after)) continue
    // "Comprei 10 SACOS de cimento por 350": quantidade, com o preço depois.
    if (/\b(?:comprei|paguei|gastei|torrei)\s*$/i.test(before) && /^\s+[a-zà-ú]{3,}/i.test(after)
      && /\b(?:por|custou|saiu\s+por|deu|foi|de)\s*(?:r\$\s*)?\d/i.test(normalized.slice(at + m[0].length))) continue
    const amount = parseMoney(m[0])
    if (driver && /^\s*l(?![\wÀ-ÿ/])/i.test(after)
      && clause.actions.some(action => action.kind === 'fuel' && action.liters === amount)) continue
    const representedAt = represented.findIndex(v => Math.abs(v - amount) < 0.005)
    if (representedAt >= 0) represented.splice(representedAt, 1)
    else missing.push(amount)
  }
  return missing
}

/**
 * Analisa a mensagem inteira, cláusula por cláusula.
 *
 * `handled` de uma cláusula NÃO significa que a mensagem foi compreendida: é
 * justamente a soma dos `handled` que vira `coverage`, e é a cobertura
 * incompleta que manda a mensagem para a IA remota.
 */
/**
 * "Uber 45, 5 de pedágio": a plataforma ANTES do valor, sem verbo. Só o dia
 * telegráfico lia "uber 45" sozinho; com outro item na frase, os R$ 45 sumiam
 * sem aviso, e "uber 45 líquido, 5 de pedágio" virava uma receita de R$ 5.
 * Só no começo de item de lista, e nunca com unidade de medida depois.
 */
const APP_THEN_AMOUNT = /(^|[,;]\s*|\s+e\s+|^\s*(?:hoje|hj|ontem|anteontem)\s+)(?:(?:a|na|da)\s+)?(uber|99|in\s*driver?)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+(?:reais|conto|contos|pila))?(?:\s+(l[íi]quidos?|brutos?|limpos?))?(?![.,]?\d)(?!\s*(?:x\b|%|km\b|kms\b|h\b|hrs?\b|horas?\b|min|corridas?\b|viagens?\b|l\b|litros?\b))(?=\s*(?:$|[,;.!]|\s+e\s+|\s+\d))/giu
// "Recebi DA 99 240": com o app entre o verbo e o valor, o 99 e o 240 ficavam
// lado a lado e nenhum leitor registrava nada. Na ordem "recebi 240 da 99", sim.
const VERB_APP_AMOUNT = /\b(recebi|ganhei|fiz|faturei|tirei|caiu|entrou|pingou)\s+(d[ao]|n[ao]|pel[ao])\s+(uber|99|in\s*driver?)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?![.,]?\d)(?!\s*(?:x\b|%|km\b|kms\b|h\b|hrs?\b|horas?\b|min|corridas?\b|viagens?\b))/giu

// "Uber 180,99 120": a vírgula aqui separa o item da 99, não é centavo. Valor
// com ",99" seguido de outro número solto não existe em fala de motorista.
const DECIMAL_99_THEN_AMOUNT = /(\d),\s?(99)\s+(?=(?:r\$\s*)?\d)/g
// "Hj 300 uber 50 gas": o valor e o app colados, sem preposição.
const AMOUNT_THEN_APP = /(^|[,;]\s*|\s+e\s+|\b(?:hoje|hj|ontem|anteontem)\s+)(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s+(uber|in\s*driver?)(?![\p{L}\d])/giu

// "Uber 12 viagens 220, 99 6 viagens 100": por app, as viagens e o valor.
const APP_TRIPS_AMOUNT = /(^|[,;]\s*|\s+e\s+)(?:(?:na|da)\s+)?(uber|99|in\s*driver?)\s+(\d{1,3})\s+(?:viagens|corridas)\s+(?:e\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+reais)?(?!\d|[.,]\d|\s*(?:km|h|horas?)\b)/giu
// "Hoje 180 km rodados": a distância do dia sem verbo.
const KM_RODADOS = /(^|[,;]\s*|\s+e\s+)((?:(?:hoje|hj|ontem|anteontem)\s+)?)(\d{1,4}(?:[.,]\d+)?)\s*(?:km|quil[oô]metros?)\s+rodados?\b/giu

// "Ontem: uber 300, 99 120, GASOLINA 100, ALMOÇO 22, PEDÁGIO 12": a lista
// telegráfica põe o item antes do valor. Sem reordenar, os valores trocavam
// de dono — a Uber virava 99, os 120 da 99 viravam abastecimento.
const ITEM_THEN_AMOUNT = /(^|[,;]\s*|\s+e\s+)(gasolina|gasosa|etanol|gnv|diesel|almo[çc]o|lanche|caf[ée]|janta|jantar|ped[áa]gio|estacionamento|lavagem|[óo]leo|pneus?|mec[âa]nico|[áa]gua)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?!\d|[.,]\d|\s*(?:km|h|horas?|litros?|l\b|x\b|%)|\s*(?:o|por|cada|\/)\s*(?:litro|l)\b)/giu

// "Saí com 98.500 e voltei com 98.730", "rodei do km 98500 ao 98730": o dia
// dito pelo hodômetro de saída e de chegada. Caía no menu de ajuda.
const ODOMETRO = String.raw`(\d{1,3}(?:\.\d{3})+|\d{4,7})(?:\s*km)?`
const ODOMETER_SPAN = [
  new RegExp(String.raw`\bsa[ií]\s+com\s+(?:o\s+(?:carro|hod[ôo]metro)\s+(?:em|com)\s+)?${ODOMETRO}\s*,?\s+(?:e\s+)?(?:voltei|cheguei|terminei|parei)\s+com\s+${ODOMETRO}`, 'i'),
  new RegExp(String.raw`\bhod[ôo]metro\s+(?:de\s+manh[ãa]|no\s+come[çc]o|na\s+sa[ií]da)\s*:?\s*${ODOMETRO}\s*,?\s+(?:e\s+)?(?:[àa]\s+noite|de\s+noite|no\s+fim|na\s+volta|na\s+chegada)\s*:?\s*${ODOMETRO}`, 'i'),
  new RegExp(String.raw`\brodei\s+do\s+km\s+${ODOMETRO}\s+(?:ao|at[ée](?:\s+o)?)\s+(?:km\s+)?${ODOMETRO}`, 'i'),
]
function odometroDoDia(input: string): string {
  for (const re of ODOMETER_SPAN) {
    const m = input.match(re)
    if (!m || m.index === undefined) continue
    const [a, b] = [Number(m[1].replace(/\./g, '')), Number(m[2].replace(/\./g, ''))]
    if (!(b > a) || b - a > 1500) continue
    return `${input.slice(0, m.index)}rodei ${b - a} km e o carro tá com ${m[2].replace(/\s*km$/i, '')} km${input.slice(m.index + m[0].length)}`
  }
  return input
}

export function appAntesDoValor(input: string): string {
  input = odometroDoDia(input)
  // "Fiz (só) 3 horas e 120": a jornada e o dinheiro do dia. O 120 solto
  // depois das horas ficava sem dono, e a frase caía na ajuda.
  input = input.replace(/\b(?:fiz|rodei|trabalhei|fiquei)\s+(?:s[óo]\s+|apenas\s+|umas\s+)?(\d{1,2}(?:[.,]\d)?)\s*(h|hrs?|horas?)\s+e\s+(?:fiz\s+|ganhei\s+|tirei\s+)?(?:s[óo]\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?!\d|[.,]\d|\s*(?:km|kms|corridas?|viagens?|h|hrs?|horas?|min)(?![\p{L}\d]))/giu,
    (_m, horas: string, unidade: string, valor: string) => `trabalhei ${horas} ${unidade} e ganhei ${valor}`)
  // "Ontem: ..." — o dia com dois-pontos abre a lista.
  input = input.replace(/^(\s*(?:hoje|hj|ontem|anteontem))\s*:\s*/i, '$1 ')
  if (/[,;](?!\d)/.test(input)) input = input.replace(ITEM_THEN_AMOUNT, (_m, lead: string, item: string, amount: string) =>
    `${lead}${!lead || /\s$/.test(lead) ? '' : ' '}${amount} de ${item.toLowerCase()}`)
  input = input.replace(APP_TRIPS_AMOUNT, (_m, lead: string, app: string, trips: string, amount: string) =>
    `${lead}fiz ${trips} corridas e ganhei ${amount} na ${/^uber$/i.test(app) ? 'Uber' : /^99$/.test(app) ? '99' : 'inDrive'}`)
    .replace(KM_RODADOS, (m, lead: string, day: string, km: string) => parseFloat(km.replace(',', '.')) > 1500 ? m : `${lead}${day}rodei ${km} km`)
  input = input.replace(VERB_APP_AMOUNT, (_m, verb: string, prep: string, app: string, amount: string) => `${verb} ${amount} ${prep} ${app}`)
    .replace(DECIMAL_99_THEN_AMOUNT, '$1, $2 ')
    .replace(AMOUNT_THEN_APP, (_m, lead: string, amount: string, app: string) => `${lead}ganhei ${amount} na ${/^uber$/i.test(app) ? 'Uber' : 'inDrive'}`)
  if (/[?]/.test(input) || !/\d\D+\d|\d\s*[,;]|\s+e\s+/.test(input)) return input
  const plat = (p: string) => /^uber$/i.test(p) ? 'Uber' : /^99$/.test(p) ? '99' : 'inDrive'
  return input.replace(APP_THEN_AMOUNT, (_m, lead: string, app: string, amount: string, qual?: string) =>
    `${lead}ganhei ${amount}${qual ? ' ' + qual.toLowerCase() : ''} na ${plat(app)}`)
}

/**
 * "Comprei 2 águas A 3 reais": o "a" antes do valor marca o preço de cada.
 * Sem o "cada", virava R$ 2 com a descrição "Águas a 3". A forma com "cada"
 * já era lida; aqui ela só fica explícita.
 */
function precoPorUnidade(text: string): string {
  return text.replace(/^(\s*(?:eu\s+)?(?:(?:hoje|ontem)\s+)?(?:comprei|paguei|peguei|tomei|comi)\s+(?:[2-9]|[1-9]\d)\s+[a-zà-úç]+(?:\s+de\s+[a-zà-úç]+)?\s+a\s+(?:r\$\s*)?\d+(?:[.,]\d+)?(?:\s*(?:reais|real|conto?s?))?)(?!\s*cada)(?=\s*[.!]?\s*$)/i, '$1 cada')
}

const DRIVER_DISTANCE_WITHOUT_UNIT = /(\brodei\s+(?:mais\s+)?\d+(?:[.,]\d+)*)(?!\d|[.,]\d)(?=\s*(?:$|[,;.!]|\b(?:e|hoje|hj|ontem|anteontem|dia)\b))/gi

function explicitDriverDistance(text: string): string {
  return looksLikeQuestion(text) ? text : text.replace(DRIVER_DISTANCE_WITHOUT_UNIT, '$1 km')
}

function expandPricedRidesInReport(input: string, today: string): string {
  if (!/\bfiz\b/i.test(input) || !/\b(?:corridas?|viagens?)\b/i.test(input)) return input
  const parts = segment(input, today)
  if (parts.length < 2) return input

  let changed = false
  const rewritten = parts.map(({ text }) => {
    const ending = text.match(/(?:\s+(?:e|mas)|[,;.!]+)\s*$/i)
    const readings = readPricedRideGroups(ending ? text.slice(0, ending.index).trimEnd() : text, today)
    if (!readings) return text

    const incomes = readings.filter(action => action.kind === 'income')
    const work = readings.find(action => action.kind === 'work')
    if (!work) return text
    changed = true
    const payouts = incomes.map(action =>
      `ganhei ${fmtBRL(action.amount)} ${action.description === 'inDrive' ? 'no' : 'na'} ${action.description}`)
    const report = [...payouts, `fiz ${work.trips} corridas`].join(' e ')
    return `${work.date ? work.date + ' ' : ''}${report}${ending?.[0] ?? ''}`
  })
  return changed ? rewritten.join(' ') : input
}

const REFUEL_PAYMENT = /^(?:eu\s+)?(?:j[áa]\s+)?paguei\s+(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?(?:\s+(?:no\s+(?:pix|d[ée]bito)|em\s+dinheiro))?(?:\s+e)?[.!]*$/i

function reconcileRefuelPayment(clauses: AnalyzedClause[], today: string): void {
  for (let i = 1; i < clauses.length; i++) {
    const before = clauses[i - 1]
    const payment = clauses[i]
    if (before.actions.length !== 1 || payment.actions.length !== 1
      || before.ambiguity || payment.ambiguity || before.temporal || payment.temporal
      || before.dateAmbiguity || payment.dateAmbiguity) continue
    const [fuel] = before.actions
    const [paid] = payment.actions
    if (fuel.kind !== 'fuel' || !fuel.liters || !fuel.pricePerLiter || !fuel.amount || paid.kind !== 'expense') continue
    if (!/\be(?:\s+j[áa])?\s*$/i.test(before.text) || !REFUEL_PAYMENT.test(normalizeNumberWords(payment.text).text)
      || (fuel.date || today) !== (paid.date || today)) continue
    payment.actions = []
    payment.handled = true
    if (Math.round(fuel.amount * 100) === Math.round(paid.amount * 100)) continue
    before.actions = []
    payment.ambiguity = {
      field: 'financial-event',
      question: `Os ${fmtBRL(paid.amount)} foram o total desse abastecimento? Pelo volume e pelo preço por litro, a conta dá ${fmtBRL(fuel.amount)}.`,
      options: [{ label: 'Sim, foi o total', value: 'sim', actions: [{ ...fuel, amount: paid.amount, pricePerLiter: undefined }] },
        { label: 'Não, vou corrigir', value: 'nao', actions: [], reply: 'Certo. Me diga o valor e o que foi pago.' }],
    }
  }
}

function readCubicGnv(text: string): { expense?: Extract<ParsedAction, { kind: 'expense' }>; calculated?: number } | undefined {
  if (!CUBIC_GNV.test(text)) return undefined
  const fields = text.match(CUBIC_GNV_REFUEL)?.groups
  if (!fields) return {}
  const volume = Number(fields.volume.replace(',', '.'))
  const price = fields.price ? parseMoney(fields.price) : undefined
  const paid = fields.paid ? parseMoney(fields.paid) : undefined
  const calculated = price === undefined ? undefined : Math.round(volume * price * 100) / 100
  const amount = paid ?? calculated
  if (!(volume > 0) || !Number.isFinite(volume) || !amount || amount < 0 || !Number.isFinite(amount)) return {}
  // FuelRecord mede litros. Guardar m³ como litros adulteraria os indicadores.
  const expense = { kind: 'expense' as const, amount, category: 'combustivel', description: `GNV (${fields.volume} m³)` }
  return { expense, calculated }
}

// Sem preço, a quantidade descreve a atividade do salão e não o caixa.
const BUSINESS_COUNT_ONLY = /^(?:(?:eu|e|tipo|hoje|hj|ontem|anteontem)\s+)*(?:(?:fiz|atendi)\s+(?:\d+|um|uma|dois|duas)\s+(?:atendimentos?|clientes?)|vendi\s+(?:\d+|um|uma|dois|duas)\s+(?:kits?|produtos?|escovinhas?|seruns?|serum))(?:(?:\s+)(?:hoje|hj|ontem|anteontem|ne|e))*[.,!]*$/

/** No preço do serviço, "por cento e vinte" significa R$ 120.
 * "Com desconto de dez por cento" continua sendo uma porcentagem. */
function spokenBusinessPrice(text: string): string {
  let end = text.length
  let rest = ''
  for (const match of [...text.matchAll(/\bpor\s+(?=cento\s+e\s+\p{L})/giu)].reverse()) {
    const offset = match.index
    const before = text.slice(0, offset).trimEnd()
    if (/\d$/.test(before) || findNumberWords(before).some(n => n.end === before.length)) continue
    if (!/\b(?:fiz|atendi|vendi|paguei|gastei|comprei)\b/i.test(before)) continue
    const start = offset + match[0].length
    const number = findNumberWords(text.slice(start, end))[0]
    if (number?.start !== 0 || number.value < 101 || number.value >= 200) continue
    const normalized = normalizeNumberWords(number.text).text
    rest = normalized + text.slice(start + number.end, end) + rest
    end = start
  }
  return text.slice(0, end) + rest
}

const BUSINESS_SCHEDULE_COMMAND = /^(?:(?:e|eu|eh|tipo|por favor)\s+)*(?:agenda|agende|agendar|marca|marque|marcar|remarca|remarque|remarcar|desmarca|desmarque|desmarcar|cancela|cancele|cancelar)\s+/
const BUSINESS_SCHEDULE_REPORT = /^(?:(?:hoje|hj|ontem|j[áa]|eu)\s+)*(?:(?:marquei|remarquei|agendei|desmarquei|cancelei)|(?:(?:a|o)\s+)?(?:cliente\s+)?(?<client>[\p{L}\p{M}][\p{L}\p{M}'’ -]{0,55}?)\s+(?:marcou|remarcou|agendou|desmarcou|cancelou))\s+/iu
const BUSINESS_SCHEDULE_SUBJECT = /\b(?:agenda|horario|atendimentos?|clientes?|cilios|sobrancelhas?|unhas?|manicures?|pedicures?)\b/
const BUSINESS_BOOKING_DEPOSIT = new RegExp(String.raw`^(?<booking>[^?;!]+?)\s+e\s+me\s+(?:pagou|deu)\s+(?<value>${CASH_PAIR_VALUE})\s+de\s+sinal(?<date>\s+(?:hoje|ontem|anteontem))?[.!]*$`, 'iu')

function separateBusinessBookingDeposit(text: string): string {
  const parts = text.match(BUSINESS_BOOKING_DEPOSIT)?.groups
  if (!parts || !businessScheduleCommand(parts.booking) || looksNegated(parts.booking)) return text
  const client = parts.booking.match(BUSINESS_SCHEDULE_REPORT)?.groups?.client
  const payer = spokenPayerName(client)
  return payer ? parts.booking + '. ' + payer + ' me pagou ' + parts.value + ' pelo atendimento' + (parts.date || '') : text
}

function businessScheduleCommand(text: string): boolean {
  const normalized = normalizeName(text)
  const report = normalized.match(BUSINESS_SCHEDULE_REPORT)
  if (report) return BUSINESS_SCHEDULE_SUBJECT.test(normalized.slice(report[0].length))
  const command = normalized.match(BUSINESS_SCHEDULE_COMMAND)
  return !!command && (BUSINESS_SCHEDULE_SUBJECT.test(normalized.slice(command[0].length))
    || /\b(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\s+as\s+/.test(normalized))
}

const BILL_DAY = String.raw`(?:hoje|hj|ontem|anteontem|amanh[ãa])`
const BILL_NAME = String.raw`(?:internet|telefone|celular|energia|luz|[áa]gua|aluguel|iptu|condom[íi]nio)(?![\wÀ-ÿ])`
const BILL_AMOUNT_AND_NAME = String.raw`${CASH_PAIR_VALUE}\s+(?:d[aeo]|n[ao])\s+(?:(?:conta|boleto)\s+d[aeo]\s+)?${BILL_NAME}`
const SETTLED_BILL = new RegExp(String.raw`\bquitei(?=\s+${BILL_AMOUNT_AND_NAME})`, 'gi')
const NAMED_BILL_PAID = new RegExp(String.raw`^(?:(?:eu|j[áa]|tipo|[ée]h?)\s+)*(?:paguei|quitei)\s+(?:(?:o|a|meu|minha)\s+)?(?:(?:conta|boleto)\s+d[aeo]\s+)?(${BILL_NAME})(?:\s+no\s+valor\s+de)?\s+(${CASH_PAIR_VALUE})(?:\s+(?:no|via|por|pelo|com|em)\s+(?:pix|d[ée]bito|dinheiro|esp[ée]cie))?(?:\s+n[ée])?\s*[.!]*$`, 'i')
const DATED_BILL_ITEM = String.raw`(?:${BILL_DAY}\s+${BILL_AMOUNT_AND_NAME}|${BILL_AMOUNT_AND_NAME}\s+${BILL_DAY}(?![\wÀ-ÿ]))`
const FIRST_DATED_BILL = new RegExp(String.raw`^((?:(?:eu|j[áa]|tipo|[ée]h?)\s+)*)(?:(${BILL_DAY})\s+(?:paguei|quitei)\s+(${BILL_AMOUNT_AND_NAME})|(?:paguei|quitei)\s+(${DATED_BILL_ITEM}))`, 'i')
const ANOTHER_DATED_BILL = new RegExp(String.raw`^(?:,\s*(?:e\s+)?|\s+(?:e|mais)\s+)(${DATED_BILL_ITEM})(?=\s*(?:[,;.!?]|$)|\s+(?:e|mais|n[ée]|mas|por[ée]m)(?![\wÀ-ÿ]))`, 'i')

/** Cada conta com data própria tem seu pagamento, ainda que a fala omita o verbo. */
function repeatDatedBillPayment(text: string): string {
  if (!/\b(?:paguei|quitei)\b/i.test(text) || looksLikeQuestion(text)) return text
  const spoken = normalizeNumberWords(text).text
  const first = spoken.match(FIRST_DATED_BILL)
  if (!first) return text
  const [, lead, day, bill, datedBill] = first
  let rest = spoken.slice(first[0].length)
  let addition = ''
  for (let next = rest.match(ANOTHER_DATED_BILL); next; next = rest.match(ANOTHER_DATED_BILL)) {
    rest = rest.slice(next[0].length)
    const qualifier = rest.replace(/^\s*[,;]?\s*(?:(?:e|n[ée]|mas|por[ée]m)\s+)*/i, '')
    if (looksNegated(qualifier)) return text
    addition += `; paguei ${next[1]}`
  }
  if (!addition) return text
  return `${lead}paguei ${day ? `${day} ${bill}` : datedBill}${addition}${rest}`
}

const PAYROLL_LEAD = String.raw`^(?:(?:${BILL_DAY}|j[áa]|tipo|[ée]h?)\s+)*`
const EMPLOYER = String.raw`(?:empresa|firma|rh|patr[ãa]o|patroa|empregador(?:a)?)`
const PAYROLL_SUBJECT = String.raw`(?:(?:(?:o|a|meu|minha)\s+)?${EMPLOYER}\s+)?(?:j[áa]\s+)?`
const PAYROLL_VERB = String.raw`(?:depositou|depositaram|pagou|pagaram)`
const OWN_SALARY = String.raw`(?:o\s+)?meu\s+sal[áa]rio`
const PAYROLL_BEFORE_AMOUNT = String.raw`(?:${PAYROLL_SUBJECT}(?:(?:me\s+)?${PAYROLL_VERB}\s+${OWN_SALARY}|me\s+${PAYROLL_VERB}\s+(?:o\s+)?sal[áa]rio)|${OWN_SALARY}\s+foi\s+(?:pago|depositado)(?:\s+pel[oa]\s+${EMPLOYER})?)`
const PAYROLL_AMOUNT_FIRST = String.raw`${PAYROLL_SUBJECT}me\s+${PAYROLL_VERB}\s+`
const PAYROLL_CLAIM = new RegExp(String.raw`${PAYROLL_LEAD}(?:${PAYROLL_BEFORE_AMOUNT}(?![\wÀ-ÿ])|${PAYROLL_AMOUNT_FIRST}(?=[^.;!?]{1,65}\bde\s+sal[áa]rio(?![\wÀ-ÿ])))`, 'i')
const PAYROLL_DENIED = new RegExp(String.raw`${PAYROLL_LEAD}${PAYROLL_SUBJECT}(?:ainda\s+)?(?:n[ãa]o|nem|nunca|n)\s+(?:me\s+)?${PAYROLL_VERB}\s+${OWN_SALARY}(?![\wÀ-ÿ])`, 'i')
const PAYROLL_OF_ANOTHER = new RegExp(String.raw`${PAYROLL_LEAD}${PAYROLL_SUBJECT}(?:me\s+)?${PAYROLL_VERB}\s+(?:o\s+)?sal[áa]rio\s+d[ao]\s+(?:minh[ao]|su[ao])\s+(?:irm[ãa]o|irm[ãa]|m[ãa]e|pai|filh[oa]|marido|esposa|amig[oa]|colega)(?![\wÀ-ÿ])`, 'i')
const PAYROLL_AFTER_AMOUNT = new RegExp(String.raw`${PAYROLL_LEAD}${PAYROLL_AMOUNT_FIRST}(${CASH_PAIR_VALUE})\s+de\s+sal[áa]rio$`, 'i')
const PAYROLL_WITH_AMOUNT = new RegExp(String.raw`${PAYROLL_LEAD}${PAYROLL_BEFORE_AMOUNT}\s*[,:]?\s+(?:(?:de|no\s+valor\s+de)\s+)?(${CASH_PAIR_VALUE})$`, 'i')

const PAYROLL_CONTRAST = /\b(?:mas|por[ée]m|s[óo]\s+que)\s*$/i
const RESTRICTED_PAYROLL = /^(?:s[óo]|apenas|somente)\s+(?:(?<partial>entrou|caiu)|(?<future>entra|cai|vai\s+(?:entrar|cair)))\b/i

function payrollCreditQualifier(text: string): 'pending' | 'partial' | undefined {
  if (text.includes('?')) return undefined
  const qualifier = text.match(RESTRICTED_PAYROLL)?.groups
  return PAYMENT_NOT_RECEIVED.test(text) || qualifier?.future ? 'pending' : qualifier?.partial ? 'partial' : undefined
}

function readOwnPayrollReceipt(text: string): IncomeAction | undefined {
  const cash = text.replace(/(?:\s+n[ée])?\s*[.!]+$|\s+n[ée]$/i, '').trim()
  const match = cash.match(PAYROLL_WITH_AMOUNT) || cash.match(PAYROLL_AFTER_AMOUNT)
  const amount = parseMoney(match?.[1] || '')
  return amount > 0 ? { kind: 'income', amount, category: 'salario' } : undefined
}

const FIXED_PAYMENT_STILL_DUE = /^(?:(?:eu|e|tipo|ainda|entao)\s+)*(?:preciso|tenho\s+(?:de|que)|falta)\s+(?:pagar|quitar)\b.*\b(?:internet|luz|energia|agua|aluguel|condominio|boleto)\b/

const BILL_ARRIVAL_WITH_AMOUNT = /^(?:a\s+)?(?:conta|boleto|fatura)\s+[^.!?;]{1,65}?\s+que\s+(?:chegou|veio)\b/

const BILL_PAYMENT_WITH_ARRIVAL = /(^|[.!;]\s*|\s+e\s+)((?:(?:eu|ontem|hoje|anteontem|ja|já)\s+)*(?:paguei|quitei)\s+[^.!?;]{0,100}?)\s+que\s+(?:chegou|venceu|vence|vencia)\s+(?:(?:hoje|ontem|anteontem|amanh[ãa])(?![\wÀ-ÿ])|(?:no\s+)?dia\s+\d{1,2}(?![\wÀ-ÿ/]|\s+de\s+[\p{L}]))/giu

function separateBillArrivalFromPayment(text: string): string {
  return normalizeSpokenCalendarDays(text).replace(BILL_PAYMENT_WITH_ARRIVAL, (clause, boundary: string, payment: string) =>
    /\b(?:conta|luz|energia|agua|aluguel|internet|boleto|condominio)\b/.test(normalizeName(payment)) ? boundary + payment : clause)
}

/** "Duas" sem unidade é ambíguo, mas o preço por peça determina quantidade. */
function countedBusinessItem(text: string): string {
  return text.replace(/^(?:(?:é|eh|tipo)\s+)*((?:(?:eu|hoje|hj|ontem|anteontem)\s+)*(?:vendi|comprei))\s+(?:dois|duas)(?=\s+[\p{L}][\p{L}\s-]{1,30}?\s+(?:a|por|de)\s+[^.!?;]+\bcada\b)/iu, '$1 2')
}

export function analyzeMessage(
  input: string,
  opts?: { driver?: boolean; business?: boolean; today?: string; inheritedKind?: 'income' | 'expense' },
): MessageAnalysis {
  const today = opts?.today || todayISO()
  if (opts?.business) input = countedBusinessItem(spokenBusinessPrice(input))
  if (!opts?.driver) input = repeatDatedBillPayment(input.trim().replace(SETTLED_BILL, 'paguei'))
  // "Meu 13º caiu 1600": o 13 é o NOME do salário extra, não R$ 13,00.
  // "Recebi 1000 da Casa 1, O RESTO ELE PAGA SEMANA QUE VEM": o resto é outra
  // frase, sobre dinheiro que não entrou. Junto, a data futura dele fazia o app
  // perguntar se "semana que vem" já tinha acontecido — e a entrada se perdia.
  const bookingSeparated = opts?.business ? separateBusinessBookingDeposit(input.trim()) : input.trim()
  const comResto = (opts?.driver ? bookingSeparated : separaRestoDepois(bookingSeparated))
    // "A Casa 2 pagou SÓ 1000": o advérbio entre o verbo e o valor quebrava a
    // leitura, e a frase caía na ajuda.
    .replace(opts?.driver ? /(?!)/ : /\b((?:me\s+)?(?:pagou|pagaram|depositou|depositaram|transferiu|mandou))\s+(?:s[oó]|apenas|somente)\s+(?=(?:r\$\s*)?\d)/gi, '$1 ')
    // "Recebi 120 no cartão, A MAQUININHA COBROU 5": a taxa é um gasto do salão.
    .replace(opts?.business ? /\s*[,;]\s*(?:e\s+)?(?:a\s+)?maquininha\s+(?:me\s+)?(?:cobrou|comeu|descontou|tirou|levou|ficou\s+com)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)?)(?:\s+reais)?/i : /(?!)/, '. taxa da maquininha $1')
  const report = opts?.driver ? expandPricedRidesInReport(input.trim(), today) : comResto
  const reported = opts?.driver ? appAntesDoValor(expandDriverReport(report, today)) : report
  const prepared = somaEscrita(reported)
    .replace(DECIMO_TERCEIRO, 'décimo terceiro').replace(GIRIA_DE_COMBUSTIVEL, 'gasolina').replace(PAGO_NO_DEBITO, 'paguei $1')
  const unitPriceInput = precoPorUnidade(voltaSemUnidade(withoutPaymentBalanceContext(prepared)))
  const unitPrices = vendaPorUnidade(unitPriceInput, opts?.business)
  const normalizedReport = partesDoDia(totalComDoisPontos(abastecimentosRepetidos(valorPorCorrida(marcoDaRevisao(tanqueCheio(contagemDeItens(unitPrices)))))))
  const original = opts?.driver ? explicitDriverDistance(normalizedReport) : normalizedReport
  // Números por extenso viram algarismos ANTES dos regex, para reaproveitar
  // todo o parser já testado em vez de duplicá-lo.
  const { text: digits } = normalizeNumberWords(original)
  const normalized = opts?.driver ? explicitDriverDistance(digits) : digits

  const originalParts = segment(original, today, opts?.driver)
  const normalizedParts = segment(normalized, today, opts?.driver)
  // Os dois textos podem ter contagens diferentes de cláusula quando a
  // conversão muda a pontuação; nesse caso analisamos o texto normalizado
  // inteiro como uma cláusula só, para nunca perder conteúdo.
  const aligned = originalParts.length === normalizedParts.length

  const clauses: AnalyzedClause[] = []
  const parts = aligned ? originalParts : [{ text: original, start: 0, end: original.length }]

  /**
   * Data herdada: "ONTEM recebi 1800 e gastei 150" tem uma data só, dita uma
   * vez, valendo para a frase inteira. Sem herança a segunda ação caía em hoje
   * e o usuário só descobria depois de confirmar.
   */
  let inheritedDate: string | undefined
  let inheritedLabel: string | undefined
  /**
   * Verbo herdado: "ontem fiz 280 e hoje 320". O "fiz" da primeira metade vale
   * para a segunda — o usuário não repete o verbo ao mudar de dia. Sem isto o
   * app perguntava "esses R$ 320 foram ganho ou gasto?" numa frase que já
   * tinha respondido isso.
   */
  // "Ontem fiz 280" → "E HOJE 320": a continuação herda o sentido do
  // dinheiro da proposta na tela. Só para frase que começa com "e" — sem
  // isso o motorista era perguntado se os 320 foram ganho ou gasto.
  let inheritedKind: 'income' | 'expense' | undefined = /^\s*e\s/i.test(input) ? opts?.inheritedKind : undefined

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const isConversation = looksLikeConversation(part.text)
    const evaluateOffer = RIDE_EVALUATION_REQUEST.test(part.text) && (RIDE_OFFER_NOTICE.test(part.text)
      || PROSPECTIVE_RIDE.test(part.text) || RIDE_CONDITIONAL.test(part.text) || NEXT_RIDE_DISTANCE.test(part.text))
    const compareOffers = RIDE_COMPARISON_REQUEST.test(part.text) && /\b(?:corridas?|ofertas?)\b/i.test(part.text)
    const fixedPaymentStillDue = !opts?.driver && !part.text.includes('?') && FIXED_PAYMENT_STILL_DUE.test(normalizeName(part.text))
    const personalPayroll = !opts?.driver && !opts?.business
    const previous = parts[i - 1]?.text || ''
    const payrollContinuation = personalPayroll && PAYROLL_CLAIM.test(previous) && PAYROLL_CONTRAST.test(previous)
      ? payrollCreditQualifier(part.text) : undefined
    const isQuestion = !fixedPaymentStillDue && !payrollContinuation && !isConversation
      && (looksLikeQuestion(part.text) || evaluateOffer || compareOffers)
    const negated = looksNegated(part.text, opts?.driver)
    const following = parts[i + 1]?.text || ''
    const requestedPix = PIX_REQUEST.test(part.text)
    const payrollClaim = personalPayroll && !isQuestion && PAYROLL_CLAIM.test(part.text)
    const payrollQualifier = payrollClaim && PAYROLL_CONTRAST.test(part.text) ? payrollCreditQualifier(following) : payrollContinuation
    const payrollPending = personalPayroll && !isQuestion && (PAYROLL_DENIED.test(part.text) || payrollQualifier === 'pending')
    const payrollOfAnother = personalPayroll && !isQuestion && PAYROLL_OF_ANOTHER.test(part.text)
    const previousClause = clauses[clauses.length - 1]
    const previousPix = previousClause?.ambiguity?.financialEvent === 'pix'
    const rideCue = RIDE_OFFER_NOTICE.test(part.text) ? RIDE_OFFER_NOTICE
      : opts?.driver && SENT_ANOTHER_RIDE.test(part.text) && previousClause?.actions.some(a => a.kind === 'income' && a.category === 'corridas') ? SENT_ANOTHER_RIDE : undefined
    const declinedRide = rideCue && (negated || DECLINED_RIDE.test(part.text)
      || (/\b(?:mas|e|por[ée]m)\s*$/i.test(part.text) && DECLINED_NEXT.test(following)))
    const abandoned = /\b(?:mas|por[ée]m|s[óo]\s+que)\s*$/i.test(part.text) && WISH_ABANDONED.test(part.text)
      && (looksPast(following) || ABANDONING.test(following))
    const abandonedReply = ABANDONING.test(part.text) && WISH_ABANDONED.test(parts[i - 1]?.text || '')
    const onlyPlanned = !looksPast(part.text) && /\b(?:ia|iria)\s+/i.test(part.text) && declaresIntention(part.text)
    const refundDenied = REFUND_DENIED.test(part.text)
    const linkedPair = /(?:,\s*(?:e\s+)?|\s+e\s+)$/i.test(original.slice(0, part.start))
    const followsInflow = linkedPair && CASH_LIST_ITEM.test(normalizeNumberWords(part.text).text)
      && (inheritedKind === 'income' || !!(previousClause && INCOMING_CASH.test(previousClause.text)))
    const specializedInflow = !isQuestion && !negated ? inflowGuard(part.text, followsInflow) : undefined
    const installmentCompletion = !isQuestion && !negated && /\b(?:paguei|quitei)\b/i.test(part.text)
      && (PAID_INSTALLMENT_COUNT.test(normalizeNumberWords(part.text).text)
        || (previousClause?.actions.some(action => action.kind === 'card-purchase')
          && PAID_FIRST_INSTALLMENT.test(normalizeNumberWords(part.text).text)))
    const internalTransfer = !isQuestion && !negated && looksPast(part.text)
      && (TO_OWN_ACCOUNT.test(normalizeNumberWords(part.text).text)
        || (/\b(?:pix|transferi|mandei|enviei)\b/i.test(part.text) && OWN_ACCOUNTS.test(part.text)))
    const receiptMention = RECIPIENT_OF_PAYMENT.test(part.text) || /\brecebi\b[^.;!?]*\bpix\b/i.test(part.text)
    const standalonePending = /^(?:o\s+)?(?:pix|dinheiro|pagamento)\s+/i.test(part.text) && PAYMENT_NOT_RECEIVED.test(part.text)
    const promisedExtra = opts?.driver && !isQuestion && !negated && DRIVER_EXTRA_PROMISE.test(part.text)
    const deniedSpokenPix = !opts?.driver && /\b(?:n[ãa]o|nem|nunca)\s+me\s+fez\s+(?:um|o)\s+pix\b/i.test(part.text)
    const salonText = opts?.business && !isQuestion ? normalizeName(part.text) : ''
    const salonPayment = salonText.match(SALON_PAYMENT_CLAIM)
    const contradictsReceipt = /\b(?:mas|por[ée]m|s[oó]\s+que)\s*$/i.test(part.text)
    const salonCreditPending = !!salonPayment && (!!salonPayment.groups?.denied
      || ((contradictsReceipt || /\be\s*$/i.test(part.text)) && (PAYMENT_NOT_RECEIVED.test(following) || SALON_CREDIT_MISSING.test(following))))
    const nextCardQualifier = salonText ? normalizeName(following) : ''
    const cardSale = salonCardSale(salonText)
    const salonCardPending = cardSale
      ? salonCardUnpaid(salonText) || (SALON_CARD_QUALIFIER.test(nextCardQualifier) && salonCardUnpaid(nextCardQualifier))
      : SALON_CARD_QUALIFIER.test(salonText) && salonCardUnpaid(salonText) && salonCardSale(normalizeName(previous))
    // A data prometida pertence ao pagamento que ainda falta.
    const salonDeferred = salonText && !/^\s*(?:e\s+)?(?:se|caso|supondo)\b/i.test(original)
      && ((SALON_SERVICE_CUE.test(salonText) && !SALON_ACTUAL_CREDIT.test(salonText)
      && (salonDeferredPayment(salonText) || salonDeferredPayment(nextCardQualifier)))
      || (salonDeferredPayment(salonText) && SALON_SERVICE_CUE.test(normalizeName(previous))))
    const salonRecipient = salonPayment ? businessPaymentRecipient(part.text) : undefined
    const needsCardSettlement = salonRecipient === 'self'
      && /\b(?:credito|parcelas?|cartao(?!\s+(?:de\s+)?debito))\b/.test(normalizeName(part.text))
    const paymentPending = deniedSpokenPix || standalonePending || PAYMENT_DENIED.test(part.text) || SOURCE_NOT_PAID.test(part.text)
      || salonDeferred || (opts?.business && !isQuestion && !negated && salonServiceAwaitingPayment(part.text))
      || salonCreditPending || (receiptMention && (NAMED_PAYMENT_PENDING.test(part.text)
        || (contradictsReceipt && PAYMENT_NOT_RECEIVED.test(following))))
    // "To devendo quanto" é pergunta mesmo sem o ponto de interrogação.
    const fiado = !opts?.driver && !isQuestion && !negated && !/(?<![\p{L}])(?:quanto|qual|quem|quando)(?![\p{L}])/iu.test(part.text)
    const businessPayment = opts?.business && !isQuestion && !negated
      ? parseBusinessEntry(part.text, spokenPayerName) : undefined
    const businessPayer = businessPayment?.kind === 'income' && !!businessPayment.origin
    const askSalonRecipient = !!salonPayment && !salonRecipient && !negated && !paymentPending && !businessPayer
      && /\b(?:(?:via|por|no|pelo)\s+pix|em\s+dinheiro)\b/i.test(part.text)
    const businessCount = opts?.business && !isQuestion && !negated
      && BUSINESS_COUNT_ONLY.test(normalizeName(normalizeNumberWords(part.text).text))
    const rentalDeposit = !opts?.driver && !isQuestion && !negated
      && RENTAL_DEPOSIT_CONTEXT.test(part.text) && RENTAL_DEPOSIT.test(normalizeNumberWords(part.text).text)
    const localExplanation = rentalDeposit
      ? 'A caução do imóvel é um depósito que pode precisar ser devolvido. Nenhum lançamento de aluguel foi preparado para esse valor.'
      : specializedInflow || (internalTransfer ? INTERNAL_TRANSFER_REPLY
      : quotedOrExample(part.text) || (!isQuestion && !negated && NEGATIVE_MONEY_STATEMENT.test(part.text)
        ? 'O valor informado é negativo. Diga se foi uma taxa, uma devolução ou outro débito e qual foi o valor.'
        : declinedRide && !part.text.includes('?') ? 'A corrida não aconteceu. Nenhum lançamento foi preparado.'
      : !isQuestion && !negated && CREDIT_RETURN.test(part.text) && CREDIT_POSTED_TO_INVOICE.test(part.text)
        ? 'Esse valor virou crédito na fatura do cartão. Confira o ajuste na fatura do banco.'
      : !isQuestion && !negated && CREDIT_RETURN.test(part.text) && CREDIT_CARD_NOT_PIX.test(part.text)
        ? 'O valor voltou pelo cartão. Confira se aparece como crédito na fatura do banco.'
      : opts?.business && !negated && businessScheduleCommand(part.text)
        ? 'Para agendar, remarcar ou cancelar um atendimento, abra a Agenda. Nenhuma movimentação foi preparada para esse horário.'
      : !opts?.driver && !isQuestion && !negated && !/\b(?:paguei|quitei|descontou|debitaram)\b/i.test(part.text) && BILL_ARRIVAL_WITH_AMOUNT.test(normalizeName(part.text))
        ? 'A chegada da conta é uma previsão. Confirme o pagamento quando o dinheiro sair.'
      : fixedPaymentStillDue && !negated
        ? 'Esse pagamento ainda está pendente. Acompanhe a previsão no Planejamento e confirme a saída quando pagar.'
      : businessCount ? 'Entendi a quantidade. Quanto você recebeu? Diga o valor total para eu preparar o lançamento.'
      : opts?.business && UNIT_PURCHASE_DEPOSIT_UNCLEAR.test(part.text) ? 'Qual foi o valor do sinal que você pagou e em que dia?'
      : opts?.business && UNIT_PURCHASE_PENDING.test(part.text) ? 'A compra ficou com pagamento pendente. Quando pagar, diga quanto saiu e em que dia.'
      : UNIT_SALE_PENDING.test(part.text) ? 'Há pagamento pendente nessa venda. Se recebeu uma parte, diga quanto entrou para eu preparar o lançamento.'
      : installmentCompletion ? 'Para baixar parcelas específicas, abra o plano em Cartões e parcelamentos e marque as parcelas que foram pagas.'
      : promisedExtra ? (/\bgorjeta\b/i.test(part.text) ? 'A gorjeta' : 'O bônus') + ' ainda está pendente. Quando receber, diga o valor e a data.'
      : payrollPending ? 'Esse salário ainda está pendente. Quando cair, diga o valor e o dia do recebimento.'
      : payrollQualifier === 'partial' ? 'Qual foi o valor e a data do crédito que realmente entrou na sua conta? O valor depositado pode ser diferente.'
      : payrollOfAnother ? 'Esse salário é de outra pessoa. Se entrou na sua conta para você repassar, diga como foi a transferência.'
      : salonCardPending ? 'O repasse do cartão ainda está pendente. Quando entrar no seu caixa, diga o valor creditado e a data.'
      : paymentPending ? 'O recebimento ainda está pendente. Quando o dinheiro entrar, diga o valor e a data.'
      // "Fiz uma manicure de 45 na Carla, MAS ELA FICOU ME DEVENDO": as duas
      // partes dão a MESMA explicação (as notas são juntadas sem repetir), e o
      // serviço não vira entrada.
      : fiado && RESTO_DEPOIS_SOZINHO.test(part.text) ? 'O restante ainda não entrou, então não lancei essa parte. Quando receber, diga quanto entrou que eu registro.'
      // Motorista fora (regra 2): a corrida fiada já vira só a viagem.
      : fiado && OWED_TO_ME.test(following) && !/\d/.test(following) && /\d/.test(part.text) ? owedReply(`${part.text} ${following}`)
      : fiado && OWED_TO_ME.test(part.text) ? owedReply(!/\d/.test(part.text) && previousClause && /\d/.test(previousClause.text) ? `${previousClause.text} ${part.text}` : part.text)
      : fiado && I_OWE.test(part.text) && previousClause?.actions.some(a => a.kind === 'card-payment')
        ? 'O que ficou devendo continua pendente. Só a parte já paga sai do saldo após confirmar.'
      : fiado && I_OWE.test(part.text) && /\d/.test(part.text) ? 'Não registrei nada: ficar devendo não tira dinheiro da conta. Quando você pagar, diga quanto pagou que eu lanço.'
      : opts?.driver && !isQuestion && !negated && DISTANCE_ON_FOOT.test(normalizeNumberWords(part.text).text)
        ? 'A quilometragem do veículo conta os trechos dirigidos.'
      : needsCardSettlement ? 'O pagamento foi no cartão. Se já houve repasse ao seu caixa, diga quanto entrou e em que dia.'
      : salonRecipient === 'other' ? 'O pagamento foi descrito para outra pessoa. Se afetou seu caixa, diga como o dinheiro entrou ou saiu.'
      : !businessPayer && salonRecipient !== 'self' && !askSalonRecipient && !payrollClaim && thirdPartyReference(part.text) ? 'Esse trecho fala da movimentação de outra pessoa. Se afetou sua conta, diga se o dinheiro entrou ou saiu e qual foi o valor.'
      : !isQuestion && !negated && (PRICE_PER_LITER.test(part.text) || PRICE_CHANGE.test(part.text))
        ? 'Isso é o preço do litro, não um abastecimento: não registrei nada. Quando abastecer, diga quanto pagou, por exemplo "abasteci 150", que eu lanço.'
      : !isQuestion && !negated && INCOMING_CASH.test(part.text) && /\d/.test(part.text) && DEBT_INFLOW.test(original)
        ? 'Esse valor entrou, mas é dívida: vai ter que ser devolvido, então não entra como receita. Se quiser o saldo certo, me diga o saldo atual ("meu saldo é …"). Se foi saque no cartão de crédito, registre em Cartões e parcelamentos, que ele entra como entrada financiada.'
      : undefined))
    const unrealized = !isQuestion && (abandoned || abandonedReply || onlyPlanned || declinedRide || refundDenied || RIDE_CONDITIONAL.test(part.text) || ALMOST_HAPPENED.test(part.text))
    const canShareContext = !isQuestion && !isConversation && !negated && !unrealized && !localExplanation
    // A expressão subordinada continua no texto da cláusula para o vínculo
    // com a conta fixa, mas não é candidata à data do desembolso.
    const paymentText = !opts?.driver && !isQuestion && /\bque\s+(?:chegou|venceu|vence|vencia)\b/i.test(part.text)
      ? separateBillArrivalFromPayment(part.text) : part.text
    let clock: ReturnType<typeof spokenClock> = isQuestion ? { remaining: paymentText } : spokenClock(paymentText)
    const shiftPause = opts?.driver && canShareContext && clock.span ? readShiftPause(clock.remaining) : undefined
    if (shiftPause) clock = { ...clock, remaining: shiftPause.remaining }
    const originalMoney = spokenMoney(expandWeekdayAlternatives(clock.remaining))
    const normalizedForParser = clock.remaining !== part.text ? normalizeNumberWords(clock.remaining).text : aligned ? normalizedParts[i].text : normalized
    const forParserRaw = spokenMoney(expandWeekdayAlternatives(normalizedForParser))
    const textoDoPagamento = (text: string) => canShareContext
      ? readPaidBillReference(text, today, { dueOnly: !opts?.driver })?.paymentText ?? text : text
    const invoiceOriginal = readInvoiceReference(textoDoPagamento(originalMoney), today)
    const invoiceParser = forParserRaw === originalMoney ? invoiceOriginal : readInvoiceReference(textoDoPagamento(forParserRaw), today)
    const forParser = invoiceParser.paymentText
    const id = clauseId()

    // TODAS as expressões de data são retiradas ANTES de o parser rodar. Só a
    // primeira era retirada, e a que sobrava no texto virava número e descrição
    // do lançamento: "ontem gastei 50 e daqui a 3 dias pago mais 100" criava uma
    // despesa fantasma de R$ 3,00, datada de ontem.
    let datesOriginal = datesMentioned(invoiceOriginal.paymentText, today, isQuestion)
    let datesParser = datesMentioned(forParser, today, isQuestion)
    let hintOriginal = datesOriginal.length ? null : findUnresolvedTemporalHint(invoiceOriginal.paymentText, opts?.driver)
    let hintParser = datesParser.length ? null : findUnresolvedTemporalHint(forParser, opts?.driver)

    // "em 6 meses" em "quero comprar um celular de 5000 em 6 meses" é o PRAZO
    // da meta, não a data de um fato. Só as formas relativas colidem assim, e o
    // desempate é o parser: se a frase inteira produz uma meta, a expressão
    // pertence a ela e não pode ser arrancada do texto. Vale para toda data
    // futura: "até dezembro DO ANO QUE VEM" perdia o ano e o prazo encurtava.
    let prazoDaMeta = false
    if (datesOriginal.some(isFutureDate) || datesParser.some(isFutureDate)) {
      const full = parseNaturalFull(forParser, { driver: opts?.driver })
      if (full.actions.some(a => a.kind === 'goal' || a.kind === 'goal-update')) {
        prazoDaMeta = true
        datesOriginal = datesOriginal.filter(d => !isFutureDate(d))
        datesParser = datesParser.filter(d => !isFutureDate(d))
        hintOriginal = null
        hintParser = null
      }
    }
    if (hintOriginal || hintParser) {
      const full = parseNaturalFull(forParser, { driver: opts?.driver })
      if (full.actions.some(a => a.kind === 'goal' || a.kind === 'goal-update')) {
        hintOriginal = null
        hintParser = null
      }
    }

    // O trecho que fala do FUTURO não descreve o fato passado. Sem recortá-lo,
    // "gastei 40 hoje e amanhã vou pagar 120" gravava a despesa de hoje com a
    // descrição "Vou pagar 120" — o plano contaminava o lançamento real.
    const dateAlternatives = alternativeDates(forParser, datesParser)
    const alternatives = !looksLikeQuestion(part.text) && looksPast(part.text) ? dateAlternatives : undefined
    let base = alternatives ? `${forParser.slice(0, alternatives.start)} ${forParser.slice(alternatives.end)}` : forParser
    let reportedText = part.text
    const futParser = datesParser.find(isFutureDate)
    const pastParser = datesParser.find(d => d.kind === 'date')
    if (futParser && pastParser && !alternatives) {
      const retoma = datesParser.find(d => d.kind === 'date' && d.start > futParser.start)?.start ?? forParser.length
      // Em "paguei 50 hoje e 70 amanhã", o segundo valor compartilha o verbo
      // com o primeiro, mas pertence à data futura que vem depois dele.
      const afterFuture = forParser.slice(futParser.end).trim()
      const scopedAmount = opts?.driver && !isQuestion && !declaresIntention(afterFuture)
        ? forParser.slice(pastParser.end, futParser.start).match(TRAILING_DATED_AMOUNT) : null
      const startOfFuture = scopedAmount ? pastParser.end + scopedAmount.index! : futParser.start
      base = `${forParser.slice(0, startOfFuture)} ${forParser.slice(retoma)}`
      if (scopedAmount) reportedText = base
    }
    if (hintParser && !datesParser.length) {
      base = `${base.slice(0, hintParser.start)} ${base.slice(hintParser.end)}`
    }

    // O prazo da meta fica no texto: a proteção acima filtrava as datas, mas
    // aqui elas eram procuradas de novo e arrancadas — "em 6 meses" chegava ao
    // parser sem o prazo, e a meta nascia sem ele.
    let semData = base
    for (const d of (isQuestion ? datesMentioned(base, today, true) : findAllDates(base, today))
      .filter(d => !(prazoDaMeta && isFutureDate(d))).sort((a, b) => b.start - a.start)) {
      semData = semData.slice(0, d.start) + ' ' + semData.slice(d.end)
    }
    // Conector órfão deixado pelo recorte ("gastei 40 e") não é descrição.
    // Borda explícita (regra 67b): com `\b`, o "e" de "mãE" contava como
    // palavra solta — "dei 100 pra minha mãe" gravava "Minha mã".
    semData = semData.replace(/\s{2,}/g, ' ').replace(/[\s,;]*(?<![\wÀ-ÿ])(?:e|mas|por[ée]m)\s*$/i, '').trim()
    if (isInvoicePaymentStatement(forParser)) semData = semData.replace(/\s+(?:em|no\s+dia|na\s+data)\s*$/i, '').trim()

    // A expressão de dia foi RETIRADA do texto acima. O parser precisa saber que
    // ela existia: "deu 200 hoje" chega como "deu 200", e é justamente o "hoje"
    // que transforma um número solto no resultado do dia do motorista.
    // A checagem de recorrência é no texto ORIGINAL: "todo dia 10" tem o "dia
    // 10" arrancado como data logo acima, e o que sobra ("minha conta de luz é
    // 150 todo") não parece mais conta nenhuma. Sem isto o resultado do dia
    // perguntava "esses R$ 150 foram ganho ou gasto?" para uma conta de luz.
    // "Fiz 18 corridas E TIREI 410": o corte antes do verbo deixa o valor numa
    // cláusula sem dia, e a jornada da cláusula anterior é o contexto que
    // faltava — sem ele os R$ 410 eram "não registrei esta parte".
    const jornadaAntes = !!opts?.driver
      && !!previousClause?.actions.some(a => a.kind === 'work' && ((a.trips || 0) > 0 || a.km || a.hours))
      && !previousClause.actions.some(a => a.kind === 'income')
    const dayHint = !looksRecurring(part.text)
      && ([...datesOriginal, ...datesParser].some(d => d.kind === 'date') || jornadaAntes)
    const lida = semData || forParser
    const fala = invoiceParser.referenceMonth ? lida.replace(/\b(?:antecipei|adiantei)\b/i, 'paguei') : lida
    const pixSent = previousPix && !requestedPix && !isQuestion && !negated ? fala.match(PIX_CONTEXT_SENT) : null
    const sentAmount = pixSent ? parseFirstAmount(pixSent[1]) : NaN
    const closedPix = sentAmount > 0 || (previousPix && PIX_CONTEXT_DENIED.test(fala))
    if (closedPix) previousClause.ambiguity = undefined
    const receivedPayment = !requestedPix && !isQuestion && !negated && !localExplanation ? readReceivedPayment(opts?.driver ? fala : payerBeforeAmount(spokenPixPaid(fala))) : undefined
    const refundMention = REFUND_VERB.test(fala) || CREDIT_RETURN.test(fala)
    const caixaDoReembolso = REEMBOLSO_NA_CONTA.test(fala.replace(/[.!]+$/, '').trim())
    const creditoNaFatura = refundMention && !caixaDoReembolso && /\b(?:cart[ãa]o|fatura|cr[ée]dito)\b/i.test(fala)
    const devolveram = !isQuestion && !refundDenied && !creditoNaFatura && (!/\bestorn/i.test(fala) || caixaDoReembolso)
      && !/\b(?:disse|falou|prometeu|avisou)\b/i.test(fala) ? ME_DEVOLVERAM.map(re => fala.match(re)).find(Boolean) : undefined
    const primeiroReembolso = RECEBI_REEMBOLSO.map(re => fala.match(re)).find(Boolean) || devolveram
    const maisReembolso = primeiroReembolso ? null : fala.match(REEMBOLSO_ADICIONAL)
    const mencaoReembolso = primeiroReembolso || maisReembolso
    const reembolso = mencaoReembolso && reembolsoRecebido(mencaoReembolso, fala)
    const antesDoReembolso = reembolso && maisReembolso ? fala.slice(0, maisReembolso.index).trim() : fala
    const extraDaFatura = isInvoicePaymentStatement(antesDoReembolso) ? [...antesDoReembolso.matchAll(INVOICE_EXTRA_AMOUNT)][0] : undefined
    const comandoPrincipal = extraDaFatura ? antesDoReembolso.slice(0, extraDaFatura.index).trim()
      : followsInflow && previousClause?.localExplanation && INCOMING_CASH.test(previousClause.text) ? `recebi ${antesDoReembolso}` : antesDoReembolso
    const barePair = canShareContext && linkedPair && inheritedKind ? cashPair(comandoPrincipal) : undefined
    const unclearDirection = barePair && barePair.kind !== inheritedKind ? barePair : undefined
    const fuelFirst = opts?.driver && canShareContext ? comandoPrincipal.match(REFUEL_KIND_FIRST) : null
    const linkedRefuel = linkedPair && previousClause?.actions.length === 1 && previousClause.actions[0].kind === 'fuel'
    const expenseFirst = fuelFirst && (fuelFirst[1] || linkedRefuel) ? `abasteci ${fuelFirst[3]} de ${fuelFirst[2]}` : comandoPrincipal
    const namedBill = !opts?.driver && canShareContext && paymentText === part.text ? expenseFirst.match(NAMED_BILL_PAID) : null
    const comando = namedBill ? `paguei ${namedBill[2]} de ${namedBill[1]}`
      : canShareContext ? cashPairCommand(expenseFirst, linkedPair ? inheritedKind : undefined) : expenseFirst
    const businessContext = opts?.business && canShareContext && !looksRecurring(part.text) && !declaresIntention(part.text)
    const netReceipt = businessContext ? parseBusinessNetReceipt(comandoPrincipal) : undefined
    const deposit = businessContext ? parseSalonDeposit(comandoPrincipal, spokenPayerName) : undefined
    const paidDeposit = deposit && 'action' in deposit ? deposit : undefined
    const businessAction = paidDeposit?.action || netReceipt?.action
      || (businessContext && !deposit ? parseBusinessEntry(comandoPrincipal, spokenPayerName) : undefined)
    const payrollReceipt = payrollClaim && canShareContext ? readOwnPayrollReceipt(fala) : undefined
    const specializedAction = businessAction || payrollReceipt
    const heldSalonReceipt = askSalonRecipient && canShareContext && !businessAction
      ? parseBusinessEntry(comandoPrincipal, spokenPayerName, { receiptNeedsConfirmation: true }) : undefined
    const cubicGnv = opts?.driver ? readCubicGnv(comandoPrincipal) : undefined
    // "Paguei 130 da fatura?" é consulta. O leitor genérico aceitava o
    // valor como despesa avulsa quando a leitura de pagar a fatura recusava.
    const invoiceVerification = !opts?.driver && isQuestion && PAID_INVOICE_PART.test(comandoPrincipal)
    const parsed: ReturnType<typeof parseNaturalFull> = invoiceVerification ? { actions: [] }
      : cubicGnv ? { actions: canShareContext && cubicGnv.expense ? [cubicGnv.expense] : [] }
      : deposit && 'question' in deposit ? { actions: [], ambiguity: { question: deposit.question, options: [] } }
      : specializedAction ? { actions: [specializedAction] } : (unclearDirection || askSalonRecipient) ? { actions: [], ambiguity: undefined }
      : parseNaturalFull(comando, { driver: opts?.driver, dayHint, inheritedKind })
    if (sentAmount > 0) {
      parsed.actions = financialEventActions('pix', sentAmount, !!opts?.driver)
      parsed.ambiguity = undefined
    }
    if (receivedPayment && !specializedAction && !deposit) {
      parsed.actions = receivedPayment.uncertain || receivedPayment.creditSource ? [] : [receivedPayment.action]
      parsed.ambiguity = undefined
    }
    const fatura = parsed.actions.find(a => a.kind === 'card-payment')
    const resolved = datesOriginal.length ? datesOriginal : datesParser
    const datasDitas = resolved.filter(d => d.kind === 'date' || d.kind === 'future').map(d => d.date)
    const datasSeparadas = new Set(datasDitas).size > 1
    let despesasDaFatura: ParsedAction[] = []
    if (fatura && extraDaFatura) {
      // "Paguei 80 da fatura e 50 no mercado": o verbo também governa o
      // segundo valor quando o destino identifica uma despesa independente.
      const extra = antesDoReembolso.slice(extraDaFatura.index)
        .replace(/^\s*e\s+(?:mais\s+)?/i, '')
      const despesa = !datasSeparadas && !resolved.some(d => d.kind === 'ambiguous')
        && !INVOICE_CONTEXT.test(extra) && !/\bou\b/i.test(extra)
        && /^(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?\s+(?:no|na|em)\s/i.test(extra)
        ? parseNaturalFull(`paguei ${extra}`, { driver: opts?.driver, dayHint }) : undefined
      if (despesa?.actions.length && !despesa.ambiguity && despesa.actions.every(a => a.kind === 'expense' && a.category && a.category !== 'outros-out')) {
        despesasDaFatura = despesa.actions
        parsed.actions.push(...despesa.actions)
      } else if (fatura.amount === undefined && INVOICE_CONTEXT.test(extra)) {
        parsed.actions = parsed.actions.filter(a => a !== fatura)
        parsed.ambiguity = { question: 'Qual foi o valor que você pagou da fatura? Explique também o segundo valor que citou.', options: [] }
      }
    }
    const direcaoIncerta = !!(maisReembolso && reembolso && !parsed.actions.some(a => a.kind === 'income'))
    // "Furou o pneu, foi mais 30" descreve um custo, não outra corrida
    // concluída. O verbo "foi" isolado é ambíguo no perfil motorista.
    const tireIncident = /\b(?:furando|furou|furei)\s+(?:o\s+)?pneu\b/i.test(part.text)
    const tireCost = tireIncident ? parseFirstAmount(part.text) : NaN
    const readActions: ParsedAction[] = tireIncident && tireCost > 0
      ? [{ kind: 'expense', amount: tireCost, category: 'manutencao', description: 'Pneu' }]
      : reembolso && !direcaoIncerta ? primeiroReembolso ? [reembolso] : [...parsed.actions, reembolso]
        : /\bcashback\b/i.test(fala) && caixaDoReembolso ? parsed.actions.map(action =>
          action.kind === 'income' ? { ...action, category: 'outros-in', description: 'Cashback' } : action) : parsed.actions
    const categorized = businessContext ? readActions.map(a =>
      a.kind === 'expense' && (!a.category || a.category === 'outros-out') && a.description && isSalonMaterial(a.description)
        ? { ...a, category: BUSINESS_CATEGORIES.materials } : a) : readActions
    const netAmounts = categorized.some(a => a.kind === 'income')
      ? [...comando.matchAll(STATED_NET_CASH)].map(m => parseMoney(m.groups?.before || m.groups?.after)) : []
    const actions0 = netAmounts.length ? categorized.map(action =>
      action.kind === 'income' && netAmounts.includes(action.amount) ? { ...action, reportedNet: true } : action) : categorized
    const possibleBalances = canShareContext ? alternateBalances(comando) : undefined
    let ambiguity: AnalyzedClause['ambiguity'] = possibleBalances ? {
      field: 'amount-choice',
      question: 'Qual é o saldo atual da conta?',
      options: possibleBalances.map(amount => ({ label: fmtBRL(amount), value: fmtBRL(amount), actions: [{ kind: 'balance', amount }] })),
    } : primeiroReembolso && reembolso ? undefined : parsed.ambiguity
    if (!ambiguity && direcaoIncerta && reembolso) {
      ambiguity = { question: `O reembolso de ${fmtBRL(reembolso.amount)} entrou ou saiu da sua conta?`, options: [] }
    }

    // O verbo herdado só vale para a PRÓXIMA metade se esta metade disse uma
    // coisa só: "ganhei 200 e gastei 50" não deixa contexto, deixa confusão.
    const kindsDinheiro = actions0.filter(a => a.kind === 'income' || a.kind === 'expense')
    if (canShareContext && kindsDinheiro.length && new Set(kindsDinheiro.map(a => a.kind)).size === 1) {
      inheritedKind = kindsDinheiro[0].kind as 'income' | 'expense'
    }
    let actions = actions0
    let date: string | undefined
    let dLabel: string | undefined
    let dateAmbiguity: AnalyzedClause['dateAmbiguity']
    // A expressão pode aparecer só no texto normalizado ("daqui a três dias"):
    // ignorar esse caso seria descartar em silêncio exatamente o que a regra
    // temporal proíbe.
    const future = resolved.find(isFutureDate)
    const period = resolved.find(isPeriodDate)
    const invalid = resolved.find(isInvalidDate)
    const past = resolved.find(d => d.kind === 'date')
    // Quando há plano futuro e fato passado na mesma frase, a ordem das duas
    // metades não pode decidir qual delas sobrevive. `base` já isolou o fato;
    // aqui ligamos a ele a data passada mesmo quando o plano veio primeiro.
    const primary = future && past ? past : resolved[0]
    let temporal: TemporalSignal | undefined
    if (alternatives) dateAmbiguity = { question: alternatives.question, options: alternatives.options }
    else if (primary && primary.kind === 'date') { date = primary.date; dLabel = primary.label }
    // "Meu salário cai dia 5" no dia 1º: o "dia 5" é o DIA DA RECORRÊNCIA, não
    // uma data a esclarecer. Perguntar "o dia 5 deste mês ainda não chegou?"
    // engolia a orientação de cadastrar a conta nos primeiros dias de cada mês.
    else if (primary && primary.kind === 'ambiguous' && !looksRecurring(part.text)) dateAmbiguity = { question: primary.question, options: primary.options }

    // "Faz meia hora": subtrai tempo real do relógio do aparelho antes de
    // conferir se o dia coincide com uma data explícita (inclusive à meia-noite).
    if (clock.minutesAgo !== undefined) {
      const reference = new Date()
      const happened = new Date(reference.getTime() - clock.minutesAgo * 60_000)
      const elapsedDate = toISO(happened)
      if (today !== toISO(reference) || date && date !== elapsedDate) {
        clock = { ...clock, invalid: true, minutesAgo: undefined }
      } else {
        if (elapsedDate !== today) { date = elapsedDate; dLabel = dateLabel(elapsedDate, today) }
        clock = { ...clock, time: `${String(happened.getHours()).padStart(2, '0')}:${String(happened.getMinutes()).padStart(2, '0')}` }
      }
    }

    if (invalid) {
      temporal = {
        kind: 'invalid', text: invalid.text, label: invalid.label,
        question: invalid.question, actions: [],
      }
    } else if (future && !alternatives) {
      temporal = {
        kind: 'future', text: future.text, label: future.label,
        date: future.date, relative: future.relative,
        imprecise: future.imprecise, actions: [],
      }
    } else if (period) {
      temporal = {
        kind: 'period', text: period.text, label: period.label,
        from: period.from, to: period.to, actions: [],
      }
    } else if (hintOriginal || hintParser) {
      const hint = hintOriginal || hintParser!
      temporal = {
        kind: 'unknown', text: hint.text, label: 'data não definida',
        question: `Você mencionou "${hint.text}", mas eu não consegui identificar uma data exata. Qual foi a data correta?`,
        actions: [],
      }
    }
    const limite = resolved.length === 1 && !invalid && looksPast(part.text) && !looksLikeQuestion(part.text)
      ? part.text.match(/\b(depois|ap[oó]s|a\s+partir|desde)\s+(?:d[eo]\s+|o\s+)?(?=(?:dia\s+)?\d)/i) : null
    if (limite) {
      const incluiData = /desde|partir/i.test(limite[1])
      const from = date ? addDays(date, incluiData ? 0 : 1) : undefined
      temporal = from && from <= today
        ? { kind: 'period', text: part.text.slice(limite.index), label: 'período do registro', from, to: today, actions: [] }
        : { kind: 'unknown', text: part.text.slice(limite.index), label: 'data não definida',
          question: 'Qual foi a data exata em que esse registro aconteceu?', actions: [] }
      date = undefined
      dateAmbiguity = undefined
    }
    // "Terça entrei 200 e QUARTA 130", dito numa quarta: a narração anda para a
    // frente. A quarta da semana passada ficaria ANTES da terça já contada; a
    // leitura que segue a ordem do relato é hoje.
    if (date && previousClause?.date && date === addDays(today, -7) && previousClause.date > date
      && /\b(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)\b/i.test(part.text) && !/\bpassad[oa]\b/i.test(part.text)) {
      date = today; dLabel = dateLabel(today, today)
      actions = actions.map(a => 'date' in a ? { ...a, date: today } as ParsedAction : a)
    }
    // "Anteontem 1800 da casa 1 e 1750 da casa 2 NO DIA SEGUINTE": a data é
    // relativa à anterior. Herdada inteira, os R$ 1.750 iam para anteontem.
    const relativo = canShareContext && !date && inheritedDate && !dateAmbiguity
      ? part.text.match(/\b(?:n[ao]\s+)?(?:(dia\s+seguinte|outro\s+dia)|(?:(um|1|dois|2|tr[êe]s|3)\s+dias?\s+(depois|antes))|(dia\s+anterior|v[ée]spera))\b/i) : null
    if (relativo && inheritedDate) {
      const n = relativo[1] ? 1 : relativo[4] ? -1 : (/^(?:dois|2)$/i.test(relativo[2]) ? 2 : /^(?:tr|3)/i.test(relativo[2]) ? 3 : 1) * (/antes/i.test(relativo[3]) ? -1 : 1)
      const candidate = addDays(inheritedDate, n)
      if (candidate <= today) {
        date = candidate; dLabel = dateLabel(candidate, today); temporal = undefined
        actions = actions.map(a => ('date' in a || a.kind === 'income' || a.kind === 'expense') ? { ...a, date: candidate } as ParsedAction : a)
      }
    }
    if ((canShareContext || (cardSale && salonCardPending)) && date && !requestedPix && !rideCue && !relativo) { inheritedDate = date; inheritedLabel = dLabel }
    else if (canShareContext && !date && inheritedDate && !temporal && !dateAmbiguity) { date = inheritedDate; dLabel = inheritedLabel }
    else if (canShareContext && !date && !temporal && !dateAmbiguity && previousClause?.date && looksNegated(previousClause.text, opts?.driver)
      && /(?<![\wÀ-ÿ])(?:s[óo]|apenas|somente)\s+$/i.test(original.slice(0, part.start))) {
      date = previousClause.date; dLabel = previousClause.dateLabel
    }
    if (ambiguity?.field === 'gas-kind') {
      const missingDate = !date && !!(dateAmbiguity || temporal) && looksPast(part.text)
      ambiguity = { ...ambiguity, ...(missingDate ? { field: 'gas-kind-needs-date',
        dateWindow: temporal?.kind === 'period' && temporal.from && temporal.to ? { from: temporal.from, to: temporal.to } : undefined } : {}),
        options: ambiguity.options.map(option => ({ ...option, actions: option.actions.map(action => {
        const withDate = date && DATABLE.has(action.kind) ? { ...action, date } : action
        return clock.time && (withDate.kind === 'expense' || withDate.kind === 'income') ? { ...withDate, time: clock.time } : withDate
      }) })) }
      if (missingDate && !actions0.length) { temporal = undefined; dateAmbiguity = undefined }
    }
    if (unclearDirection) {
      ambiguity = cashPairDirection(unclearDirection, date, !!temporal || !!dateAmbiguity)
      temporal = undefined
      dateAmbiguity = undefined
    }
    if (receivedPayment?.creditSource) {
      ambiguity = { question: 'O dinheiro entrou como pagamento recebido ou como crédito emprestado? Diga a origem para eu classificar.', options: [] }
    } else if (receivedPayment?.uncertain) {
      const dateMissing = !!temporal || !!dateAmbiguity
      const source = receivedPayment.pix ? 'Pix' : 'pagamento'
      ambiguity = { field: 'exact-amount', options: [],
        question: dateMissing ? `Qual foi o valor exato do ${source} e em que dia ele entrou?` : `Qual foi o valor exato do ${source} recebido?`,
        pendingActions: dateMissing ? undefined : [{ ...receivedPayment.action, date }],
      }
      temporal = undefined
      dateAmbiguity = undefined
    }

    // Origem por posição: "recebi 1800 da Casa 1, mais 1750 da Casa 2" tem duas
    // fontes numa cláusula só. Quando a quantidade de origens bate com a de
    // ações que aceitam origem, elas são pareadas na ordem; do contrário a
    // única origem encontrada vale para todas — e nenhuma é inventada.
    // Origem por PROXIMIDADE: numa cláusula como "recebi 1800 da casa 1 e 1750
    // da casa 2 gastei 200 de obra", parear por ordem não funciona (há 4 ações
    // que aceitam origem e só 2 fontes). Cada ação é ligada à fonte que aparece
    // logo depois do SEU valor no texto — e nenhuma origem é inventada.
    const origins = extractOrigins(part.text)
    // Posições comparáveis exigem o MESMO texto dos dois lados: com valor por
    // extenso ("cento e vinte da Casa 2 e cento e vinte do Uber") o número não
    // existe no texto original e as duas receitas caíam no fallback, herdando
    // a mesma origem. O pareamento usa o texto com algarismos.
    const textoPareamento = normalizeNumberWords(clock.remaining).text
    const origensPareamento = textoPareamento === part.text ? origins : extractOrigins(textoPareamento)
    const textoComValores = despesasDaFatura.length ? normalizeNumberWords(part.text).text : ''
    const extraOriginal = [...textoComValores.matchAll(INVOICE_EXTRA_AMOUNT)][0]
    const textoExtra = extraOriginal ? textoComValores.slice(extraOriginal.index) : ''
    const origensDoExtra = textoExtra ? extractOrigins(textoExtra) : []
    // A n-ésima ação com o mesmo valor aponta para a n-ésima ocorrência dele.
    const ocorrenciaDe = new Map<ParsedAction, number>()
    {
      const vistos = new Map<string, number>()
      for (const a of actions) {
        const v = (a as any).amount
        if (!(v > 0)) continue
        const n = vistos.get(String(v)) || 0
        ocorrenciaDe.set(a, n)
        vistos.set(String(v), n + 1)
      }
    }
    const datesForPairing = findAllDates(textoPareamento, today)
    const incomePositions = actions.flatMap(a => a.kind === 'income' ? [amountPosition(textoPareamento, a.amount, ocorrenciaDe.get(a) || 0, datesForPairing)] : [])
    let fewerTrips = 0

    actions = actions.map(a => {
      const next: any = { ...a }
      if (date && DATABLE.has(a.kind)) next.date = date
      if (clock.time && (a.kind === 'income' || a.kind === 'expense')) next.time = clock.time
      if (a.kind === 'card-payment' && invoiceParser.referenceMonth) next.referenceMonth = invoiceParser.referenceMonth
      const isExpenseExtra = despesasDaFatura.includes(a)
      const scopedOrigins = isExpenseExtra ? origensDoExtra : origensPareamento
      const at = isExpenseExtra ? amountPosition(textoExtra, next.amount)
        : amountPosition(textoPareamento, next.amount, ocorrenciaDe.get(a) || 0, datesForPairing)
      const incomeEnd = a.kind === 'income' && at >= 0 ? incomePositions.find(pos => pos > at) : undefined
      const hasRidePlatform = a.kind === 'income' && RIDE_PLATFORM_NAME.test(a.description || '')
      if (ORIGINABLE.has(a.kind) && !next.origin && scopedOrigins.length) {
        const perto = at >= 0
          ? scopedOrigins.find(o => o.at > at && (incomeEnd === undefined || o.at < incomeEnd))
          : undefined
        // Sem conseguir localizar o valor no texto, só usa a origem quando ela é
        // única — do contrário arriscaria colar a fonte errada no lançamento.
        const pick = perto || (scopedOrigins.length === 1 && (incomePositions.length < 2 || a.kind !== 'income' || at < 0) ? scopedOrigins[0] : undefined)
        if (pick) next.origin = pick.value
      }
      const incomeText = incomePositions.length > 1 && at >= 0 ? textoPareamento.slice(at, incomeEnd) : part.text
      if (a.kind === 'income' && !next.origin && !hasRidePlatform && at >= 0
        && /\b(?:recebi|ganhei|recebemos|caiu|entrou|pingou|dep[oô]sito|pagou)\b/i.test(textoPareamento.slice(0, at))) {
        const before = incomePositions.length === 1
          ? textoPareamento.match(/^\s*(d[ao]\s+.+?)\s+(?:eu\s+)?(?:recebi|ganhei|caiu|entrou)\b/i)?.[1] : undefined
        next.origin = payerAfterAmount(textoPareamento.slice(at, incomeEnd)) || (before ? explicitSpokenPayer(before) : undefined)
      }
      if (a.kind === 'income' && a.reportedNet && !next.origin && !hasRidePlatform) {
        const platform = incomeText.match(RIDE_AFTER_NET)?.[1]?.toLowerCase()
        if (platform) next.description = platform === 'uber' ? 'Uber' : platform === '99' ? '99' : 'inDrive'
      }
      // Receita com origem própria ("da Casa 2") não é corrida só porque a
      // frase cita Uber em outra parte. Vale para todo perfil; só o motorista
      // tem viagem implícita a descontar.
      const namesReceiptOutsidePlatform = a.kind === 'income' && next.origin && readIncomePlatformPrefix(comando, opts?.driver) && !a.description
      if (a.kind === 'income' && a.category === 'corridas' && !hasRidePlatform
        && (!RIDE_REFERENCE.test(incomeText) || namesReceiptOutsidePlatform)
        && (next.origin || (opts?.driver && NON_RIDE_RECEIPT.test(incomeText)))) {
        next.category = 'outros-in'
        if (opts?.driver) fewerTrips++
      }
      return next as ParsedAction
    })
    if (fewerTrips && !QUANTIDADE_DE_VIAGENS.test(normalizeNumberWords(part.text).text)) {
      actions = actions.flatMap(a => {
        if (a.kind !== 'work' || !a.trips || a.trips < 0) return [a]
        const { trips, ...work } = a
        if (trips > fewerTrips) return [{ ...work, trips: trips - fewerTrips }]
        return work.hours || work.km ? [work] : []
      })
    }

    // "Ganhei MAIS ontem OU hoje?" compara os dois dias: não é "qual deles".
    const comparaDias = /\b(?:mais|menos|melhor|pior)\b/i.test(part.text) && /\bou\b/i.test(part.text)
    const queryDates = isQuestion && dateAlternatives && !comparaDias ? dateAlternatives : undefined

    // Pergunta de ANÁLISE cita valores para serem avaliados, não registrados:
    // "essa corrida de 18 por 12 km vale a pena?" não é uma receita de 18.
    // Mas com verbo no passado o dinheiro JÁ saiu: "gastei 50 no mercado, vale
    // a pena trocar de plano?" é um fato mais uma opinião, e descartar tudo
    // fazia a despesa real do usuário desaparecer sem aviso.
    if (isQuestion && !looksPast(part.text)
      && /\bvale\s+a\s+pena\b|\bcompensa\b|\bdevo\s+aceitar\b|\bacei(?:to|tar)\b|\bpe(?:go|gar)\b/i.test(part.text)) {
      actions = []
    }

    // Relato NEGADO nunca vira lançamento: "não gastei 100" propunha registrar
    // a despesa de 100 — o erro mais perigoso possível num app de dinheiro.
    // A pergunta de sinal também cai: "nada de estacionamento 30 hoje" não pode
    // perguntar se os R$ 30 negados foram ganho ou gasto.
    if (negated) { actions = []; if (ambiguity?.options.some(o => o.actions.length)) ambiguity = undefined }
    if (unrealized) {
      actions = []
      ambiguity = undefined
      temporal = undefined
      dateAmbiguity = undefined
    }

    // Hipótese descreve um cenário, não um fato consumado.
    // "Supondo que eu ganhar 250 na uber" registrava os 250: a lista só
    // conhecia "se eu", e as outras formas de abrir uma hipótese passavam
    // direto. Uma hipótese que vira fato é dinheiro inventado.
    // "Exclui a despesa de 120 da luz" virava uma despesa NOVA de 120: pedido
    // de apagar nunca cria lançamento.
    if (PEDE_APAGAR.test(part.text)) actions = []
    if (/\bse\s+(?:eu|voc[êe]|a\s+gente)\b|\bt[ôo]\s+pensando\b|\bestou\s+pensando\b|\bacho\s+que\b|\bsupondo\b|\bimagina(?:ndo)?\s+que\b|\bvamos\s+supor\b|\bpartindo\s+do\s+principio\b/i.test(reportedText)) {
      actions = []
    }

    // Intenção declarada ("vou gastar 80 no mercado", "posso guardar 200?"):
    // nenhum MOVIMENTO de dinheiro nasce dela. Meta continua passando, porque
    // "quero comprar um celular de 5000 em 6 meses" é como se cria um objetivo.
    const plannedDriverPayment = opts?.driver && DRIVER_PAYMENT_PLAN.test(part.text)
    let intencao = unrealized
    // Com verbo no PASSADO na mesma cláusula o fato existe e a intenção é só a
    // outra metade da frase — "gastei 40 hoje e amanhã vou pagar 120" tem um
    // lançamento legítimo, e quem cuida do plano é a regra temporal. Sem esta
    // condição a guarda de intenção engolia o gasto de hoje junto.
    if (!looksPast(part.text) && declaresIntention(part.text)) {
      // Pagar fatura, assinar e financiar também movem dinheiro: "vou pagar a
      // fatura do nubank amanhã" virava pagamento feito. Depósito em meta fica
      // com o orquestrador, que sabe se a meta existe ("quero guardar 2000 para
      // a viagem" sem meta Viagem é pergunta: criar a meta ou reservar?).
      const MOVIMENTO_INTENCAO = new Set(['income', 'expense', 'saving', 'fuel', 'work', 'maintenance', 'card-purchase', 'balance',
        'card-payment', 'financed-cash-inflow', 'card-charge'])
      const antes = actions.length
      actions = actions.filter(a => !MOVIMENTO_INTENCAO.has(a.kind))
      intencao ||= actions.length < antes
      if (plannedDriverPayment) {
        intencao = true
        ambiguity = undefined
      }
    }

    const refund = OUTGOING_REFUND.test(part.text)
    const thirdPartyRefund = THIRD_PERSON_REFUND.test(part.text) && !reembolso
    if (declinedRide || refundDenied) {
      actions = []
      ambiguity = undefined
    } else if (creditoNaFatura || thirdPartyRefund) {
      actions = []
      ambiguity = { question: creditoNaFatura
        ? 'O valor voltou como crédito na fatura? Se entrou na sua conta, diga o valor e a data do recebimento.'
        : 'Quem recebeu a devolução? Diga se o dinheiro entrou na sua conta ou se foi devolvido a outra pessoa.', options: [] }
    } else if (compareOffers || (rideCue && evaluateOffer)) {
      actions = []
      ambiguity = undefined
    } else if (requestedPix || rideCue || refund) {
      actions = []
      const event: FinancialEvent = requestedPix ? 'pix' : rideCue ? 'ride' : 'refund'
      const value = requestedPix
        ? parseFirstAmount(semData.match(/\bpix\s+(?:(?:de|no\s+valor\s+de)\s+)?(?:r\$\s*)?\d+(?:[.,]\d+)*/i)?.[0] || '')
        : refund ? parseMoney(semData.match(VALOR_DEVOLVIDO)?.[1] || '')
          : rideCue ? offeredRideAmount(semData, rideCue) : NaN
      const amount = Number.isFinite(value) ? `R$ ${value.toFixed(2).replace('.', ',')}` : ''
      const yesActions = financialEventActions(event, value, !!opts?.driver)
      ambiguity = { field: 'financial-event', financialEvent: event, question: requestedPix
        ? `Você chegou a enviar o Pix${amount ? ` de ${amount}` : ''}? Pedido não é transferência realizada.`
        : rideCue ? `Essa corrida${amount ? ` de ${amount}` : ''} foi concluída e paga? Uma chamada não é receita recebida.`
          : `Você devolveu${amount ? ` ${amount}` : ''} ao pagador? Posso registrar essa devolução como saída após você confirmar.`,
        options: yesActions.length ? [
          { label: 'Sim', actions: yesActions },
          { label: 'Não', actions: [], reply: 'Certo, não vou registrar esse valor como realizado.' },
        ] : [] }
    }
    if (askSalonRecipient && !businessAction && canShareContext) {
      actions = []
      const ready = heldSalonReceipt?.kind === 'income' && !temporal && !dateAmbiguity ? heldSalonReceipt : undefined
      ambiguity = {
        field: 'financial-event',
        question: ready
          ? `O pagamento de ${fmtBRL(ready.amount)}${ready.origin ? ` de ${ready.origin}` : ''} entrou no seu caixa?`
          : 'O pagamento do atendimento entrou no seu caixa? Se entrou, diga o valor e o dia exato.',
        options: ready ? [
          { label: 'Entrou no meu caixa', value: 'salon-receipt', actions: [{ ...ready, date }] },
          { label: 'Foi para outra pessoa', value: 'nao', actions: [], reply: 'O pagamento ficou fora da proposta. Nada desse atendimento foi registrado.' },
        ] : [],
      }
      temporal = undefined
      dateAmbiguity = undefined
    }
    if (localExplanation) {
      if (promisedExtra) intencao = false
      actions = []
      temporal = undefined
      ambiguity = undefined
      dateAmbiguity = undefined
    }

    const aguardaReembolso = PEDIU_REEMBOLSO.test(part.text) || REEMBOLSO_HIPOTETICO.test(part.text)
      || REEMBOLSO_PENDENTE.test(part.text) || /^(?:o\s+)?reembolso\b.*\?\s*$/i.test(part.text)
    if (aguardaReembolso) {
      actions = []
      ambiguity = { question: ESCLARECE_REEMBOLSO_PENDENTE, options: [] }
    }

    const faleFatura = actions.some(a => a.kind === 'card-payment')
    const duvidaFatura = faleFatura && (invoiceParser.referenceQuestion
      || (datasSeparadas || (extraDaFatura && resolved.some(d => d.kind === 'ambiguous'))
        ? extraDaFatura ? 'Qual foi a data do pagamento da fatura e qual foi a data do outro lançamento?'
          : 'Qual foi a data exata em que você pagou a fatura?' : undefined))
    if (duvidaFatura) {
      actions = actions.filter(a => a.kind !== 'card-payment')
      temporal = undefined
      dateAmbiguity = undefined
      ambiguity = { question: duvidaFatura, options: [] }
    }

    // Leitura local de BAIXA confiança não fecha a cláusula. O número do período
    // lido como valor, a magnitude perdida, a meta lida como despesa e o
    // movimento de dinheiro dentro de uma pergunta sem fato: a ação sai, e a
    // cláusula volta a ficar em aberto para quem sabe lê-la.
    const suspeitas = new Set<SuspicionReason>()
    const passado = looksPast(part.text)
    // O texto é o MESMO que o parser leu, com as datas já retiradas: "paguei 100
    // mês passado" tem o "mês" do período, não a duração do 100.
    const lidoPeloParser = semData || forParser
    actions = actions.filter(a => {
      const motivos = suspicionReasons(a, { text: part.text, normalized: lidoPeloParser, isQuestion, hasPastMoneyVerb: passado })
      for (const m of motivos) suspeitas.add(m)
      return !motivos.length
    })

    // NENHUMA EXPRESSÃO TEMPORAL É DESCARTADA. Uma data que ainda não chegou,
    // ou um período sem dia certo, não pode virar um lançamento de hoje: as
    // ações ficam guardadas no sinal e quem decide é o usuário.
    if (temporal && !negated && !isConversation) {
      const dataveis = actions.filter(a => DATABLE.has(a.kind))
      const falaDeDinheiro = dataveis.length > 0 || /\d/.test(semData)
      if (date) {
        // Data passada explícita E plano futuro na mesma frase ("gastei 40 hoje
        // e amanhã vou pagar 120"): o registro legítimo continua com a data
        // certa, e o plano vira explicação — nunca um segundo lançamento.
        if (temporal.kind === 'future' && falaDeDinheiro) temporal.plan = true
        else temporal = undefined
      } else if (temporal.kind === 'future' && (dataveis.length || (!isQuestion && falaDeDinheiro))) {
        // Perguntar não autoriza gravar na data errada: "gastei 50 daqui a 3
        // dias?" também para aqui.
        temporal.actions = actions
        // Passado + futuro é contradição: perguntar. Sem verbo no passado, é
        // plano declarado: explicar que ainda não sabemos agendar.
        if (looksPast(part.text)) temporal.conflict = true
        else temporal.plan = true
        actions = []
      } else if ((temporal.kind === 'period' || temporal.kind === 'invalid') && dataveis.length) {
        temporal.actions = actions
        actions = []
      } else if (temporal.kind === 'unknown' && (dataveis.length || (!isQuestion && falaDeDinheiro))) {
        temporal.actions = actions
        if (looksPast(part.text)) temporal.conflict = true
        else temporal.plan = true
        actions = []
      } else {
        temporal = undefined
      }
    } else if (temporal) {
      temporal = undefined
    }

    // TURNO do motorista: "trabalhei ontem das 9h às 13h" é duração, não
    // horário. Sem isto a faixa era descartada e a frase ficava sem proposta;
    // com uma receita junto ("fiz 300 das 9 às 13"), o app pedia o horário
    // exato de uma corrida que ninguém tinha como dizer. Faixa que passa da
    // meia-noite pergunta o dia antes de propor.
    let turnoAmbiguity: AnalyzedClause['ambiguity']
    if (opts?.driver && clock.span && !isQuestion && !negated && !unrealized
      && (TURNO_VERB.test(part.text) || actions.some(a => a.kind === 'income' || a.kind === 'work'))) {
      const minutos = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
      let dur = minutos(clock.span.end) - minutos(clock.span.start)
      const viraDia = dur <= 0
      if (viraDia) dur += 24 * 60
      const horas = Math.round(((dur - (shiftPause?.minutes ?? 0)) / 60) * 100) / 100
      if (shiftPause && (shiftPause.minutes === undefined || shiftPause.minutes >= dur)) {
        turnoAmbiguity = !viraDia && dur <= 20 * 60 && !temporal && !dateAmbiguity ? {
          field: 'shift-pause',
          question: 'Quanto tempo durou a pausa? Diga as horas ou os minutos.',
          options: [],
          pendingActions: [{ kind: 'work', hours: dur / 60, date: date || today }],
        } : {
          question: 'Confira a duração da pausa. Para corrigir, repita o dia, os horários e a pausa da jornada.',
          options: [],
        }
        clock = { ...clock, range: undefined }
      } else if (horas > 0 && dur <= 20 * 60 && !actions.some(a => a.kind === 'work' && (a as any).hours)) {
        const work = actions.find(a => a.kind === 'work') as Extract<ParsedAction, { kind: 'work' }> | undefined
        const comHoras: ParsedAction = work ? { ...work, hours: horas } : { kind: 'work', hours: horas, ...(date ? { date } : {}) }
        actions = work ? actions.map(a => (a === work ? comHoras : a)) : [...actions, comHoras]
        clock = { ...clock, range: undefined }
        if (viraDia) {
          const inicio = date || today
          turnoAmbiguity = {
            question: `O turno das ${clock.span.start} às ${clock.span.end} passa da meia-noite. Registro as ${String(horas).replace('.', ',')}h no dia em que começou (${inicio.split('-').reverse().join('/')})?`,
            options: [
              { label: 'Sim, nesse dia', value: 'sim', actions: actions.map(a => (a.kind === 'work' && !(a as any).date ? { ...a, date: inicio } : a)) },
              { label: 'Não, corrigir', value: 'nao', actions: [] },
            ],
            pendingActions: actions,
          }
          actions = []
        }
      }
    }

    const singleOrigin = origins.length === 1 ? origins[0].value : undefined
    const amountChoice = passado && !negated && !unrealized && !isQuestion && !isConversation
      ? alternativeAmounts(semData, opts?.driver, date, singleOrigin) || incompleteAmount(semData, opts?.driver, date, singleOrigin)
      : undefined
    if (amountChoice) {
      const dateMissing = !!temporal || !!dateAmbiguity
      actions = []
      temporal = undefined
      dateAmbiguity = undefined
      ambiguity = dateMissing ? { question: 'Qual foi o valor exato e em que dia aconteceu?', options: [] } : amountChoice
      if (clock.time && !dateMissing) {
        const time = clock.time
        const atTime = (action: ParsedAction): ParsedAction => action.kind === 'income' || action.kind === 'expense'
          ? { ...action, time } : action
        ambiguity.pendingActions = ambiguity.pendingActions?.map(atTime)
        ambiguity.options = ambiguity.options.map(option => ({ ...option, actions: option.actions?.map(atTime) }))
      }
    }
    if (cubicGnv && canShareContext && passado) {
      const expense = actions.find(a => a.kind === 'expense')
      const calculated = cubicGnv.calculated
      if (!cubicGnv.expense || datasSeparadas) {
        actions = []
        ambiguity = { question: datasSeparadas || dateAmbiguity || temporal
          ? 'Em que dia você pagou o GNV e qual foi o total pago?'
          : 'Quanto você pagou pelo GNV? Diga o volume em m³ e o total pago.', options: [] }
        if (datasSeparadas) {
          temporal = undefined
          dateAmbiguity = undefined
        }
      } else if (expense && calculated !== undefined && expense.amount !== calculated) {
        actions = []
        ambiguity = dateAmbiguity || temporal
          ? { question: 'Em que dia você pagou o GNV e qual foi o total pago?', options: [] }
          : { field: 'financial-event',
            question: `Os ${fmtBRL(expense.amount)} foram o total pago pelo GNV? Pelo volume e pelo preço por m³, a conta dá ${fmtBRL(calculated)}.`,
            options: [{ label: 'Sim, foi o total', value: 'sim', actions: [expense] },
              { label: 'Não, vou corrigir', value: 'nao', actions: [], reply: 'Certo. Me diga o volume e o total pago.' }],
          }
      }
    }
    if (opts?.driver && !isQuestion && !passado && temporal?.plan && DRIVER_RECEIPT_PLAN.test(part.text)) ambiguity = undefined
    if (!ambiguity && turnoAmbiguity) ambiguity = turnoAmbiguity
    // "Paguei 50 na farmácia às 9 E 30 NA PADARIA": o 30 tanto é minuto quanto
    // outro gasto. Confirmar uma leitura sozinha gravava R$ 50 às 09:30 com a
    // descrição "Farmácia na padaria" — e os R$ 30 sumiam. Pergunta, com as
    // duas leituras prontas como opção.
    if (!ambiguity && !isQuestion && !negated && !unrealized && actions.some(a => a.kind === 'income' || a.kind === 'expense')) {
      const dupla = part.text.match(MINUTO_OU_VALOR)
      const hora = dupla ? Number(normalizeNumberWords(dupla[2]).text) : NaN
      const minuto = dupla ? Number(normalizeNumberWords(dupla[3]).text) : NaN
      if (dupla && hora >= 0 && hora <= 23 && minuto >= 1 && minuto <= 59 && !(opts as any)?.semMinutoOuValor) {
        const inicio = dupla.index! + dupla[0].indexOf(dupla[1])
        const fim = inicio + dupla[1].length
        const hh = String(hora).padStart(2, '0')
        const lugar = part.text.slice(fim).match(/^\s+((?:n[oa]s?|em|pr[ao]|pel[ao])\s+[\p{L}\p{M}][\p{L}\p{M}\s]*?)(?=\s*(?:[,.;!?]|\s+e\s|$))/u)
        const semLugar = lugar ? part.text.slice(0, fim) + part.text.slice(fim + lugar[0].length) : part.text
        const comoHora = analyzeMessage(semLugar.slice(0, inicio) + `às ${hh}:${String(minuto).padStart(2, '0')}` + semLugar.slice(fim),
          { ...opts, today, semMinutoOuValor: true } as any).actions
        const comoValor = analyzeMessage(part.text.slice(0, inicio) + `às ${hh}h, e ${minuto}` + part.text.slice(fim),
          { ...opts, today, semMinutoOuValor: true } as any).actions
        const soma = (xs: ParsedAction[]) => xs.filter(a => a.kind === 'income' || a.kind === 'expense').length
        if (soma(comoHora) >= 1 && soma(comoValor) === soma(comoHora) + 1) {
          ambiguity = {
            field: 'minute-or-amount',
            question: `Em "${dupla[1]}${lugar ? ' ' + lugar[1] : ''}", o ${minuto} é o horário (${hh}:${String(minuto).padStart(2, '0')}) ou mais R$ ${minuto},00${lugar ? ' ' + lugar[1] : ''}?`,
            options: [
              { label: `Horário ${hh}:${String(minuto).padStart(2, '0')}`, value: 'horario', actions: comoHora },
              { label: `Mais R$ ${minuto},00${lugar ? ' ' + lugar[1] : ''}`, value: 'valor', actions: comoValor },
            ],
            pendingActions: actions,
          }
          actions = []
        }
      }
    }
    if (opts?.driver && canShareContext && !ambiguity && !temporal && !dateAmbiguity && workDuration(semData).invalid) {
      const held = actions.filter(a => a.kind === 'work')
      ambiguity = { field: 'work-duration', question: 'Qual foi a duração da jornada? Diga as horas e os minutos.', options: [],
        pendingActions: held.length ? held : [{ kind: 'work', date }] }
      actions = actions.filter(a => a.kind !== 'work')
    }
    if (!ambiguity && actions.some(a => a.kind === 'income' || a.kind === 'expense')) {
      const futureClock = clock.time && (!date || date === today) && today === todayISO() && clock.time > nowTime()
      if (clock.invalid || clock.range || futureClock) {
        const question = futureClock ? `O horário ${clock.time} ainda não chegou hoje. Em que dia aconteceu?`
          : 'Qual foi o horário? A proposta já tem o valor e o restante dos dados.'
        ambiguity = { field: futureClock ? 'date' : 'clock-time', question, options: [], pendingActions: actions }
        actions = []
      }
    }
    if (queryDates) {
      actions = []
      temporal = undefined
      dateAmbiguity = undefined
      const prefix = forParser.slice(0, queryDates.start).trimEnd().replace(/\b(?:no|na|em)\s*$/i, '').trimEnd()
      const suffix = forParser.slice(queryDates.end).replace(/^\s*(?:mas|por[ée]m)\s+(?=(?:sem|tirando|exceto)\b)/i, ' ')
      ambiguity = { field: 'query-date', question: 'Qual desses dias você quer consultar?',
        queryTemplate: `${prefix} em %DATE% ${suffix}`.trim(),
        options: queryDates.options.map(o => ({ ...o, actions: [] })) }
    }

    // Uma PERGUNTA que por acaso contém "trocar"/"mudar" não é uma correção:
    // "vale a pena trocar de plano?" era classificada como correção e o
    // assistente respondia "entendi que isso não aconteceu — não registrei
    // nada", que não tem relação nenhuma com o que foi perguntado.
    const isCorrection = !isConversation && !isQuestion && looksLikeCorrection(part.text)

    let intent: AssistantIntent
    if (queryDates) intent = 'clarification'
    else if (isConversation || localExplanation) intent = 'conversation'
    else if (aguardaReembolso || duvidaFatura || amountChoice || unrealized) intent = 'record'
    else if (negated) intent = 'correction'
    else if (isCorrection && !actions.length) intent = 'correction'
    else if (actions.length && !isQuestion) intent = 'record'
    else if (actions.length && isQuestion) intent = 'record' // a pergunta vira cláusula própria abaixo
    else if (isQuestion) intent = 'question'
    else intent = 'unknown'

    // A cláusula temporal FOI compreendida — o que falta é a decisão do
    // usuário. Marcá-la como resolvida é o que impede a mensagem de ir para a
    // IA remota e voltar de lá como um lançamento datado de hoje.
    if (temporal) intent = 'record'

    // Uma cláusula com ação E pergunta juntas ("gastei 40, ainda bato a meta?")
    // rende DUAS entradas: a pergunta não pode sumir porque a ação foi entendida.
    const interrompida = /^\s*n[ãa]o[\s,]+(?:espera|pera[íi]?)(?![\wÀ-ÿ])/i.test(part.text)
    const handled = (negated && !interrompida) || unrealized || (plannedDriverPayment && intencao) || intent === 'conversation'
      || (intent === 'record' && actions.length > 0) || !!temporal || !!ambiguity

    clauses.push({
      id, text: part.text, start: part.start, end: part.end,
      intent, handled,
      confidence: actions.length ? (ambiguity ? 'medium' : 'high') : (intent === 'conversation' ? 'high' : 'low'),
      actions,
      date, dateLabel: date ? dLabel || dateLabel(date, today) : undefined,
      ambiguity,
      dateAmbiguity,
      temporal,
      intention: intencao && !(plannedDriverPayment && temporal?.plan) || undefined,
      unrealized: unrealized || undefined,
      localExplanation,
      withheldBusinessFee: netReceipt?.withheldFee,
      businessDepositNumbers: paidDeposit?.contextualNumbers,
      approximateAmount: actions.length > 0 && APPROXIMATE_AMOUNT.test(semData) || undefined,
      suspicious: suspeitas.size ? [...suspeitas] : undefined,
    })

    if (actions.length && isQuestion) {
      clauses.push({
        id: clauseId(), text: part.text, start: part.start, end: part.end,
        intent: 'question', handled: false, confidence: 'low', actions: [],
      })
    }
  }

  // "Fiz a corrida, mas ainda não pagou": a viagem pode ter acontecido,
  // porém o dinheiro não entrou. A negação está na cláusula seguinte.
  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i]
    const unpaid = /\b(?:(?:ainda\s+)?n[ãa]o|nunca|jamais)\s+(?:me\s+)?pag(?:ou|aram)\b|\bn[ãa]o\s+recebi(?:\s+ainda)?\s*(?:[.!?,;]|$)|\bn[ãa]o\s+recebi\s+(?:nada|um\s+centavo|o\s+pix|o\s+valor(?:\s+ainda)?|o\s+pagamento|pela\s+corrida|da\s+corrida)\b|\bn[ãa]o\s+caiu\s+nada\b|\bn[ãa]o\s+fui\s+pag[oa]\b|\bsem\s+(?:pagamento|receber)\b|\bfiquei\s+sem\s+receber\b|\b(?:cliente|passageiro)\s+t[áa]\s+me\s+devendo\b|\bdinheiro\s+ainda\s+n[ãa]o\s+caiu\b|\bpix\s+n[ãa]o\s+entrou\b/i.test(clause.text)
    if (!unpaid) continue
    // O alvo da negação importa mais que a mera presença de uma palavra.
    // "cliente não me pagou porque não recebeu salário" nega a corrida;
    // "da comissão não recebi nada" nega outra renda, não a corrida paga.
    const negativePart = clause.text.split(/\bmas\b/i).pop() || clause.text
    const ridePayerDenied = /\b(?:cliente|passageiro)\b[^.!?]*\bn[ãa]o\s+(?:me\s+)?pag(?:ou|aram)\b|\bn[ãa]o\s+(?:me\s+)?pag(?:ou|aram)\b[^.!?]*\b(?:cliente|passageiro)\b/i.test(negativePart)
    if (!ridePayerDenied && /\b(?:sal[áa]rio|patr[ãa]o|venda|aluguel|comiss[ãa]o)\b/i.test(negativePart)) continue
    const previous = [...clauses.slice(0, i + 1)].reverse().find(c => /\bcorrida\b/i.test(c.text)
      && c.actions.some(a => a.kind === 'income'))
    if (!previous) continue
    const income = previous.actions.find(a => a.kind === 'income') as Extract<ParsedAction, { kind: 'income' }> | undefined
    previous.actions = previous.actions.filter(a => a !== income)
    previous.unpaidRideAmount = income?.amount
    clause.ambiguity = { question: `O passageiro ainda não pagou os R$ ${income?.amount.toFixed(2).replace('.', ',')}? Não vou registrar essa receita antes do pagamento.`, options: [] }
    clause.handled = true
  }

  esclareceReembolsos(clauses, original, today)

  // A quantidade dita vale antes de fundir: depois, a viagem inferida já está
  // somada às ditas.
  corridaNomeadaAntesDoValor(clauses, !!opts?.driver)
  servicoAntesDaReceita(clauses)
  semViagemInferidaComQuantidadeDita(clauses)

  // Registros de trabalho de cláusulas diferentes são o MESMO dia: "rodei 120 km
  // e fiz 14 viagens" não são dois turnos. A fusão acontece aqui porque a
  // segmentação separou o que o parser antigo via junto.
  // A fusão é POR DIA. "Ontem fiz 280 e hoje 320" são dois turnos diferentes, e
  // somá-los punha as viagens de hoje na conta de ontem — o dia do motorista
  // ficava com o número errado nos dois lados.
  const works = clauses.flatMap(c => c.actions.filter(a => a.kind === 'work')) as any[]
  const porDia = new Map<string, any[]>()
  for (const w of works) {
    const chave = w.date || ''
    porDia.set(chave, [...(porDia.get(chave) || []), w])
  }
  if (works.length > porDia.size) {
    const fundido = new Map<string, any>()
    for (const [chave, lista] of porDia) {
      if (lista.length < 2) continue
      const merged: any = { kind: 'work' }
      for (const w of lista) {
        for (const f of ['km', 'trips', 'hours'] as const) {
          if (w[f] !== undefined) merged[f] = (merged[f] || 0) + w[f]
        }
        if (w.date && !merged.date) merged.date = w.date
      }
      fundido.set(chave, merged)
    }
    // O resumo de cada dia fica na ÚLTIMA cláusula que falou daquele dia: é
    // como a frase é lida ("ganhei X, gastei Y, rodei Z km").
    const restantes = new Map<string, number>()
    for (const [chave, lista] of porDia) restantes.set(chave, lista.length)
    for (const c of clauses) {
      c.actions = c.actions.flatMap(a => {
        if (a.kind !== 'work') return [a]
        const chave = (a as any).date || ''
        const merged = fundido.get(chave)
        if (!merged) return [a]
        const n = (restantes.get(chave) || 1) - 1
        restantes.set(chave, n)
        return n === 0 ? [merged as ParsedAction] : []
      })
    }
  }

  // Uma correção se refere ao último registro da própria mensagem. Se faltam
  // elementos para corrigir, o lançamento anterior espera uma resposta.
  for (let i = 1; i < clauses.length; i++) {
    const c = clauses[i]
    const marker = c.text.match(CORRECTION_START)?.[0]
    const contrast = c.text.match(CORRECTION_CONTRAST)?.[1]
    if (c.intent === 'clarification' || (!marker && !contrast)) continue
    c.actions = []
    c.intent = 'correction'
    c.handled = true
    c.ambiguity = undefined
    c.temporal = undefined
    c.dateAmbiguity = undefined
    const target = clauses.slice(0, i).reverse().find(prev => prev.actions.some(a => a.kind !== 'work' && a.kind !== 'odometer'))
    if (!target) continue
    const index = target.actions.map(a => a.kind !== 'work' && a.kind !== 'odometer').lastIndexOf(true)
    const original = target.actions[index]
    const body = (contrast ?? c.text.slice(marker.length)).replace(/^[\s,:;]+/, '')
      .replace(/^(?:(?:foi|foram|era|eram)\b[\s,:;]+)+/i, '').replace(/[,;\s]+e\s*$/i, '').trim()
    const cancel = /^esquece\b/i.test(marker || '') || (/^mentira\b/i.test(marker || '') && (!body || looksNegated(body)))
    const revised = cancel ? undefined : revisedAction(original, body, today)
    target.actions = target.actions.flatMap((a, at) => at === index ? revised ? [revised] : [] : [a])
    if (!revised && original.kind === 'income') target.actions = semViagemInferida(target.actions, target.text)
    if (revised && target.actions.length === 1 && 'date' in revised && revised.date) {
      target.date = revised.date
      target.dateLabel = dateLabel(revised.date, today)
    }
    const next = clauses[i + 1]
    const extraExpense = next?.text.match(/^(?:r\$\s*)?\d+(?:[.,]\d+)*\s+(?:no|na|de|em)\s+([a-zà-ú-]+)[.!]*$/i)
    if (revised?.kind === 'expense' && next && !next.actions.length && !next.ambiguity && !next.temporal && !next.dateAmbiguity
      && /(?<![\wÀ-ÿ])e$/i.test(c.text) && extraExpense) {
      const parsed = parseNaturalFull(`gastei ${next.text}`, { driver: opts?.driver })
      const [extra] = parsed.actions
      if (!parsed.ambiguity && parsed.actions.length === 1 && extra?.kind === 'expense') {
        next.actions = [{ ...extra, description: extra.description || cleanDescription(extraExpense[1]),
          ...(next.date ? { date: next.date } : {}) }]
        next.intent = 'record'
        next.handled = true
      }
    }
    if (!revised && !cancel) {
      c.intent = 'record'
      c.ambiguity = { question: 'Qual é o lançamento correto? Me diga o valor, o que aconteceu e a data se ela mudou.', options: [] }
    }
  }

  // FUTURO QUE APONTA PARA A OUTRA METADE: "recebi 1800 da casa 1 e 1200 da
  // casa 2 MAS A 2 AINDA VAI CAIR amanhã". A cláusula futura não tem valor
  // próprio — ela fala do lançamento da cláusula anterior pelo nome ("a 2", "a
  // água", "o da ana"). Sem ligar as duas, os 1200 saíam como recebidos hoje,
  // ao lado de um aviso de que algo ainda não tinha acontecido.
  moveFuturoReferido(clauses, today)

  if (opts?.driver) reconcileRefuelPayment(clauses, today)

  // Nenhum valor explícito pode ficar escondido na descrição de outra ação.
  // O oráculo é independente do parser: lê os numerais da própria cláusula e
  // compara com os valores das ações. Correção, intenção e dúvida já têm classe.
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i]
    // "Gastei 120 no mercado, não, pera, foram 102": o 120 foi substituído pela
    // correção seguinte; perguntar "o que aconteceu com os R$ 120" é ruído.
    // O marcador é o MESMO da correção intramensagem, não uma lista à parte.
    if (clauses[i + 1] && (clauses[i + 1].intent === 'correction' || CORRECTION_START.test(clauses[i + 1].text))) continue
    const missing = unaccountedMoney(c, today, opts?.driver)
    if (!missing.length) continue
    const values = missing.map(v => fmtBRL(v)).join(', ')
    c.ambiguity = { question: `Você mencionou ${values} nesta parte, mas não consegui ligar esse valor a uma ação. O que aconteceu com ele?`, options: [] }
    c.handled = true
  }

  const actions = clauses.flatMap(c => c.actions)
  const unansweredQuestions = clauses.filter(c => c.intent === 'question' && !c.handled)
  const unresolvedClauses = clauses.filter(c => !c.handled)

  const total = clauses.reduce((a, c) => a + c.text.length, 0) || 1
  const covered = clauses.filter(c => c.handled).reduce((a, c) => a + c.text.length, 0)

  return {
    originalText: original,
    normalizedText: normalized,
    clauses,
    actions,
    unansweredQuestions,
    unresolvedClauses,
    coverage: Math.min(covered / total, 1),
  }
}
