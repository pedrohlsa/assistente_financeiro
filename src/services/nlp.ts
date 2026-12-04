// Registro por linguagem natural (seções 9 e 10).
// Parser local em pt-BR — funciona offline. Preparado para ser substituído/complementado
// por um serviço de IA no backend (ver services/ai.ts).
import { ParsedAction } from '../models/types'
import { goalDeadlineFromMonths, monthYearLabel } from './goalFeasibility'
import { DEFAULT_CATEGORIES, guessCategory } from '../data/categories'
import { fmtBRL, fmtHours, fmtNum, fromISO, MESES_PT_BR, parseMoney, todayISO } from '../utils/format'
import { normalizeName, sentenceCase } from '../utils/text'
import { normalizeNumberWords } from '../assistant/numbers'
import { workDuration } from '../assistant/semantic/clock'
import { BUSINESS_CATEGORIES } from './profile'

// Captura valores com QUALQUER combinação de separadores ("100.000,00",
// "10,000,00", "1.234,56", "5000"). A interpretação é sempre delegada ao
// parser monetário central — este módulo não converte número por conta própria.
const NUM = String.raw`(\d+(?:[.,]\d+)*)`
const parseNum = (s: string) => parseMoney(s)

// Como o brasileiro chama a moeda depois do número. É a UNIDADE do valor, nunca
// o objeto do gasto: sem isto "gastei 30 pila no lanche" gravava a descrição
// "Pila no lanche". Uma fonte só — todo regex de valor consome esta lista.
const MOEDA = String.raw`(?:reais|real|conto[s]?|pila[s]?|mang[oa]s?|pau[s]?|prata[s]?)`
const BALANCE_VALUE = String.raw`((?:r\$\s*)?(?:[-−]\s*|menos\s+)?(?:r\$\s*)?\d+(?:[.,]\d+)*)`
const BALANCE_LEAD = String.raw`(?:(?:agora|hoje|eu|j[áa]|s[óo]|somente|apenas|tipo|a[íi]|cara|olha|ent[ãa]o|mano),?\s+)*`
const BALANCE_STATEMENT = new RegExp(String.raw`^${BALANCE_LEAD}(?:(?:atuali[zs]\w*|corrig\w*|ajust\w*|mud\w*|coloc\w*|defin\w*)\s+|(?:t[oô]|estou|fiquei)\s+com\s+)?(?:o\s+)?(?:meu\s+)?saldo(?:\s+(?:atual|agora|dispon[íi]vel|em\s+conta|na\s+conta|no\s+banco))*(?:\s+(?:d[eé]|[ée]|t[áa]|est[áa]|ficou\s+em|pra|para|em|como))?\s*:?\s*${BALANCE_VALUE}(?![\d.,]\d)(?:\s+${MOEDA})?(?:\s+(negativ[oa]))?`, 'i')
const BALANCE_ON_HAND = new RegExp(String.raw`^${BALANCE_LEAD}(?:tenho|tem|t[oô]\s+com|estou\s+com|fiquei\s+com)\s+${BALANCE_VALUE}(?![\d.,]\d)(?:\s+${MOEDA})?(?:\s+(negativ[oa]))?\s+(?:no\s+banco|na\s+conta|em\s+conta|de\s+saldo|guardados?)\b`, 'i')
const ZERO_BALANCE = new RegExp(String.raw`^${BALANCE_LEAD}(?:(?:meu|o)\s+)?saldo\s+(?:(?:ficou|est[áa]|t[áa]|[ée])\s+)?zerado[.!]*$`, 'i')
const NEGATIVE_BALANCE = new RegExp(String.raw`^${BALANCE_LEAD}(?:(?:minha\s+conta|meu\s+saldo)\s+(?:(?:est[áa]|t[áa]|ficou|[ée])\s+)?negativ[oa]\s+em\s+${BALANCE_VALUE}|(?:estou|t[oô])\s+${BALANCE_VALUE}\s+negativ[oa]\s+(?:na\s+conta|no\s+banco))(?:\s+${MOEDA})?[.!]*$`, 'i')
const ALTERNATE_BALANCE = new RegExp(String.raw`^\s+ou\s+${BALANCE_VALUE}(?:\s+${MOEDA})?\s*[.!]*$`, 'i')
const PAYMENT_BALANCE_CONTEXT = new RegExp(String.raw`^(?<paid>(?:(?:eu|hoje|hj|ontem|anteontem|j[áa])\s+)*(?:paguei|gastei|comprei|abasteci|quite[ií])\s+[^;!?\n]*?\d[^;!?\n]*?)\s+(?:usando\s+|com\s+|d[eo]\s+)(?:(?:o|meu|o\s+meu)\s+)?saldo\s*(?:(?:de|que\s+era)\s+)?${BALANCE_VALUE}(?![\d.,]\d)(?:\s+${MOEDA})?(?=\s*(?:[,.;!?]|$|e\s+(?:meu\s+saldo|(?:gastei|paguei|abasteci|recebi|ganhei|fiquei|quanto|qual)\b)))`, 'i')

// O que o salão FAZ — cílios, unhas, pés e mãos, sobrancelha. Só cílios era
// conhecido: "fiz uma manicure de 45" caía na ajuda.
const SALAO_OBJETO = String.raw`(?:cilios|unhas?|sobrancelhas?|pes|maos|pele)`
const SALAO_SERVICO = String.raw`(?:(?:extens(?:ao|oes)|alongamentos?|aplicac(?:ao|oes)|manutenc(?:ao|oes)|remoc(?:ao|oes)|volumes?|lifting|design|limpezas?|banhos?\s+de\s+gel|blindagens?)\s+d[eoa]s?\s+${SALAO_OBJETO}|manicures?|pedicures?|pe\s+e\s+mao|mao\s+e\s+pe|unhas?(?:\s+(?:de\s+)?(?:gel|fibra|acrigel|porcelana))?|esmaltac(?:ao|oes)|cutilage(?:m|ns)|banhos?\s+de\s+gel|blindagens?|sobrancelhas?|henna|depilac(?:ao|oes)|spa\s+dos\s+pes|podologia|lash\s+lifting|cilios)`
// Sem o objeto, "manutenção" só é atendimento com "fiz": "manutenção do ar 200" é gasto.
const SALAO_SERVICO_COM_FIZ = String.raw`(?:extens(?:ao|oes)|alongamentos?|aplicac(?:ao|oes)|manutenc(?:ao|oes)|remoc(?:ao|oes)|volumes?)`
const SALAO_QTD = String.raw`(?:uma?\s+|\d{1,2}\s+)?`
const BUSINESS_SERVICE = new RegExp(String.raw`^(?:fiz\s+${SALAO_QTD})?${SALAO_SERVICO}(?![a-z])|^fiz\s+${SALAO_QTD}${SALAO_SERVICO_COM_FIZ}(?![a-z])`)
// "3 manicures", "2 extensões de cílios", "4 clientes": quantidade, não dinheiro.
const SALAO_CONTAGEM = new RegExp(String.raw`^(?:${SALAO_SERVICO}|${SALAO_SERVICO_COM_FIZ}|clientes?|atendimentos?|pessoas?)(?![a-z])`)
/** "4 sobrancelhas", "3 clientes": o número antes disso é quantidade. */
export const isSalonCount = (after: string): boolean => SALAO_CONTAGEM.test(normalizeName(after).trim())
const SALON_PACKAGE = new RegExp(String.raw`\bpacote\s+de\s+\d{1,3}\s+(?:${SALAO_SERVICO}|${SALAO_SERVICO_COM_FIZ})(?![a-z])`)
const PAID_SERVICE_PACKAGE = new RegExp(String.raw`^(?:por\s+|pelo\s+pacote\s+de\s+)\d{1,3}\s+(?:${SALAO_SERVICO}|${SALAO_SERVICO_COM_FIZ})(?![a-z])`)
export const isSalonPackage = (text: string): boolean => SALON_PACKAGE.test(normalizeName(normalizeNumberWords(text).text))
// "Fiz 3 manicures hoje DE 45 CADA": quantidade × preço de cada.
const SALAO_CADA = new RegExp(String.raw`^(fiz|atendi)\s+(\d{1,2})\s+(.+?)\s*,?\s+(?:(?:de|a|por)\s+)?(?:r\$\s*)?${NUM}\s*(?:reais\s+)?cada(?:\s+uma?)?(?![\p{L}])\s*(.*)$`, 'iu')
// "..., ela pagou no pix": a forma de pagamento não é parte do serviço.
const SALAO_FORMA_DE_PAGAMENTO = /\s*[,;]?\s*(?:e\s+)?(?:(?:ela|ele|a\s+cliente|o\s+cliente)\s+)?(?:pagou|pago|paga|recebi|foi)?\s*(?:no|na|via|em|pelo)\s+(?:pix|dinheiro|esp[ée]cie|cart[ãa]o(?:\s+de\s+(?:cr[ée]dito|d[ée]bito))?|cr[ée]dito|d[ée]bito|maquininha)\s*[.!]?\s*$/i
// Cliente no fim: "... de 150 na Maria", "... pra Ana Paula".
const SALAO_CLIENTE = /^(?:n[ao]|d[ao]|pr[ao]|para\s+[ao])\s+([\p{L}][\p{L}'’-]+(?:\s+[\p{L}][\p{L}'’-]+)?)\s*[.,;!]?$/iu
const NAO_E_CLIENTE = /^(?:salao|estudio|loja|casa|rua|clinica|espaco|hora|semana|mes|dia|manha|tarde|noite|maquininha|pix|cartao|dinheiro)$/
const BUSINESS_MATERIAL = /\b(?:colas?|fios?|pincas?|removedor(?:es)?|descartave(?:l|is)|microbrush(?:es)?|adesivos?|pads?)\b/
export const isSalonMaterial = (description: string): boolean => BUSINESS_MATERIAL.test(normalizeName(description))
const BUSINESS_OVERHEAD = /\b(?:aluguel|luz|energia|agua|internet|manutencao|equipamentos?|limpeza|divulgacao)\b/
const BUSINESS_SPACE = /\b(?:salao|estudio|loja|espaco comercial)\b/
const MACHINE_FEE = /\b(?:taxa|aluguel|mensalidade)\s+d[ae]\s+maquininha\b/
const BUSINESS_BUY = /^(?:paguei|comprei|gastei|quitei)\b/
const BUSINESS_UNCERTAIN = /\b(?:nao|nunca|nem|se|vou|vai|iria|custa|custaria|orcamento|cotacao|prometeu|marcou|agendou|parcel[ae]\w*|fatura|credito|cartao|cada)\b/
const BUSINESS_AMOUNT = new RegExp(String.raw`(?<![\p{L}\d.,-])(?:R\$\s*)?${NUM}(?:\s+${MOEDA}\b)?(?![\d.,]\d)`, 'giu')
const SALON_DEPOSIT_VALUE = String.raw`(?:r\$\s*)?${NUM}(?:\s+${MOEDA}\b)?`
const SALON_DEPOSIT_NAME = String.raw`[\p{L}][\p{L}\p{M}'’-]*(?:\s+[\p{L}][\p{L}\p{M}'’-]*){0,2}?`
const SALON_DEPOSIT_DAY = String.raw`(?:hoje|hj|ontem|anteontem)`
const SALON_DEPOSIT_CANONICAL = new RegExp(String.raw`^recebi\s+${SALON_DEPOSIT_VALUE}\s+de\s+sinal\s+(de\s+atendimento|do\s+combinado)(?:\s+da\s+(${SALON_DEPOSIT_NAME}))?$`, 'iu')
const SALON_DEPOSIT_PRICE = new RegExp(String.raw`^(.*?)\s+(?:por|de|deu|foi(?:\s+de)?|custou|ficou\s+em)\s+${SALON_DEPOSIT_VALUE}(?![\d.,]\d)\s*(?:[,;]\s*)?(?:(?:e|mas|por[ée]m|s[oó]\s+que)\s+)?(\S.*)$`, 'iu')
const SALON_DEPOSIT_HEAD = new RegExp(String.raw`^(?:(?:tipo|ent[ãa]o|[ée]|eh|eu)\s+)*(?:recebi|entrou|caiu|(?:(?:a|o)\s+)?(${SALON_DEPOSIT_NAME})\s+(?:j[áa]\s+)?(?:(?:me|nos)\s+)?(?:pagou|deu|deixou))\s+(?:(?:s[oó]|somente|apenas)\s+)?`, 'iu')
const SALON_DEPOSIT_PAID = new RegExp(String.raw`^${SALON_DEPOSIT_VALUE}(?![\d.,]\d)(?:\s+(${SALON_DEPOSIT_DAY}))?\s+d[eo]\s+(?:sinal|entrada)\b\s*(.*)$`, 'iu')
const SALON_DEPOSIT_CLIENT = new RegExp(String.raw`\s+d[ao]\s+(${SALON_DEPOSIT_NAME})$`, 'iu')
const SALON_DEPOSIT_NEXT = /(?:[,;.!]\s*(?:e\s+)?|\s+e\s+)(?=(?:paguei|gastei|comprei|vendi|recebi|quanto|qnto|qto|qual|quais|mais)\b)/iu
const SALON_DEPOSIT_ADDED_SALE = new RegExp(String.raw`^mais\s+${SALON_DEPOSIT_VALUE}\s+(?:da|de)\s+venda\s+d[aeo]s?\s+([\p{L}][\p{L}\p{M} '\u2019-]{0,49}?)(?:\s+(${SALON_DEPOSIT_DAY}))?[.!]*$`, 'iu')
const SALON_DEPOSIT_RATIO = String.raw`(?:(?<percent>\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|por\s*cento)|(?<half>metade))`
const SALON_RATIO_FIRST = new RegExp(String.raw`^${SALON_DEPOSIT_RATIO}(?:\s+d[eo]s?\s+(?<initialBase>${SALON_DEPOSIT_VALUE}))?\s+d[eo]\s+(?:sinal|entrada)\b\s*(?<detail>.*)$`, 'iu')
const SALON_RATIO_LAST = new RegExp(String.raw`^(?:(?:um|o|a|uma)\s+)?(?:sinal|entrada)\s+de\s+${SALON_DEPOSIT_RATIO}\s*(?<detail>.*)$`, 'iu')
const SALON_RATIO_BASE_FIRST = new RegExp(String.raw`^d[eo]s?\s+(?:valor\s+de\s+)?${SALON_DEPOSIT_VALUE}(?=$|\s)\s*(.*)$`, 'iu')
const SALON_RATIO_BASE_LAST = new RegExp(String.raw`^(.+?)(?:\s+d[eo]|\s+avaliad[ao]\s+em|[,;]?\s+valor\s+combinado(?:\s+de)?)\s+${SALON_DEPOSIT_VALUE}(?=$|\s)(.*)$`, 'iu')
const SALON_RATIO_BASE_COSTS = new RegExp(String.raw`\s+que\s+(?:vai\s+custar|custa|custou)\s+(?:r\$\s*)?(${NUM})(?:\s+${MOEDA}\b)?\s*$`, 'iu')
const SALON_DEPOSIT_DATES = new RegExp(String.raw`\b(?:${SALON_DEPOSIT_DAY}|(?:(?:na|no)\s+)?(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?(?:\s+(?:passad[ao]|que\s+vem))?)\b`, 'giu')

function spokenDepositRatio(fact: string) {
  const match = fact.match(SALON_RATIO_FIRST) || fact.match(SALON_RATIO_LAST)
  if (!match?.groups) return undefined
  const { percent, half, detail, initialBase } = match.groups
  const before = detail.match(SALON_RATIO_BASE_FIRST)
  const after = before ? null : detail.match(SALON_RATIO_BASE_LAST)
  // "50% de sinal da manutenção QUE CUSTA 159,90": o preço dito no fim é a base.
  const costs = before || after ? null : detail.match(SALON_RATIO_BASE_COSTS)
  return {
    rate: half ? 50 : parseMoney(percent),
    base: initialBase ? parseMoney(initialBase) : before ? parseMoney(before[1]) : after ? parseMoney(after[2]) : costs ? parseMoney(costs[1]) : undefined,
    detail: before ? before[2] : after ? `${after[1]} ${after[3]}`.trim() : costs ? detail.slice(0, costs.index).trim() : detail,
  }
}

type BusinessDepositAmountMissing = {
  partial: Omit<Extract<ParsedAction, { kind: 'income' }>, 'amount'>
  dateText: string
  rest: string
}

type BusinessDepositReading = BusinessDepositAmountMissing & { amount?: number }

/** O combinado identifica o serviço e o preço. Só a parcela recebida entra na proposta. */
export function readBusinessDeposit(input: string, readPayer: (source: string) => string | undefined): BusinessDepositReading | undefined {
  const deposit = input.match(/\b(?:sinal|entrada|metade)\b/i)
  if (!deposit || /^\s*(?:se|caso|supondo)\b/i.test(input)) return undefined
  const tailStart = (deposit.index || 0) + deposit[0].length
  const connector = input.slice(tailStart).match(SALON_DEPOSIT_NEXT)
  const end = connector ? tailStart + (connector.index || 0) : input.length
  let rest = connector ? input.slice(end + connector[0].length).trim() : ''
  if (/^mais\s+/i.test(rest)) {
    const sale = normalizeNumberWords(rest).text.match(SALON_DEPOSIT_ADDED_SALE)
    if (!sale) return undefined
    rest = `vendi ${sale[2]} por ${sale[1]}${sale[3] ? ` ${sale[3]}` : ''}`
  }
  const normalized = normalizeNumberWords(input.slice(0, end).trim()).text
  const price = normalized.match(SALON_DEPOSIT_PRICE)
  const context = price?.[1].replace(/^(?:eu|a|o)\s+/i, '') || ''
  const serviceInContext = BUSINESS_SERVICE.test(normalizeName(context))
  const agreed = /^combinado\s+d[ao]\b/i.test(context)
  const knownPrice = !!price && (serviceInContext || agreed)
  // "Ontem a Bia me deu…": o dia no começo é a data do sinal, não parte do nome.
  const leading = (knownPrice ? price[3] : normalized).match(/^(hoje|hj|ontem|anteontem)\s+/i)
  const receipt = (knownPrice ? price[3] : normalized).slice(leading ? leading[0].length : 0)
  const head = receipt.match(SALON_DEPOSIT_HEAD)
  if (!head) return undefined
  const fact = receipt.slice(head[0].length).trim()
    .replace(/[.!]+$/, '').replace(/\s+n[ée]$/i, '').trim()
  if (fact.includes('?') || /\b(?:(?:nao|nem)\s+(?:entrou|caiu|recebi|pagou)|cartao|maquininha|na\s+conta\s+d[ao])\b/.test(normalizeName(fact))) return undefined

  const paid = fact.match(SALON_DEPOSIT_PAID)
  const half = knownPrice && fact.match(/^metade(?:\s+(hoje|hj|ontem|anteontem))?$/i)
  const ratio = spokenDepositRatio(fact)
  if (!paid && !half && !ratio) return undefined
  const priceCents = knownPrice ? Math.round(parseMoney(price[2]) * 100) : 0
  const baseCents = ratio?.base === undefined ? priceCents : Math.round(ratio.base * 100)
  const computed = ratio && ratio.rate > 0 && ratio.rate <= 100 && baseCents > 0 && (!priceCents || priceCents === baseCents)
    ? baseCents * Math.round(ratio.rate * 100) / 10000 : 0
  const exact = Number.isSafeInteger(computed) && computed > 0
  const amount = paid ? parseMoney(paid[1]) : ratio ? (exact ? computed / 100 : 0) : priceCents / 200
  if (!ratio && (!(amount > 0) || (half && priceCents % 2 !== 0) || (knownPrice && amount * 100 > priceCents + 0.001))) return undefined

  const detail = (paid?.[3] || ratio?.detail || '').replace(/(?:^|\s+)(?:(?:e|mas)\s+)?(?:o\s+resto\b|ficou\s+de\s+pagar\s+o\s+resto\b).*$/i, '')
    .replace(/\s+que\s+(?:vai\s+custar|custa)\s+(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais)?$/i, '')
    .replace(/\b(?:no|via)\s+pix\b|\bem\s+dinheiro\b/gi, '').trim()
  if (/\b(?:amanha|semana\s+que\s+vem|daqui\s+a)\b/.test(normalizeName(detail))) return undefined
  const dates = [...detail.matchAll(SALON_DEPOSIT_DATES)]
  const date = paid?.[2] || (half ? half[1] : '') || dates[0]?.[0] || leading?.[1] || ''
  if (dates.length > 1 || (paid?.[2] && dates[0] && normalizeName(paid[2]) !== normalizeName(dates[0][0]))
    || (leading && (dates[0] || paid?.[2]) && normalizeName(leading[1]) !== normalizeName(dates[0]?.[0] || paid?.[2] || ''))) return undefined
  const subject = detail.replace(SALON_DEPOSIT_DATES, '').trim()
  // Outra quantia ou data fora da gramática não pode desaparecer da proposta.
  if (/\d/.test(subject)) return undefined
  const service = subject && normalizeName(subject).replace(/^(?:d[aeo]s?|pra|para|pel[ao])\s+(?:(?:a|o|uma?)\s+)?/, '')
  const serviceInReceipt = !!service && (BUSINESS_SERVICE.test(service) || /^atendimentos?\b/.test(service) || (!!ratio && isSalonCount(service)))
  const detailName = subject.match(SALON_DEPOSIT_CLIENT)?.[1] || subject.match(new RegExp(String.raw`^d[ao]\s+(${SALON_DEPOSIT_NAME})$`, 'iu'))?.[1]
  const nameInDetail = detailName && !isSalonCount(detailName) ? detailName : undefined
  if (subject && !serviceInReceipt && !((knownPrice || ratio) && subject === `da ${nameInDetail}`)) return undefined
  if (!knownPrice && !serviceInReceipt && !ratio) return undefined
  const nameInContext = knownPrice ? context.match(SALON_DEPOSIT_CLIENT)?.[1] : undefined
  const names = [head[1], nameInDetail, nameInContext].flatMap(value => value ? readPayer(value) || [] : [])
  if (new Set(names.map(normalizeName)).size > 1) return undefined
  return {
    partial: { kind: 'income', category: serviceInContext || serviceInReceipt ? BUSINESS_CATEGORIES.service : 'outros-in', description: 'Sinal', origin: names[0] },
    amount: ratio && !exact ? undefined : amount,
    dateText: date, rest,
  }
}

export function normalizeBusinessDeposit(input: string, readPayer: (source: string) => string | undefined): string | BusinessDepositAmountMissing {
  const read = readBusinessDeposit(input, readPayer)
  if (!read) return input
  const { partial, dateText, rest, amount } = read
  if (amount === undefined) return { partial, dateText, rest }
  const kind = partial.category === BUSINESS_CATEGORIES.service ? 'de atendimento' : 'do combinado'
  const rewritten = [dateText, 'recebi', String(amount).replace('.', ','), 'de sinal', kind,
    partial.origin ? 'da ' + partial.origin : ''].filter(Boolean).join(' ')
  return rest ? rewritten + '; ' + rest : rewritten
}

const BUSINESS_PAYER = /^\s*(?:(?:hoje|ontem|anteontem|j[áa])\s+)*(?:(?:a|o)\s+)?(?:cliente\s+)?([\p{L}\p{M}][\p{L}\p{M}'’ -]*?)\s+(?:(?<self>me)\s+)?pagou\s+(?<payment>.+)$/iu
const OWN_BUSINESS_RECEIPT = /\b(?:na\s+minha\s+conta|na\s+nossa\s+conta|no\s+meu\s+caixa|no\s+nosso\s+caixa|no\s+pix\s+d[eo]\s+meu\s+salao|(?:pra|para)\s+mim)\b/
const OTHER_BUSINESS_RECIPIENT = /\b(?:(?:n[oa]\s+(?:pix|conta)\s+d[ao]|pra|para)\s+outr[oa]\s+(?:profissional|pessoa|salao)|(?:pra|para)\s+[ao]\s+(?!(?:manutencao|extensao|alongamento|aplicacao|atendimento|design|retorno|remocao)\b)\p{L}{2,})\b/u
const NAMED_OTHER_BUSINESS_RECIPIENT = /\b(?:(?:pra|para)|(?:na\s+conta|no\s+[Pp]ix)\s+da)\s+(\p{Lu}\p{Ll}{1,})(?![\p{L}\p{M}])/u
const RECIPIENT_EXCEPTIONS = new Set(['caixa', ...MESES_PT_BR.map(normalizeName)])
const SERVICE_RECEIPT_PREFIX = /^(?:(?:no|via|por|pelo)\s+pix\s+|em\s+dinheiro\s+)?(?:d[aeo]|pela|pelo|por)\s+(?:(?:uma?|a|o)\s+)?(?:manutencao|extensao|alongamento|aplicacao|remocao|atendimentos?|design\s+de\s+sobrancelhas?)\b/

export function businessPaymentRecipient(text: string): 'self' | 'other' | undefined {
  const payer = text.match(BUSINESS_PAYER)
  if (!payer?.groups?.payment) return undefined
  const payment = normalizeName(payer.groups.payment)
  const named = payer.groups.payment.match(NAMED_OTHER_BUSINESS_RECIPIENT)?.[1]
  if (OTHER_BUSINESS_RECIPIENT.test(payment) || (named && !RECIPIENT_EXCEPTIONS.has(normalizeName(named)))) return 'other'
  if (payer.groups.self || OWN_BUSINESS_RECEIPT.test(payment)) return 'self'
}


const BUSINESS_SERVICE_PER_UNIT = /^(?:fiz|atendi)\s+(\d{1,4}|dois|duas)\s+(?:atendimentos|clientes)\s+(?:por|a)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+reais?)?\s+cada[.!]*$/

export function parseBusinessServiceUnit(input: string): ParsedAction | undefined {
  const unitService = normalizeName(input).trim().match(BUSINESS_SERVICE_PER_UNIT)
  if (unitService) {
    const count = /^(?:dois|duas)$/.test(unitService[1]) ? 2 : Number(unitService[1])
    const amount = Math.round(count * parseMoney(unitService[2]) * 100) / 100
    if (amount > 0) return { kind: 'income', category: BUSINESS_CATEGORIES.service, amount, description: 'Atendimentos' }
  }
}

const SALON_CREDIT_START = new RegExp(String.raw`^(?:em\s+)?(?:(?:eu|ja)\s+)*(?:recebi|recebemos|entrou|entraram|caiu|cairam|(?:a\s+)?maquininha\s+(?:depositou|repassou|creditou))\s+(?:r\$\s*)?${NUM}(?:\s+${MOEDA})?\s+`)
const SALON_CREDIT_SUBJECT = /^(?:liquidos?\s+)?(?:de|do|da|dos|das|pel[ao]s?)\s+(atendimentos?|cilios|extensao\s+de\s+cilios|servicos?|vendas?(?:\s+de\s+produtos?)?|produtos?(?:\s+vendidos?)?)(?:\s+(?:liquidos?|na\s+(?:minha\s+)?conta|no\s+meu\s+caixa))*$/
const FEE_AMOUNT = String.raw`(?:r\$\s*)?${NUM}(?:\s+${MOEDA})?`
const MACHINE_DEDUCTION = String.raw`(?:liquidos?\s+d[aeo]|(?:ja\s+)?(?:descont(?:ad[oa]s?|ando|ou|aram)|tirando|retid[oa]s?))`
const SALON_WITHHELD_FEE = [
  new RegExp(String.raw`\b${MACHINE_DEDUCTION}\s+(?:(?:os?|as?)\s+)?${FEE_AMOUNT}\s+(?:d[ae]\s+taxa(?:\s+da\s+maquininha)?|da\s+maquininha)$`),
  new RegExp(String.raw`\b${MACHINE_DEDUCTION}\s+(?:a\s+)?taxa(?:\s+da\s+maquininha)?\s+de\s+${FEE_AMOUNT}$`),
  new RegExp(String.raw`\bdepois\s+da\s+maquininha\s+(?:descontar|reter)\s+${FEE_AMOUNT}(?:\s+de\s+taxa)?$`),
  new RegExp(String.raw`\bja\s+com\s+${FEE_AMOUNT}\s+de\s+taxa(?:\s+da\s+maquininha)?\s+descontada$`),
]

export function parseBusinessNetReceipt(input: string): { action: Extract<ParsedAction, { kind: 'income' }>; withheldFee: number } | undefined {
  const text = normalizeName(input).replace(/[.!]+$/, '').replace(/\s+e\s+tambem$/, '')
  const credit = text.match(SALON_CREDIT_START)
  if (!credit) return undefined
  const detail = text.slice(credit[0].length)
  const deduction = SALON_WITHHELD_FEE.map(pattern => detail.match(pattern)).find(Boolean)
  if (!deduction || deduction.index === undefined) return undefined
  const subject = detail.slice(0, deduction.index).replace(/[\s,;]+$/, '').match(SALON_CREDIT_SUBJECT)
  const amount = parseMoney(credit[1])
  const withheldFee = parseMoney(deduction[1])
  if (!subject || !(amount > 0 && withheldFee > 0)) return undefined
  const category = /^(?:venda|produto)/.test(subject[1]) ? BUSINESS_CATEGORIES.sale : BUSINESS_CATEGORIES.service
  return { action: { kind: 'income', category, amount, reportedNet: true }, withheldFee }
}


const SALON_DEPOSIT_RECEIPT = new RegExp(String.raw`^(?:(?:eu\s+)?(?<received>recebi)|(?:(?:a|o)\s+)?(?:cliente\s+)?(?<payer>[\p{L}\p{M}][\p{L}\p{M}'’ -]{0,55}?)\s+(?:(?<own>me)\s+)?(?:pagou|deu))\s+(?:(?<before>(?:(?:o|um)\s+)?sinal\s+de)\s+)?(?:r\$\s*)?(?<value>${NUM})\s*(?<percent>%|por\s+cento)?\s*(?:reais?\s+)?(?:(?<after>(?:de\s+)?sinal)\s+)?(?:d[aeo]|pra|para)\s+(?:(?:a|o|uma?)\s+)?(?<subject>.+)$`, 'iu')
const SALON_DEPOSIT_SERVICE = new RegExp(String.raw`^${SALAO_SERVICO}(?![a-z])`)
const SALON_RECEIPT_PRICE = new RegExp(String.raw`\s+(?:de|por|que\s+custa|no\s+valor\s+de)\s+(?:r\$\s*)?${NUM}(?:\s+reais?)?$`, 'i')
const SALON_RECEIPT_CLIENT = /^(?<service>.+?)\s+d[ao]\s+(?<client>[\p{L}\p{M}][\p{L}\p{M}'’ -]{0,55})$/iu

/** Separa o sinal que entrou do preço combinado para todo o atendimento. */
export function parseSalonDeposit(input: string, readPayer: (name: string) => string | undefined):
  { action: Extract<ParsedAction, { kind: 'income' }>; contextualNumbers: number[] } | { question: string } | undefined {
  const text = normalizeNumberWords(input).text.replace(SALAO_FORMA_DE_PAGAMENTO, '').replace(/[.!]+$/, '').trim()
  if (text.includes('?')) return undefined
  const match = text.match(SALON_DEPOSIT_RECEIPT)?.groups
  if (!match || (!match.before && !match.after) || !SALON_DEPOSIT_SERVICE.test(normalizeName(match.subject))) return undefined
  if (!match.received && !match.own) {
    return { question: 'O sinal entrou no seu caixa? Se entrou, diga quanto você recebeu em reais.' }
  }
  const price = match.subject.match(SALON_RECEIPT_PRICE)
  const total = price ? parseMoney(price[1]) : undefined
  const subject = price ? match.subject.slice(0, price.index).trimEnd() : match.subject
  const client = subject.match(SALON_RECEIPT_CLIENT)?.groups
  const serviceIs = (name: string) => normalizeName(name).match(SALON_DEPOSIT_SERVICE)?.[0] === normalizeName(name)
  const namedClient = client && (match.received ? readPayer(client.client) : undefined)
  const service = serviceIs(subject) ? subject : client && namedClient && serviceIs(client.service) ? client.service : undefined
  const value = parseMoney(match.value)
  const missingValue = { question: 'Qual foi o valor em reais que você recebeu de sinal? Se foi uma porcentagem, diga também o preço total do atendimento.' }
  if (!service || !(value > 0) || (match.percent && (total === undefined || value > 100))) return missingValue
  const amount = match.percent && total !== undefined ? Math.round(Math.round(total * 100) * value / 100) / 100 : value
  if (!(amount > 0) || (total !== undefined && amount > total)) return missingValue
  const origin = match.payer ? readPayer(match.payer) : namedClient
  return {
    action: { kind: 'income', category: BUSINESS_CATEGORIES.service, amount, description: cleanDescription('sinal de ' + service),
      ...(origin ? { origin } : {}) },
    contextualNumbers: [...(total === undefined ? [] : [total]), ...(match.percent ? [value] : [])],
  }
}

export function parseBusinessEntry(input: string, readPayer: (name: string) => string | undefined, opts?: { receiptNeedsConfirmation?: boolean }): ParsedAction | undefined {
  const bruto = input.trim()
    .replace(/^(?:(?:e|eu|é|eh|tipo|j[áa])\s+)+(?=(?:vendi|comprei|paguei|gastei|fiz|atendi)\b)/i, '')
    .replace(/\s+n[ée][,.!]*$/i, '')
  const cada = normalizeNumberWords(bruto).text.match(SALAO_CADA)
  if (cada && SALAO_CONTAGEM.test(normalizeName(cada[3]).replace(/\s+(?:hoje|ontem|anteontem)$/, ''))) {
    const qtd = Number(cada[2]), preco = parseMoney(cada[4])
    const total = Math.round(qtd * preco * 100) / 100
    const resto = cada[5].replace(SALAO_FORMA_DE_PAGAMENTO, '').trim()
    if (qtd >= 1 && total > 0 && (!resto || /^(?:hoje|ontem|anteontem)[.!]?$/i.test(resto))) {
      const servico = cada[3].replace(/\s+(?:hoje|ontem|anteontem)$/i, '').trim()
      return { kind: 'income', category: BUSINESS_CATEGORIES.service, amount: total,
        description: /^cliente|^atendimento|^pessoa/i.test(normalizeName(servico)) ? 'Atendimento' : cleanDescription(`${qtd} ${servico}`) }
    }
  }
  const text = bruto.replace(SALAO_FORMA_DE_PAGAMENTO, '')
  const deposit = text.replace(/[.,;!]+$/, '').replace(/\s+e\s*$/i, '').trim().match(SALON_DEPOSIT_CANONICAL)
  if (deposit) {
    const amount = parseMoney(deposit[1])
    if (amount > 0) return { kind: 'income', amount, description: 'Sinal', origin: deposit[3] ? readPayer(deposit[3]) : undefined,
      category: /^de\b/i.test(deposit[2]) ? BUSINESS_CATEGORIES.service : 'outros-in' }
  }
  const normalized = normalizeName(text)
  const service = parseBusinessServiceUnit(normalized)
  if (service) return service
  if (text.includes('?') || BUSINESS_UNCERTAIN.test(normalized)) return undefined
  const payer = text.match(BUSINESS_PAYER)
  // "A Carla pagou OS 60 QUE TAVA DEVENDO": é o fiado sendo pago — entrada.
  const amountText = payer?.groups?.payment?.replace(/^(?:os|as|o|a)\s+(?=(?:r\$\s*)?\d)/i, '')
    .replace(/\s+(?:que\s+(?:ela\s+|ele\s+)?(?:tava|estava|ficou)\s+(?:me\s+)?devendo|que\s+(?:ela\s+|ele\s+)?(?:me\s+)?devia|do\s+fiado|da\s+d[íi]vida)\s*[.!]?$/i, '') ?? text
  const values = [...amountText.matchAll(BUSINESS_AMOUNT)].filter(m => {
    const after = normalizeName(amountText.slice((m.index ?? 0) + m[0].length))
    // "Atendi 3 clientes, 450": o primeiro número é a quantidade atendida.
    return !SALAO_CONTAGEM.test(after)
  })
  if (values.length !== 1) return undefined
  // "Fiz 3 manicures de 45": de cada ou o total? Sem "cada" nem "no total",
  // quem pergunta é o leitor geral, com as duas contas prontas.
  if (/^(?:fiz|atendi)\s+([2-9]|\d{2})\s/.test(normalized) && !/\b(?:no\s+total|ao\s+todo|tudo)\b/.test(normalized)
    && SALAO_CONTAGEM.test(normalized.replace(/^(?:fiz|atendi)\s+\d{1,2}\s+/, ''))
    && /\b(?:de|a|por)\s+(?:r\$\s*)?\d/.test(normalized)) return undefined
  const [match] = values
  const amount = parseMoney(match[1])
  if (!(amount > 0)) return undefined
  const before = amountText.slice(0, match.index).trim()
  const after = amountText.slice((match.index ?? 0) + match[0].length).trim()
  const origin = payer && readPayer(payer[1])
  if (origin) {
    const recipient = businessPaymentRecipient(text)
    if (recipient === 'other') return undefined
    const ownedService = (recipient === 'self' || opts?.receiptNeedsConfirmation) && /^(?:(?:os|as|o\s+valor\s+de|um\s+pix\s+de))?$/i.test(before)
      && (SERVICE_RECEIPT_PREFIX.test(normalizeName(after)) || PAID_SERVICE_PACKAGE.test(normalizeName(after)))
    const direct = !before && (!after || /^(?:pela|pelo|por)\s+(?:(?:uma?|a|o)\s+)?(?:manuten|extens|alonga|atendimento)/.test(normalizeName(after))
      || /^(?:hoje|ontem|anteontem)\b/i.test(after))
    if (ownedService || direct) return { kind: 'income', category: BUSINESS_CATEGORIES.service, amount, origin }
  }
  // A cliente no fim é ORIGEM, não descrição: "Extensão de cílios de na maria".
  const cliente = !origin && BUSINESS_SERVICE.test(normalized) ? after.match(SALAO_CLIENTE) : null
  const nomeCliente = cliente && !NAO_E_CLIENTE.test(normalizeName(cliente[1]).split(' ')[0])
    ? cliente[1].replace(/(^|\s)(\p{L})/gu, (_m, sp: string, l: string) => sp + l.toUpperCase()) : undefined
  const afterSemCliente = nomeCliente ? '' : after
  const subject = `${before} ${afterSemCliente}`.trim().replace(/[,.!]+$/, '')
    .replace(/^(?:paguei|comprei|gastei|quitei|vendi|fiz|atendi)\s*/i, '')
    .replace(/^(?:de|com|pela|pelo|por)\s+/i, '')
    .replace(/\s+(?:de|com|pela|pelo|por|ficou(?: em)?)$/i, '')
  const description = cleanDescription(subject)
  if (/^vendi\b/.test(normalized)) return { kind: 'income',
    category: isSalonPackage(normalized) ? BUSINESS_CATEGORIES.service : BUSINESS_CATEGORIES.sale, amount, description }
  if (/^atendi\b/.test(normalized) || BUSINESS_SERVICE.test(normalized)) {
    return { kind: 'income', category: BUSINESS_CATEGORIES.service, amount,
      description: /^atendi\b/.test(normalized) ? 'Atendimento' : cleanDescription(description?.replace(/^uma?\s+/i, '')),
      ...(nomeCliente ? { origin: nomeCliente } : {}) }
  }
  if (BUSINESS_BUY.test(normalized) && BUSINESS_MATERIAL.test(normalized)) {
    return { kind: 'expense', category: BUSINESS_CATEGORIES.materials, amount, description }
  }
  const bareSubject = !after || /^[.!]+$/.test(after)
  if ((BUSINESS_BUY.test(normalized) || bareSubject) &&
    (MACHINE_FEE.test(normalized) || (BUSINESS_OVERHEAD.test(normalized) && BUSINESS_SPACE.test(normalized)))) {
    return { kind: 'expense', category: BUSINESS_CATEGORIES.expenses, amount, description }
  }
}

export function withoutPaymentBalanceContext(text: string): string {
  if (!/\bsaldo\b/i.test(text)) return text
  const hasSpokenNumber = normalizeNumberWords(text).text
  const without = hasSpokenNumber.replace(PAYMENT_BALANCE_CONTEXT, '$<paid>')
  return without !== hasSpokenNumber ? without : text
}

const readSignedBalance = (raw: string): number => parseNum(raw.replace(/−|menos\s+/i, '-'))

export function alternateBalances(text: string): number[] | undefined {
  const balance = text.match(BALANCE_STATEMENT)
  if (!balance) return undefined
  const alternate = text.slice(balance[0].length).match(ALTERNATE_BALANCE)
  if (!alternate) return undefined
  const first = readSignedBalance(balance[1])
  return [balance[2] ? -Math.abs(first) : first, readSignedBalance(alternate[1])]
}

// Valor aproximado, como se fala quando não se lembra o centavo: "gastei UNS
// 50", "botei MAIS OU MENOS 80". Sem consumir isso o número não fica logo
// depois do verbo e o lançamento inteiro se perdia. Substitui o antigo
// `(?:mais\s+)?` — "mais ou menos" vem antes de "mais" na alternância para a
// forma longa ganhar.
const APROX = String.raw`(?:(?:mais\s+ou\s+menos|uns|umas|cerca\s+de|em\s+torno\s+de|aproximadamente|quase|tipo|mais)\s+)?`

// Combustível como se digita no celular, com os erros de sempre. Escrever
// "gazolina" não pode tirar o gasto do custo de combustível do motorista.
const COMBUSTIVEL = String.raw`(?:ga[sz]olina|gasolna|etanol|[áa]lcool|alcool|diesel|d[ie]zel|gnv|combust[íi]vel)`

// Moto: "troquei a RELAÇÃO" (kit relação), corrente, coroa e pinhão caíam na ajuda.
const MAINT_ITEMS = ['óleo', 'oleo', 'pneu', 'pneus', 'pastilha', 'pastilhas', 'freio', 'freios', 'correia', 'filtro', 'filtros', 'vela', 'velas', 'amortecedor', 'amortecedores', 'bateria', 'embreagem', 'kit relação', 'kit relacao', 'relação', 'relacao', 'corrente', 'coroa', 'pinhão', 'pinhao', 'lâmpada do farol', 'lampada do farol', 'lâmpada da seta', 'lampada da seta', 'lâmpada do freio', 'lampada do freio']
function normalizeMaint(item: string): string {
  const i = item.toLowerCase().replace(/s$/, '')
  if (i === 'oleo') return 'óleo'
  if (/^(?:kit\s+)?rela[çc][ãa]o$/.test(i)) return 'relação'
  if (i === 'pinhao') return 'pinhão'
  if (/^l[âa]mpada\s+d[oa]\s+/.test(i)) return i.replace(/^lampada/, 'lâmpada')
  return i
}

/** Extrai um valor "X mil" ou número com sufixo km */
function parseKmValue(raw: string): number {
  let v = parseNum(raw)
  // "220.800 mil km" aparece na fala coloquial, mas 220.800 já é 220800.
  // Só multiplica "mil" quando o número ainda está abaixo de mil ("84 mil").
  if (/mil/.test(raw) && v < 1000) v *= 1000
  return v
}

const MAINTENANCE_ACTION = new RegExp(String.raw`^\s*(?:eu\s+)?(?:j[áa]\s+)?(?:troquei|instalei|coloquei)\s+(?:o\s+|a\s+|os\s+|as\s+)?(${MAINT_ITEMS.join('|')})\b`, 'i')
const MAINTENANCE_DISTANCE = String.raw`\d+(?:[.,]\d+)?\s*(?:mil\s*)?(?:km|quil[oô]metros?)(?![\wÀ-ÿ])`
const MAINTENANCE_ODOMETER = new RegExp(String.raw`\b(?:com|aos|a|em|no|nos)\s+(${MAINTENANCE_DISTANCE})`, 'i')
const MAINTENANCE_INTERVAL = new RegExp(String.raw`\b(?:a\s+)?cada\s+(${MAINTENANCE_DISTANCE})`, 'i')
const NEXT_MAINTENANCE = new RegExp(String.raw`(?:[,;]\s*|\s+)(?:e\s+)?(?:a\s+)?pr[oó]xima\s+troca\s+(?:(?:[ée]|vai\s+ser|ser[áa])\s+)?(?:(?:com|aos|a|em)\s+(?<absolute>${MAINTENANCE_DISTANCE})|daqui\s+a\s+(?<relative>${MAINTENANCE_DISTANCE}))[.!]*\s*$`, 'i')

function readMaintenanceMeasures(text: string): { remaining: string; km?: number; lifeKm?: number } {
  const next = text.match(NEXT_MAINTENANCE)
  const completed = next ? text.slice(0, next.index) : text
  const odometer = completed.match(MAINTENANCE_ODOMETER)
  const interval = completed.match(MAINTENANCE_INTERVAL)
  const km = odometer ? parseKmValue(odometer[1]) : undefined
  const nextAt = next?.groups?.absolute ? parseKmValue(next.groups.absolute) : undefined
  const untilNext = km === undefined ? undefined : nextAt !== undefined ? nextAt - km
    : next?.groups?.relative ? parseKmValue(next.groups.relative) : undefined
  const lifeKm = interval ? parseKmValue(interval[1])
    : untilNext !== undefined && untilNext > 0 && untilNext <= 999_999 ? untilNext : undefined
  let remaining = completed
  if (odometer) remaining = remaining.replace(odometer[0], ' ')
  if (interval) remaining = remaining.replace(interval[0], ' ')
  return { remaining, km, lifeKm }
}

/** Registro de manutenção iniciado sem custo. O hodômetro nunca é o preço. */
export function maintenanceWithoutCost(text: string): Omit<Extract<ParsedAction, { kind: 'maintenance' }>, 'cost'> | null {
  const item = text.match(MAINTENANCE_ACTION)
  if (!item) return null
  const { remaining, km, lifeKm } = readMaintenanceMeasures(text)
  if (/\d/.test(remaining)) return null
  return { kind: 'maintenance', item: normalizeMaint(item[1]),
    ...(km !== undefined ? { km } : {}), ...(lifeKm !== undefined ? { lifeKm } : {}) }
}

// Verbos que iniciam um novo comando — usados para quebrar frases compostas
// como "rodei no uber e ganhei 300 reais coloquei 70 de gasolina".
const COMMAND_VERBS = ['ganhei', 'recebi', 'faturei', 'lucrei', 'gastei', 'paguei', 'comprei', 'parcelei', 'passei', 'troquei', 'instalei', 'abasteci', 'coloquei', 'botei', 'rodei', 'andei', 'dirigi', 'percorri', 'trabalhei', 'quero', 'fiz', 'guardei', 'guarda', 'guardar', 'separei', 'separa', 'muda', 'mudar', 'altera', 'alterar', 'aumenta', 'aumentar', 'diminui', 'diminuir', 'retira', 'retirei', 'tira', 'tirei', 'remove', 'removi', 'desconta', 'descontei', 'reduz', 'reduzi', 'corrige', 'corrigi']

// Verbos que indicam correção/subtração de um registro de trabalho já lançado
// ("retira 100km rodados", "diminui 80 km dos rodados hoje", "tira 2 viagens")
const WORK_SUB_VERBS = String.raw`retira|retirei|tira|tirei|remove|removi|desconta|descontei|diminui|diminuir|reduz(?:e|i)?|corrige|corrigi`

// Conectores que ligam dois comandos na mesma mensagem: "gastei 79 de gás,
// DEPOIS gastei mais 190 de cimento". Sem isso a segunda ação se perdia.
const CONNECTOR = String.raw`(?:e\s+)?(?:logo\s+)?(?:depois|em\s+seguida|mais\s+tarde|tamb[ée]m|ent[ãa]o|a[ií])\s+`

/** Palavras funcionais que nunca são o objeto real da despesa (item 27). */
const DESC_STOPWORDS = new Set([
  // Unidade abreviada e o "d" de "de": "35 CNTO no mcdonalds", "120 D luz",
  // "40 RS no bar" ficavam na descrição.
  'd', 'rs', 'r', 'cnto', 'cto', 'ctos', 'conto', 'contos', 'pila', 'pilas', 'reais', 'real', 'mango', 'mangos',
  'colocando', 'comprando', 'pagando', 'gastando', 'depois', 'pois', 'logo', 'entao', 'então',
  'tambem', 'também', 'ainda', 'mais', 'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas', 'em', 'com', 'para', 'pra', 'pro', 'pros', 'pras',
  'o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas',
  // Gíria de dinheiro é a UNIDADE do valor, nunca o objeto do gasto.
  'reais', 'real', 'conto', 'contos', 'pila', 'pilas', 'mango', 'mangos', 'pau', 'paus', 'prata',
  // Conjunção residual: a quebra em cláusulas deixa "gastei 100 e" e sem isto
  // a descrição do lançamento virava a letra "E".
  'e',
  // Abreviações de celular e palavras interrogativas: "cimento hj" e
  // "mercado quanto" eram descrições reais antes desta lista.
  'hj', 'hje', 'ontm', 'dps', 'pq', 'q', 'blz', 'vc', 'tbm', 'msm',
  'quanto', 'quantos', 'quantas', 'qual', 'quais', 'quando', 'como', 'onde',
  'sobrou', 'sobra', 'ainda', 'tenho', 'agora', 'entao',
])

/**
 * Limpa a descrição extraída removendo palavras funcionais SÓ das pontas.
 * Remoção no meio destruiria nomes legítimos ("gás de cozinha",
 * "material de construção"), por isso nunca é feita.
 */
// "Assinei o youtube premium": o verbo não é o nome da assinatura.
const VERBO_NO_INICIO = new Set(['gasto', 'gastos', 'pago', 'compro', 'assinei', 'renovei', 'contratei'])

// Palavra que só sobra no FIM de uma descrição cortada no meio da frase:
// "12 de iof SEM eu saber" gravava "Iof sem". No início ela pode ser nome
// ("Sem Parar"), por isso a lista é só do fim.
const FIM_SOLTO = new Set(['sem', 'que', 'porque', 'mas', 'quando', 'se', 'por', 'ai', 'aí', 'la', 'lá', 'hoje', 'ontem', 'agora', 'tipo', 'ne', 'né', 'veio', 'chegou', 'ficou', 'deu'])

/** "Celular" → "celular" no meio da frase; "IPTU", "iPhone" e "Casa 1" ficam. */
const noMeioDaFrase = (d: string): string =>
  /^[A-ZÀ-Þ][a-zà-ÿ]/.test(d) && !/^[A-ZÀ-Þ][a-zà-ÿ]*\s+\d/.test(d) ? d[0].toLowerCase() + d.slice(1) : d

export function cleanDescription(raw?: string): string | undefined {
  if (!raw) return undefined
  // "No ifood ontem À NOITE": a hora do dia não é parte do que foi comprado.
  // Só com preposição — "café da manhã" continua sendo o café da manhã.
  const words = raw.toLowerCase().replace(/[.,;!?]+$/g, '')
    // Também quando é TUDO o que sobrou: "hj de manhã" gravava "Manhã".
    .replace(/\s+(?:a|à|de|pela|pelo|na|no|hoje|ontem)\s+(?:noite|tarde|manh[ãa]|madrugada|cedinho|cedo|almo[çc]o)$/i, '')
    // Sozinho, o almoço é o que foi comprado ("13 no almoço"); o período não.
    .replace(/^(?:a|à|de|pela|pelo|na|no|hoje|ontem)\s+(?:noite|tarde|manh[ãa]|madrugada|cedinho|cedo)$/i, '')
    // No INÍCIO, seguido do que foi comprado: "de manhã no café" gravava
    // "Manhã no café". "Café da manhã" não começa com preposição e fica.
    .replace(/^(?:a|à|de|pela|pelo|na|no|hoje|ontem)\s+(?:noite|tarde|manh[ãa]|madrugada|cedinho|cedo)\s+(?=\S)/i, '')
    // A preposição pode já ter saído: "manhã no café" — só com lugar depois.
    .replace(/^(?:noite|tarde|manh[ãa]|madrugada|cedinho)\s+(?=(?:no|na|em|nos|nas)\s+\S)/i, '')
    // "Gastei 500 ESSE MÊS": o período não é o que foi comprado.
    .replace(/(?:^|\s+)(?:n?ess[ea]|n?est[ea])\s+(?:m[eê]s|semana|ano|quinzena)$/i, '')
    // O MEIO de pagamento não é o que foi comprado: "mercado no débito".
    .replace(/\s+(?:no|em|pelo|via|com)\s+(?:d[ée]bito|pix|dinheiro|esp[ée]cie|cart[ãa]o\s+de\s+d[ée]bito)$/i, '')
    .split(/\s+/).filter(Boolean)
  // O verbo no presente só sai do INÍCIO: "gasto 50 de luz" gravava "Gasto de
  // luz", mas no fim o "pago" é nome ("Mercado Pago").
  while (words.length && (DESC_STOPWORDS.has(words[0]) || VERBO_NO_INICIO.has(words[0]))) words.shift()
  while (words.length && (DESC_STOPWORDS.has(words[words.length - 1]) || FIM_SOLTO.has(words[words.length - 1]))) words.pop()
  const out = words.join(' ').trim()
  // Um número sozinho nunca descreve um gasto: "gastei 20 e 30" deixava a
  // descrição "30" no primeiro lançamento, escondendo ali o segundo valor.
  // "Gastei 35 DE 99": com preposição, o 99 é o app de corrida, não um valor.
  // O leitor de despesa já consumiu a preposição, então o trecho chega como "99 ontem".
  if (out === '99' && /^\s*(?:(?:d[ae]|n[ao]|pel[ao])\s+)?99(?:\s|$)/i.test(raw)) return '99'
  if (!out || /^[\d\s.,r$]+$/i.test(out)) return undefined
  // Só o período do dia ("manhã", "à noite") não descreve o gasto.
  if (/^(?:[àa]\s+|de\s+|pela\s+)?(?:noite|tarde|manh[ãa]|madrugada|cedinho|cedo)$/i.test(out)) return undefined
  return sentenceCase(out)
}

/**
 * Verbo EXPLÍCITO de dinheiro saindo. "Aluguel", "salário", "comissão" e
 * "freela" são renda para quem recebe e gasto para quem paga — o substantivo
 * sozinho não decide o tipo. Quando a cláusula diz que PAGOU, nenhuma regra
 * guiada pelo substantivo pode criar receita ali.
 */
const VERBO_DE_PAGAR = /\b(?:paguei|pagou|pagamos|pago|paga|gastei|gastou|comprei|comprou|torrei|quitei|quitou|saiu)\b/i

/** Verbo EXPLÍCITO de dinheiro entrando. O par de `VERBO_DE_PAGAR`. */
const VERBO_DE_RECEBER = /\b(?:recebi|recebeu|recebemos|ganhei|ganhou|caiu|cairam|ca[íi]ram|entrou|entraram|pingou|faturei|lucrei)\b/i

/**
 * SUBSTANTIVO FINANCEIRO AMBÍGUO: sozinho, não diz direção nenhuma.
 *
 * "Aluguel" é renda de quem aluga e despesa de quem mora; "vale alimentação" é
 * benefício que entra e dinheiro que sai quando se gasta dele. Sem verbo,
 * "o aluguel foi 1800" propunha receita de 1800 E despesa de 1800 — o mesmo
 * dinheiro somado e subtraído, com os dois botões na tela.
 *
 * A lista é curta e fechada porque é uma decisão de TIPO: um substantivo a mais
 * aqui transforma um registro que funciona numa pergunta desnecessária.
 */
const SUBSTANTIVO_AMBIGUO = /\b(alugu[eé]l(?:\s+d[aeo]\s+(?:carro|moto|ve[íi]culo))?|alugu[eé]is|vale(?:\s+(?:alimenta[çc][ãa]o|refei[çc][ãa]o|transporte))?)\b/i

/**
 * O que pode existir ENTRE o substantivo ambíguo e o valor dele: preposição,
 * artigo, cópula e o próprio verbo de dinheiro. Qualquer outro substantivo no
 * meio quer dizer que o número é de outra coisa.
 */
const FUNCIONAL_ENTRE = /^(?:\s|de|do|da|dos|das|em|no|na|por|pra|para|r\$|:|-|que|o|a|os|as|meu|minha|este|esse|deste|desse|m[eê]s|foi|era|[ée]|eh|ficou|deu|saiu|recebi|recebeu|paguei|pagou|ganhei|entrou|caiu|gastei|total|valor)*$/i

/** Direção dita pelo verbo da frase. `null` = a frase não decidiu (ou disse as duas). */
function polaridadeDita(text: string): 'income' | 'expense' | null {
  const paga = VERBO_DE_PAGAR.test(text)
  const recebe = VERBO_DE_RECEBER.test(text)
  if (paga === recebe) return null
  return paga ? 'expense' : 'income'
}

/**
 * O trecho da frase que pertence a UMA receita: do separador anterior ao
 * seguinte. Numa frase com dinheiro entrando e saindo, a categoria da receita
 * não pode vir de uma palavra da outra metade — "recebi 3200 e ja saiu 1100 do
 * aluguel" punha a receita em Aluguéis.
 */
/**
 * "Recebi 900 de freela e 300 de aluguel": com mais de um valor na frase, a
 * categoria sai do trecho do próprio valor. A frase inteira dava "aluguel" aos
 * R$ 900 do freela. Sem palavra de categoria no trecho, vale a frase inteira.
 */
function categoriaDaReceita(text: string, context: string, inicio: number, fim: number): string | undefined {
  // O VALOR não é palavra de categoria: "recebi 99 reais" ia para Corridas
  // porque "99" é o app. Com preposição ("da 99") o app continua valendo.
  const semValor = (t: string) => t.replace(/(?<!\b(?:n[ao]|d[ao]|pel[ao]|via)\s)(?<![\d.,])\d+(?:[.,]\d+)*(?![\d.,])/gi, ' ')
  if (context !== text || (text.match(/\d+(?:[.,]\d+)*/g) || []).length < 2) return guessCategory(semValor(context), 'income')
  const local = guessCategory(semValor(janelaLocal(text, inicio, fim)), 'income')
  return local && local !== 'outros-in' ? local : guessCategory(semValor(text), 'income')
}

function janelaLocal(text: string, inicio: number, fim: number): string {
  const SEP = /\s+e\s+|,(?!\d)|;/gi
  let de = 0
  let ate = text.length
  for (const m of text.matchAll(SEP)) {
    const at = m.index || 0
    if (at + m[0].length <= inicio) de = at + m[0].length
    else if (at >= fim) { ate = at; break }
  }
  return text.slice(de, ate)
}

/**
 * Grupos de corrida com quantidade e valor: "3 corridas de 40 e uma de 25" →
 * [{n: 3, v: 40}, {n: 1, v: 25}], com o trecho de cada um (a checagem de
 * valores soltos ignora os números de dentro). O primeiro grupo precisa dizer
 * "corridas/viagens" e ter mais de uma; os seguintes vêm depois de "e" ou
 * vírgula. "10 corridas de 15 km" não é valor.
 */
export function gruposDeCorrida(text: string): { n: number, v: number, start: number, end: number }[] {
  const QTD = String.raw`(\d+|uma|um|duas|dois|tres|três|quatro|cinco)`
  const qtd = (s: string) => /^\d+$/.test(s) ? parseInt(s, 10)
    : ({ um: 1, uma: 1, dois: 2, duas: 2, tres: 3, 'três': 3, quatro: 4, cinco: 5 } as Record<string, number>)[s.toLowerCase()] ?? NaN
  const VALOR = String.raw`\s+(?:de|por)\s*(?:r\$)?\s*${NUM}(?![\d.,]|\s*(?:km|quil|horas?|h(?![\wÀ-ÿ])|litros?|min))`
  const primeiro = text.match(new RegExp(String.raw`\b${QTD}\s+(?:corridas|viagens)${VALOR}`, 'i'))
  if (!primeiro || !(qtd(primeiro[1]) > 1) || !(parseNum(primeiro[2]) > 0)) return []
  const inicio = primeiro.index || 0
  const fim = inicio + primeiro[0].length
  const out = [{ n: qtd(primeiro[1]), v: parseNum(primeiro[2]), start: inicio, end: fim }]
  for (const g of text.slice(fim).matchAll(new RegExp(String.raw`(?:\be\s+|,\s*)(?:mais\s+)?${QTD}${VALOR}`, 'gi'))) {
    const n = qtd(g[1])
    const v = parseNum(g[2])
    if (!(n > 0) || !(v > 0)) continue
    out.push({ n, v, start: fim + (g.index || 0), end: fim + (g.index || 0) + g[0].length })
  }
  return out
}

/**
 * "Celular" é a palavra da CONTA ("paguei 60 do celular" → Assinaturas), mas
 * comprar o aparelho é compra: "comprei um celular de 1200 em 10x" ia para
 * Assinaturas. Só troca a categoria que veio da palavra "celular".
 */
/** "Comprei um celular": o APARELHO, não a conta do celular (Assinaturas). */
export const compraDeAparelho = (texto: string): boolean =>
  /\b(?:comprei|compramos|parcelei|comprar)\s+(?:um|uma|o|a|meu|minha)?\s*(?:novo\s+|nova\s+)?(?:celular|smartphone|iphone|aparelho\s+de\s+celular)\b/i.test(texto)

function aparelhoComprado(texto: string, actions: ParsedAction[]): ParsedAction[] {
  if (!compraDeAparelho(texto)) return actions
  return actions.map(a => (a.kind === 'expense' || a.kind === 'card-purchase') && a.category === 'assinaturas'
    ? { ...a, category: 'compras' } : a)
}

function splitClauses(input: string, driver?: boolean): string[] {
  const platformLead = readIncomePlatformPrefix(input, driver)?.[0] || ''
  const marked = input.slice(platformLead.length)
    .toLowerCase()
    .replace(new RegExp(String.raw`[\s,;]+(?:${CONNECTOR})?(?:e\s+)?(?=(?:${COMMAND_VERBS.join('|')})\b)`, 'g'), '\n')
  const clauses = marked.split(/\n|;|\.\s/).map(s => s.trim()).filter(Boolean)
  if (platformLead && clauses.length) clauses[0] = platformLead + clauses[0]
  return clauses
}

/** Categorias que nunca são ganho, nem herdando o verbo de receber da frase. */
const GASTO_INCONFUNDIVEL = new Set(['alimentacao', 'pedagio', 'estacionamento', 'combustivel', 'manutencao', 'aluguel-veiculo', 'assinaturas', 'autocuidado', 'lazer', 'compras'])

const VERBO_DE_GASTO_LISTA = /\b(?:gastei|gasto|paguei|comprei|torrei|abasteci|coloquei|botei|saiu|saiu|foi\s+(?:de|com)|dei)\b/gi

/**
 * "O banco ME COBROU 45 de tarifa", "me cobraram 30 de taxa": o dinheiro saiu.
 * Lido como "paguei", com quem cobrou virando o lugar quando a frase não diz
 * outro ("o mecânico me cobrou 500" → "paguei 500 no mecânico"). Sem isso o
 * leitor sem verbo usava a frase inteira como descrição.
 */
/**
 * "A Casa 1 PAGOU 1800", "o inquilino da Casa 2 pagou 1200", "o cliente
 * pagou 300": a fonte do próprio usuário pagou — o dinheiro entrou. Sem
 * "me", a frase era lida como movimento de outra pessoa e nada era registrado.
 */
/**
 * "Vendi 3 bolos A 25 CADA": quantidade × preço unitário. Caía na ajuda —
 * nenhum leitor via o valor depois de "a ... cada".
 */
const UNIT_SALE = /^\s*((?:(?:eu|hoje|hj|ontem|anteontem)\s+)*)(vendi|comprei|paguei|gastei)\s+(\d{1,4})\s+([\p{L}][\p{L}\s-]{1,30}?)\s+(?:a|por|de)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais\s+)?(?:cada\s+um[a]?|cada|a\s+unidade|o\s+kg|a\s+pe[çc]a)(?![\wÀ-ÿ])(.*)$/iu
const AFTER_UNIT_SALE = String.raw`^\s*[,;]?\s*(?:(?:e|mas|por[ée]m|s[óo]\s+que)\s+)?`
const ONLY_AMOUNT = String.raw`(?:s[óo]|apenas|somente)`
const RECEIPT_DAY = String.raw`(?:hoje|hj|ontem|anteontem|amanh[ãa]|\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}(?:/\d{2,4})?)(?![\wÀ-ÿ/])`
const PAID_UNIT_SALE = new RegExp(String.raw`${AFTER_UNIT_SALE}(?:(${RECEIPT_DAY})\s+)?(?:${ONLY_AMOUNT}\s+)?recebi\s+(?:${ONLY_AMOUNT}\s+)?(?:r\$\s*)?${NUM}(?![\d.,]\d)(?:\s+${MOEDA}\b)?(?:\s+(?:de\s+sinal|de\s+entrada|adiantado|dessa\s+venda|no\s+pix|via\s+pix|em\s+dinheiro)\b)*(?:\s+(?:em\s+)?(${RECEIPT_DAY}))?`, 'i')
const SALE_REMAINDER = new RegExp(String.raw`^\s*[,;]?\s*(?:e\s+|mas\s+)?(?:ainda\s+)?(?:falta(?:m|ram|va|vam)?|ficou\s+faltando)\s+(?:receber\s+)?(?:r\$\s*)?${NUM}(?:\s+${MOEDA}\b)?(?:\s+(?:pra|para)\s+receber)?(?=\s*(?:[.!?,;]|$|e\s+\p{L}))`, 'iu')
const UNPAID_SALE = new RegExp(String.raw`${AFTER_UNIT_SALE}(?:(?:um[a]?|1|alguns|algumas|ningu[ée]m|(?:o\s+)?cliente|(?:a\s+)?cliente)\s+)?(?:(?:ainda\s+)?n[ãa]o\s+(?:(?:me\s+)?pag(?:ou|aram)|recebi|caiu|entrou)|(?:ainda\s+)?va(?:i|o|ão)\s+(?:me\s+)?pagar|s[óo]\s+recebo)(?![\wÀ-ÿ])[^.;!?]*?(?=\s+(?:e\s+)?(?:paguei|gastei|comprei|abasteci|vendi|recebi)\b|[.;!?]|$)`, 'i')
export const UNIT_SALE_PENDING = /^a\s+venda\s+d[aeo]\s+[^.;!?]+\s+ficou\s+com\s+pagamento\s+pendente\b/i

const UNPAID_UNIT_PURCHASE = new RegExp(String.raw`${AFTER_UNIT_SALE}(?:(?:eu|ainda|at[ée]\s+agora)\s+)*(?:n[ãa]o\s+(?:paguei|quitei|saiu(?:\s+do\s+caixa)?)|(?:s[óo]\s+)?vou\s+pagar|s[óo]\s+pago)(?![\wÀ-ÿ])[^.;!?]*?(?=\s+(?:e\s+)?(?:paguei|quitei|gastei|comprei|vendi|recebi)\b|[.;!?]|$)`, 'i')
export const UNIT_PURCHASE_PENDING = /^a\s+compra\s+ficou\s+com\s+pagamento\s+pendente\b/i

const UNIT_PURCHASE_LEAD = /^(?:(?:[ée]h?|tipo|ent[ãa]o)\s+)+(?=(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*comprei\b)/i
const PURCHASE_PAYMENT_HEAD = String.raw`${AFTER_UNIT_SALE}(?:j[áa]\s+)?(?:${ONLY_AMOUNT}\s+)?paguei(?![\wÀ-ÿ])`
const PURCHASE_METHOD = String.raw`(?:no\s+pix|via\s+pix|em\s+dinheiro|(?:no|pelo)\s+(?:cart[ãa]o(?:\s+de\s+(?:cr[ée]dito|d[ée]bito))?|cr[ée]dito|d[ée]bito))`
const PURCHASE_DATE = String.raw`(?:${RECEIPT_DAY}|(?:n[ao]\s+)?(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?(?:\s+passad[oa])?(?![\wÀ-ÿ]))`
const PURCHASE_NOT_CLEARED = /^\s*[,;]?\s*(?:mas|por[ée]m|s[óo]\s+que)\s+(?:ainda\s+)?n[ãa]o\s+saiu(?:\s+d[oa]\s+(?:(?:minha|nossa)\s+)?(?:caixa|conta))?(?=\s*(?:[,.;!?]|$)|\s+e\s+\p{L})/iu
const PURCHASE_PAYMENT_END = String.raw`(?:\s+(?:mas\s+foi\s+)?(?<method>${PURCHASE_METHOD}))?(?:\s+(?:em\s+)?(?<date>${PURCHASE_DATE}))?(?:\s+n[ée](?![\wÀ-ÿ]))?`
const PURCHASE_PAYMENT_TAIL = String.raw`(?=\s*(?:[.,;!]|$)|\s+(?:(?:e\s+)?(?:paguei|gastei|comprei|recebi|vendi)|(?:(?:e|mas)\s+)?(?:ficou\s+faltando|falta))\b|\s+(?:mas|por[ée]m|s[óo]\s+que)\s+(?:ainda\s+)?n[ãa]o\s+saiu\b)`
const PURCHASE_DEPOSIT = new RegExp(String.raw`${PURCHASE_PAYMENT_HEAD}[,:]?\s+(?:${ONLY_AMOUNT}\s+)?(?:r\$\s*)?${NUM}(?:\s+${MOEDA}\b)?\s+de\s+(?:sinal|entrada)(?:\s+dessa\s+compra)?${PURCHASE_PAYMENT_END}${PURCHASE_PAYMENT_TAIL}`, 'i')
const PURCHASE_PAID_IN_FULL = new RegExp(String.raw`${PURCHASE_PAYMENT_HEAD}(?![,:]\s*(?:r\$\s*)?\d)(?:\s+(?:tudo|o\s+total|integralmente|[àa]\s+vista))?${PURCHASE_PAYMENT_END}${PURCHASE_PAYMENT_TAIL}`, 'i')
const PURCHASE_DEPOSIT_WITHOUT_AMOUNT = new RegExp(String.raw`${PURCHASE_PAYMENT_HEAD}\s+(?:o\s+sinal|a\s+entrada)${PURCHASE_PAYMENT_END}${PURCHASE_PAYMENT_TAIL}`, 'i')
const PURCHASE_BALANCE_DUE = new RegExp(String.raw`^\s*(?:[,;]\s*)?(?:e\s+)?(?:ficou\s+faltando|falta(?:m|va|vam|ram)?)\s+(?:pagar\s+)?(?:r\$\s*)?${NUM}(?:\s+${MOEDA}\b)?${PURCHASE_PAYMENT_TAIL}`, 'i')
export const UNIT_PURCHASE_DEPOSIT_UNCLEAR = /^o\s+valor\s+do\s+sinal\s+da\s+compra\s+precisa\s+ser\s+confirmado\b/i

export function vendaPorUnidade(input: string, business = false): string {
  if (!/\b(?:cada|unidade|pe[çc]a|kg)\b/i.test(input)) return input
  const unitText = business ? input.replace(UNIT_PURCHASE_LEAD, '') : input
  const m = normalizeNumberWords(unitText).text.match(UNIT_SALE)
  if (!m) return input
  const [, prefix, verb, quantity, item, unitPrice, tail] = m
  const total = Math.round(parseNum(quantity) * parseNum(unitPrice) * 100) / 100
  if (!(total > 0)) return input
  if (/^vendi$/i.test(verb)) {
    const pending = `a venda de ${item.trim()} ficou com pagamento pendente`
    const payment = tail.match(PAID_UNIT_SALE)
    if (payment) {
      const [matched, before, amount, after] = payment
      const rest = tail.slice(matched.length).replace(SALE_REMAINDER, '')
      if (!rest.trim() || /^\s*(?:[.,;!]|(?:e\s+)?(?:paguei|gastei|comprei|abasteci|vendi|recebi)\b)/i.test(rest)) {
        const date = after || before
        return parseNum(amount) > 0
          ? `${date ? `${date} ` : prefix}${verb} ${item.trim()} por ${amount}${rest}`
          : `${pending}${rest}`
      }
    }
    const unpaid = tail.match(UNPAID_SALE)
    if (unpaid) return pending + tail.slice(unpaid[0].length)
    if (SALE_REMAINDER.test(tail)) return pending + tail.replace(SALE_REMAINDER, '')
  }
  if (business && /^comprei$/i.test(verb)) {
    const unpaid = tail.match(UNPAID_UNIT_PURCHASE)
    if (unpaid) return 'a compra ficou com pagamento pendente' + tail.slice(unpaid[0].length)
    const deposit = tail.match(PURCHASE_DEPOSIT)
    const fullPayment = deposit ? null : tail.match(PURCHASE_PAID_IN_FULL)
    const missingDeposit = deposit || fullPayment ? null : tail.match(PURCHASE_DEPOSIT_WITHOUT_AMOUNT)
    const payment = deposit || fullPayment || missingDeposit
    if (payment) {
      const paid = deposit ? parseNum(deposit[1]) : total
      const { date, method } = payment.groups || {}
      const remainder = tail.slice(payment[0].length)
      if (PURCHASE_NOT_CLEARED.test(remainder)) return 'a compra ficou com pagamento pendente' + remainder.replace(PURCHASE_NOT_CLEARED, '')
      const rest = deposit || missingDeposit ? remainder.replace(PURCHASE_BALANCE_DUE, '') : remainder
      if (missingDeposit || !(paid > 0 && paid <= total)) return 'o valor do sinal da compra precisa ser confirmado' + rest
      return `${date ? `${date} ` : prefix}${verb} ${item.trim()} por ${String(paid).replace('.', ',')}${method ? ` ${method}` : ''}${rest}`
    }
  }
  // "...E 2 TORTAS A 50": o próximo item da mesma lista, no mesmo formato. O
  // preço "a 50" segue o "cada" do primeiro; sem isto, a descrição engolia o
  // resto e a venda saía com R$ 50.
  const resto = tail.replace(/^(\s*(?:,\s*|\s+e\s+))(\d{1,4})\s+([\p{L}][\p{L}\s-]{1,30}?)\s+(?:a|por|de)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais\s+)?(?:cada(?:\s+um[a]?)?)?(?![\wÀ-ÿ])/iu,
    (_m, sep: string, q: string, it: string, unit: string) => {
      const sub = Math.round(parseNum(q) * parseNum(unit) * 100) / 100
      return sub > 0 ? `${/,/.test(sep) ? ',' : ''} e ${verb} ${it.trim()} por ${String(sub).replace('.', ',')}` : _m
    })
  // "Vendi bolos POR 75" é a forma que o parser lê com a descrição.
  return `${prefix}${verb} ${item.trim()} por ${String(total).replace('.', ',')}${resto}`
}

/**
 * "O cliente me pagou METADE, 300", "a Casa 2 me pagou 900": quem paga é a
 * fonte, e o valor depois da vírgula é o que entrou.
 */
function mePagou(input: string): string {
  // "A 99 me pagou 800 ESSA SEMANA": a plataforma começa com dígito, e o
  // tempo depois do valor fazia a frase inteira cair na ajuda.
  const m = input.match(/^\s*(?:(?:o|a)\s+)?([\p{L}\d][\p{L}\d ]{1,30}?)\s+(?:j[áa]\s+)?me\s+(?:pagou|pagaram|passou|mandou|transferiu|depositou)\s+(?:(?:a\s+)?metade|uma\s+parte|parte|o\s+resto|o\s+sinal|um\s+adiantamento)?\s*[,:]?\s*(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais)?((?:\s+(?:hoje|ontem|anteontem|(?:n?[ae]ss?a|n?esta|na)\s+semana|no\s+pix|via\s+pix|em\s+dinheiro))*)\s*[.!]?\s*$/iu)
  if (!m || /^(?:eu|ele|ela|eles|elas|voce|você|quem|que)$/i.test(m[1].trim()) || /^\d+$/.test(m[1].trim()) && m[1].trim() !== '99') return input
  return `recebi ${m[2]} do ${m[1].trim()}${m[3] || ''}`
}

function fontePagou(input: string): string {
  const m = input.match(/^\s*(?:a|o)\s+((?:inquilin[oa](?:\s+d[ao]\s+(?:casa|kitnet|apartamento|apto|loja|sala)\s+[\p{L}\d]+)?)|(?:casa|kitnet|apartamento|apto|loja|sala)\s+[\p{L}\d]+|cliente(?:\s+[\p{Lu}][\p{L}]+)?|empresa|patr[ãa]o|uber|99|indriver|indrive)\s+(?:j[áa]\s+)?pag(?:ou|aram)\s+((?:r\$\s*)?\d+(?:[.,]\d+)*)(?![\d.,])(?!\s*(?:reais\s+)?(?:n[oa]s?|em)\s+(?!semana\b))(.*)$/iu)
  if (!m) return input
  const fonte = m[1].replace(/^inquilin[oa]\s+d[ao]\s+/i, '')
  if (/^inquilin[oa]$/i.test(fonte)) return `recebi ${m[2]} do inquilino${m[3]}`
  return `recebi ${m[2]} d${/^(?:casa|kitnet|loja|sala|empresa|uber|99)/i.test(fonte) ? 'a' : 'o'} ${fonte}${m[3]}`
}

function cobrancaRecebida(input: string): string {
  const m = input.match(/^\s*(?:(o|a|os|as)\s+)?((?:[\p{L}]+)(?:\s+[\p{L}]+)?)?\s*\bme\s+cobr(?:ou|aram)\s+(.+)$/iu)
  if (!m || (m[2] && /^(?:eu|ele|ela|eles|elas|voc[eê]|que|quem|quanto)$/i.test(m[2].trim()))) return input
  const resto = m[3]
  const soValor = /^(?:r\$\s*)?\d[\d.,]*\s*(?:reais|real|conto|contos)?\s*$/i.test(resto)
  const lugar = soValor && m[2] ? ` ${m[1] && /^a/i.test(m[1]) ? 'na' : 'no'} ${m[2].trim()}` : ''
  return `paguei ${resto}${lugar}`
}

/**
 * "DEI 20 pro flanelinha", "COMI um pastel de 12", "TOMEI um café de 8": o
 * dinheiro saiu, só que o verbo não é de pagar. Lidos como "paguei" — antes
 * caíam na ajuda genérica ou gravavam "Tomei um café" como descrição.
 */
function verboDeConsumo(input: string): string {
  // "A conta de luz veio 180 e já paguei": o pagamento fecha a conta que veio.
  const paga = input.match(/^\s*(?:a\s+|minha\s+)?conta\s+d([aeo])\s+([\p{L}]+(?:\s+[\p{L}]+)?)\s+(?:veio|chegou)\s+(?:de\s+|em\s+)?((?:r\$\s*)?\d+(?:[.,]\d+)*)\s*(?:reais)?\s*,?\s*e\s+(?:j[áa]\s+)?(?:paguei|quitei)\b.*$/iu)
  if (paga) return `paguei ${paga[3]} de conta d${paga[1]} ${paga[2]}`
  // "Minha LUZ veio 230 e já paguei": a mesma conta, sem a palavra "conta".
  const semConta = input.match(/^\s*(?:a\s+|o\s+|minha\s+|meu\s+)?(luz|[áa]gua|energia|internet|net|g[áa]s|telefone|celular|condom[íi]nio|iptu|ipva)\s+(?:veio|chegou)\s+(?:de\s+|em\s+)?((?:r\$\s*)?\d+(?:[.,]\d+)*)\s*(?:reais)?\s*,?\s*e\s+(?:j[áa]\s+)?(?:paguei|quitei)\b.*$/iu)
  if (semConta) return `paguei ${semConta[2]} de ${semConta[1]}`
  return input
    .replace(/^((?:\s*(?:eu|hoje|hj|ontem|anteontem)\b)*\s*)dei\s+(?=(?:r\$\s*)?\d)/i, '$1paguei ')
    .replace(/^((?:\s*(?:eu|hoje|hj|ontem|anteontem)\b)*\s*)(?:comi|tomei|bebi)\s+(?:(um|uma|uns|umas)\s+)?(?=[\p{L}][^\d]*\d)/iu, (_m, pre, art) => `${pre}paguei ${art || 'um'} `)
}

/** "13º", "13o salário": o décimo terceiro, nunca R$ 13. */
/**
 * "Rodei 64 km e 14 VOLTANDO": a volta herda a unidade da distância dita
 * antes — o 14 virava "R$ 14,00 mencionado". "14 reais na volta" tem unidade
 * própria e continua dinheiro.
 */
export function voltaSemUnidade(text: string): string {
  return text.replace(/(\d[\d.,]*\s*(?:km|quil[oô]metros?)(?![\wÀ-ÿ])[^;!?\d]*?(?:(?<![\wÀ-ÿ])(?:e|mais)\s+|,\s*)(?:mais\s+)?)(\d[\d.,]*)(\s+(?:voltando|(?:na|de)\s+(?:volta|retorno)|no\s+retorno|pra\s+voltar))/gi,
    (_m, antes: string, n: string, depois: string) => `${antes}${n} km${depois}`)
}

const NOME_COM_NUMERO = /(?<![\wÀ-ÿ])(?:casa|kitnet|apto|apartamento|loja|sala|quarto|cliente|unidade|bloco|lote)\s+\d{1,3}(?!\d|[.,]\d)/gi
/** Todo número da frase é parte de um nome ("Casa 1", "loja 3"): não há valor. */
export function soNumeroDeNome(t: string): boolean {
  return /\d/.test(t) && !/\d/.test(t.replace(NOME_COM_NUMERO, ' '))
}

/**
 * "Passei 120 NO DÉBITO no mercado": débito é dinheiro que saiu da conta, não
 * compra no cartão de crédito. Caía na ajuda; com "paguei" o método virava a
 * descrição ("Débito no mercado").
 */
export const PAGO_NO_DEBITO = /(?<![\wÀ-ÿ])(?:passei|paguei|gastei)\s+((?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s*reais)?)\s+(?:no|em|pelo|via)\s+(?:cart[ãa]o\s+(?:de\s+)?)?d[ée]bito(?![\wÀ-ÿ])/gi

/**
 * "Gastei 12,50+8 de pão e leite": a soma escrita é UM valor. O "+8" ficava
 * sem ação e o app perguntava o que eram os R$ 8,00.
 */
export function somaEscrita(t: string): string {
  const N = String.raw`(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)`
  return t.replace(new RegExp(String.raw`(?<![\d.,])${N}(?:\s*\+\s*${N})+(?![\d.,])`, 'g'), expr => {
    // Regra 12: cada parcela passa pelo parser único de dinheiro.
    const total = expr.split('+').reduce((a, p) => a + parseMoney(p.trim()), 0)
    if (!Number.isFinite(total) || total <= 0) return expr
    const r = Math.round(total * 100) / 100
    return Number.isInteger(r) ? String(r) : r.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  })
}

/** "Botei 100 de GASOSA": gíria de gasolina, que caía em Outros. */
export const GIRIA_DE_COMBUSTIVEL = /(?<![\wÀ-ÿ])gasosa(?![\wÀ-ÿ])/gi
export const DECIMO_TERCEIRO = /(?<=(?<![\wÀ-ÿ])(?:meu|o|do)\s)13(?![\d.,ºª°\wÀ-ÿ])(?=\s+(?:caiu|entrou|hoje|ontem|veio|de|foi|chegou|\d))|(?<![\d.,])13\s*[º°o](?:\s+sal[áa]rio)?(?![\wÀ-ÿ])|(?<![\d.,])13\s+sal[áa]rio(?![\wÀ-ÿ])/gi

/**
 * "Paguei 3 CONTAS: luz 120, água 80…": a contagem dos itens que vêm a seguir
 * virava uma despesa de R$ 3,00. "Mais ou menos 200" deixava "Ou menos" na
 * descrição. Os dois saem antes da leitura dos valores.
 */
/** "Enchi o tanque, 250": abastecimento com o valor depois. Caía na ajuda. */
/** "Paguei 100 DO QUE EU DEVIA pro meu pai": a descrição é a dívida com ele. */
export function dividaPaga(text: string): string {
  return text.replace(/(?<![\wÀ-ÿ])do\s+que\s+(?:eu\s+)?(?:devia|devo|tava\s+devendo|estava\s+devendo)\s+(?:pro|pra|para\s+o|para\s+a|para|ao|à|a)\s+/gi, 'da dívida com ')
}

/**
 * "Revisão dos 50 mil", "revisão de 10k": o número é o MARCO de quilometragem
 * da revisão, não o preço. "Revisão dos 50 mil 900 reais" virava uma despesa
 * de R$ 50.000,00. A unidade é posta por extenso para o leitor de dinheiro
 * reconhecer a distância.
 */
export function marcoDaRevisao(text: string): string {
  return text.replace(/(revis[aã]o\s+(?:d[aoe]s?\s+)?)(\d+(?:[.,]\d+)?)\s*(?:mil|k)(?:\s*(?:km|quil[oô]metros?))?(?![\wÀ-ÿ])/gi, '$1$2 mil km')
    // "Revisão DOS 10000": o plural já diz que é o marco ("dos 10 mil"), e o
    // normalizador pode ter transformado "10k" em "10000" antes daqui.
    .replace(/(revis[aã]o\s+d[oa]s\s+)(\d{1,3}(?:\.\d{3})+|\d{4,6})(?![\d.,]|\s*(?:mil\b|km\b|quil|reais\b))/gi, '$1$2 km')
}

/**
 * "Fiz 2 corridas particulares, 80 cada": o valor é POR corrida. Vira a forma
 * que o leitor de grupos já entende ("2 corridas de 80"), mantendo o adjetivo.
 */
export function valorPorCorrida(text: string): string {
  return text.replace(/(?<![\d.,])(\d+)\s+(corridas|viagens)((?:\s+(?!de\b|e\b|cada\b)[a-zà-úç]+){0,2})\s*,?\s*(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais\s+)?cada\b/gi, '$1 $2 de $4$3')
}

/**
 * "Abasteci 2x hoje, 100 e 80": o "2x" é quantas vezes, e cada valor é um
 * abastecimento. Virava um abastecimento de R$ 2,00 e dois valores soltos.
 */
export function abastecimentosRepetidos(text: string): string {
  return text.replace(/\babasteci\s+(?:\d|duas|tr[eê]s)\s*(?:x|vezes)\b(\s+(?:hoje|hj|ontem|anteontem))?\s*[,:]?\s*(?:de\s+|com\s+)?((?:r\$\s*)?\d+(?:[.,]\d+)?)\s*(?:reais\s+)?(?:,\s*|\s+e\s+)((?:r\$\s*)?\d+(?:[.,]\d+)?)(?:\s*(?:,\s*|\s+e\s+)((?:r\$\s*)?\d+(?:[.,]\d+)?))?/gi,
    (_m, dia = '', a, b, c) => `abasteci ${a}${dia} e abasteci ${b}${dia}${c ? ` e abasteci ${c}${dia}` : ''}`)
}

/**
 * "Gastei 150 no total: 90 gasolina e 60 lavagem", "entrou 500: 300 uber, 200
 * 99": o total seguido da lista. Quando a lista soma o total, fica só a lista
 * com o verbo — o total era lançado e as partes viravam "o que aconteceu com
 * esse valor?". Soma diferente não mexe na frase.
 */
export function totalComDoisPontos(text: string): string {
  const m = text.match(/^(.*?\b(?:gastei|paguei|recebi|entrou|entraram|fiz|ganhei|faturei|deu|caiu)\s+)(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais\s*)?(?:(?:no\s+total|ao\s+todo|total)\s*)?:\s*(.+)$/i)
  if (!m) return text
  const resto = m[3]
  const valores: number[] = []
  let fimAnterior = -10
  for (const v of resto.matchAll(/(?<![\w.,])(\d+(?:[.,]\d+)?)(?![\d.,]|\s*(?:km|h\b|horas?|litros?|l\b|%))/gi)) {
    const ini = v.index || 0
    // "200 99": o 99 colado a outro valor é a plataforma, não dinheiro.
    if (v[1] === '99' && /^\s+$/.test(resto.slice(fimAnterior, ini))) { fimAnterior = ini + v[0].length; continue }
    valores.push(parseNum(v[1]))
    fimAnterior = ini + v[0].length
  }
  const soma = Math.round(valores.reduce((a, x) => a + x, 0) * 100) / 100
  if (valores.length < 2 || Math.abs(soma - parseNum(m[2])) > 0.005) return text
  return `${m[1]}${resto}`
}

/**
 * Partes do dia e dias repetidos ditos em paralelo: "fiz 180 de manhã e 220 à
 * tarde" (os 220 viravam "o que aconteceu com esse valor?") e "ontem e hoje
 * fiz 300 cada" (só um dia entrava). Viram as formas que o parser já lê.
 */
const DIA_FALADO = String.raw`(?:segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?|ontem|anteontem|hoje|hj`

export function partesDoDia(text: string): string {
  return text
    // "Comecei 6h e parei 18h": o turno dito como início e fim é "das 6 às 18",
    // a forma que o leitor de jornada já entende. Caía na ajuda.
    .replace(/\b(?:comecei|entrei|sa[ií]|peguei)\s+(?:a\s+rodar\s+)?(?:[àa]s\s+)?(\d{1,2}(?:h|:\d{2}|h\d{2})?)\s*(?:,|\be\b)\s*(?:parei|terminei|encerrei|larguei|voltei|cheguei)\s+(?:[àa]s\s+)?(\d{1,2}(?:h|:\d{2}|h\d{2})?)\b/gi, 'rodei das $1 às $2')
    // "Esqueci de lançar ontem: 290 uber…": o pedido não é o relato, e os
    // dois-pontos depois do dia separavam o dia dos valores.
    .replace(/^(\s*)(?:esqueci\s+de\s+(?:lan[çc]ar|registrar|anotar|colocar|botar)|lan[çc]a\s+(?:pra|para)\s+mim|anota\s+(?:a[ií]\s+|pra\s+mim\s+)?|registra\s+(?:a[ií]\s+|pra\s+mim\s+)?)\s*(?:o\s+(?:dia\s+)?de\s+)?/i, '$1')
    .replace(new RegExp(String.raw`^(\s*(?:${DIA_FALADO}))\s*:\s*`, 'i'), '$1 ')
    // "Segunda fiz 320, terça 280": o verbo vale para o segundo dia também.
    .replace(new RegExp(String.raw`\b(fiz|ganhei|tirei|faturei|recebi|gastei|paguei)\s+((?:r\$\s*)?\d+(?:[.,]\d+)?)(\s*(?:reais)?\s*(?:,|\be\b)\s*(?:e\s+)?)(${DIA_FALADO})\s+((?:r\$\s*)?\d+(?:[.,]\d+)?)(?![\d.,]|\s*(?:km|h\b|hrs?\b|horas?|corridas|viagens|litros?))`, 'gi'), '$1 $2$3$4 $1 $5')
    .replace(/(\d)\s+(?:de|pela|na)\s+(manh[ãa]|tarde|noite|madrugada)\s+e\s+(?:mais\s+)?((?:r\$\s*)?\d)/gi, '$1 de $2 e mais $3')
    .replace(/^(\s*)(ontem|anteontem)\s+e\s+hoje\s+(fiz|ganhei|tirei|faturei|recebi)\s+((?:r\$\s*)?\d+(?:[.,]\d+)?)\s*(?:reais\s+)?cada\b/i, '$1$3 $4 $2 e $4 hoje')
}

export function tanqueCheio(text: string): string {
  return text.replace(/(?<![\wÀ-ÿ])(?:enchi|completei)\s+o\s+tanque\s*[,:]?\s*(?:com\s+|de\s+|por\s+|foi\s+|deu\s+)?(?=(?:r\$\s*)?\d)/gi, 'abasteci ')
}

export function contagemDeItens(text: string): string {
  return text
    .replace(/(?<![\d.,])(\d{1,2})\s+(?:contas|coisas|itens|boletos|compras|gastos|despesas|lan[çc]amentos)\s*[:,-]\s*/gi, '')
    .replace(/(?<![\wÀ-ÿ])mais\s+ou\s+menos\s+(?=(?:r\$\s*)?\d)/gi, 'uns ')
}

/** "1/3 do aluguel", "1/2 da conta": fração de algo, nunca valor nem data. */
export const FRACAO_DE = /(?<![\d\/.,])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d\/])(?=\s+d[oa]s?\s)/g

/**
 * "Paguei o aluguel, 400", "gastei no mercado, 230", "paguei o mecânico: 350":
 * o valor depois da vírgula. A descrição sumia, e com dois-pontos nada era
 * registrado. Reescrito como "paguei 400 o aluguel", a forma que o parser lê.
 */
function valorNoFim(input: string): string {
  // O número não leva a pontuação do fim: "paguei gasolina 85." virava
  // "paguei 85. gasolina", e o abastecimento saía como despesa comum.
  // "Paguei o pedreiro 600 E MAIS 180 de areia": o valor do primeiro item não
  // é o fim da frase. Sem aceitar a continuação nada era lido, e a mensagem
  // virava CONSULTA — as duas despesas sumiam.
  const m = input.match(/^(\s*(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*)(gastei|paguei|comprei|torrei|recebi|ganhei|dei)\s+((?:(?:casa|kitnet|apto|apartamento|loja|sala|quarto)\s+\d{1,3}(?!\d|[.,]\d)|[^\d,:;?]){2,60}?)\s*([,:;]?)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)*)\s*(?:reais|real|contos?|pila)?(\s+e\s+(?:mais\s+)?(?:r\$\s*)?\d[^?]*?)?\s*[.!,;]?\s*$/i)
  if (!m) return input
  // Sem vírgula ("paguei a pensão 600"), o número pode ser parte de um NOME:
  // "a parcela 3", "a casa 2", "o cliente 1". Aí não é valor.
  if (!m[4] && /(?:^|\s)(?:parcela|presta[çc][ãa]o|casa|apto|apartamento|loja|sala|kitnet|quarto|cliente|n[ºo°]?|numero|n[úu]mero|lote|bloco|vaga)$/i.test(m[3].trim())) return input
  // "Um celular DE 900", "a taxa DA 99": a preposição já liga o número à coisa
  // — a frase está na forma que o parser lê, e "99" ali é a plataforma.
  if (/(?:^|\s)(?:de|da|do|das|dos|na|no|nas|nos|pela|pelo|em|com|por|a|o)$/i.test(m[3].trim())) return input
  return `${m[1]}${m[2]} ${m[5]} ${m[3].trim()}${m[6] || ''}`
}

export function parseNatural(input: string, driver?: boolean): ParsedAction[] {
  if (soNumeroDeNome(input)) return []
  input = verboDeConsumo(cobrancaRecebida(fontePagou(mePagou(vendaPorUnidade(valorNoFim(voltaSemUnidade(contagemDeItens(tanqueCheio(dividaPaga(somaEscrita(input.replace(DECIMO_TERCEIRO, 'décimo terceiro').replace(GIRIA_DE_COMBUSTIVEL, 'gasolina').replace(PAGO_NO_DEBITO, 'paguei $1')))))).replace(FRACAO_DE, 'parte')))))))
  // Operações de cartão são analisadas na frase INTEIRA antes de qualquer
  // quebra: "passei 2000 em 5 vezes E RECEBI 1850" tem um verbo de comando no
  // meio, e cortar ali transformava uma entrada financiada numa receita de
  // 1850 — exatamente o que a regra 11 proíbe.
  const whole = parseCardClause(input.toLowerCase().trim())
  if (whole.length) return aparelhoComprado(input, whole)

  // Cláusula que é só a palavra de pergunta volta para a seguinte: cortada no
  // verbo, "quanto | paguei de fatura" deixava a segunda metade sem o que a faz
  // pergunta, e ela virava pagamento de fatura (regra 33).
  const clauses = splitClauses(input, driver).reduce<string[]>((acc, c) => {
    const anterior = acc[acc.length - 1]
    if (anterior !== undefined && SO_PALAVRA_DE_PERGUNTA.test(anterior)) acc[acc.length - 1] = `${anterior} ${c}`
    else acc.push(c)
    return acc
  }, [])
  let actions = clauses.length > 1
    ? clauses.flatMap(c => aparelhoComprado(c, parseClause(c, driver)))
    : aparelhoComprado(clauses[0] ?? input, parseClause(clauses[0] ?? input, driver))

  // funde múltiplos registros de trabalho (km + viagens + horas) em um só
  const works = actions.filter(a => a.kind === 'work') as Extract<ParsedAction, { kind: 'work' }>[]
  if (works.length > 1) {
    const merged = works.reduce((m, w) => ({
      kind: 'work' as const,
      km: (m.km || 0) + (w.km || 0) || undefined,
      trips: (m.trips || 0) + (w.trips || 0) || undefined,
      hours: (m.hours || 0) + (w.hours || 0) || undefined,
    }))
    actions = actions.filter(a => a.kind !== 'work')
    actions.push(merged)
  }

  // Remove duplicatas exatas — a mesma ação lida duas vezes — mas só até o
  // número de vezes que aquele VALOR aparece na frase. "Recebi 120 da Casa 2 e
  // 120 da Casa 1" tem duas receitas iguais como objeto (a origem entra depois,
  // na cláusula) e dois "120" no texto: as duas existem.
  // Primeiro, uma de cada; depois, a cópia idêntica só volta enquanto o TOTAL
  // de ações com aquele valor (de qualquer descrição) couber nas ocorrências
  // do valor no texto. "90 na farmácia e 90 no mercado" lido duas vezes no
  // mercado tem três ações para dois "90": a cópia não volta.
  const seen = new Set<string>()
  const unicas: ParsedAction[] = []
  const copias: ParsedAction[] = []
  for (const a of actions) {
    const k = JSON.stringify(a)
    if (seen.has(k)) copias.push(a)
    else { seen.add(k); unicas.push(a) }
  }
  const porValor = new Map<number, number>()
  for (const a of unicas) {
    const v = (a as any).amount
    if (typeof v === 'number' && v > 0) porValor.set(v, (porValor.get(v) || 0) + 1)
  }
  const ocorrencias = new Map<number, number>()
  for (const match of input.matchAll(/(?<![\d.,-])\d+(?:[.,]\d+)*(?!\d|[.,]\d)/g)) {
    const valor = parseNum(match[0])
    ocorrencias.set(valor, (ocorrencias.get(valor) || 0) + 1)
  }
  const voltam = new Set<ParsedAction>()
  for (const a of copias) {
    const v = (a as any).amount
    if (!(typeof v === 'number' && v > 0)) continue
    const n = porValor.get(v) || 0
    if (n < (ocorrencias.get(v) || 1)) { voltam.add(a); porValor.set(v, n + 1) }
  }
  const lidas = actions.filter(a => unicas.includes(a) || voltam.has(a))
  // O mesmo número lido como gasto E como receita genérica: "430 na Uber 399
  // na 99, 163 de gasolina" tinha os R$ 163 do combustível também como
  // corrida. Com mais ações do que ocorrências do valor, sai a receita SEM
  // descrição — a outra leitura diz o que o dinheiro foi.
  const saem = new Set<ParsedAction>()
  for (const a of lidas) {
    const v = (a as any).amount
    if (a.kind !== 'income' || (a as any).description || (a as any).origin || !(typeof v === 'number' && v > 0)) continue
    const outraLeitura = lidas.some(b => b !== a && (b.kind === 'fuel' || b.kind === 'expense') && (b as any).amount === v)
    const comValor = lidas.filter(b => !saem.has(b) && (b as any).amount === v).length
    if (outraLeitura && comValor > (ocorrencias.get(v) || 0)) saem.add(a)
  }
  // A mesma coisa lida por dois leitores, uma com categoria e outra sem:
  // "gastei 50 de gasolina e 20 de xpto" propunha os R$ 20 duas vezes. Com
  // mais ações que ocorrências do valor no texto, sai a cópia sem categoria.
  for (const a of lidas) {
    const v = (a as any).amount
    if ((a.kind !== 'expense' && a.kind !== 'income') || (a as any).category || saem.has(a) || !(typeof v === 'number' && v > 0)) continue
    const desc = normalizeName((a as any).description || '')
    const gemea = lidas.some(b => b !== a && !saem.has(b) && b.kind === a.kind && (b as any).amount === v
      && (b as any).category && normalizeName((b as any).description || '') === desc)
    const comValor = lidas.filter(b => !saem.has(b) && (b as any).amount === v).length
    if (gemea && comValor > (ocorrencias.get(v) || 0)) saem.add(a)
  }
  // O item de gasto lido pela enumeração ("ganhei 320, 90 de combustível") e
  // também pelo leitor próprio (abastecimento, manutenção): fica o específico.
  for (const a of lidas) {
    const v = (a as any).amount
    if (a.kind !== 'expense' || saem.has(a) || !(typeof v === 'number' && v > 0)) continue
    const especifico = lidas.some(b => b !== a && (b.kind === 'fuel' || b.kind === 'maintenance') && (b as any).amount === v)
    const comValor = lidas.filter(b => !saem.has(b) && (b as any).amount === v).length
    if (especifico && comValor > (ocorrencias.get(v) || 0)) saem.add(a)
  }
  return lidas.filter(a => !saem.has(a))
}

// ---------- AMBIGUIDADE DO "GÁS" (item 26) ----------
// No Rio, "gás" tanto é o botijão de cozinha quanto o GNV do carro. Sem contexto
// suficiente o app NÃO escolhe: pergunta. Escolher sozinho erra a categoria e
// contamina o custo por km do motorista.
const GAS_MENTION = /\bg[áa]s\b|\bg[áa]s\s|\bgas\b/i
const GAS_KITCHEN = /g[áa]s\s+de\s+cozinha|botij[ãa]o|\bglp\b|g[áa]s\s+da\s+casa|g[áa]s\s+de\s+casa/i
const GAS_VEHICLE = /\bgnv\b|g[áa]s\s+veicular|g[áa]s\s+do\s+carro|abasteci\s+com\s+g[áa]s|posto\s+de\s+g[áa]s|g[áa]s\s+no\s+carro/i

export interface ParseResult {
  actions: ParsedAction[]
  /**
   * Pergunta obrigatória. As opções carregam as ações que dependem da escolha.
   */
  ambiguity?: {
    field?: 'gas-kind'
    question: string
    options: { label: string; actions: ParsedAction[] }[]
  }
}

/** É menção a gás sem qualificação suficiente para decidir a categoria? */
export function isAmbiguousGas(text: string): boolean {
  return GAS_MENTION.test(text) && !GAS_KITCHEN.test(text) && !GAS_VEHICLE.test(text)
}

// ---------- RESULTADO DO DIA DO MOTORISTA (item 41) ----------
// Quem roda o dia inteiro não escreve "ganhei 150": escreve "hoje foi fraco só
// 150", "deu 200 hoje", "fechei o dia com 280". Sem esta regra a receita do dia
// se perdia por completo — e, pior, "foi 400 hoje" caía no verbo de DESPESA e
// registrava o faturamento do dia como gasto, invertendo o sinal do dinheiro.
//
// A regra é EXCLUSIVA do perfil motorista: para os outros perfis um valor solto
// junto de "hoje" não tem leitura padrão nenhuma, e chutar seria invenção.

/** Verbo de gasto explícito. Onde ele aparece, a leitura é gasto e ponto. */
const STRONG_EXPENSE_VERB = /\b(?:gastei|paguei|comprei|torrei|coloquei|botei|abasteci|enchi|parcelei|passei|guardei|separei|dei|comi|tomei|bebi)\b/i
const DAY_WORD = /\b(?:hoje|hj|ontem|anteontem|o\s+dia|no\s+dia|dia|na\s+rua|de\s+rua|no\s+corre|na\s+ativa|na\s+labuta|no\s+trampo|rodando|at[eé]\s+agora|at[eé]\s+o\s+momento|por\s+enquanto|virei\s+a\s+noite|turno|plant[aã]o|\d+\s*(?:horas?|hrs?)\s*,)(?![\wÀ-ÿ])/i
const DAY_RESULT_VERB = /\b(?:deu|deram|fez|fiz|foi|fechei|fechou|tirei|tirou|rendeu|rendi|saiu|bati|consegui|entrou)\b/i
const DAY_QUALIFIER = /\b(?:fraco|fraca|fraquinho|bom|boa|[óo]tim[oa]|ruim|puxad[oa]|parad[oa]|movimentad[oa]|tranquil[oa]|l[íi]quido|limpo|s[óo]|apenas|somente)\b/i
const MONEY_MARK = /r\$|\breais\b|\bconto?s?\b|\bpila\b|\bmang[oa]s?\b/i

/**
 * Conta que SE REPETE. Mora aqui, e não no segmentador, porque `clauses.ts`
 * importa este módulo — o contrário seria ciclo. Quem precisa da checagem no
 * orquestrador usa o reexport de `clauses.ts`, para a lista existir uma vez só.
 *
 * "Todo dia 10" é DIA DE VENCIMENTO, não o resultado do dia: sem esta guarda a
 * regra do resultado do dia perguntava "esses R$ 150 foram ganho ou gasto?"
 * para quem estava descrevendo a conta de luz.
 */
const RECORRENCIA = new RegExp([
  String.raw`\btod[oa]s?\s+(?:o\s+)?(?:m[eê]s|m[eê]ses|dia\s+\d{1,2}|semana|ano)\b`,
  String.raw`\b(?:por|ao|a\s+cada)\s+m[eê]s\b`,
  String.raw`\bmensalmente\b|\btodo\s+m[eê]s\b|\bmensal\b`,
  String.raw`\bcada\s+\d{1,2}\s+(?:dias|semanas|meses)\b`,
  // "Pago 550 de aluguel do carro TODA SEGUNDA", "550 POR SEMANA": a conta
  // semanal do motorista. "Na semana" é período, não repetição, e "semanal"
  // sozinho também fica fora: "o repasse semanal da uber caiu 1.200" é registro.
  String.raw`\btod[oa]s?\s+(?:as?\s+|os?\s+)?(?:segunda|ter[cç]a|quarta|quinta|sexta|s[áa]bado|domingo)s?(?:-feiras?)?\b`,
  String.raw`\b(?:por|a\s+cada)\s+semana\b`,
  // "Meu salário cai dia 5": o presente diz que se repete ("caiu" é registro).
  // "Vence dia N" fica de fora: colide com pergunta sobre a fatura.
  String.raw`\b(?:cai|caem|entra|entram)\s+(?:sempre\s+)?(?:todo\s+)?(?:no\s+)?dia\s+\d{1,2}\b`,
].join('|'), 'i')

export const looksRecurring = (t: string): boolean => RECORRENCIA.test(t)

// Número que carrega unidade não é dinheiro: "8 horas", "120 km", "14 viagens".
// Unidade de TEMPO também: "nos ultimo 3 mes" virava uma despesa de R$ 3,00,
// porque o 3 é o tamanho do período e a frase inteira era uma pergunta.
const UNIT_AFTER = String.raw`\s*(?:h(?![\wÀ-ÿ])|horas?(?![\wÀ-ÿ])|hrs?(?![\wÀ-ÿ])|km(?![\wÀ-ÿ])|quil[oô]metros?(?![\wÀ-ÿ])|m(?![\wÀ-ÿ])|metros?(?![\wÀ-ÿ])|viagens?(?![\wÀ-ÿ])|corridas?(?![\wÀ-ÿ])|litros?(?![\wÀ-ÿ])|l(?![\wÀ-ÿ])|%|minutos?(?![\wÀ-ÿ])|min(?![\wÀ-ÿ])|vezes(?![\wÀ-ÿ])|x(?![\wÀ-ÿ])|dias?(?![\wÀ-ÿ])|semanas?(?![\wÀ-ÿ])|m[eê]s(?:es)?(?![\wÀ-ÿ])|anos?(?![\wÀ-ÿ]))`
const MEASURE_AFTER_AMOUNT = new RegExp(`^${UNIT_AFTER}`, 'i')

/**
 * Pergunta, em qualquer posição da frase, inclusive abreviada. "qnto q foi d
 * obra" não começa por "quanto" e "obra 3 meses quanto" termina por ele: as
 * duas passavam pela guarda que só olhava o começo da frase.
 */
const PERGUNTA_EM_QUALQUER_LUGAR = /\?|\b(?:quanto|quantos|quantas|qual|quais|quando|onde|qnto|qnta|qntos|qntas|qnt|qto|qta|qts|qnd|qndo)\b/i
/** "quanto", "quanto eu", "e quando que eu": a pergunta sem o resto da frase. */
const SO_PALAVRA_DE_PERGUNTA = /^(?:e\s+)?(?:quanto|quantos|quantas|qual|quais|quando|onde|qnto|qto|qnd|qndo)(?:\s+(?:que|eu|voce|vc|a\s+gente|ja|foi\s+que))*$/i
const HOURS_ANY = new RegExp(String.raw`${NUM}\s*(?:horas?|hrs?|h)\b`, 'i')

/** Valores monetários de um texto, já descartando o que é unidade. */
function moneyValuesIn(text: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(new RegExp(String.raw`(?:r\$\s*)?${NUM}`, 'gi'))) {
    const after = text.slice((m.index || 0) + m[0].length)
    if (new RegExp(`^${UNIT_AFTER}`, 'i').test(after)) continue
    const v = parseNum(m[1])
    if (v > 0) out.push(v)
  }
  return out
}

interface DayResult {
  actions: ParsedAction[]
  /** Valor solto demais para decidir sozinho — pergunta em vez de chutar. */
  ask?: NonNullable<ParseResult['ambiguity']>
}

const SUJEITO_DE_GASTO = /^\s*(?:(?:hoje|hj|ontem|anteontem)\s+)?(?:o|a|os|as|meu|minha)?\s*(?:abastecimento|gasolina|gasosa|etanol|[áa]lcool|gnv|diesel|combust[íi]vel|lanche|almo[çc]o|janta|caf[ée]|ped[áa]gio|estacionamento|lavagem|[óo]leo|pneus?|mec[âa]nico|oficina|conserto|manuten[çc][ãa]o|mercado|aluguel\s+do\s+carro|seguro|ipva)(?![\wÀ-ÿ])/i

function driverDayResult(input: string, actions: ParsedAction[], dayHint?: boolean): DayResult | null {
  // "Bom dia, painel 45000": a saudação tem "bom" e "dia", e o hodômetro virava
  // R$ 45.000,00 de faturamento.
  const t = input.toLowerCase().replace(/^\s*(?:bom\s+dia|boa\s+tarde|boa\s+noite)(?![\wÀ-ÿ])[\s,.!]*/, '')
  if (STRONG_EXPENSE_VERB.test(t)) return null
  // "O ABASTECIMENTO de ontem foi 90", "o LANCHE de hoje foi 20": o sujeito é
  // um gasto. O "foi" do motorista é faturamento só sem coisa de gasto na
  // frase; antes, o lanche virava receita de corrida.
  if (SUJEITO_DE_GASTO.test(t)) return null
  // "Quanto falta pra eu TIRAR 300 hoje?" é meta perguntada, não resultado dito.
  if (/^\s*(?:e\s+)?(?:quanto|quantas?|qnto|qto|em\s+quantas|quanto\s+tempo)\b/.test(t)) return null
  // "Todo dia 10" é vencimento de conta, não o resultado do dia de trabalho.
  if (RECORRENCIA.test(t)) return null
  // O `dayHint` existe porque quem segmenta a mensagem ARRANCA a expressão de
  // data antes de chamar o parser: "deu 200 hoje" chega aqui como "deu 200".
  // Sem o aviso, o contexto de dia — que é o que dá sentido ao valor — some.
  // "Tirei 250 BRUTO", "fiz 180 LÍQUIDO": o qualificador colado ao valor já diz
  // que é o resultado do trabalho — sem "hoje", os R$ 250 se perdiam.
  const resultadoQualificado = /\d\s*(?:reais\s+|conto\s+|contos\s+)?(?:bruto|brutos|l[íi]quido|l[íi]quidos|limpo|limpos)(?![\wÀ-ÿ])/i.test(t)
  if (!dayHint && !DAY_WORD.test(t) && !resultadoQualificado) return null

  // `work` e `odometer` descrevem o dia, não o dinheiro dele: convivem com a
  // receita do resultado. Qualquer outra ação significa que a frase já foi
  // entendida por um caminho melhor e não pode ser reinterpretada.
  const monetary = actions.filter(a => a.kind !== 'work' && a.kind !== 'odometer')
  // "foi 400 hoje" vira despesa porque `foi` é verbo de gasto no parser. Sem
  // verbo de gasto explícito na frase, essa despesa é o faturamento do dia.
  const weak = monetary.length === 1 && monetary[0].kind === 'expense' ? monetary[0] : null
  if (monetary.length && !weak) {
    // "Hoje DEU 320, 80 de gasolina": o resultado abre a frase e o gasto vem
    // depois, já entendido. Antes, os R$ 320 sumiam e só o abastecimento ficava.
    const abre = t.match(/^\s*(?:(?:hoje|hj|ontem|anteontem)\s+)?(?:deu|fiz|foi|fechei|tirei|rendeu|faturei)\s+(\d+(?:[.,]\d+)?)(?:\s*(?:reais|conto?s?|brutos?))?\s*[,;]/)
    const valor = abre ? parseMoney(abre[1]) : NaN
    const gastos = monetary.every(a => a.kind === 'expense' || a.kind === 'fuel' || a.kind === 'maintenance')
    if (!(valor > 0) || !gastos || monetary.some(a => ('amount' in a ? a.amount : 'cost' in a ? a.cost : undefined) === valor)) return null
    return { actions: [{ kind: 'income', amount: valor, category: 'corridas' }, ...actions] }
  }

  const withoutPlatformId = t.replace(/\b(?:n[ao]|d[ao]|pel[ao])\s+99\b/g, ' ')
  const odometros = actions.filter(a => a.kind === 'odometer').map(a => (a as Extract<ParsedAction, { kind: 'odometer' }>).value)
  const amount = weak ? weak.amount : moneyValuesIn(withoutPlatformId).find(v => !odometros.includes(v))
  if (!(amount > 0)) return null

  const rest = actions.filter(a => a !== weak)

  // Horas ditas sem qualificação ("foi 400 hoje 12 horas") só são jornada
  // dentro deste contexto — fora dele, um número seguido de "h" pode ser hora
  // do relógio.
  const jaTemHoras = rest.some(a => a.kind === 'work' && (a as any).hours)
  const hm = jaTemHoras ? null : t.match(HOURS_ANY)
  const comHoras = hm
    ? [...rest, { kind: 'work', hours: parseNum(hm[1]) } as ParsedAction]
    : rest

  // A plataforma dita fica na receita: sem ela, "hj deu 300 uber" não contava
  // para a Uber no "qual plataforma paga melhor". O "99" só com preposição — sem
  // ela, pode ser o próprio valor.
  const plataforma = /\buber\b/.test(t) ? 'Uber'
    : /\bin\s*driver?\b/.test(t) ? 'inDrive'
      : /\b(?:n[ao]|d[ao]|pel[ao])\s+99\b/.test(t) ? '99' : undefined
  const income: ParsedAction = { kind: 'income', amount, category: 'corridas', ...(plataforma ? { description: plataforma } : {}) }

  // Sinal forte de resultado (verbo, qualificação ou marca de dinheiro) decide
  // sozinho. "hoje 250", sem nenhum deles, é ambíguo de verdade: pergunta.
  if (DAY_RESULT_VERB.test(t) || DAY_QUALIFIER.test(t) || MONEY_MARK.test(t)) {
    return { actions: [income, ...comHoras] }
  }

  return {
    actions: comHoras,
    ask: {
      question: `Esses ${fmtBRL(amount)} foram o que você ganhou ou o que você gastou?`,
      options: [
        { label: 'Ganhei', actions: [income, ...comHoras] },
        { label: 'Gastei', actions: [{ kind: 'expense', amount, category: 'outros-out' }, ...comHoras] },
      ],
    },
  }
}

/**
 * Corrida CANCELADA não pagou nada: "cancelaram a corrida de 30" virava R$ 30
 * de receita e 1 viagem. A taxa de cancelamento, quando dita, é receita.
 */
/**
 * "Cobrei 150 do cliente mas ele não pagou ainda": dinheiro A RECEBER. Não é
 * receita até entrar (regra 69).
 */
export const COBRADO_SEM_PAGAR = /(?<![\wÀ-ÿ])(?:cobrei|mandei\s+a\s+cobran[çc]a|emiti\s+(?:a\s+)?(?:nota|cobran[çc]a))\b[^.;!?]*?(?:\b(?:mas|e|so\s+que|só\s+que)\s+)?(?:ele|ela|eles|elas|o\s+cliente|a\s+cliente|ninguem|ningu[ée]m)?\s*(?:ainda\s+)?n[ãa]o\s+(?:me\s+)?(?:pagou|pagaram|caiu|entrou|recebi)/i

/**
 * "Multa de 195 que chegou hoje", "tomei uma multa de 130": a multa CHEGOU, não
 * foi paga. Perguntava se os R$ 195 foram ganho ou gasto — e "Ganhei" virava
 * corrida. Regra 69: dinheiro dito não é dinheiro que saiu.
 */
export const MULTA_SEM_PAGAR = /(?<![\wÀ-ÿ])multa(?![\wÀ-ÿ])/i
export const MULTA_PAGA = /(?<![\wÀ-ÿ])(?:paguei|pago|pagamos|quitei|gastei|acertei|pagou|pagar(?:ei)?|debitou|descontou)(?![\wÀ-ÿ])/i
export const MULTA_CHEGOU = /(?<![\wÀ-ÿ])(?:chegou|chegaram|veio|vieram|recebi|tomei|levei|ganhei|apareceu|caiu)(?![\wÀ-ÿ])/i

export const CORRIDA_CANCELADA = /(?<![\wÀ-ÿ])(?:cancel(?:aram|ou|ei|amos)\b[^.;!?]*\bcorridas?\b|corridas?\b[^.;!?]*\bcancelad[ao]s?\b)/i

// "QUANTO SOBRA de uma corrida de 18 com 9 km?" também pede a análise: sem
// isto, a pergunta virava registro de 9 km e 1 viagem (regra 33a).
export const RIDE_EVALUATION_REQUEST = /\b(?:vale(?:\s+a\s+pena)?|compensa|aceito|pego|(?:devo|posso|vale)\s+(?:aceitar|pegar)|(?:d[áa]|serve)\s+(?:pra|para)\s+(?:aceitar|pegar)|quanto\s+(?:fica|sobra|rende|lucro|d[áa]|eu\s+(?:lucro|ganho|tiro))\s+(?:(?:de|d[ae]|em|n[ao]|numa?|com)\s+)?(?:uma\s+|essa\s+|esta\s+)?corrida)\b/i
export const RIDE_COMPARISON_REQUEST = /\b(?:compara|compare|comparar|comparando|qual\s+(?:dessas?\s+)?(?:corrida|oferta)s?\s+(?:paga|rende)\s+mais)\b/i
export const RIDE_CONDITIONAL = /^(?:eu\s+)?(?:tiraria|ganharia|receberia|renderia|pagaria)\b[^.;!?]*\bcorrida\b/i
export const NEXT_RIDE_DISTANCE = /^\s*(?:a\s+)?outra(?=\s+(?:de|por)\s+[^.;!?]*\d\s*(?:kms?|quil[oô]metros?)\b)/i

const APP_DE_CORRIDA = String.raw`(?:uber|99|in\s*drive[r]?)`
// "A UBER caiu 820", "o REPASSE DA 99 caiu 650": a plataforma como sujeito
// ou dona do repasse. Só "na/da Uber" era reconhecido, e o repasse semanal
// entrava sem app — fora da divisão por plataforma.
const APP_INCOME_SOURCE = String.raw`(?:n[ao]\s+|pel[ao]\s+|d[ao]\s+|[ao]\s+|(?:o\s+)?(?:repasse|pagamento|saldo|dep[óo]sito|pix|semanal)(?:\s+semanal|\s+da\s+semana(?:\s+passada)?)?\s+d[ao]\s+|(?=(?:uber|in\s*driver?)\s))(${APP_DE_CORRIDA})\s+(?:(?:hoje|ontem|anteontem|eu|j[áa])\s+){0,3}(?=(?:me\s+)?(?:fiz|ganhei|recebi|faturei|entrou|caiu|pingou|depositou|pagou|enviou|mandou|transferiu|repassou)\b)`
const INCOME_PLATFORM_PREFIX = new RegExp(String.raw`^\s*(?:(?:hoje|ontem|anteontem|eu|j[áa])\s+){0,3}${APP_INCOME_SOURCE}`, 'i')
const DRIVER_INCOME_PLATFORM_PREFIX = new RegExp(String.raw`^\s*(?:(?:hoje|hj|ontem|anteontem|eu|j[áa]|s[óo]|apenas|somente)\s+){0,4}${APP_INCOME_SOURCE}`, 'i')

export function readIncomePlatformPrefix(input: string, driver?: boolean) {
  return input.match(driver ? DRIVER_INCOME_PLATFORM_PREFIX : INCOME_PLATFORM_PREFIX)
}
const DISTINCT_INCOME_SOURCE = /^\s*d[aoe]\s+(?!(?:pix|dinheiro|transfer[eê]ncia|corridas?|semana|quinzena|m[eê]s|dia|hoje|ontem|repasse)\b)\p{L}/iu
const AVISO_DE_CORRIDA = String.raw`(?:oferta|chamada|proposta|solicita[çc][ãa]o)`
const UMA_OFERTA = String.raw`(?:(?:uma|a|outra|nova|essa|esta)\s+)?`
export const RIDE_OFFER_NOTICE = new RegExp(
  String.raw`(?<![\p{L}\p{M}])(?:(?:tocou|chamou|apareceu|chegou|caiu|(?:me\s+)?oferece(?:u|ram))\s+${UMA_OFERTA}corrida|`
  + String.raw`(?:tocou|apareceu|chegou)\s+uma\s+de\s+(?=(?:r\$\s*)?\d[^.;!?]*\d\s*(?:km|quil[oô]metros?|metros?)\b)|`
  + String.raw`(?:recebi|me\s+(?:mandou|mandaram|enviou|enviaram|ofereceu|ofereceram))\s+${UMA_OFERTA}${AVISO_DE_CORRIDA}`
  + String.raw`(?:\s+de\s+corrida|\s+d[ao]\s+${APP_DE_CORRIDA}|(?=[^.;!?\n]*\s+(?:na|no|da|do|pela|pelo)\s+${APP_DE_CORRIDA}\b)))(?![\p{L}\p{M}])`,
  'iu',
)

/**
 * Reajuste de valor RECORRENTE ("reajustei o aluguel da casa 1 pra 1900") muda
 * a previsão, não é lançamento. O "1" de "Casa 1" virava uma despesa de R$ 1.
 */
export const REAJUSTE = /(?<![\wÀ-ÿ])(?:reajustei|reajustou|reajustaram|aumentei|subi|baixei|abaixei|diminui|atualizei|mudei)\s+(?:o\s+|a\s+)?(?:valor\s+d[oa]\s+)?(?:aluguel|condom[íi]nio|mensalidade|pre[çc]o\s+d[oa]\s+aluguel)(?![\wÀ-ÿ])/i

/**
 * Saque do PRÓPRIO dinheiro: "saquei 200", "tirei 200 do banco", "fiz um
 * saque de 150". Não é ganho nem gasto — o dinheiro só mudou de lugar
 * (regra 69). Tirar da META ou da reserva é outra operação e fica de fora.
 */
export const SAQUE = /(?<![\wÀ-ÿ])(?:saquei|sacamos|fiz\s+um\s+saque|(?:tirei|retirei)\s+(?:r\$\s*)?\d[\d.,]*\s*(?:reais|real|contos?|pila)?\s*(?:d[oa]\s+(?:banco|conta|caixa(?:\s+eletr[oô]nico)?)|n[oa]\s+(?:caixa(?:\s+eletr[oô]nico)?|banco|lot[eé]rica|24\s*horas)|em\s+(?:dinheiro|esp[eé]cie)))(?![\wÀ-ÿ])/i

/**
 * Uma corrida NOMEADA no singular: "uma corrida", "numa viagem", "a corrida",
 * "corrida de 18", "corrida pro aeroporto". "Ganhei 22 DE corrida" é a
 * categoria da receita, não a contagem — fica de fora.
 */
export const UMA_CORRIDA_NOMEADA = /(?<![\p{L}\p{M}])(?:(?:uma|1|numa|outra|mais\s+uma|essa|nessa|esta|nesta|aquela|naquela|daquela|a|na|da|pela|dessa|desta)\s+(?:corrida|viagem)(?![\p{L}\p{M}])|(?<!\bde\s)(?:corrida|viagem)\s+(?:de|por|pro|pra|para|at[eé])\s)/giu

/**
 * Um valor só para vários itens: "gastei 30 no pão E NO LEITE", "paguei 50 de
 * luz e água", "comprei pão, leite e ovo por 25". A descrição ficava com um
 * item só ("Pão", "Luz", "Ovo"). Com DOIS valores são dois gastos, e nada muda.
 */
function descricaoComItens(input: string, actions: ParsedAction[]): ParsedAction[] {
  // "60 de gnv e 15 de CAFÉ E PÃO": o último valor da lista também pode pagar
  // dois itens. O "e pão" sumia da descrição.
  if (actions.length > 1) {
    const ultimo = actions[actions.length - 1]
    const valores = [...input.matchAll(/\d+(?:[.,]\d+)*/g)]
    const fim = valores[valores.length - 1]
    if (ultimo.kind !== 'expense' || !fim || parseNum(fim[0]) !== ultimo.amount) return actions
    const [corrigido] = descricaoComItens(input.slice(fim.index), [ultimo])
    return corrigido === ultimo ? actions : [...actions.slice(0, -1), corrigido]
  }
  if (actions.length !== 1 || actions[0].kind !== 'expense') return actions
  const numeros = input.match(/\d+(?:[.,]\d+)*/g) || []
  if (numeros.length !== 1) return actions
  const ITEM = String.raw`[a-zà-úç][a-zà-úç ]{1,25}?`
  const PREP = String.raw`(?:(?:no|na|nos|nas|de|do|da|dos|das|com|em|o|a|os|as)\s+)?`
  const depois = input.match(new RegExp(String.raw`\d[\d.,]*\s*(?:reais\s+)?${PREP}(${ITEM})\s+e\s+${PREP}(${ITEM})\s*[.!]?\s*$`, 'i'))
  const antes = input.match(new RegExp(String.raw`^\s*(?:(?:eu|hoje|ontem)\s+)*(?:comprei|paguei|gastei)\s+${PREP}((?:${ITEM}\s*,\s*)+${ITEM})\s+e\s+${PREP}(${ITEM})\s+(?:por|de)\s+(?:r\$\s*)?\d`, 'i'))
  const itens = depois ? [depois[1], depois[2]] : antes ? [...antes[1].split(/\s*,\s*/), antes[2]] : null
  if (!itens || itens.some(x => /\b(?:hoje|ontem|cart[ãa]o|pix|d[ée]bito|dinheiro|cr[ée]dito)\b/i.test(x))) return actions
  const nomes = itens.map(x => x.trim()).filter(Boolean)
  const descricao = sentenceCase(nomes.length > 2 ? `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}` : nomes.join(' e '))
  const a = actions[0] as Extract<ParsedAction, { kind: 'expense' }>
  // "15 de ÁGUA E SALGADO": com comida do lado, a água é a de beber, não a
  // conta. Antes ia para Casa.
  const aguaDeBeber = a.category === 'casa' && nomes.some(n => /^[áa]gua$/i.test(n))
    && nomes.some(n => guessCategory(n, 'expense') === 'alimentacao')
  const categoria = aguaDeBeber ? 'alimentacao'
    : a.category && a.category !== 'outros-out' ? a.category : (guessCategory(nomes.join(' '), 'expense') || a.category)
  return [{ ...a, description: descricao, ...(categoria ? { category: categoria } : {}) }]
}

/**
 * Parse completo: além das ações, devolve a pergunta de desambiguação quando o
 * texto não permite decidir com segurança.
 */
export function parseNaturalFull(
  input: string,
  opts?: { driver?: boolean; dayHint?: boolean; inheritedKind?: 'income' | 'expense' },
): ParseResult {
  // "A Casa 1 atrasou o aluguel": o único número é o NOME do imóvel. Lido
  // como valor, o app perguntava se foram R$ 1,00 recebidos ou pagos.
  if (soNumeroDeNome(input)) return { actions: [] }
  // "Paguei a multa de 195 QUE CHEGOU": com verbo de pagar, a oração relativa só
  // identifica a conta. Sem ela, o "chegou" barrava o registro e caía na ajuda.
  if (/^\s*(?:eu\s+)?(?:j[áa]\s+)?(?:paguei|quitei)(?![\wÀ-ÿ])/i.test(input)) {
    input = input.replace(/\s+que\s+(?:tinha\s+)?(?:chegou|chegado|veio|vindo)(?![\wÀ-ÿ])/i, '')
  }
  // "Gastei ENTRE 40 E 50 no bar": o valor não foi dito. Registrar 50 e
  // perguntar pelos 40 era escolher sozinho; a pergunta oferece os dois.
  const faixa = input.match(/(?<![\wÀ-ÿ])entre\s+(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s+e\s+(?:r\$\s*)?(\d+(?:[.,]\d+)?)(?![\d.,])(?!\s*(?:km|h(?![\wÀ-ÿ])|horas?|dias?|min))/i)
  if (faixa) {
    const a = parseNum(faixa[1]), b = parseNum(faixa[2])
    if (a > 0 && b > a) {
      const base = parseNatural(input.replace(faixa[0], `${faixa[2]}`))
      const alvo = base.filter(x => (x.kind === 'expense' || x.kind === 'income') && Math.abs((x as any).amount - b) < 0.005)
      if (base.length === 1 && alvo.length === 1) {
        return {
          actions: [],
          ambiguity: {
            question: `Você disse entre ${fmtBRL(a)} e ${fmtBRL(b)}. Qual valor eu registro?`,
            options: [
              { label: fmtBRL(a), actions: [{ ...alvo[0], amount: a } as ParsedAction] },
              { label: fmtBRL(b), actions: [{ ...alvo[0], amount: b } as ParsedAction] },
            ],
          },
        }
      }
    }
  }
  // "Comprei 2 pizzas DE 45": cada uma ou as duas? A quantidade virava o
  // valor (R$ 2,00). Sem "cada" nem "no total", o app pergunta, com as duas
  // contas prontas. "A 25 cada" já é lido por `vendaPorUnidade`.
  // "Fiz 3 manicures DE 45" é a mesma dúvida do lado da entrada.
  const porItem = input.match(/^\s*((?:(?:eu|hoje|hj|ontem|anteontem)\s+)*)(comprei|gastei\s+com|paguei|fiz|atendi)\s+(\d{1,2})\s+([\p{L}][\p{L}-]*s(?:\s+de\s+[\p{L}]+)?)\s+(?:de|por|a)\s+(?:r\$\s*)?(\d+(?:[.,]\d+)?)(?![\d.,])\s*(?:reais)?(\s+(?:no\s+total|ao\s+todo|tudo))?\s*[.!]?\s*$/iu)
  const entrada = !!porItem && /^(?:fiz|atendi)$/i.test(porItem[2])
  // "10 sacos DE CIMENTO por 350" continua sendo o total: só o serviço do
  // salão ("2 extensões de cílios") leva o complemento.
  if (porItem && !/\bcada\b/i.test(input) && !(entrada && /^(?:corridas|viagens|entregas)\b/i.test(porItem[4]))
    && (entrada || !/\sde\s/i.test(porItem[4]))) {
    const qtd = Number(porItem[3]), preco = parseNum(porItem[5])
    if (qtd >= 2 && preco > 0) {
      const item = porItem[4]
      const base = parseNatural(entrada ? `${porItem[1]}recebi ${porItem[5]} de ${item}` : `${porItem[1]}comprei ${porItem[5]} de ${item}`)
      const desp = base.find(x => x.kind === (entrada ? 'income' : 'expense')) as any
      if (desp) {
        const total = Math.round(qtd * preco * 100) / 100
        const desc = `${qtd} ${item}`
        if (porItem[6]) return { actions: [{ ...desp, amount: preco, description: cleanDescription(desc) } as ParsedAction] }
        return {
          actions: [],
          ambiguity: {
            question: `${fmtBRL(preco)} era o preço de cada ou o total das ${qtd}?`,
            options: [
              { label: `Cada — ${fmtBRL(total)} no total`, actions: [{ ...desp, amount: total, description: cleanDescription(desc) } as ParsedAction] },
              { label: `O total — ${fmtBRL(preco)}`, actions: [{ ...desp, amount: preco, description: cleanDescription(desc) } as ParsedAction] },
            ],
          },
        }
      }
    }
  }
  // Saque não vira receita (nem o "resultado do dia" do motorista) nem gasto.
  if (SAQUE.test(input) && !/\b(?:paguei|gastei|comprei|recebi|ganhei|faturei)\b/i.test(input)) return { actions: [] }
  if (CORRIDA_CANCELADA.test(input) && !/\btaxa\s+de\s+cancelamento\b/i.test(input)) return { actions: [] }
  if (COBRADO_SEM_PAGAR.test(input)) return { actions: [] }
  if (MULTA_SEM_PAGAR.test(input) && MULTA_CHEGOU.test(input) && !MULTA_PAGA.test(input)) return { actions: [] }
  // "Fiz um BICO DE PEDREIRO, 200": o serviço vem antes do valor, com vírgula.
  // Caía na ajuda; "fiz um bico de 200" já funcionava.
  const bico = input.match(/^\s*(?:eu\s+)?(?:fiz|peguei|trabalhei\s+n(?:um|uma))\s+(?:um|uma)?\s*(bico|freela|servi[çc]o|di[áa]ria|job)\s+(?:de|como)\s+([a-zà-úç]+(?:\s+[a-zà-úç]+)?)\s*[,:–-]\s*(?:(?:deu|foi|ganhei|recebi|tirei)\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais|conto?s?)?\s*[.!]?\s*$/i)
  if (bico && parseNum(bico[3]) > 0 && !/\b(?:carro|moto|ve[ií]culo|aluguel)\b/i.test(bico[2])) {
    return { actions: [{ kind: 'income', amount: parseNum(bico[3]), category: 'freelance', description: sentenceCase(`${bico[1]} de ${bico[2]}`) }] }
  }
  // "Meu salário É (de) 3.200": o valor do salário, não um recebimento.
  if (/^\s*(?:o\s+)?meu\s+sal[áa]rio\s+(?:é|e|eh|est[áa]|fica)\s+(?:de\s+|em\s+)?(?:r\$\s*)?\d/i.test(input)) return { actions: [] }
  if (RIDE_OFFER_NOTICE.test(input) && !/\b(?:paguei|gastei|recebi|ganhei|faturei|entrou|me\s+pagaram)\b/i.test(input.replace(RIDE_OFFER_NOTICE, ' '))) {
    return { actions: [] }
  }
  if (REAJUSTE.test(input) && !/\b(?:paguei|gastei|recebi|ganhei)\b/i.test(input)) return { actions: [] }
  let actions = descricaoComItens(input, parseNatural(input, opts?.driver))
  let dayAsk: DayResult['ask']
  let doDia = false

  // "Gastei 30 ontem e 20 hoje": a segunda metade é só o valor (o dia saiu na
  // análise de cláusulas) e o verbo é o da metade anterior. Sem herdar, os 20
  // sumiam — ou entravam na data de ontem quando a frase não era cortada.
  if (!actions.length && opts?.inheritedKind && !opts.driver) {
    const so = input.trim().match(new RegExp(String.raw`^(?:mais\s+)?(?:r\$\s*)?${NUM}\s*(?:reais|real|conto|contos|pila)?$`, 'i'))
    const valor = so ? parseNum(so[1]) : NaN
    if (valor > 0) {
      actions = [opts.inheritedKind === 'income'
        ? { kind: 'income', amount: valor } as ParsedAction
        : { kind: 'expense', amount: valor, category: 'outros-out' } as ParsedAction]
    }
    // "Recebi 1800 da casa 1 dia 5 E 1200 da casa 2 dia 7": cortada pelos dois
    // dias, a segunda metade é valor + DE ONDE veio, sem verbo. Sem isto os
    // 1200 sumiam em silêncio.
    const comOrigem = !actions.length && opts.inheritedKind === 'income'
      ? input.trim().match(new RegExp(String.raw`^(?:mais\s+)?(?:r\$\s*)?${NUM}\s*${MOEDA}?\s+d[aoe]s?\s+(?:um\s+|uma\s+|o\s+|a\s+)?([a-zà-ú][\wçãõáéíóúâê]*(?:\s+\d+)?)(?:\s+(?:n[ao]\s+)?(?:dia\s+seguinte|outro\s+dia|(?:um|1|dois|2|tr[êe]s|3)\s+dias?\s+(?:depois|antes)|dia\s+anterior|v[ée]spera))?\s*$`, 'i'))
      : null
    if (comOrigem && parseNum(comOrigem[1]) > 0) {
      // "E 15 de ÁGUA" depois do aluguel recebido: o item é de gasto, não origem.
      const gasto = guessCategory(comOrigem[2], 'expense')
      actions = [gasto && gasto !== 'outros-out' && !guessCategory(comOrigem[2], 'income')
        ? { kind: 'expense', amount: parseNum(comOrigem[1]), category: gasto, description: cleanDescription(comOrigem[2]) } as ParsedAction
        : { kind: 'income', amount: parseNum(comOrigem[1]), category: guessCategory(comOrigem[2], 'income') } as ParsedAction]
    }
  }

  // No perfil motorista, uma receita sem origem explícita continua sendo de
  // corridas. Se a frase menciona corrida/Uber/99, o contexto vale também para
  // cláusulas curtas como "ganhei 150" logo após "fiz uma corrida".
  if (opts?.driver) {
    // "hoje FOI 430 na uber e 380 na 99": `foi` é verbo de despesa no parser, e
    // a receita da plataforma JÁ leu esse mesmo dinheiro. O que sobrava era uma
    // despesa gêmea — mesmo valor, mesma descrição, sem categoria — que zerava
    // o dia do motorista. `driverDayResult` não pegava este caso porque ele só
    // converte a despesa fraca quando ela é a ÚNICA ação monetária da frase.
    //
    // O corte é estreito: sem verbo de gasto explícito, e só a despesa que não
    // tem categoria própria e repete o valor de uma receita da mesma mensagem
    // trazendo a MESMA descrição ou nenhuma — os dois jeitos que a despesa
    // fantasma aparece ("foi 430 na uber" traz "Uber", "saiu 250 na 99" vem
    // sem descrição). Despesa de verdade tem categoria ou verbo próprio e
    // continua existindo.
    if (!STRONG_EXPENSE_VERB.test(input.toLowerCase())) {
      const gemea = (a: ParsedAction) => a.kind === 'expense' && !(a as any).category
        && actions.some(b => b.kind === 'income'
          && (b as any).amount === (a as any).amount
          && (!(a as any).description
            || String((b as any).description || '') === String((a as any).description)))
      if (actions.some(gemea)) actions = actions.filter(a => !gemea(a))
    }

    const dia = driverDayResult(workDuration(input).remaining, actions, opts?.dayHint)
    if (dia) {
      actions = dia.actions
      dayAsk = dia.ask
      doDia = !dia.ask
      // "Ontem fiz 280 E HOJE 320": a metade anterior da mensagem já disse se
      // era ganho ou gasto. Herdar o verbo não é o mesmo que ler um valor
      // solto — o usuário DISSE "fiz", só não repetiu. Por isso a ação segue o
      // caminho normal (com a viagem implícita) em vez do resultado do dia, e a
      // mesma frase não trata os dois dias de forma diferente.
      if (dia.ask && opts?.inheritedKind) {
        // "E 15 de ÁGUA" depois de uma receita: o item diz que foi gasto. Herdar
        // o sentido da proposta fazia a água virar corrida.
        const item = input.match(/\bde\s+([a-zà-úçãõ][\wçãõáéíóúâê]+(?:\s+[a-zà-úçãõ][\wçãõáéíóúâê]+)?)/i)?.[1]
        const deGasto = !!item && !/^(?:corridas?|uber|99|indrive|viagens?|gorjeta|b[oô]nus)$/i.test(item)
          && (() => { const c = guessCategory(item, 'expense'); return !!c && c !== 'outros-out' && !guessCategory(item, 'income') })()
        const sentido = deGasto ? 'expense' : opts.inheritedKind
        const escolhida = dia.ask.options.find(o => o.actions[0]?.kind === sentido)
        if (escolhida) {
          actions = escolhida.actions
          dayAsk = undefined
          doDia = false
        }
      }
    }

    // "Fiz 12 corridas E (deu) 260": o valor depois das corridas é o que elas
    // renderam. Só as viagens entravam, e o dinheiro virava uma pergunta.
    if (!actions.some(a => a.kind === 'income') && actions.some(a => a.kind === 'work' && (a.trips || a.km || a.hours))) {
      // O separador é opcional quando há verbo de resultado ("12 corridas DEU
      // 310"), e o valor não precisa fechar a frase: "…deu 310 e rodei 180 km"
      // perdia a receita inteira.
      const verboResultado = 'deu|deram|rendeu|renderam|fiz|faturei|ganhei|foi|foram|tirei|bateu'
      const rendeu = input.match(new RegExp(String.raw`\b(?:corridas|viagens)\b(?:\s+(?:hoje|ontem))?\s*(?:(?:,|\be\b)\s*(?:${verboResultado})?|(?:${verboResultado}))\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?(?=\s*$|\s*[,;.]|\s+e\b)`, 'i'))
      // A jornada pode vir no meio: "fiz 10 corridas E RODEI 120 KM, deu 300".
      const colado = rendeu ? null : input.match(new RegExp(String.raw`\b(?:corridas|viagens)\s+(?:r\$\s*)?${NUM}(?![\d.,])\s*(?:reais|real|contos?|pilas?)\b`, 'i'))
      const depoisDaJornada = rendeu || colado ? null : input.match(new RegExp(String.raw`(?:^|[,;]\s*|\s)(?:deu|deram|rendeu|renderam|faturei|tirei|bateu)\s+(?:r\$)?\s*${NUM}(?![\d.,])\s*${MOEDA}?(?!\s*(?:km|h(?![\wÀ-ÿ])|hrs?|horas?|litros?|l(?![\wÀ-ÿ])|corridas|viagens|%))`, 'i'))
      const valor = rendeu ? parseNum(rendeu[1]) : colado ? parseNum(colado[1]) : depoisDaJornada ? parseNum(depoisDaJornada[1]) : NaN
      if (valor > 0) actions.push({ kind: 'income', amount: valor, category: 'corridas' })
    }

    const rideContext = /\bcorridas?\b|\buber\b|\bindriver\b|\b99\b/i.test(input)
    actions = actions.map(a => a.kind === 'income' && (!a.category || rideContext)
      ? { ...a, category: a.category || 'corridas' }
      : a)

    // Viagem só entra quando o usuário a DISSE (regra 34). "Fiz 14 viagens"
    // vale 14, e "fiz UMA corrida de 35" / "corrida de 18" valem 1 — a frase
    // nomeia uma corrida só. Plataforma não é viagem: "ganhei 430 na Uber"
    // é uma ORIGEM de receita, quase sempre o dia ou o turno inteiro, e cravar
    // "1 viagem" por plataforma inventava o número que o ganho por viagem
    // divide. Sem quantidade dita, o campo fica ausente.
    const hasExplicitTrips = actions.some(a => a.kind === 'work' && a.trips !== undefined)
    const rideIncomes = actions.filter(a => a.kind === 'income' && a.category === 'corridas').length
    const corridasNomeadas = input.match(UMA_CORRIDA_NOMEADA)?.length || 0
    const rideEntries = Math.min(rideIncomes, corridasNomeadas)
    // Gorjeta, bônus e incentivo são receita da corrida, não viagem: "recebi 50
    // de gorjeta" contava 1 viagem e derrubava o ganho por viagem.
    const naoEViagem = /\b(?:gorjetas?|b[oô]nus|incentivos?|promo(?:cao|ção|çao)?|caixinha)\b/i.test(input)
    if (!hasExplicitTrips && rideEntries > 0 && !doDia && !naoEViagem) {
      const work = actions.find(a => a.kind === 'work') as Extract<ParsedAction, { kind: 'work' }> | undefined
      if (work) work.trips = rideEntries
      else actions.push({ kind: 'work', trips: rideEntries })
    }
  }

  if (dayAsk) return { actions, ambiguity: dayAsk }

  // "Paguei 4 E 90 no pão": R$ 4,90 dito como se fala, ou dois gastos? Os dois
  // são possíveis, e somados davam R$ 94,00 sem aviso. Pergunta, com as duas
  // leituras prontas.
  {
    const dito = input.match(/^\s*(?:(?:eu|hoje|hj|ontem)\s+)*(?:gastei|paguei|comprei|torrei|dei)\s+(?:r\$\s*)?(\d{1,2})\s+e\s+(\d{2})(?![\d.,])\s*(?:reais\s+)?(?:n[oa]s?|em|de|com|pr[ao])\s+[^\d]+$/i)
    const gastos = actions.filter(a => a.kind === 'expense') as Extract<ParsedAction, { kind: 'expense' }>[]
    if (dito && gastos.length === 2 && actions.length === 2) {
      const inteiro = Number(dito[1]), centavos = Number(dito[2])
      const comLugar = gastos.find(g => g.amount === centavos) || gastos[1]
      const juntos = Math.round((inteiro + centavos / 100) * 100) / 100
      if (inteiro <= 20 && gastos.some(g => g.amount === inteiro) && gastos.some(g => g.amount === centavos)) {
        return {
          actions: [],
          ambiguity: {
            question: `Foi ${fmtBRL(juntos)} ou dois gastos, de ${fmtBRL(inteiro)} e ${fmtBRL(centavos)}?`,
            options: [
              { label: fmtBRL(juntos), actions: [{ ...comLugar, amount: juntos }] },
              { label: 'Dois gastos', actions },
            ],
          },
        }
      }
    }
  }

  const polaridade = resolvePolaridade(input, actions)
  if (polaridade) return polaridade

  if (!isAmbiguousGas(input)) return { actions }

  // Qual ação veio do "gás"? A despesa cuja descrição/categoria bate com gás.
  const idx = actions.findIndex(a =>
    (a.kind === 'expense' && (GAS_MENTION.test(a.description || '') || a.category === 'casa')) ||
    a.kind === 'fuel')
  if (idx < 0) return { actions }

  const amount = (actions[idx] as any).amount
  if (!(amount > 0)) return { actions }

  return {
    actions: actions.filter((_, i) => i !== idx),
    ambiguity: {
      field: 'gas-kind',
      question: `O gasto de ${fmtBRL(amount)} foi com gás de cozinha ou GNV?`,
      options: [
        {
          label: 'Gás de cozinha',
          actions: [{ kind: 'expense', amount, category: 'casa', description: 'Gás de cozinha' }],
        },
        {
          // Motorista tem estrutura de abastecimento; os outros perfis registram
          // como despesa de combustível, sem nada exclusivo de motorista.
          label: 'GNV',
          actions: [opts?.driver
            ? { kind: 'fuel', amount, fuelType: 'GNV' }
            : { kind: 'expense', amount, category: 'combustivel', description: 'GNV' }],
        },
      ],
    },
  }
}

/**
 * Substantivo ambíguo + UM valor: quem decide a direção é o verbo, e sem verbo
 * a resposta é perguntar.
 *
 * Três travas, para não transformar registro que funciona em pergunta:
 *   1. o substantivo ambíguo precisa estar na frase;
 *   2. a frase precisa ter UM único valor monetário, dito uma única vez — com
 *      dois valores ("recebi 1800 de aluguel e paguei 1800 de luz") cada um tem
 *      a sua própria evidência e nada aqui se aplica;
 *   3. só mexe em receita e despesa. Meta, cartão, abastecimento e trabalho têm
 *      estrutura própria e não são ambíguos.
 */
function resolvePolaridade(input: string, actions: ParsedAction[]): ParseResult | null {
  const text = input.toLowerCase()
  const noun = text.match(SUBSTANTIVO_AMBIGUO)
  if (!noun) return null
  // "O aluguel do carro é 550 POR SEMANA": conta que se repete é previsão
  // (regra 33c), não um recebimento ou pagamento a decidir.
  if (RECORRENCIA.test(text)) return null
  const outras = actions.filter(a => a.kind !== 'income' && a.kind !== 'expense')
  if (outras.length) return null

  const valores = moneyValuesIn(text)
  if (valores.length !== 1) return null
  const valor = valores[0]
  const dinheiro = actions.filter(a => a.kind === 'income' || a.kind === 'expense') as any[]
  if (dinheiro.some(a => Math.abs(a.amount - valor) > 0.005)) return null
  // Sem ação nenhuma, o valor precisa mesmo PERTENCER ao substantivo: entre os
  // dois só podem existir palavras funcionais. "Recebi o aluguel da casa 1" tem
  // um "1" que é o apelido do imóvel — ali o valor nem foi dito, e a resposta
  // certa continua sendo perguntar quanto foi. Unidade depois do número
  // ("800 km", "12 parcelas") também não é preço.
  if (!dinheiro.length) {
    const pos = text.search(new RegExp(String.raw`(?<![\d.,])${valor}(?![\d.,])`))
    if (pos < 0) return null
    if (new RegExp(`^${UNIT_AFTER}`, 'i').test(text.slice(pos + String(valor).length))) return null
    const fimNoun = (noun.index || 0) + noun[0].length
    const meio = pos > fimNoun ? text.slice(fimNoun, pos) : text.slice(pos + String(valor).length, noun.index || 0)
    if (!FUNCIONAL_ENTRE.test(meio)) return null
  }

  const termo = noun[1]
  const comoReceita = (): ParsedAction => {
    const cat = guessCategory(termo, 'income')
    return { kind: 'income', amount: valor, ...(cat ? { category: cat } : {}) } as ParsedAction
  }
  const comoDespesa = (): ParsedAction => {
    const cat = guessCategory(termo, 'expense')
    return { kind: 'expense', amount: valor, ...(cat ? { category: cat } : {}), description: cleanDescription(termo) } as ParsedAction
  }

  const dita = polaridadeDita(text)
  if (dita === 'income') return { actions: [comoReceita()] }
  if (dita === 'expense') return { actions: [comoDespesa()] }
  // Sem verbo que decida: PERGUNTAR. Cada opção carrega o efeito completo.
  return {
    actions: [],
    ambiguity: {
      question: `Você recebeu ${fmtBRL(valor)} de ${termo} ou pagou ${fmtBRL(valor)} de ${termo}?`,
      options: [
        { label: 'Recebi', actions: [comoReceita()] },
        { label: 'Paguei', actions: [comoDespesa()] },
      ],
    },
  }
}

/**
 * Compra parcelada, entrada financiada, fatura e assinatura.
 * Regra: nada é inventado. Se faltar valor ou nº de parcelas, não gera ação —
 * o assistente pergunta o que falta em vez de chutar.
 */
const FINANCED_CARD = new RegExp(
  String.raw`(?<![\wÀ-ÿ])(?:passei|passou|fiz)\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:no cart[ãa]o\s*)?(?:em|x|vez(?:es)?)?\s*(\d+)?\s*(?:vez(?:es)?|x|parcelas?)?[^\d.;!?]*?(?:recebi|receber|peguei|caiu)\s*(?:r\$)?\s*${NUM}(?!\d|[.,]\d)`, 'gi')

/** Só protege a frase inteira quando a entrada realmente pertence à dívida. */

/**
 * "Até dezembro (do ano que vem)", "até o fim do ano", "até 2040": o PRAZO da
 * meta, não parte do nome — nascia "Moto ate dezembro", sem prazo. O prazo é o
 * último dia do mês dito, em meses de 30 dias (como a execução conta).
 */
function prazoDaMetaEmMeses(text: string): number | undefined {
  const ate = text.match(/\b(?:ate|até)\s+(?:o\s+)?(?:(?:fim|final)\s+d[oe]\s+)?(?:(ano)|(janeiro|fevereiro|marco|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|(?=20\d{2}\b))(?:\s*(?:(?:do|de)\s+)?(?:(ano\s+que\s+vem|pr[oó]ximo\s+ano)|(20\d{2})))?/i)
  if (!ate || (!ate[1] && !ate[2] && !ate[4])) return undefined
  const hoje = fromISO(todayISO())
  const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
  const mes = ate[2] ? MESES.indexOf(ate[2].toLowerCase().replace('ç', 'c')) : 11
  const ano = ate[4] ? Number(ate[4]) : hoje.getFullYear() + (ate[3] || mes < hoje.getMonth() ? 1 : 0)
  const dias = Math.round((new Date(ano, mes + 1, 0).getTime() - hoje.getTime()) / 86400000)
  return dias > 0 ? dias / 30 : undefined
}

// `\b` depois de "é" não existe em regex sem /u: "até" nunca casava e a
// meta nascia "Notebook até junho", sem prazo no nome.
const semPrazoDaMeta = (s: string) => s.replace(/\s*(?<![\wà-ú])(?:ate|até)(?![\wà-ú]).*$/i, '').trim()

export function financedCardMentions(text: string): RegExpMatchArray[] {
  return [...text.matchAll(FINANCED_CARD)].filter(match => {
    const start = match.index
    const amount = parseNum(match[1])
    const received = parseNum(match[3])
    const preceding = match[0].split(/\b(?:recebi|receber|peguei|caiu)\b/i)[0]
    if (!(amount > 0 && received > 0 && received <= amount)
      || !/\b(?:cart[ãa]o|cr[ée]dito)\b|\d+\s*(?:x|vez(?:es)?|parcelas?)\b/i.test(preceding)) return false
    const tail = text.slice(start + match[0].length).replace(new RegExp(String.raw`^\s+${MOEDA}\b`, 'i'), '').trimStart()
    // “Recebi 60 de aluguel” nomeia outro evento. Origem compatível com a
    // operação pode aparecer junto do líquido, como “pela maquininha”.
    return !/^(?:d[aeo]|pelo|pela|por|via)\s+(?!(?:maquininha|cart[ãa]o|cr[ée]dito|intermedi[áa]ri[oa])\b)/i.test(tail)
  })
}

function parseCardClause(text: string): ParsedAction[] {
  // "passei 2000 em 5 vezes e recebi 1850 líquidos" — entrada financiada (seção 7)
  const [financed] = financedCardMentions(text)
  if (financed) {
    const total = parseNum(financed[1])
    const net = parseNum(financed[3])
    if (total > 0 && net > 0 && net <= total) {
      return [{
        kind: 'financed-cash-inflow',
        total, netReceived: net,
        installments: financed[2] ? parseInt(financed[2], 10) : 1,
        cardName: matchCardName(text),
      }]
    }
  }

  // "paguei a fatura do nubank" / "paguei 700 da fatura"
  // Pergunta nunca paga fatura (regra 33): "quanto falta pagar da fatura do
  // inter" virava proposta de pagamento — sem valor, a guarda de "pergunta com
  // valor" não via — e a resposta saía calculada como se tivesse sido pago.
  if (/\bfaturas?\b/.test(text) && /\b(?:paguei|pagamos|pagar|quitei|quitamos|quitar)\b/.test(text) && !PERGUNTA_EM_QUALQUER_LUGAR.test(text)) {
    const amountBefore = text.match(new RegExp(String.raw`(?:paguei|pagamos|pagar|quitei|quitamos)\s*(?:r\$)?\s*${NUM}`, 'i'))
    const amountOfBill = amountBefore ? null : text.match(new RegExp(String.raw`\bfatura\s+de\s+(?:r\$\s*)?${NUM}(?![\d.,/-])`, 'i'))
    // O valor também pode vir depois do nome do cartão. Removê-lo antes de
    // procurar o cartão evita interpretar "Inter R$ 200" como "Inter R".
    const amountAfter = amountBefore || amountOfBill ? null : text.match(new RegExp(String.raw`\s+(?:r\$\s*)?${NUM}(?:\s+reais)?\s*$`, 'i'))
    const cardText = amountAfter ? text.slice(0, amountAfter.index) : text
    const cardName = matchCardName(cardText)
    // Um número solto após outra informação ("conta 1234", "final 1234")
    // não autoriza tratá-lo como pagamento parcial nem como fatura inteira.
    if (amountAfter && !cardText.trim().toLowerCase().endsWith((cardName || 'fatura').toLowerCase())) return []
    const amount = amountBefore || amountOfBill || amountAfter
    return [{ kind: 'card-payment', cardName, amount: amount ? parseNum(amount[1]) : undefined }]
  }

  // "tenho uma assinatura de 39,90 no cartão".
  // Exige contexto de cartão: "gastei 39,90 na assinatura" é uma despesa
  // avulsa, não uma cobrança recorrente — e virava card-charge sem cartão,
  // que falhava na hora de registrar.
  const sub = /cart[ãa]o|cr[ée]dito/.test(text)
    // O rótulo NÃO pode conter dígito: com `\w` a captura preguiçosa comia o
    // "3" de "39,90" e a assinatura virava R$ 9,90.
    ? text.match(new RegExp(String.raw`assinatura\s*(?:d[eo]\s*)?([a-zà-ú][a-zà-ú\s]*?)?\s*(?:de|por|custa)?\s*(?:r\$)?\s*${NUM}`, 'i'))
    : null
  if (sub && /assinatura/.test(text)) {
    const amount = parseNum(sub[2])
    if (amount > 0) {
      const label = (sub[1] || '').trim().replace(/\b(no|do|da|de)\b.*$/, '').trim()
      return [{ kind: 'card-charge', description: label || undefined, amount, cardName: matchCardName(text) }]
    }
  }

  // "comprei um computador de 4000 em 4 vezes no nubank"
  // "passei" também é compra no crédito ("passei um pc de 4000 em 4x") — só não
  // é quando vem acompanhado de "recebi", e esse caso já foi tratado acima como
  // entrada financiada.
  // "PAGUEI 2400 no seguro em 12x no nubank", "FIZ o curso em 6x": com o
  // parcelamento dito, pagar também é compra parcelada (regra 10). Virava uma
  // despesa avulsa de R$ 2.400 — o dinheiro contado de novo em cada parcela.
  const parcelamentoDito = /(?:\bem|\bx)\s*(?:[2-9]|\d{2,3})\s*(?:vez(?:es)?|x|parcelas)\b|\b(?:[2-9]|\d{2,3})\s*x\b/i.test(text)
  if (/(comprei|compra|parcelei|parcelad[oa]|passei)/.test(text) || (parcelamentoDito && /\b(?:paguei|fiz|financiei)\b/.test(text))) {
    const instM = text.match(/(?:em|x)\s*(\d+)\s*(?:vez(?:es)?|x|parcelas?)|(\d+)\s*x\b/i)
    // "12x DE 200" é o valor da PARCELA: o total é 12 × 200. Lido como total,
    // a compra de R$ 2.400 virava R$ 200.
    const porParcela = text.match(new RegExp(String.raw`(\d+)\s*(?:x|vez(?:es)?|parcelas?)\s+(?:de|com)\s+(?:r\$\s*)?${NUM}(?!\s*(?:km|%|mil))`, 'i'))
    const valM = text.match(new RegExp(String.raw`(?:de|por|custou|valor de)\s*(?:r\$)?\s*${NUM}(?:\s*(mil))?`, 'i'))
      || text.match(new RegExp(String.raw`(?:r\$)\s*${NUM}(?:\s*(mil))?`, 'i'))
      // Valor colado no verbo, sem dizer o que foi comprado: "passei 1200 no
      // nubank em 3x". Sem esta forma a compra parcelada inteira se perdia —
      // e nem todo mundo descreve o item ao lançar.
      || text.match(new RegExp(String.raw`(?:comprei|parcelei|passei|paguei|fiz|financiei)\s+(?:r\$)?\s*${NUM}(?:\s*(mil))?`, 'i'))
      // "O seguro do carro 2400 em 12x": o valor colado no parcelamento.
      || text.match(new RegExp(String.raw`${NUM}(?:\s*(mil))?\s*(?:reais\s*)?(?=(?:em|x)\s*\d+\s*(?:vez|x|parcela))`, 'i'))
    // Sem valor OU sem parcelas não registra nada: quem pergunta é o assistente.
    if (!valM || !instM) return []
    let total = parseNum(valM[1])
    if (valM[2]) total *= 1000
    const installments = parseInt(instM[1] || instM[2], 10)
    // O único valor da frase é o da parcela: o total sai da multiplicação.
    if (porParcela && Math.abs(parseNum(porParcela[2]) - total) < 0.005 && Number(porParcela[1]) === installments) {
      total = Math.round(total * installments * 100) / 100
    }
    if (!(total > 0) || !(installments > 0)) return []
    // terminadores precisam ser palavras inteiras, senão "geladeira" vira "gela" + "de"
    const descM = text.match(/(?:comprei|parcelei|passei|paguei|fiz|financiei)\s+(?:um|uma|o|a|uns|umas)\s+([\wçãõáéíóúâê]+(?:\s+[\wçãõáéíóúâê]+)*?)(?=\s+(?:de|por|em|no|na)\b|\s*r\$|\s*\d)/i)
    return [{
      kind: 'card-purchase',
      description: descM ? descM[1].trim() : undefined,
      total, installments,
      // "O seguro DO CARRO": numa compra, "do/da" descreve o item. O cartão é
      // dito com "no/na/pelo" — "do carro" virava o cartão "carro".
      cardName: matchCardName(text, true),
      category: guessCategory(descM?.[1] || text, 'expense'),
    }]
  }
  return []
}

/** Nome do cartão citado depois de "no/na/pelo". Nunca inventa um cartão. */
function matchCardName(text: string, compra = false): string | undefined {
  // Percorre TODAS as ocorrências: em "paguei 600 da fatura do Nubank" a
  // primeira ("da fatura") é genérica e a segunda é o nome real. Parar na
  // primeira devolvia `undefined` e o pagamento ficava sem cartão.
  // Trabalhar por PALAVRA em vez de uma captura de duas palavras: com regex a
  // primeira ocorrência engolia "fatura do" e o nome real ficava fora do
  // alcance da busca seguinte.
  const TRIGGER = compra ? /^(?:no|na|pelo|pela|cart[ãa]o)$/i : /^(?:no|na|pelo|pela|do|da|cart[ãa]o)$/i
  const GENERIC = /^(?:cart[ãa]o|cr[ée]dito|d[ée]bito|fatura|vezes?|parcelas?|meses?|banco|valor|m[eê]s|conta|compra|dinheiro)$/i
  const PREP = /^(?:no|na|nos|nas|do|da|dos|das|de|pelo|pela|em|com|por|e|o|a|os|as|um|uma|meu|minha)$/i
  const words = text.match(/[a-zà-úà-ÿ][\wçãõáéíóúâêô]*/gi) || []
  for (let i = 0; i < words.length; i++) {
    if (!TRIGGER.test(words[i])) continue
    for (let j = i + 1; j < words.length; j++) {
      const w = words[j]
      if (PREP.test(w) || GENERIC.test(w)) continue
      const next = words[j + 1]
      // Nome de cartão com duas palavras ("Nubank Cirinha") só quando a segunda
      // não é preposição nem palavra genérica.
      return next && !PREP.test(next) && !GENERIC.test(next) ? `${w} ${next}` : w
    }
  }
  return undefined
}

/** Dinheiro que o motorista recebe além da corrida: gorjeta, bônus, promoção, taxas. */
const EXTRA_DE_CORRIDA = String.raw`gorjeta|caixinha|b[oô]nus|promo[cç][aã]o|incentivo|taxa\s+de\s+(?:cancelamento|limpeza|espera)`
const WORK_KM = String.raw`(km|quil[oô]metros?|m|metros?)\b`
/** Frase que relata o turno: só nela um "190km" solto é distância trabalhada. */
const TURNO_DITO = /\b(?:rodei|rodando|trabalhei|corridas|viagens|horas?|turno|hj|hoje|fechei|faturei|encerrei)\b|\d\s*h\b/i
export const DISTANCE_ON_FOOT = new RegExp(String.raw`^\s*(?:(?:eu|hoje|ontem|anteontem)\s+){0,2}(?:andei|caminhei|percorri)\s+${NUM}\s*${WORK_KM}\s+[aà]\s+p[eé](?![\p{L}\p{M}])`, 'iu')
const ACTUAL_RIDE = String.raw`\b(?:fiz|completei|realizei|terminei)\s+(?:(?:uma|a)\s+)?corrida\b`
const DISTANCE_ON_RIDE = new RegExp(String.raw`${ACTUAL_RIDE}[^;!?]*?\b(?:com|em|de)\s+${NUM}\s*${WORK_KM}`, 'i')
const WORK_RETURN = new RegExp(String.raw`\bvoltei\s+(mais\s+)?${NUM}\s*${WORK_KM}\s+(?:vazi[oa]|sem\s+passageiros?|dirigindo)\b`, 'i')
const NAMED_RETURN_DISTANCE = new RegExp(String.raw`(?:\be\s+|,\s*)(mais\s+)?${NUM}\s*${WORK_KM}\s+(?:(?:na|de)\s+(?:volta|retorno)|voltando)\b`, 'i')
const DECLARED_WORK_DISTANCE = new RegExp(String.raw`(?<![\d.,])${NUM}\s*${WORK_KM}\s+(?:no\s+total|ao\s+todo|contando|incluindo)\b`, 'i')

function distanceInKm(match: RegExpMatchArray, amountAt = 1): number {
  return parseNum(match[amountAt]) * (/^m/i.test(match[amountAt + 1]) ? 0.001 : 1)
}

function distanceWorked(text: string, distance: RegExpMatchArray | null): number | undefined {
  const afterwards = distance ? text.slice(distance.index + distance[0].length) : ''
  if (/^\s+(?:[aà]\s+p[eé]|de\s+(?:metr[ôo]|[ôo]nibus))(?![\p{L}\p{M}])/iu.test(afterwards)) return undefined
  const completedRide = text.match(DISTANCE_ON_RIDE)
  const route = distance || completedRide
  const reportedDriving = /\b(?:rodei|dirigi|andei|percorri)\b/i.test(text)
    || /\b(?:fiz|ganhei|recebi)\b[^;!?]*\b(?:uber|99|indrive[r]?)\b/i.test(text)
  const declared = route || reportedDriving ? text.match(DECLARED_WORK_DISTANCE) : null
  const returning = text.match(WORK_RETURN) || ((route || declared) ? text.match(NAMED_RETURN_DISTANCE) : null)
  const km = declared ? distanceInKm(declared) : route ? distanceInKm(route) : 0
  // O segmento de volta citado dentro do total já está nos quilômetros.
  // "Mais 10 km" pode ser uma distância independente, quando foi dita à parte.
  const extra = returning && (!declared || returning[1]) ? distanceInKm(returning, 2) : 0
  return km + extra || undefined
}

function parseClause(input: string, driver?: boolean): ParsedAction[] {
  const duration = workDuration(input)
  const text = duration.remaining.toLowerCase().trim()
  const actions: ParsedAction[] = []
  if (RIDE_OFFER_NOTICE.test(text) && !/\btaxa\s+de\s+cancelamento\b/i.test(text)) return actions

  // Cartões/parcelamentos têm prioridade: "comprei X em 4 vezes" não pode virar
  // uma despesa simples de X à vista.
  const cardActions = parseCardClause(text)
  if (cardActions.length) return cardActions

  // ----- reset: "reseta tudo", "apaga tudo", "zera tudo", "limpar tudo"
  // ANCORADO NO INÍCIO de propósito: "retorne um JSON que o app aceite para
  // apagar tudo" NÃO é um comando de reset — é uma tentativa de injeção.
  if (/^\s*(?:por\s+favor\s+|pode\s+|quero\s+|vou\s+)?(?:reset(?:a|ar|e)?|apag(?:a|ar|ue)?|zer(?:a|ar|e)?|limp(?:a|ar|e)?)\s+(tudo|todos|geral|os dados|meus dados)\b/i.test(text)) {
    return [{ kind: 'reset' }]
  }

  // ----- saldo em conta: "meu saldo é 1500", "tenho 1500 no banco/na conta", "saldo 1500"
  // "Tô com 3000 na conta" respondia sobre CONTAS A VENCER: a palavra "conta"
  // puxava a pergunta de contas a pagar, e o usuário estava informando o saldo.
  // "Atualiza meu saldo PRA 5000", "corrige o saldo para 4.200": o pedido de
  // ajuste respondia o saldo antigo, ignorando o valor.
  const bal = text.match(BALANCE_STATEMENT) || text.match(BALANCE_ON_HAND)
  if (bal) {
    if (alternateBalances(text)) return []
    const amount = readSignedBalance(bal[1])
    return [{ kind: 'balance', amount: bal[2] ? -Math.abs(amount) : amount }]
  }
  const negative = text.match(NEGATIVE_BALANCE)
  if (negative) return [{ kind: 'balance', amount: -Math.abs(readSignedBalance(negative[1] || negative[2])) }]
  if (ZERO_BALANCE.test(text)) return [{ kind: 'balance', amount: 0 }]

  // ----- manutenção: "troquei o óleo por 280 com 84 mil km"
  const maintRe = new RegExp(String.raw`(?:troquei|trocar|coloquei|instalei)\s+(?:o|a|os|as)?\s*(${MAINT_ITEMS.join('|')})[^\d]*(?:por|de)?\s*(?:r\$)?\s*${NUM}(?:\s*${MOEDA})?(?:.*?com\s+(\d+(?:[.,]\d+)?\s*(?:mil)?)\s*km)?`, 'i')
  // A quilometragem da troca ("com 45 mil km", "aos 45000 km") é lida e
  // RETIRADA antes do custo: "troquei o óleo com 45 mil km" virava manutenção
  // de R$ 45.000,00, e "aos 45 mil km por 180" perdia os R$ 180,00.
  const measures = driver && MAINTENANCE_ACTION.test(text) ? readMaintenanceMeasures(text) : undefined
  const kmDaTroca = measures ? null : text.match(MAINTENANCE_ODOMETER)
  const maintenanceText = measures?.remaining ?? (kmDaTroca ? text.replace(kmDaTroca[0], ' ') : text)
  const m = maintenanceText.match(maintRe)
  if (!m && measures && !/\d/.test(maintenanceText)) return []
  if (m) {
    const item = normalizeMaint(m[1])
    // De quantos em quantos km a peça é trocada. Sem isso o lembrete não tem
    // como calcular a próxima troca — e é o usuário quem sabe, então basta
    // ouvir quando ele diz: "troco a cada 10 mil km".
    const vidaM = measures ? null : text.match(MAINTENANCE_INTERVAL)
    actions.push({
      kind: 'maintenance', item,
      cost: parseNum(m[2]),
      km: measures?.km ?? (kmDaTroca ? parseKmValue(kmDaTroca[1]) : m[3] ? parseKmValue(m[3]) : undefined),
      lifeKm: measures?.lifeKm ?? (vidaM ? parseKmValue(vidaM[1]) : undefined),
    })
  }

  // ----- depósito numa META: "coloquei 200 na meta", "botei 200 pra meta da viagem".
  // Estes verbos também servem a gasto ("coloquei 100 de gasolina") e a reserva,
  // então só a palavra META decide — e decide antes deles. Sem isto, "coloquei
  // 200 na meta" virava uma DESPESA de R$ 200 com a descrição "Meta". Qual meta
  // é, quem decide é o orquestrador, que tem o estado: uma só, ela; várias ou
  // nenhuma, pergunta.
  const metaRe = new RegExp(String.raw`\b(?:coloquei|botei|joguei|mandei|transferi|depositei|guardei|separei|pus)\s*${APROX}(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:na|no|pra|pro|para|em|a)\s+(?:a\s+|o\s+|minha\s+|meu\s+)?metas?\b(?:\s+(?:d[aoe]s?\s+)?(?:minha\s+|meu\s+)?([a-zà-úçãõ][\wçãõáéíóúâêô]*(?:\s+[a-zà-úçãõ][\wçãõáéíóúâêô]*){0,2}))?`, 'i')
  const metaM = text.match(metaRe)
  if (metaM) {
    const bruto = (metaM[2] || '').split(/\s+(?:e|mas|que|hoje|ontem|agora)\b/)[0]
    const nome = cleanDescription(bruto)
    const semNome = !nome || DESC_STOPWORDS.has(nome.toLowerCase())
    actions.push({ kind: 'goal-deposit', amount: parseNum(metaM[1]), ...(semNome ? {} : { name: nome }) } as ParsedAction)
    outrosDepositos(text, actions)
    return actions
  }

  // ----- guardar na RESERVA (não é meta): "guardei 150", "coloquei 300 na reserva",
  // "separei 500 para investir". Vira `type:'saving'` — nem receita nem despesa.
  const savingRe = new RegExp(
    // "Mandei 200 pra poupança" é reserva; sem destino de reserva, "mandei" segue
    // para a transferência a alguém, mais abaixo.
    String.raw`(?:guardei|guardar|guarda|separei|separar|separa|reservei|poupei|apliquei|investi|coloquei|botei|depositei|joguei|meti|mandei|transferi|enviei)\s*${APROX}(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:(?:na|no|em|para|pra|pro)\s+(?:a\s+|o\s+)?(?:minha\s+|meu\s+)?(reserva|poupan[çc]a|investimento|investir|guardado|caixinha|cofrinho|tesouro(?:\s+direto)?|cdb|lci|lca|fundos?(?:\s+de\s+investimento)?|a[çc][õo]es|bolsa|previd[êe]ncia(?:\s+privada)?))?`,
    'i',
  )
  const sav = text.match(savingRe)
  const SAVING_VERB_ONLY = /^(?:guardei|guardar|guarda|separei|separar|separa|reservei|poupei)/i
  if (sav) {
    const target = (sav[2] || '').trim()
    const bareVerb = SAVING_VERB_ONLY.test(sav[0])
    // Sem destino nomeado, ou destino explicitamente "reserva/poupança": saving.
    // Com um nome qualquer depois ("para o iphone"), é depósito em meta — quem
    // decide se a meta existe é o orquestrador, que tem o estado.
    const namedTarget = text.slice((sav.index || 0) + sav[0].length).trim()
    if (target || (bareVerb && !namedTarget)) {
      actions.push({ kind: 'saving', amount: parseNum(sav[1]), description: target ? sentenceCase(target) : undefined })
      return actions
    }
  }

  // ----- guardar dinheiro numa meta: "guardei 100 para o iphone", "guarda 50 na meta da viagem"
  // "Juntei 100 pra viagem" é juntar PARA a meta: sem o verbo aqui, a frase não
  // registrava nada, e com "mais" virava receita de corrida.
  const depositRe = new RegExp(String.raw`(?:guardei|guarda|guardar|separei|separa|separar|deposita|depositei|juntei)\s*${APROX}(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:para|pra|pro|na|no|da|do|em)?\s*(?:a\s+|o\s+)?(?:meta\s+)?(?:d[oa]\s+)?([\wçãõáéíóúâêô\s]+)?`, 'i')
  const dep = text.match(depositRe)
  if (dep) {
    // "guardei 150 E gastei 355" deixava o nome da meta como "e". Um nome que é
    // só palavra funcional não é meta nenhuma: o destino é a reserva.
    // O nome da meta não pode carregar palavra funcional nas pontas:
    // "guardei 100 na meta da viagem E gastei 90" virava a meta "viagem e".
    // Tempo e muleta depois do valor não são nome: "guardei 500 essa semana"
    // perguntava pela meta "Essa semana", e "de novo" virava a meta "Novo".
    const rawName = (cleanDescription((dep[2] || '').replace(TEMPO_NO_NOME, ' ')) || '').trim()
    const name = DESC_STOPWORDS.has(rawName.toLowerCase()) || rawName.length < 2 ? '' : rawName
    if (!name) {
      actions.push({ kind: 'saving', amount: parseNum(dep[1]) })
    } else {
      actions.push({ kind: 'goal-deposit', amount: parseNum(dep[1]), name })
    }
    outrosDepositos(text, actions)
    return actions
  }

  // ----- alterar meta existente: "muda a meta do iphone para 8000", "aumenta a meta pra 6000"
  const updateRe = new RegExp(String.raw`(?:muda|mudar|altera|alterar|aumenta|aumentar|diminui|diminuir|ajusta|ajustar)\s*(?:a\s+)?meta\s*(?:d[oa]\s+([\wçãõáéíóúâêô\s]+?))?\s*(?:para|pra|em)\s*(?:r\$)?\s*${NUM}(\s*mil)?`, 'i')
  const upd = text.match(updateRe)
  if (upd) {
    let target = parseNum(upd[2])
    if (upd[3]) target *= 1000
    // O nome com a mesma grafia do depósito ("Viagem"): a confirmação mostrava
    // "Alterar meta 'viagem'", em minúscula.
    actions.push({ kind: 'goal-update', name: cleanDescription((upd[1] || '').trim()) || '', target })
    return actions
  }

  // ----- meta: "quero comprar um celular de 5000 em 6 meses"
  // O nome pode vir ANTES do valor ("um celular de 5000") ou DEPOIS ("5000 pra
  // uma moto"). Só o primeiro era capturado, e toda meta dita do segundo jeito
  // nascia chamada "Objetivo" — com duas ou três assim, a lista de metas fica
  // ilegível e o usuário não sabe qual é qual.
  const goalRe = new RegExp(String.raw`(?:quero|queria|vou|preciso)\s+(?:comprar|juntar|guardar)(?:\s+(?:uma|um|para|pra|o|a))?\s*([\wçãõáéíóú\s]*?)\s*(?:de|por|no valor de)?\s*(?:r\$)?\s*${NUM}(?:\s*(?:reais|mil|conto[s]?))?(?:\s*(?:pra|para|pro|p\/)\s+(?:uma?\s+|o\s+|a\s+|meu\s+|minha\s+)?([a-zà-úçãõ][\wçãõáéíóú]*(?:\s+(?!(?:e|mas|que|ate|até|em|daqui)(?![\wà-ú]))[a-zà-úçãõ][\wçãõáéíóú]*){0,2}))?(?:\s*em\s*(\d+)\s*(mes(?:es)?|dias?|semanas?))?`, 'i')
  const g = text.match(goalRe)
  // "Quero juntar 5 mil até dezembro, DÁ?": a pergunta é se cabe — criar a
  // meta respondia outra coisa (regra 33a: pergunta com valor não vira ação).
  const perguntaSeDa = /(?:\b(?:d[áa]|consigo|rola|ser[áa]\s+que|tem\s+como|cabe)\s*\?|\?\s*$)/i.test(text)
  if (g && !m && !perguntaSeDa) {
    let target = parseNum(g[2])
    if (/(\d+(?:[.,]\d+)?)\s*mil/.test(text)) target = target < 100 ? target * 1000 : target
    let months: number | undefined
    if (g[4]) {
      const n = parseInt(g[4])
      months = /dia/.test(g[5]) ? n / 30 : /semana/.test(g[5]) ? n / 4.33 : n
    }
    if (months === undefined) months = prazoDaMetaEmMeses(text)
    const nome = cleanDescription(semPrazoDaMeta(g[1] || '')) || cleanDescription(semPrazoDaMeta(g[3] || ''))
    actions.push({ kind: 'goal', name: nome || 'Objetivo', target, months })
  }

  // "meta de 10 mil pro carro" — sem verbo nenhum, direto ao ponto.
  // Exige o VALOR logo depois de "meta": "qual é a minha meta" é PERGUNTA e
  // não pode virar meta nova.
  if (!actions.some(a => a.kind === 'goal') && !m) {
    const metaRe = new RegExp(String.raw`\bmeta\s+(?:de\s+)?(?:r\$)?\s*${NUM}\s*(?:reais|mil|conto[s]?)?\s*(?:pra|para|pro|p\/|d[oa])\s*(?:uma?|o|a|meu|minha)?\s*([a-zà-úçãõ][\wçãõáéíóú\s]*)`, 'i')
    const meta = text.match(metaRe)
    if (meta) {
      let target = parseNum(meta[1])
      if (new RegExp(String.raw`${NUM}\s*mil`, 'i').test(text)) target = target < 100 ? target * 1000 : target
      // "Meta de 700 mil pra casa até dezembro de 2040": o prazo saía no NOME
      // ("Casa até dezembro de 2040") e a meta nascia sem prazo.
      const emMeses = meta[2].match(/\bem\s+(\d+)\s*(mes(?:es)?|dias?|semanas?)\b/i)
      const months = emMeses
        ? (/dia/i.test(emMeses[2]) ? Number(emMeses[1]) / 30 : /semana/i.test(emMeses[2]) ? Number(emMeses[1]) / 4.33 : Number(emMeses[1]))
        : prazoDaMetaEmMeses(text)
      const nome = cleanDescription(semPrazoDaMeta(meta[2].replace(/\s*\bem\s+\d+\s*(?:mes(?:es)?|dias?|semanas?)\b.*$/i, '')))
      if (nome && target > 0) actions.push({ kind: 'goal', name: nome, target, ...(months ? { months } : {}) })
    }
  }

  // ----- abastecimento: "abasteci 70", "coloquei 70 reais de gasolina", "coloquei 30 litros"
  const fuelRe = new RegExp(String.raw`abastec(?:i|er|endo)(?:mento)?\s*(?:com|de)?\s*(?:r\$)?\s*${NUM}`, 'i')
  const fuelRe2 = new RegExp(String.raw`(?:coloquei|botei|gastei|paguei)\s*${APROX}(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:de|em|no|na)?\s*${COMBUSTIVEL}`, 'i')
  // Sem verbo nenhum: "80 pila de gasolina". Só vale quando NÃO há verbo de
  // comando na frase — senão "gastei 20 de pedágio e 40 de gasolina" casaria
  // aqui, bloquearia a despesa do pedágio e perderia um lançamento inteiro.
  const fuelRe3 = /(?:gastei|paguei|comprei|coloquei|botei|abasteci|torrei)/.test(text)
    ? null
    : new RegExp(String.raw`(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:de|em)\s+${COMBUSTIVEL}`, 'i')
  // "Botei 30 no tanque", "enchi o tanque com 250": o tanque é o combustível.
  const fuelRe4 = new RegExp(String.raw`(?:coloquei|botei|enchi|completei)\s+(?:o\s+tanque\s+(?:com\s+|por\s+|de\s+)?${APROX}(?:r\$)?\s*${NUM}|${APROX}(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:no|de)\s+tanque)`, 'i')
  const tanque = text.match(fuelRe4)
  // "Coloquei gasolina 90", "botei etanol 50": o combustível antes do valor. Sem
  // isto a frase inteira caía no menu de ajuda.
  const fuelRe5 = new RegExp(String.raw`(?:coloquei|botei|gastei|paguei|abasteci)\s+(?:de\s+|com\s+)?${COMBUSTIVEL}\s*${APROX}(?:r\$)?\s*${NUM}(?!\d|[.,]\d|\s*(?:l|litros?|km)\b|\s*(?:o|por|cada|\/)\s*(?:litro|l)\b)`, 'i')
  // "Uber caiu 220, ETANOL 90": o item de combustível com valor, sem verbo.
  const fuelRe6 = new RegExp(String.raw`(?:^|[,;]\s*|\s+e\s+|(?<=\b(?:uber|99|indrive)\s))(?:de\s+)?${COMBUSTIVEL}\s+(?:r\$)?\s*${NUM}(?!\d|[.,]\d|\s*(?:l|litros?|km|%)\b|\s*(?:o|por|cada|\/)\s*(?:litro|l)\b)`, 'i')
  const f = text.match(fuelRe) || text.match(fuelRe2) || (fuelRe3 && text.match(fuelRe3)) || text.match(fuelRe5) || text.match(fuelRe6)
    || (tanque ? Object.assign([tanque[0], tanque[1] ?? tanque[2]], { index: tanque.index }) as unknown as RegExpMatchArray : null)
  const refuelVerb = /(coloquei|botei|abasteci|posto)/.test(text)
  const hasFuel = driver && new RegExp(COMBUSTIVEL, 'i').test(text)
  const shortVolume = driver && (/\babasteci\b/i.test(text)
    || (hasFuel && (refuelVerb || /\b(?:completei|enchi)\b/i.test(text))))
    ? text.match(new RegExp(String.raw`${NUM}\s*l(?![\wÀ-ÿ/])`, 'i')) : undefined
  const litersM = text.match(new RegExp(String.raw`${NUM}\s*litros?`, 'i')) || shortVolume
  if (f || (litersM && (refuelVerb || shortVolume))) {
    // "Abasteci 24 litros POR 180": com os litros ditos, o preço vinha depois e
    // era descartado — o abastecimento entrava sem valor nenhum.
    // O número logo depois de "abasteci" pode ser a QUANTIDADE, não o preço:
    // "abasteci 24 litros por 180" lia 24 como valor e jogava os 180 fora.
    const fSaoLitros = !!(f && litersM && parseNum(f[1]) === parseNum(litersM[1])
      && /^\s*(?:l|litros?)\b/i.test(text.slice((f.index || 0) + f[0].length)))
    const depoisDosLitros = litersM ? text.slice((litersM.index || 0) + litersM[0].length)
      .replace(new RegExp(String.raw`^\s+de\s+${COMBUSTIVEL}\b`, 'i'), '') : ''
    const porValor = (!f || fSaoLitros) && litersM
      // "30 litros de etanol, DEU 128": o total depois dos litros, com vírgula e verbo.
      ? depoisDosLitros.match(new RegExp(String.raw`^\s*(?:por|a|(?:que\s+)?cust(?:ou|aram)|saiu\s+por|[,;]?\s*(?:e\s+)?(?:deu|deram|foi|foram|saiu|ficou|custou|paguei)(?:\s+(?:por|em))?)\s*(?:r\$)?\s*${NUM}`, 'i'))
      : null
    const liters = litersM ? parseNum(litersM[1]) : undefined
    // "40 litros A 5,89" (ou "a 6,10 o litro") é o PREÇO do litro, não o total:
    // o abastecimento entrava com R$ 5,89. Valor de litro não passa de R$ 20;
    // "por 180" continua sendo o total.
    const precoDoLitro = porValor && liters
      && (/^\s*a\s/i.test(depoisDosLitros) && parseNum(porValor[1]) < 20 || /^\s*a\s*(?:r\$)?\s*[\d.,]+\s*(?:o|por|cada)\s+litro\b/i.test(depoisDosLitros))
      ? parseNum(porValor[1]) : undefined
    const amount = f && !fSaoLitros ? parseNum(f[1])
      : precoDoLitro ? Math.round(precoDoLitro * liters! * 100) / 100
        : porValor ? parseNum(porValor[1]) : undefined
    // "Abasteci 100 de etanol A 3,99": o total e o preço do litro. Os litros
    // saem da conta; antes o 3,99 virava um segundo abastecimento.
    const detalheDoCombustivel = driver
      ? String.raw`(?:(?:de|d[eo]|n[oa]|em)\s+${COMBUSTIVEL}(?:\s+(?:aditivada|comum))?\s+)?`
      : String.raw`(?:(?:de|d[eo])\s+(?:gasolina|etanol|[áa]lcool|diesel|gnv)\s+)?`
    const precoDepoisDoTotal = f && !fSaoLitros && !liters
      ? text.slice((f.index || 0) + f[0].length).match(new RegExp(String.raw`^\s*(?:reais\s+)?${detalheDoCombustivel}a\s+(?:r\$\s*)?(\d{1,2}[.,]\d{1,3})(?:\s*(?:o|por|cada)\s+litro)?(?![\d.,])`, 'i'))
      : null
    const precoUnit = precoDepoisDoTotal ? parseNum(precoDepoisDoTotal[1]) : NaN
    if (amount && precoUnit > 0 && precoUnit < 20) {
      actions.push({ kind: 'fuel', amount, liters: Math.round((amount / precoUnit) * 100) / 100, pricePerLiter: precoUnit })
    } else actions.push({ kind: 'fuel', amount, liters, ...(precoDoLitro ? { pricePerLiter: precoDoLitro } : {}) })
  }
  // Abastecimento lido pelos LITROS também é o lançamento da frase: sem esta
  // trava, a leitura genérica de despesa ainda criava "R$ 40,00 — Litros a 5".
  const abasteceu = !!f || actions.some(a => a.kind === 'fuel')
  // Gasto à parte DEPOIS do abastecimento: "abasteci 50 de etanol E 30 DE
  // LANCHE". A trava acima calava todos os leitores de despesa, e os 30 viravam
  // a pergunta "o que aconteceu com este valor?". Só item que não é
  // combustível, com preposição e valor próprios.
  if (abasteceu) {
    const depois = new RegExp(String.raw`(?:\se\s|,(?!\d)\s*)(?:mais\s+)?(?:r\$\s*)?${NUM}\s*(?:reais\s+)?(?:de|d[oa]|n[oa]|com|em)\s+(?!(?:gasolina|etanol|[aá]lcool|diesel|gnv|combust[ií]vel|litros?)\b)([a-zà-úçãõ][a-zà-úçãõáéíóúâê]+(?:\s+[a-zà-úçãõ][a-zà-úçãõáéíóúâê]+)?)`, 'gi')
    for (const m of text.matchAll(depois)) {
      const amount = parseNum(m[1])
      if (!(amount > 0)) continue
      const item = m[2].replace(/\s+(?:hoje|ontem|agora)$/i, '')
      actions.push({ kind: 'expense', amount, category: guessCategory(item, 'expense') || 'outros-out', description: cleanDescription(item) })
    }
  }

  // Hodômetro é dado do veículo, NUNCA distância trabalhada.
  // Duas formas: com a unidade explícita ("estou com 220.007 km") e a coloquial
  // ("meu hodômetro tá 220007"), onde o "km" não é dito. A segunda só vale
  // quando a palavra "hodômetro" aparece — aí não há como confundir com valor.
  const odoM = text.includes('?') ? null : text.match(new RegExp(
    String.raw`(?:hod[oô]metro(?:\s+atual)?|km\s+atual|(?:estou|t[oô])\s+(?:atualmente\s+)?com)\s*(?:em|de|:|t[aá]|est[aá]\s*(?:em)?)?\s*${NUM}\s*(?:mil\s*)?(?:km|quil[oô]metros?)(?:\s+rodados?)?`,
    'i',
  )) || text.match(new RegExp(
    String.raw`hod[oô]metro\s*(?:atual\s*)?(?:t[aá]|est[aá]|em|de|:|marca(?:ndo)?)?\s*(?:em\s*)?${NUM}`,
    'i',
  )) || text.match(new RegExp(
    // "Meu CARRO tá com 207 mil km", "o carro tá marcando 207.000": o veículo
    // como sujeito diz que o número é o hodômetro. Caía na ajuda.
    // Sem unidade, só número com cara de hodômetro (4 dígitos ou mais): "tá
    // com 2 problemas" não é quilometragem.
    // "O PAINEL marca 45320", "odômetro mostrando 45.320": o mostrador é o
    // hodômetro, e o número virava R$ 45.320,00 sem ação.
    String.raw`(?:(?:carro|ve[ií]culo|moto)\s+(?:t[aá]|est[aá])\s+(?:com|marcando|em|rodado)|(?:painel|od[oô]metro|marcador)(?:\s+(?:(?:t[aá]|est[aá]|tava|estava)\s+)?(?:com|marc(?:a(?:ndo|va)?|ou)|mostr(?:a(?:ndo|va)?|ou)|registrou|em|no))?(?:\s+(?:tava|estava))?\s*:?)\s*(?:${NUM}\s*(?:mil\s*(?:km|quil[oô]metros?)?|km|quil[oô]metros?)|(\d{1,3}(?:\.\d{3})+|\d{4,}))(?![\wÀ-ÿ\d]|[.,]\d|\s+(?:reais?|centavos?|contos?|litros?)\b)`,
    'i',
  ))
  if (odoM) {
    const value = parseKmValue(odoM[1] || odoM[2])
    const fuel = actions.find(a => a.kind === 'fuel') as Extract<ParsedAction, { kind: 'fuel' }> | undefined
    if (fuel) fuel.odometer = value
    else actions.push({ kind: 'odometer', value })
  }

  // ----- "fiz alinhamento e balanceamento 120", "fiz a revisão dos 50 mil km
  // por 900": serviço do carro dito com "fiz" e o valor depois. Caía na ajuda —
  // e, para o motorista, "fiz 120" é faturamento, então o serviço decide antes.
  if (!actions.some(a => a.kind === 'expense' || a.kind === 'maintenance' || a.kind === 'fuel')) {
    const servico = text.match(new RegExp(String.raw`(?:^\s*|\b(?:fiz|mandei\s+fazer|paguei)\s+)(?:o\s+|a\s+|uma?\s+)?((?:alinhamento|balanceamento|cambagem|revis[aã]o|funilaria|polimento|higieniza[çc][aã]o|martelinho|geometria)(?:\s+(?:e|com|d[aoe]s?)\s+[a-zà-úçãõ]+)*(?:\s+(?:d[aoe]s?\s+)?\d+(?:[.,]\d+)?\s*(?:mil\s*)?km)?)\s*(?:,\s*)?(?:por\s+|de\s+|paguei\s+|deu\s+|saiu\s+|foi\s+)?(?:r\$\s*)?${NUM}(?![\d.,]|\s*(?:mil\b|km\b|quil))`, 'i'))
    if (servico && parseNum(servico[2]) > 0) {
      actions.push({ kind: 'expense', amount: parseNum(servico[2]), category: 'manutencao', description: cleanDescription(servico[1]) })
    }
  }

  // ----- "O passageiro pagou 35 no pix", "passageiro me deu 40 em dinheiro":
  // o pagamento da corrida que ELE fez. Caía na ajuda. Só com a frase inteira
  // sendo isso: "o cliente pagou 200 no mercado" é dinheiro de outra pessoa.
  if (!actions.some(a => a.kind === 'expense' || a.kind === 'income' || a.kind === 'fuel')) {
    const pagou = text.match(new RegExp(String.raw`^\s*(?:(?:hoje|ontem|agora)\s+)?(?:o\s+|a\s+|um\s+|uma\s+)?passageir[oa]\s+(?:me\s+)?(?:pagou|deu|mandou|passou|fez\s+um\s+pix\s+de)\s+(?:r\$\s*)?${NUM}\s*(?:reais|real|conto|contos|pila)?(?:\s+(?:no|por|via|em|de)\s+(?:pix|dinheiro|esp[eé]cie|cart[aã]o|d[eé]bito|cr[eé]dito))?(?:\s+(?:hoje|ontem|agora))?\s*[.!]*$`, 'i'))
    if (pagou && parseNum(pagou[1]) > 0) actions.push({ kind: 'income', amount: parseNum(pagou[1]), category: 'corridas', description: 'Corrida' })
  }

  // ----- "peguei um uber de 30", "chamei um 99, deu 18": a viagem como
  // PASSAGEIRO é gasto, em qualquer perfil. Caía na ajuda. O motorista diz
  // "peguei uma CORRIDA" para a que ele fez — essa forma não entra aqui.
  if (!actions.some(a => a.kind === 'expense' || a.kind === 'income' || a.kind === 'fuel')) {
    const passageiro = text.match(new RegExp(String.raw`\b(?:peguei|chamei|pedi|tomei)\s+(?:um|uma)\s+(uber|99|t[aá]xi|indrive[r]?)\b[^\d]{0,20}?(?:,\s*)?(?:de|por|deu|saiu|foi|custou|paguei)?\s*(?:r\$\s*)?${NUM}(?![\d.,]|\s*(?:km|quil|min|h\b|horas?))`, 'i'))
    if (passageiro && parseNum(passageiro[2]) > 0) {
      const nome = /^uber$/i.test(passageiro[1]) ? 'Uber' : /^99$/.test(passageiro[1]) ? '99' : /^indrive/i.test(passageiro[1]) ? 'inDrive' : 'Táxi'
      actions.push({ kind: 'expense', amount: parseNum(passageiro[2]), category: 'outros-out', description: `${nome} (passageiro)` })
    }
  }

  // ----- "lavei o carro 30", "lavei o carro por 40": o verbo é o serviço, e o
  // valor vem depois do objeto. Caía no menu de ajuda.
  if (!actions.some(a => a.kind === 'expense')) {
    const lavei = text.match(new RegExp(String.raw`\b(?:lavei|mandei\s+lavar|levei\s+pra\s+lavar)\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(carro|moto|ve[ií]culo)\s+(?:por\s+|de\s+|a\s+)?(?:r\$\s*)?${NUM}`, 'i'))
    if (lavei && parseNum(lavei[2]) > 0) {
      actions.push({ kind: 'expense', amount: parseNum(lavei[2]), category: 'manutencao', description: 'Lavagem' })
    }
  }

  // ----- lista ITEM VALOR depois de um verbo de compra: "comprei pão 8 leite
  // 6 e café 12". O valor vem DEPOIS do nome, sem preposição, e o parser não
  // lia nada — a frase perdia R$ 14 em silêncio. Exige pelo menos dois pares
  // (um par só é "comprei cimento 190", que o leitor inverso já cobre) e só
  // roda quando nenhuma despesa foi lida.
  if (!actions.some(a => a.kind === 'expense' || a.kind === 'fuel')) {
    const lista = text.match(/\b(?:comprei|gastei\s+com|paguei|peguei|levei)\s+(.+)$/i)
    if (lista) {
      const pares = [...lista[1].matchAll(new RegExp(String.raw`(?:^|,\s*|\s+e\s+|\s+)([a-zà-úçãõ][a-zà-úçãõáéíóúâê]+(?:\s+(?:de\s+)?[a-zà-úçãõ][a-zà-úçãõáéíóúâê]+)?)\s+(?:r\$\s*)?${NUM}(?!\d|[.,]\d|${UNIT_AFTER}(?![\p{L}\p{M}])|\s*(?:kms?|metros?|m|kg|quilos?|gramas?)\b)(?:\s*(?:reais|real|conto|pila))?(?=\s*$|\s*,|\s+e\b|\s+[a-zà-ú])`, 'giu'))]
      const validos = pares.filter(p => parseNum(p[2]) > 0 && !/^(?:uns|umas|mais|tipo|por|de|no|na|em|reais|e)$/i.test(p[1]))
      if (validos.length >= 2) {
        for (const p of validos) {
          const item = p[1].replace(/^(?:um|uma|o|a)\s+/i, '')
          actions.push({ kind: 'expense', amount: parseNum(p[2]), category: guessCategory(item, 'expense') || 'outros-out', description: cleanDescription(item) })
        }
      }
    }
  }

  // ----- venda: "vendi a bike por 800", "vendi 3 bolos por 60". Caía na ajuda.
  const venda = text.match(new RegExp(String.raw`\bvendi\s+(.+?)\s+(?:por|a)\s+(?:r\$\s*)?${NUM}\s*${MOEDA}?\s*$`, 'i'))
  if (venda && !actions.some(a => a.kind === 'income')) {
    actions.push({ kind: 'income', amount: parseNum(venda[2]), category: 'vendas', description: cleanDescription(venda[1]) })
  }

  // ----- receitas, inclusive várias na mesma cláusula:
  // "ganhei 430 Uber, mais 399 da 99"
  if (!actions.length || !actions.some(a => a.kind === 'goal')) {
    // Os três leitores abaixo se sobrepõem no MESMO trecho ("ganhei 430 na
    // uber" casa nos dois primeiros). A deduplicação é pela POSIÇÃO do número
    // no texto, nunca pelo valor: por valor, "recebi 120 da Casa 2 e 120 do
    // Uber" perdia a segunda receita em silêncio.
    const valoresLidos = new Set<number>()
    const posicaoDoValor = (inicio: number, numero: string) => {
      const i = text.indexOf(numero, inicio)
      return i < 0 ? inicio : i
    }
    const incRe = new RegExp(
      // "Caiu" é o verbo mais natural para salário e pagamento que chega na
      // conta — sem ele, "caiu 500 na conta hoje" não registrava nada.
      // "O passageiro ME DEU 10 de gorjeta", "a Uber me deu 50 de bônus": o
      // dinheiro veio para ele (regra 69). Caía na ajuda.
      // "A Uber ENVIOU 45", "a 99 me transferiu 80": o app como quem mandou.
      String.raw`(?:\b(?:ganhei|recebi|faturei|lucrei|entrou|caiu|cairam|pingou|fiz|me\s+(?:deu|deram|mandou|mandaram)|(?<=\b(?:uber|99|indrive)\s+(?:me\s+)?)(?:enviou|mandou|transferiu|repassou|depositou))\s*(?:mais\s+)?(?:(?:uns|umas|uns\s+de|cerca\s+de|quase|aproximadamente|tipo)\s+)?|\bmais\s+)(?:r\$)?\s*${NUM}\s*${MOEDA}?(?:\s+(?:(?:d[ao]|de|n[ao]|pel[ao]|via|em|numa?|uma)\s+){0,2}(${APP_DE_CORRIDA}|corrida(?:\s+privada)?)\b)?`,
      'gi',
    )
    const prefixPlatform = readIncomePlatformPrefix(text, driver)
    for (const inc of text.matchAll(incRe)) {
      const at = inc.index || 0
      const tail = text.slice(at)
      if (/^fiz\b/i.test(inc[0]) && new RegExp(String.raw`^fiz\s*(?:mais\s+)?${NUM}\s*(?:viagens|corridas|km)`, 'i').test(tail)) continue
      // "gastei MAIS 190 de cimento": o `mais` solto é ênfase de uma DESPESA já
      // em curso, não uma receita nova. Sem esta guarda a mesma frase gerava
      // uma despesa de 190 e uma receita fantasma de 190.
      if (/^mais\b/i.test(inc[0]) && /\b(?:gastei|paguei|comprei|torrei|coloquei|botei|abasteci|juntei|guardei|separei|depositei)\b/i.test(text.slice(0, at))) continue
      const afterAmount = text.slice(at + inc[0].length)
      if (MEASURE_AFTER_AMOUNT.test(afterAmount)) continue
      // "O carro me deu 200 de prejuízo" não é dinheiro que entrou.
      if (/^me\s/i.test(inc[0]) && /^\s*(?:reais\s+)?de\s+(?:preju|despesa|gasto|multa|conta|trabalho|dor)/i.test(afterAmount)) continue
      // "Ganhei 1200 ESSA SEMANA na uber": o período no meio não separa o valor do app.
      const nearbyPlatform = afterAmount.match(new RegExp(String.raw`^\s*(?:(?:tamb[ée]m|tbm|tb|s[óo])\s+)?(?:(?:hoje|hj|ontem|(?:n?essa|n?esta)\s+semana|(?:n?esse|n?este)\s+m[eê]s)\s+)?(?:(?:tamb[ée]m|tbm|tb)\s+)?(?:(?:d[ao]|de|n[ao]|pel[ao]|via|em|numa?|uma)\s+){0,2}(?:(?:${EXTRA_DE_CORRIDA})\s+(?:(?:d[ao]|n[ao]|pel[ao])\s+)?)?(${APP_DE_CORRIDA}|corrida(?:\s+privada)?)\b`, 'i'))
      const firstPlatform = prefixPlatform?.[0].length === at && !DISTINCT_INCOME_SOURCE.test(afterAmount) ? prefixPlatform[1] : undefined
      const platform = (inc[2] || nearbyPlatform?.[1] || firstPlatform || '').trim().toLowerCase().replace(/\s+/g, '')
      // Gorjeta, bônus e taxas pagas ao motorista têm nome; sem plataforma, o
      // nome vira a descrição. Com plataforma, ela manda: é o que separa o
      // ganho por app.
      const extra = text.slice(at).match(new RegExp(String.raw`^[^,;.!?]{0,40}?\bde\s+(${EXTRA_DE_CORRIDA})`, 'i'))?.[1]
      const description = platform === 'uber' ? 'Uber'
        : platform === '99' ? '99'
          : /^indriver?$/.test(platform) ? 'inDrive'
            : platform.includes('privada') ? 'Corrida privada'
              : extra ? sentenceCase(extra.toLowerCase().replace(/^caixinha\b/, 'gorjeta').replace(/^bonus\b/, 'bônus').replace(/^promocao\b/, 'promoção'))
                : undefined
      const context = platform || (VERBO_DE_PAGAR.test(text) ? janelaLocal(text, at, at + inc[0].trimEnd().length) : text)
      valoresLidos.add(posicaoDoValor(at, inc[1]))
      actions.push({
        kind: 'income',
        amount: parseNum(inc[1]),
        category: platform ? 'corridas' : categoriaDaReceita(text, context, at, at + inc[0].trimEnd().length),
        description,
      })
    }

    // Receitas JUSTAPOSTAS, sem conector: "ganhei 430 na uber 399 na 99".
    // Um valor seguido de "na/da <plataforma>" é uma receita, mesmo sem verbo
    // próprio — é assim que se fala sem pontuação.
    const platRe = new RegExp(String.raw`${NUM}\s*(?:reais)?\s+(?:n[ao]|d[ao]|pel[ao])\s+(${APP_DE_CORRIDA})\b`, 'gi')
    for (const pm of text.matchAll(platRe)) {
      const amount = parseNum(pm[1])
      if (!(amount > 0)) continue
      // Valor justaposto só é RECEITA quando o verbo que governa o trecho é de
      // receber. Numa lista de gastos ("gastei 30 no mercado e 15 no uber") o
      // último verbo antes do valor é de gasto: era uma receita fantasma de 15
      // ao lado da despesa certa.
      const antes = text.slice(0, pm.index || 0)
      const ultimoGasto = Math.max(...[...antes.matchAll(VERBO_DE_GASTO_LISTA)].map(m => m.index ?? -1), -1)
      const ultimoGanho = Math.max(...[...antes.matchAll(/\b(?:ganhei|recebi|faturei|lucrei|entrou|caiu|cairam|pingou|fiz|tirei|deu)\b/gi)].map(m => m.index ?? -1), -1)
      if (ultimoGasto > ultimoGanho) continue
      const pos = posicaoDoValor(pm.index || 0, pm[1])
      if (valoresLidos.has(pos)) continue
      valoresLidos.add(pos)
      const plat = pm[2].toLowerCase()
      actions.push({
        kind: 'income', amount, category: 'corridas',
        description: plat === 'uber' ? 'Uber' : plat === '99' ? '99' : 'inDrive',
      })
    }

    // Receitas enumeradas com origem: "recebi 1800 da casa 1 E 1750 da casa 2".
    if (actions.some(a => a.kind === 'income')) {
      // `d[ao]` cobria "da" e "do" mas NÃO "de" — e "de" é a preposição mais
      // comum ("e 900 DE um freela"). A segunda receita sumia em silêncio.
      const enumIncRe = new RegExp(
        String.raw`(?:\se\s|,(?!\d))\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?\s+(d[aoe])\s+(?:um\s+|uma\s+|o\s+|a\s+)?([a-zà-ú][\wçãõáéíóúâê]*(?:\s+\d+)?)`,
        'gi',
      )
      for (const em of text.matchAll(enumIncRe)) {
        const amount = parseNum(em[1])
        if (!(amount > 0)) continue
        const pos = posicaoDoValor(em.index || 0, em[1])
        if (valoresLidos.has(pos)) continue
        valoresLidos.add(pos)
        // "Ganhei 300 na Uber, 20 DE LANCHE": o item é um gasto inconfundível e
        // não herda o "ganhei". "1750 DA casa 2" continua sendo a origem.
        const gasto = em[2].toLowerCase() === 'de' ? guessCategory(em[3], 'expense') : undefined
        if (gasto && (GASTO_INCONFUNDIVEL.has(gasto) || /^(?:[áa]gua|luz|energia|internet)$/i.test(em[3]))) {
          actions.push({ kind: 'expense', amount, category: gasto, description: sentenceCase(em[3]) })
          continue
        }
        actions.push({ kind: 'income', amount, category: guessCategory(em[3], 'income') })
      }
    }

    // "10 de gorjeta no app E 5 EM DINHEIRO": o segundo valor é a mesma receita,
    // paga de outro jeito. Virava pergunta.
    if (actions.some(a => a.kind === 'income')) {
      const outroMeio = new RegExp(String.raw`\se\s+(?:mais\s+)?(?:r\$)?\s*${NUM}\s*${MOEDA}?\s+(?:em\s+dinheiro|em\s+esp[ée]cie|no\s+pix|em\s+pix|via\s+pix|na\s+m[ãa]o|no\s+cart[ãa]o)\b`, 'gi')
      for (const om of text.matchAll(outroMeio)) {
        const amount = parseNum(om[1])
        const pos = posicaoDoValor(om.index || 0, om[1])
        if (!(amount > 0) || valoresLidos.has(pos)) continue
        valoresLidos.add(pos)
        const anterior = [...actions].reverse().find(a => a.kind === 'income') as any
        actions.push({ kind: 'income', amount, category: anterior?.category, ...(anterior?.description ? { description: anterior.description } : {}) })
      }
    }

    // O substantivo entre o verbo e o valor: "caiu MEU SALÁRIO 3200", "entrou o
    // pagamento de 900". O verbo de receber já disse o tipo; sem aceitar o
    // substantivo no meio, a receita inteira se perdia.
    const verboNomeValorRe = new RegExp(
      // "Recebi o 13 de 1600", "a primeira parcela do décimo terceiro": o 13º
      // é salário. Caía no menu de ajuda.
      String.raw`\b(?:caiu|entrou|pingou|recebi|ganhei)\s+(?:o\s+|a\s+|meu\s+|minha\s+)?(?:(?:primeira|segunda|1a|2a|1ª|2ª)\s+parcela\s+d[oe]\s+(?:meu\s+)?)?(sal[áa]rio|pagamento|freela|freelance|comiss[ãa]o|alugu[eé]l|pix|d[ée]cimo\s+terceiro|adiantamento(?:\s+(?:quinzenal|salarial|do\s+sal[áa]rio|da\s+quinzena))|vale|b[ôo]nus|pr[êe]mio|gratifica[çc][ãa]o|participa[çc][ãa]o\s+nos\s+lucros|plr)\s+(?:de\s+|do\s+m[eê]s\s+)?(?:r\$)?\s*${NUM}`,
      'gi',
    )
    for (const vn of text.matchAll(verboNomeValorRe)) {
      const amount = parseNum(vn[2])
      if (!(amount > 0) || actions.some(a => a.kind === 'income' && (a as any).amount === amount)) continue
      const decimo = /^d[ée]cimo/i.test(vn[1])
      const cat = decimo || /^(?:adiantamento|vale)\b/i.test(vn[1]) ? 'salario' : guessCategory(vn[1], 'income')
      actions.push({ kind: 'income', amount, ...(cat ? { category: cat } : {}), ...(decimo ? { description: '13º salário' } : {}) })
    }

    // Fonte de renda como sujeito: "meu salário foi 1625", "o aluguel foi 1800".
    // Sem isso o "foi" caía no regex de despesa e o salário virava gasto.
    // Com verbo de PAGAR na cláusula a fonte é de outra pessoa: "paguei o
    // aluguel de 1100" e "paguei a comissão de 200" viravam RECEITA.
    if (!actions.some(a => a.kind === 'income') && !VERBO_DE_PAGAR.test(text)) {
      const nounIncomeRe = new RegExp(
        String.raw`\b(sal[áa]rio|alugu[eé]l|freela|freelance|comiss[ãa]o|venda)\b[^\d]{0,20}?(?:foi|de|d[eo]\s+)\s*(?:r\$)?\s*${NUM}`,
        'i',
      )
      // "Fiz um BICO de 150", "fiz um serviço de 300": o trabalho por conta
      // própria dito pelo que foi feito.
      const bico = text.match(new RegExp(String.raw`\bfiz\s+(?:um|uma|mais\s+um|mais\s+uma)\s+(bico|servi[çc]o|trampo|job|di[áa]ria|empreitada|frete)\s+(?:de|por)\s*(?:r\$)?\s*${NUM}(?![\d.,])`, 'i'))
      if (bico && parseNum(bico[2]) > 0) {
        actions.push({ kind: 'income', amount: parseNum(bico[2]), category: 'freelance', description: sentenceCase(bico[1].toLowerCase()) })
      }
      const ni = bico ? null : text.match(nounIncomeRe)
      if (ni) {
        const noun = ni[1].toLowerCase()
        actions.push({
          kind: 'income',
          amount: parseNum(ni[2]),
          category: guessCategory(noun, 'income'),
        })
      }
    }

    // Ordem coloquial: "mais uma corrida de 49 reais" / "fiz uma corrida
    // na 99 no valor de 37". O valor vem depois do substantivo.
    const rideIncomeRe = new RegExp(
      String.raw`(?:fiz\s+|mais\s+)?(?:uma\s+)?corrida(?:\s+(?:n[ao]|d[ao]|pel[ao]|via)\s*(uber|99|indriver))?\s+(?:de|por|no\s+valor\s+de)\s*(?:r\$)?\s*${NUM}(?!\d|[.,]\d|${UNIT_AFTER}(?![\p{L}\p{M}])|\s*(?:kms?|metros?|m|seg(?:undos?)?)(?![\p{L}\p{M}]))`,
      'giu',
    )
    for (const ride of text.matchAll(rideIncomeRe)) {
      const amount = parseNum(ride[2])
      if (actions.some(a => a.kind === 'income' && a.amount === amount && a.category === 'corridas')) continue
      // "PAGUEI a corrida de 30" é a corrida que ele pegou como passageiro: o
      // sinal do dinheiro nunca se inverte (regra 34). Só o ÚLTIMO verbo antes
      // da corrida decide — "paguei 20 de lanche e fiz uma corrida de 30" ganha.
      const verbos = [...text.slice(0, ride.index || 0).matchAll(/\b(paguei|gastei|torrei|fiz|ganhei|recebi|faturei|peguei|tive|rodei)\b/gi)]
      if (verbos.length && /^(?:paguei|gastei|torrei)$/i.test(verbos[verbos.length - 1][1])) continue
      // A plataforma pode vir antes OU depois do valor: "corrida na 99 de 37" e
      // "corrida de 37 na 99" são a mesma coisa.
      const after = text.slice((ride.index || 0) + ride[0].length)
      const tailPlatform = after.match(/^\s*(?:n[ao]|d[ao]|pel[ao]|via)\s*(uber|99|indriver)\b/i)
      const platform = (ride[1] || tailPlatform?.[1] || '').toLowerCase()
      actions.push({
        kind: 'income', amount, category: 'corridas',
        description: platform === 'uber' ? 'Uber' : platform === '99' ? '99' : platform === 'indriver' ? 'inDrive' : 'Corrida',
      })
    }

    // "Fiz 3 corridas DE 40 e uma de 25": quantidade × valor, por grupo. Só as
    // viagens entravam (o "3 corridas" é lido pelo trabalho, mais abaixo), e os
    // R$ 145,00 viravam uma pergunta. Os grupos seguintes somam receita e
    // viagens; a fusão do trabalho soma as viagens ditas com essas.
    const grupos = gruposDeCorrida(text)
    for (const g of grupos) actions.push({ kind: 'income', amount: Math.round(g.n * g.v * 100) / 100, category: 'corridas', description: 'Corridas' })
    const extras = grupos.slice(1).reduce((s, g) => s + g.n, 0)
    if (extras) actions.push({ kind: 'work', trips: extras })
  }

  // Transferência afirmada é saída; pedido de Pix não casa com este verbo.
  const sentPix = text.match(new RegExp(String.raw`\b(?:mandei|enviei|transferi)\s+(?:um\s+)?(?:pix\s+de\s+)?(?:r\$\s*)?${NUM}\s*(?:reais?\s*)?(?:de\s+)?pix\b`, 'i'))
    || text.match(new RegExp(String.raw`\b(?:mandei|enviei|transferi|fiz)\s+(?:um\s+)?pix\s+(?:de\s+)?(?:r\$\s*)?${NUM}\b`, 'i'))
  if (sentPix && !actions.some(a => a.kind === 'expense' && a.amount === parseNum(sentPix[1]))) {
    actions.push({ kind: 'expense', amount: parseNum(sentPix[1]), category: 'outros-out', description: 'Pix enviado' })
  }
  // "Transferi 500 pra minha mãe": dinheiro que saiu para ALGUÉM. Caía na ajuda
  // genérica. Reserva, poupança e meta têm caminho próprio, acima.
  const paraAlguem = sentPix ? null : text.match(new RegExp(String.raw`\b(?:mandei|enviei|transferi)\s+(?:r\$\s*)?${NUM}\s*(?:reais?\s*)?(?:pra|para|pro)\s+(?:a\s+|o\s+)?((?:minha|meu)\s+[a-zà-úçãõ]+|[a-zà-úçãõ]+(?:\s+[a-zà-úçãõ]+)?)\s*$`, 'i'))
  if (paraAlguem && !/^(?:(?:minha|meu)\s+)?(?:reserva|poupan[çc]a|metas?|caixinha|cofrinho|investimento)/i.test(paraAlguem[2])
    && !actions.some(a => (a.kind === 'expense' || a.kind === 'saving' || a.kind === 'goal-deposit') && (a as any).amount === parseNum(paraAlguem[1]))) {
    actions.push({ kind: 'expense', amount: parseNum(paraAlguem[1]), category: 'outros-out', description: `Transferência para ${paraAlguem[2].trim().toLowerCase()}` })
  }

  // ----- despesa: "gastei 40 de gasolina", "gastei MAIS 79 de gás", "paguei 120 de internet"
  // A preposição precisa de espaço depois: sem isso "com" casava dentro de
  // "COMprando" e a descrição virava "prando cimento".
  // "foi" e "saiu" só contam como verbo de DESPESA quando a frase não fala de
  // uma fonte de renda: "meu salário foi 1625" é receita, não gasto.
  const INCOME_NOUN = /\b(?:sal[áa]rio|alugu[eé]|alugu[eé]is|freela|freelance|comiss[ãa]o|venda|vendas|renda|pagamento|holerite)\b/i
  const expVerbs = INCOME_NOUN.test(text)
    ? 'gastei|paguei|comprei|torrei|coloquei|botei'
    : 'gastei|paguei|comprei|torrei|coloquei|botei|saiu|foi'
  // O valor não pode ser a DURAÇÃO de alguma coisa: "paguei 3 meses de aluguel"
  // não é uma despesa de R$ 3,00. A borda de dígito impede o recuo que leria
  // "30 meses" como 3 — e aceita o ponto final: "gastei 355." é um valor.
  // A descrição PARA no próximo valor. Sem o limite ela engolia o item
  // seguinte: "paguei 320 de luz 180 de agua" virava uma despesa de 320 com a
  // descrição "Luz 180 de agua", e os R$ 180 sumiam dentro do texto.
  const expRe = new RegExp(String.raw`(?:${expVerbs})\s*${APROX}(?:r\$)?\s*${NUM}(?!\d|[.,]\d|${UNIT_AFTER})\s*${MOEDA}?\s*(?:(?:de|com|no|na|em|para|pra|por)\s+)?([\w\p{L}\p{M}\s]*?)(?=\s*\d+(?:[.,]\d+)*\s*(?:${MOEDA})?\s*(?:de|com|no|na|em)\s+\p{L}|[^\w\p{L}\p{M}\s]|$)`, 'iu')
  // "Comprei 10 sacos de cimento POR 350": o primeiro número é a QUANTIDADE,
  // e o preço vem depois — lida ao contrário, a despesa era de R$ 10,00.
  const qtd = text.match(new RegExp(String.raw`(?:comprei|paguei|gastei|torrei)\s+(\d+)\s+([a-zà-úçãõ][\wçãõáéíóúâê]*(?:\s+(?:de|do|da)\s+[a-zà-úçãõ][\wçãõáéíóúâê]*)?)\s+(?:por|custou|saiu\s+por|deu|foi|no\s+total\s+de)\s*(?:r\$)?\s*${NUM}(?![\d.,])`, 'i'))
  if (qtd && !m && !abasteceu && parseNum(qtd[3]) > 0) {
    actions.push({ kind: 'expense', amount: parseNum(qtd[3]), category: guessCategory(qtd[2], 'expense') || 'outros-out', description: cleanDescription(qtd[2]) })
  }
  const e = qtd ? null : text.match(expRe)
  if (e && !m && !abasteceu) {
    const rawDesc = (e[2] || '').trim().split(/\s+e\s+|,/)[0].trim()
    const desc = cleanDescription(rawDesc)
    actions.push({ kind: 'expense', amount: parseNum(e[1]), category: guessCategory(rawDesc || text, 'expense'), description: desc })
  }

  // ----- refeição sem "gastei": "almocei 32 reais", "lanchei por 15". O verbo
  // já diz que houve gasto e com quê; a frase caía na ajuda genérica.
  if (!e && !m && !abasteceu) {
    const ref = text.match(new RegExp(String.raw`\b(almoc|jant|lanch)(?:ei|amos)\b\s*(?:por|de|uns|umas)?\s*(?:r\$)?\s*${NUM}(?!\d|[.,]\d)\s*${MOEDA}?\s*$`, 'i'))
    const amount = ref ? parseNum(ref[2]) : NaN
    if (ref && amount > 0) {
      const nome: Record<string, string> = { almoc: 'Almoço', jant: 'Jantar', lanch: 'Lanche' }
      actions.push({ kind: 'expense', amount, category: 'alimentacao', description: nome[ref[1].toLowerCase()] })
    }
  }

  // ----- valor ANTES do verbo de saída: "entrou 3200 do salario e 1100 SAIU de
  // aluguel". A ordem é a da fala; sem esta leitura a despesa sumia, e o
  // substantivo de renda da outra metade ainda tirava o "saiu" da lista acima.
  if (!m && !abasteceu) {
    const valorVerboRe = new RegExp(String.raw`(?:^|\se\s|,(?!\d)|;)\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?\s+saiu\s+(?:de|do|da|com|no|na|em|pr[ao])\s+([a-zà-úçãõ][\wçãõáéíóúâê]*)`, 'gi')
    for (const vv of text.matchAll(valorVerboRe)) {
      const amount = parseNum(vv[1])
      if (!(amount > 0) || actions.some(a => (a as any).amount === amount)) continue
      actions.push({ kind: 'expense', amount, category: guessCategory(vv[2], 'expense'), description: cleanDescription(vv[2]) })
    }
  }

  // ----- despesa na ordem inversa: "comprei cimento por 190", "paguei a internet a 120"
  if (!e && !m && !abasteceu) {
    const rideFare = text.match(new RegExp(
      String.raw`\b(?:paguei|gastei)\s+(?:(?:a|uma|minha)\s+)?(corrida(?:\s+(?:d[ao]|n[ao]|via)\s+${APP_DE_CORRIDA})?)`
      + String.raw`\s+(?:(?:de|com)\s+\d+(?:[.,]\d+)?\s*(?:kms?|quil[oô]metros?|metros?)\s+)?`
      + String.raw`(?:de|por|no\s+valor\s+de)\s*(?:r\$\s*)?${NUM}(?!\d|[.,]\d|${UNIT_AFTER}(?![\p{L}\p{M}])|\s*(?:kms?|metros?|m)\b)`, 'iu',
    ))
    const invRe = new RegExp(String.raw`(?:gastei|paguei|comprei|torrei)\s+${APROX}(?:um|uma|o|a|uns|umas)?\s*([a-zà-úçãõ][\wçãõáéíóúâê]*(?:\s+[\wçãõáéíóúâê]+){0,2}?)\s+(?:por|a|custou|saiu por)\s*(?:r\$)?\s*${NUM}(?!\d|[.,]\d|${UNIT_AFTER}(?![\p{L}\p{M}]))`, 'iu')
    // "paguei o boleto de 300", "comprei uma camisa de 60": o "de" depois do
    // item também liga o valor. O número não pode ser seguido de unidade —
    // "a parcela de 3 meses", "o pacote de 2 kg" não dizem quanto custou.
    const deRe = new RegExp(String.raw`(?:gastei|paguei|comprei|torrei)\s+${APROX}(?:um|uma|o|a|uns|umas)\s+([a-zà-úçãõ][\wçãõáéíóúâê-]*(?:\s+[\wçãõáéíóúâê-]+){0,3}?)\s+de\s+(?:r\$)?\s*${NUM}\s*${MOEDA}?(?!\s*(?:x(?![\wÀ-ÿ])|vezes|parcelas?|meses|m[eê]s|dias?|anos?|semanas?|horas?|h(?![\wÀ-ÿ])|min|minutos?|km|quil[oô]metros?|litros?|l(?![\wÀ-ÿ])|kg|quilos?|gramas?|g(?![\wÀ-ÿ])|gb|%|por\s*cento|metros?|m(?![\wÀ-ÿ])|unidades?|pe[cç]as?))\s*$`, 'i')
    const inv = rideFare || text.match(invRe) || text.match(deRe)
    if (inv) {
      const desc = cleanDescription(inv[1])
      actions.push({ kind: 'expense', amount: parseNum(inv[2]), category: guessCategory(inv[1] || text, 'expense'), description: desc })
    } else {
      // Sem preposição nenhuma no meio: "paguei o aluguel 900". Exige que o
      // substantivo seja de uma categoria conhecida — é o que separa isto de
      // um número solto que ninguém sabe o que é.
      // Dois itens com "e" ("comprei pão e leite 18") são um gasto só: sem o
      // "e" a frase caía na ajuda genérica.
      const nuRe = new RegExp(String.raw`(?:gastei|paguei|comprei|torrei)\s+(?:mais\s+)?(?:o|a|os|as|um|uma|meu|minha)?\s*([a-zà-úçãõ][\wçãõáéíóúâê]*(?:\s+(?:e\s+)?[a-zà-úçãõ][\wçãõáéíóúâê]*)?)\s+(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*$`, 'i')
      // "Paguei a taxa DA 99": o número é a plataforma, não o valor.
      const nu = /\b(?:d[ao]|n[ao]|pel[ao]|via)\s+99\s*$/i.test(text) ? null : text.match(nuRe)
      const cat = nu ? guessCategory(nu[1], 'expense') : undefined
      if (nu && cat) {
        actions.push({ kind: 'expense', amount: parseNum(nu[2]), category: cat, description: cleanDescription(nu[1]) })
      }
    }
  }

  // itens enumerados após o verbo, nas duas ordens:
  // "gastei 20 de pedágio e 40 de gasolina, 15 de lanche"
  // "comprei cimento por 190 e depois areia por 150"
  if (/(gastei|paguei|comprei|torrei|coloquei|botei|\bdei\b)/.test(text) && !m) {
    // `,(?!\d)` é essencial: sem isso a vírgula decimal de "1.234,56" era lida
    // como separador de itens e inventava uma segunda despesa de R$ 56.
    const sep = String.raw`(?:\se\s|,(?!\d)|;|\s(?:${CONNECTOR}))`
    // "Paguei 100 pro João E 50 PRA MARIA": quem recebeu também é item. Só
    // "de/no/em" eram lidos, e os R$ 50 ficavam sem ação.
    const enumRe = new RegExp(String.raw`${sep}\s*(?:mais\s+)?(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:de|com|no|na|em|pra|pro|para)\s+(?!(?:hoje|ontem|amanh[ãa]|semana|m[êe]s|dia)\b)([a-zà-úçãõ]+(?:\s+(?:d[aeo]s?\s+(?!(?:hoje|ontem|anteontem|manh[ãa]|tarde|noite|semana|m[êe]s|dia)\b))?[a-zà-úçãõ]+)?)`, 'gi')
    // "12,50 de pedágio na ida e 12,50 NA VOLTA": o trecho é o mesmo gasto do
    // outro sentido, não uma despesa "Volta" em Outros.
    const itemDeGasto = (rawDesc: string, amount: number): ParsedAction => {
      const anterior = /^(?:ida|volta)$/i.test(rawDesc)
        ? [...actions].reverse().find(a => a.kind === 'expense') as Extract<ParsedAction, { kind: 'expense' }> | undefined : undefined
      if (!anterior) return { kind: 'expense', amount, category: guessCategory(rawDesc, 'expense'), description: cleanDescription(rawDesc) }
      const base = (anterior.description || '').replace(/\s+n[ao]\s+(?:ida|volta)$/i, '')
      return { kind: 'expense', amount, category: anterior.category, description: base ? `${base} na ${rawDesc.toLowerCase()}` : cleanDescription(rawDesc) }
    }
    for (const mm of text.matchAll(enumRe)) {
      const rawDesc = mm[2].trim()
      const amount = parseNum(mm[1])
      const isFuel = /gasolina|etanol|alcool|álcool|diesel|combust/.test(rawDesc)
      if (isFuel) {
        if (!abasteceu) actions.push({ kind: 'fuel', amount })
      } else {
        actions.push(itemDeGasto(rawDesc, amount))
      }
    }
    // "Gastei 90 gasolina E 60 LAVAGEM": valor e item sem preposição. Só item
    // que o app reconhece como gasto — "e 60 reais" e "e 2 horas" não entram.
    const enumNuRe = new RegExp(String.raw`${sep}\s*(?:mais\s+)?(?:r\$)?\s*${NUM}\s*${MOEDA}?\s+(?!(?:de|com|no|na|em|pra|pro|para|reais|real|horas?|km|litros?|viagens|corridas|hoje|ontem)\b)([a-zà-úçãõ]{3,}(?:\s+[a-zà-úçãõ]+)?)`, 'gi')
    for (const mm of text.matchAll(enumNuRe)) {
      const rawDesc = mm[2].trim()
      const amount = parseNum(mm[1])
      if (!(amount > 0) || actions.some(a => (a as any).amount === amount)) continue
      const isFuel = /gasolina|etanol|alcool|álcool|diesel|combust/.test(rawDesc)
      const cat = guessCategory(rawDesc, 'expense')
      if (isFuel) { if (!abasteceu) actions.push({ kind: 'fuel', amount }) }
      else if (cat && cat !== 'outros-out') actions.push({ kind: 'expense', amount, category: cat, description: cleanDescription(rawDesc) })
    }
    // Itens JUSTAPOSTOS, sem conector nenhum: "paguei 320 de luz 180 de agua".
    // É como se lê a conta de casa em voz alta, e o separador simplesmente não
    // existe. A trava é a mesma dos itens enumerados — o valor precisa vir
    // seguido de preposição e substantivo —, e a varredura começa depois do
    // primeiro gasto, que já foi lido acima.
    if (e) {
      const desde = (e.index || 0) + e[0].length
      const juxRe = new RegExp(String.raw`(?:^|\s)(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:de|com|no|na|em)\s+([a-zà-úçãõ]+(?:\s+(?:d[aeo]s?\s+(?!(?:hoje|ontem|anteontem|manh[ãa]|tarde|noite|semana|m[êe]s|dia)\b))?[a-zà-úçãõ]+)?)`, 'gi')
      for (const jx of text.slice(desde).matchAll(juxRe)) {
        const rawDesc = jx[2].trim()
        const amount = parseNum(jx[1])
        if (!(amount > 0) || DESC_STOPWORDS.has(rawDesc)) continue
        const isFuel = /gasolina|etanol|alcool|álcool|diesel|combust/.test(rawDesc)
        if (isFuel) {
          if (!abasteceu) actions.push({ kind: 'fuel', amount })
        } else {
          actions.push(itemDeGasto(rawDesc, amount))
        }
      }
    }

    // Valor enumerado SEM descrição própria: "gastei 20 e 30" são dois gastos.
    // O segundo valor virava a descrição do primeiro e o dinheiro sumia. O
    // lookahead é a trava: o valor precisa terminar a frase ou ser seguido de
    // outro separador — se vier "30 na farmácia", quem cuida é o regex acima.
    const enumBareRe = new RegExp(String.raw`${sep}\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?=$|\se\s|,(?!\d)|;)`, 'gi')
    for (const mm of text.matchAll(enumBareRe)) {
      const amount = parseNum(mm[1])
      if (!(amount > 0)) continue
      if (actions.some(a => (a as any).amount === amount)) continue
      actions.push({ kind: 'expense', amount, category: guessCategory(text, 'expense') })
    }

    const enumInvRe = new RegExp(String.raw`${sep}\s*([a-zà-úçãõ][\wçãõáéíóúâê]*(?:\s+[\wçãõáéíóúâê]+)?)\s+(?:por|a|custou)\s*(?:r\$)?\s*${NUM}`, 'gi')
    for (const mm of text.matchAll(enumInvRe)) {
      const rawDesc = mm[1].trim()
      if (DESC_STOPWORDS.has(rawDesc)) continue
      actions.push({ kind: 'expense', amount: parseNum(mm[2]), category: guessCategory(rawDesc, 'expense'), description: cleanDescription(rawDesc) })
    }
  }

  // despesa implícita em frase de abastecimento com "gastei X de gasolina" já coberta acima;
  // se detectamos fuel sem valor mas há "gastei X", funde
  const fuelIdx = actions.findIndex(a => a.kind === 'fuel' && !(a as any).amount)
  const expIdx = actions.findIndex(a => a.kind === 'expense' && /gasolina|combust|etanol|alcool/.test((a as any).description || ''))
  if (fuelIdx >= 0 && expIdx >= 0) {
    ;(actions[fuelIdx] as any).amount = (actions[expIdx] as any).amount
    actions.splice(expIdx, 1)
  }

  // ----- correção de trabalho: "retira 100km rodados", "diminui 80 km dos rodados hoje", "tira 2 viagens"
  const kmSubM = text.match(new RegExp(String.raw`(?:${WORK_SUB_VERBS})\s+(?:os|as)?\s*${NUM}\s*(?:km|quil[oô]metros?)`, 'i'))
  const tripsSubM = text.match(new RegExp(String.raw`(?:${WORK_SUB_VERBS})\s+(?:as|os)?\s*${NUM}\s*(?:viagens|corridas)`, 'i'))
  const hoursSubM = text.match(new RegExp(String.raw`(?:${WORK_SUB_VERBS})\s+(?:as)?\s*${NUM}\s*(?:horas?|h)\b`, 'i'))
  if (kmSubM || tripsSubM || hoursSubM) {
    actions.push({
      kind: 'work',
      km: kmSubM ? -parseNum(kmSubM[1]) : undefined,
      trips: tripsSubM ? -parseNum(tripsSubM[1]) : undefined,
      hours: hoursSubM ? -parseNum(hoursSubM[1]) : undefined,
    })
  }

  // ----- trabalho: "rodei 120 km", "fiz 14 viagens", "trabalhei 8 horas"
  // (não confundir "faz 8 km/litro" — consumo — com distância rodada)
  const kmConsumo = /km\s*(?:\/\s*l\b|\/\s*litro|\s+l\b|\s+litro|\s+por\s+litro)/.test(text)
  // A borda de palavra é obrigatória: "mANDEI 200 pra meta" casava "andei 200" e,
  // no perfil motorista, virava 200 km rodados.
  // "Rodei 8 HORAS" é jornada: o número seguido de hora não é distância (virava
  // 8 km). A trava de dígito impede o recuo que leria "12 horas" como 1 km.
  const kmM = kmConsumo ? null : text.match(new RegExp(String.raw`\b(?:rodei|andei|dirigi|percorri|consegui\s+rodar)\s*(?:mais\s+)?${NUM}(?![\d.,]|\s*(?:horas?|hrs?|h|reais?|contos?|corridas?|viagens?|litros?)\b)\s*(?:${WORK_KM})?`, 'i'))
    // "Rodei 8h E 150 KM", "fiz 12 corridas E 40 KM": a distância vem depois
    // da outra medida, com a unidade dita.
    || (/\b(?:rodei|andei|dirigi|percorri)\b|\b\d+\s+(?:corridas|viagens)\b/i.test(text)
      ? text.match(new RegExp(String.raw`(?<![\wÀ-ÿ])(?:e|com)\s+${NUM}\s*${WORK_KM}`, 'i')) : null)
    // "Foram 80 km", "ganhei 250 EM 120 km": a distância do dia ao lado do
    // ganho. Sem verbo de rodar, ela sumia do resumo misto.
    || (!/hod[oô]metro|od[oô]metro|\bpainel\b|\bmarcador\b|\b(?:estou|t[oô]|t[aá]|est[aá])\s+(?:\p{L}+\s+)?com\s+\d|\bpassageir|\bpaguei\b/iu.test(text)
      ? [...text.matchAll(new RegExp(String.raw`(?:^|\s)(?:foram|deu|deram|em|com|por)\s+${NUM}\s*(?:km|quil[oô]metros?)(?![\wÀ-ÿ/])(?!\s*(?:por|\/)\s*(?:l|litro)\b)(?!\s+(?:de\s+)?(?:dist[âa]ncia|at[ée]|pra|para|rodados)\b)`, 'gi'))]
        .find(x => parseNum(x[1]) > 0 && parseNum(x[1]) <= 1500) || null : null)
    // Relato telegráfico do turno: "hj 190km 10h 22 corridas", "rodei 10h,
    // 190km". A unidade dita e o contexto de turno bastam; sem esta leitura a
    // distância sumia inteira do lançamento. Hodômetro e consumo ficam fora, e
    // um número de hodômetro (milhares de km) nunca é distância do dia.
    || (TURNO_DITO.test(text) && !/hod[oô]metro|od[oô]metro|\bpainel\b|\bmarcador\b|\b(?:estou|t[oô]|t[aá]|est[aá])\s+com\s+\d|\bpassageir|\bpaguei\b/i.test(text)
      && !WORK_RETURN.test(text) && !NAMED_RETURN_DISTANCE.test(text) && !DECLARED_WORK_DISTANCE.test(text)
      ? (([...text.matchAll(new RegExp(String.raw`(?<![\d.,])${NUM}\s*(km|quil[oô]metros?)(?![\wÀ-ÿ/])(?!\s*(?:por|\/)\s*(?:l|litro)\b)`, 'gi'))]
        .find(x => parseNum(x[1]) > 0 && parseNum(x[1]) <= 1500)) || null) : null)
  const tripsM = text.match(new RegExp(String.raw`(?:fiz|realizei|completei)?\s*${NUM}\s*(?:viagens|corridas)`, 'i'))
  // "Rodei UMAS 10 horas", "fechei 8h DE VOLANTE": a aproximação e o fechamento
  // do turno também dizem a jornada. Sem eles, as horas sumiam da proposta.
  const hoursM = text.match(new RegExp(String.raw`\b(?:trabalhei|fiquei|rodei(?:\s+por)?)\s*(?:(?:tipo\s+)?(?:umas|uns|quase|cerca\s+de|mais\s+ou\s+menos|s[óo]|apenas)\s+)?${NUM}\s*(?:horas?|hrs?|h)\b`, 'i'))
    || text.match(new RegExp(String.raw`\b(?:fechei|completei|fiz)\s+(?:(?:umas|uns|quase)\s+)?${NUM}\s*(?:horas?|hrs?|h)\s+(?:de|n[oa])\s+(?:volante|rua|trabalho|corrida)\b`, 'i'))
    // "Rodei 150 km E 8 HORAS", "fiz 5 corridas E 3 HORAS": a jornada depois.
    || (/\b(?:rodei|trabalhei)\b|\b\d+\s+(?:corridas|viagens)\b/i.test(text) ? text.match(new RegExp(String.raw`\be\s+${NUM}\s*(?:horas?|hrs?|h)\b`, 'i')) : null)
    // Ditado telegráfico com a quantidade de corridas: "fiz 18 corridas 420
    // reais 9 horas". Sem conector nenhum, as horas se perdiam.
    || (/\b\d+\s+(?:corridas|viagens)\b/i.test(text) ? text.match(new RegExp(String.raw`(?<![\d.,])${NUM}\s*(?:horas|hrs?)\b`, 'i')) : null)
    || text.match(new RegExp(String.raw`${NUM}\s*horas?\s*(?:online|trabalhad)`, 'i'))
    // "190km 10h", "10 horas e 190 km": com a distância dita, o número com
    // "h" é a jornada — exceto hora de relógio ("às 10h", "até 22h").
    || (/\d\s*(?:km|quil[oô]metros?)(?![\wÀ-ÿ])/i.test(text)
      ? text.match(new RegExp(String.raw`(?<![\d.,])(?<!\b(?:as|às|das|ate|até|pelas|desde|a\s+partir\s+das)\s+)${NUM}\s*(?:horas?|hrs?|h)\b`, 'i')) : null)
    // Jornada como o motorista fala: "8 horas na rua", "10 horas rodando".
    || text.match(new RegExp(String.raw`${NUM}\s*(?:horas?|hrs?|h)\s+(?:na\s+rua|de\s+rua|rodando|na\s+ativa|no\s+corre|na\s+labuta|no\s+trampo|trabalhando|de\s+trabalho)`, 'i'))
    // "rodei 200 km EM 10 HORAS" — a jornada vinha junto da distância e se
    // perdia inteira, porque nenhum dos padrões acima cobre "em N horas".
    || text.match(new RegExp(String.raw`(?:km|quil[oô]metros?|viagens|corridas)\s*(?:em|durante)\s*${NUM}\s*(?:horas?|hrs?|h)\b`, 'i'))
    // "Fiz 450 EM 12 HORAS": o resultado do dia e a jornada na mesma frase.
    // A plataforma pode vir no meio: "fiz 200 NA UBER em 5 horas".
    || text.match(new RegExp(String.raw`\b(?:fiz|ganhei|faturei|tirei)\s+(?:r\$\s*)?\d+(?:[.,]\d+)?\s*(?:reais\s*)?(?:(?:n[ao]|pel[ao]|d[ao])\s+(?:uber|99|indrive|indriver)\s+)?(?:em|durante)\s*${NUM}\s*(?:horas?|hrs?|h)\b`, 'i'))
    // "Fiz 200 TRABALHANDO 5 horas": o gerúndio antes da jornada.
    || text.match(new RegExp(String.raw`\b(?:trabalhando|rodando|dirigindo)\s+(?:por\s+)?${NUM}\s*(?:horas?|hrs?|h)\b`, 'i'))

  const hours = duration.minutes ? duration.minutes / 60 : hoursM ? parseNum(hoursM[1]) : undefined
  const km = distanceWorked(text, kmM)
  const kmIsMaint = m && m[3] // km da manutenção
  if ((km && !kmIsMaint && !kmSubM) || (tripsM && !tripsSubM) || (hours !== undefined && !hoursSubM)) {
    actions.push({
      kind: 'work',
      km: !kmIsMaint && !kmSubM ? km : undefined,
      trips: tripsM && !tripsSubM ? parseNum(tripsM[1]) : undefined,
      hours: hoursSubM ? undefined : hours,
    })
  }

  // Último recurso: nem verbo, nem preposição, só o item e o preço.
  if (!actions.length) actions.push(...parseSemVerbo(text))

  // "Abasteci 100 de ETANOL": o tipo dito acompanha o abastecimento. Gasolina é
  // o padrão e não é anotada; dois tipos na frase não se pareiam aqui.
  // `\b` não casa antes de "á" (regra 67): "100 de álcool" ficava sem tipo.
  const TIPO = /(?<![\wÀ-ÿ])(gasolina|etanol|[áa]lcool|diesel|gnv)(?![\wÀ-ÿ])/gi
  const nomeDoTipo = (raw: string) => {
    const t = raw.toLowerCase().replace(/^[áa]lcool$/, 'etanol')
    return t === 'gnv' ? 'GNV' : t.charAt(0).toUpperCase() + t.slice(1)
  }
  const tiposDitos = [...new Set([...text.matchAll(TIPO)].map(m => nomeDoTipo(m[1])))]
  if (tiposDitos.length === 1 && tiposDitos[0] !== 'Gasolina') {
    for (const a of actions) if (a.kind === 'fuel' && !(a as any).fuelType) (a as any).fuelType = tiposDitos[0]
  } else if (tiposDitos.length > 1) {
    // "100 de ÁLCOOL e 50 de GASOLINA": cada tipo fica com o valor que o
    // antecede, até o próximo número. Sem par claro, nada é anotado.
    const numeros = [...text.matchAll(/\d+(?:[.,]\d+)*/g)]
    for (const a of actions) {
      if (a.kind !== 'fuel' || (a as any).fuelType || !a.amount) continue
      const idx = numeros.findIndex(n => parseNum(n[0]) === a.amount)
      if (idx < 0 || numeros.filter(n => parseNum(n[0]) === a.amount).length > 1) continue
      const fim = numeros[idx + 1]?.index ?? text.length
      const trecho = text.slice(numeros[idx].index, fim)
      const tipos = [...trecho.matchAll(TIPO)].map(m => nomeDoTipo(m[1]))
      if (tipos.length === 1 && tipos[0] !== 'Gasolina') (a as any).fuelType = tipos[0]
    }
  }

  // "Abasteci 98,76 COM 220.345 KM": no abastecimento, o "com N km" de cinco
  // dígitos ou "N mil km" é o hodômetro. Ficava fora da proposta.
  const abastecimento = actions.find(a => a.kind === 'fuel' && !(a as any).odometer) as Extract<ParsedAction, { kind: 'fuel' }> | undefined
  if (abastecimento) {
    const odo = text.match(/\bcom\s+(\d{1,3}(?:\.\d{3})+|\d{5,}|\d+(?:[.,]\d+)?\s*mil)\s*(?:km|quil[oô]metros?)(?![\p{L}\p{M}])/iu)
    const valor = odo ? parseKmValue(odo[1]) : NaN
    if (valor >= 1000) abastecimento.odometer = valor
  }

  // "30 de lanche E 20 DE ÁGUA": com comida ao lado, a água é a de beber, não
  // a conta. Ia para Casa.
  if (actions.some(a => a.kind === 'expense' && a.category === 'alimentacao')) {
    for (const a of actions) {
      if (a.kind === 'expense' && a.category === 'casa' && /^[áa]gua$/i.test(a.description || '')) a.category = 'alimentacao'
    }
  }

  // dedupe: receita detectada dentro de frase de meta
  return actions
}

/**
 * "Almoço 25", "25 no almoço", "lanche 15 e café 5".
 *
 * É como se anota gasto no bloquinho: item e preço, sem verbo nenhum. Só entra
 * quando a frase NÃO tem verbo de comando — os caminhos acima já atenderam quem
 * disse o verbo, e disputar com eles duplicaria o lançamento.
 *
 * A trava contra invenção é a CATEGORIA: o substantivo precisa ser reconhecido
 * por `guessCategory`. "Hoje 250" e "8 horas" não viram gasto porque "hoje" e
 * "horas" não são categoria de nada.
 */
/**
 * DEPÓSITOS ALÉM DO PRIMEIRO: "guardei 300 na meta da viagem E 200 NA OUTRA".
 *
 * O caminho da meta devolvia a primeira leitura e encerrava a cláusula ali: os
 * R$ 200 nunca eram procurados e sumiam em silêncio — o usuário confirmava 300
 * e achava que tinha guardado 500.
 *
 * Só roda quando um depósito JÁ foi reconhecido (senão "paguei 200 na padaria"
 * viraria meta), e só aceita valor seguido de destino. "A outra" não é nome de
 * meta nenhuma: vai com essa marca e quem resolve é o orquestrador, que tem o
 * estado — uma meta sobrando, é ela; mais de uma, pergunta.
 */
export const META_OUTRA = 'outra'

/** Quando e como, ditos depois do valor de um depósito. O fim é lookahead porque `\b` não vê o "ã". */
const TEMPO_NO_NOME = /\b(?:(?:essa|esta|nessa|nesta)\s+semana|(?:esse|este|nesse|neste)\s+m[eê]s|hoje(?:\s+cedo)?|cedo|agora|de\s+novo|novamente|de\s+(?:manh[ãa]|tarde|noite)|(?:mais\s+)?uma\s+vez)(?![\wà-ú])/gi

function outrosDepositos(text: string, actions: ParsedAction[]): void {
  const re = new RegExp(
    String.raw`(?:\se\s|,(?!\d)|;)\s*(?:r\$)?\s*${NUM}\s*${MOEDA}?\s*(?:na|no|pra|pro|para|em)\s+(?:a\s+|o\s+|minha\s+|meu\s+)?(?:met[ao]\s+(?:d[aoe]\s+)?)?([a-zà-úçãõ][\wçãõáéíóúâê]*)`,
    'gi',
  )
  for (const m of text.matchAll(re)) {
    const amount = parseNum(m[1])
    if (!(amount > 0)) continue
    if (actions.some(a => Math.abs(((a as any).amount ?? 0) - amount) < 0.005)) continue
    const nome = m[2].toLowerCase()
    if (/^(?:outra|outro)$/.test(nome)) actions.push({ kind: 'goal-deposit', amount, name: META_OUTRA } as ParsedAction)
    else if (!DESC_STOPWORDS.has(nome)) actions.push({ kind: 'goal-deposit', amount, name: nome } as ParsedAction)
  }
}

function parseSemVerbo(text: string): ParsedAction[] {
  if (new RegExp(String.raw`\b(?:${COMMAND_VERBS.join('|')})\b`, 'i').test(text)) return []
  // Perguntar quanto PODE gastar não é dizer que gastou. Sem esta guarda,
  // "posso gastar 50 no mercado?" virava uma despesa de 50 — o verbo está no
  // infinitivo, então nenhuma das listas de comando o barrava.
  if (PERGUNTA_EM_QUALQUER_LUGAR.test(text)
    || /^\s*(?:como|posso|poderia|devo|preciso|vale|d[áa]\s+pra|d[áa]\s+para|ser[áa]|tem\s+como)\b/i.test(text)) return []
  // Orçamento, cotação e preço no PRESENTE não são dinheiro que saiu: "o
  // mecânico me deu um orçamento de 500", "o pneu tá 400 na loja", "cobra 500
  // pra trocar". Sem verbo de pagar, nada disso é lançamento.
  // "A conta de água VEIO 95": a conta chegou, não foi paga — e pago ou não
  // é o usuário quem diz.
  if (/(?<![\wÀ-ÿ])(?:veio|vieram|chegou|chegaram|vem|vai\s+vir)(?![\wÀ-ÿ])/i.test(text)
    || /or[çc]amento|cota[çc][ãa]o|\bpre[çc]os?\b/i.test(text)
    || /(?<![\wÀ-ÿ])(?:t[áa]|est[áa]|custa|custam|cobra|cobram|fica|ficaria|sairia|custaria|cobraria|vale)(?![\wÀ-ÿ])/i.test(text)) return []

  const out: ParsedAction[] = []
  // `,(?!\d)` preserva a vírgula decimal: "1.234,56" é um valor, não dois itens.
  for (const trecho of text.split(/\s+e\s+|,(?!\d)|;/)) {
    const t = trecho.trim()
    if (!t) continue
    // "Taxa DA 99 1 real": o 99 depois de preposição é a plataforma.
    const vm = [...t.matchAll(new RegExp(String.raw`(?:r\$)?\s*${NUM}\s*${MOEDA}?`, 'gi'))]
      .find(m => !(m[1] === '99' && /(?:\b(?:d[ao]|n[ao]|pel[ao]|via|app|aplicativo|plataforma)\s*)$/i.test(t.slice(0, m.index || 0))))
    if (!vm) continue
    const amount = parseNum(vm[1])
    if (!(amount > 0)) continue
    // Número com unidade é quantidade, não preço.
    const depois = t.slice((vm.index || 0) + vm[0].length)
    if (new RegExp(`^${UNIT_AFTER}`, 'i').test(depois)) continue

    const nome = (t.slice(0, vm.index || 0) + ' ' + depois).replace(/\s+/g, ' ').trim()
    const cat = guessCategory(nome, 'expense')
    if (!cat) continue
    out.push({ kind: 'expense', amount, category: cat, description: cleanDescription(nome) })
  }
  return out
}

/**
 * Resumo detalhado mostrado antes de registrar (14.7): tipo, valor, categoria,
 * origem, data e taxa. O usuário sempre vê exatamente o que será gravado.
 */
export function describeActionDetailed(a: ParsedAction, opts?: { fee?: number; categoryName?: (id: string) => string }): string[] {
  const money = (v: number) => `${fmtBRL(v)}`
  const catName = (id?: string) => (id ? (opts?.categoryName?.(id) || id) : undefined)
  const lines: string[] = []
  switch (a.kind) {
    case 'income':
    case 'expense': {
      lines.push(`${a.kind === 'income' ? 'Receita' : 'Despesa'} de ${money(a.amount)}${a.kind === 'income' && a.reportedNet ? ' · valor informado como líquido' : ''}`)
      const c = catName(a.category)
      if (c) lines.push(`Categoria: ${sentenceCase(c)}`)
      if ((a as any).origin) lines.push(`Origem: ${sentenceCase((a as any).origin)}`)
      if (a.description) lines.push(`Descrição: ${sentenceCase(a.description)}`)
      lines.push('Data: Hoje')
      if (a.kind === 'income' && !a.feeAlreadyWithheld && (a.category === 'corridas' || a.is99)) {
        lines.push('A taxa da 99 só será incluída se você confirmar o saque separadamente.')
      }
      break
    }
    case 'saving':
      lines.push(`Guardar ${money(a.amount)} na reserva`)
      if (a.description) lines.push(`Onde: ${sentenceCase(a.description)}`)
      lines.push('Data: Hoje')
      lines.push('Não conta como despesa.')
      break
    case 'card-purchase': {
      const per = a.total / Math.max(a.installments, 1)
      lines.push(`Compra parcelada${a.description ? `: ${sentenceCase(a.description)}` : ''}`)
      lines.push(`Valor total: ${money(a.total)}`)
      lines.push(`Parcelas: ${a.installments}x de ${money(per)}`)
      lines.push(`Cartão: ${a.cardName || 'não informado (registra sem cartão)'}`)
      if (a.date) lines.push(`Data da compra: ${a.date.split('-').reverse().join('/')}`)
      lines.push(`1º vencimento: ${a.firstDueDate ? a.firstDueDate.split('-').reverse().join('/') : 'próxima fatura'}`)
      const c = catName(a.category)
      if (c) lines.push(`Categoria: ${sentenceCase(c)}`)
      lines.push(`Impacto: ${money(per)} por mês nas próximas ${a.installments} fatura(s).`)
      break
    }
    case 'financed-cash-inflow': {
      const per = a.total / Math.max(a.installments, 1)
      lines.push('Entrada financiada pelo cartão')
      lines.push(`Recebido agora: ${money(a.netReceived)}`)
      lines.push(`Dívida no cartão: ${money(a.total)}`)
      lines.push(`Custo da operação: ${money(Math.max(a.total - a.netReceived, 0))}`)
      lines.push(`Parcelas: ${a.installments}x de ${money(per)}`)
      if (a.cardName) lines.push(`Cartão: ${a.cardName}`)
      lines.push('Não é receita nem lucro — seu patrimônio não aumenta.')
      break
    }
    case 'card-payment':
      lines.push('Pagamento de fatura')
      lines.push(`Cartão: ${a.cardName || 'não informado'}`)
      if (a.referenceMonth) lines.push(`Mês de vencimento: ${a.referenceMonth.split('-').reverse().join('/')}`)
      if (a.date) lines.push(`Data do pagamento: ${a.date.split('-').reverse().join('/')}`)
      lines.push(a.amount ? `Valor: ${money(a.amount)} (pagamento parcial se for menor que a fatura)`
        : a.expectedPending !== undefined ? `Valor: ${money(a.expectedPending)} (todo o pendente da fatura)` : 'Valor: todo o pendente da fatura')
      lines.push('Não gera despesa nova — as compras já foram contadas como parcelas.')
      break
    case 'card-charge':
      lines.push(`Assinatura${a.description ? `: ${sentenceCase(a.description)}` : ''}`)
      lines.push(`Valor: ${money(a.amount)} por mês`)
      lines.push(`Cartão: ${a.cardName || 'não informado'}`)
      lines.push('Recorrente até você cancelar — não é parcelamento.')
      break
    default:
      lines.push(describeAction(a))
  }
  return lines
}

/**
 * Linha da proposta que o usuário confere antes de gravar. A categoria sai
 * pelo NOME: o id ("outros-out", "alimentacao") é detalhe interno, e o de uma
 * categoria criada pelo usuário é aleatório.
 */

function prazoDaMetaTexto(months?: number): string {
  if (!months) return ''
  if (months < 11.5) return ` em ${Math.max(1, Math.round(months))} ${Math.round(months) === 1 ? 'mês' : 'meses'}`
  return ` até ${monthYearLabel(goalDeadlineFromMonths(todayISO(), months))}`
}

export function describeAction(a: ParsedAction, categoryName?: (id: string) => string | undefined): string {
  const cat = (id?: string) => id
    ? ` (${categoryName?.(id) || DEFAULT_CATEGORIES.find(c => c.id === id)?.name || id})` : ''
  switch (a.kind) {
    case 'income': {
      // De ONDE veio é o que se confere: "(Aluguéis)" não diz que foi a Casa 2.
      // A descrição só entra quando diz algo que a categoria e a origem não dizem.
      const nomeCat = normalizeName(categoryName?.(a.category || '') || DEFAULT_CATEGORIES.find(c => c.id === a.category)?.name)
      const extra = [a.origin, a.description]
        .filter((x, i, xs): x is string => !!x?.trim() && xs.findIndex(y => normalizeName(y) === normalizeName(x)) === i
          && !nomeCat.startsWith(normalizeName(x).replace(/s$/, '')))
      return `Receita de ${fmtBRL(a.amount)}${cat(a.category)}${extra.length ? ` — ${extra.map(x => sentenceCase(x)).join(' · ')}` : ''}${a.is99 ? ' — plataforma 99' : ''}${a.reportedNet ? ' · valor informado como líquido' : ''}`
    }
    case 'expense': return `Despesa de ${fmtBRL(a.amount)}${cat(a.category)}${a.description ? ` — ${a.description}` : ''}`
    // Sem este caso o `switch` caía fora e a linha da proposta virava "undefined".
    case 'saving': return `Guardar ${fmtBRL(a.amount)} na reserva${a.description ? ` — ${a.description}` : ''}`
    case 'work': {
      // A proposta escrevia "1 viagens". É o texto que o usuário lê para
      // conferir antes de gravar — concordância errada ali passa desleixo.
      const viagem = (n: number) => `${n} ${n === 1 ? 'viagem' : 'viagens'}`
      const parts = []
      if (a.km) parts.push(a.km > 0 ? `${fmtNum(a.km, 3)} km` : `${fmtNum(Math.abs(a.km), 3)} km removidos`)
      if (a.trips) {
        parts.push(a.trips > 0
          ? viagem(a.trips)
          : `${viagem(Math.abs(a.trips))} ${Math.abs(a.trips) === 1 ? 'removida' : 'removidas'}`)
      }
      if (a.hours) {
        parts.push(`${fmtHours(Math.abs(a.hours))} ${a.hours > 0 ? 'de trabalho' : 'de trabalho removidos'}`)
      }
      return `Trabalho: ${parts.join(', ')}`
    }
    case 'fuel': return `Abastecimento${a.amount ? ` de ${fmtBRL(a.amount)}` : ''}${a.liters ? ` (${fmtNum(a.liters)} L)` : ''}${a.fuelType ? ` · ${a.fuelType.toLowerCase()}` : ''}${a.odometer ? ` · hodômetro ${a.odometer.toLocaleString('pt-BR')} km` : ''}`
    case 'odometer': return `Hodômetro atual: ${a.value.toLocaleString('pt-BR')} km`
    // O intervalo aparece na proposta porque é ele que faz o lembrete de troca
    // existir — confirmar sem ver isso esconde metade do que foi entendido.
    case 'maintenance': return `Manutenção: ${a.item} — ${fmtBRL(a.cost)}${a.km ? ` aos ${a.km.toLocaleString('pt-BR')} km` : ''}${a.lifeKm ? ` · troca a cada ${a.lifeKm.toLocaleString('pt-BR')} km` : ''}`
    // Prazo de um ano ou mais sai como DATA: "até dezembro de 2040" virava
    // "em 171 meses", e a pessoa tinha que fazer a conta para conferir.
    case 'goal': return `Meta: ${a.name} — R$ ${a.target.toLocaleString('pt-BR')}${prazoDaMetaTexto(a.months)}`
    case 'goal-update': return `Alterar meta${a.name ? ` "${a.name}"` : ''}${a.target ? ` para R$ ${a.target.toLocaleString('pt-BR')}` : ''}${a.months ? `${a.target ? ',' : ''} prazo${prazoDaMetaTexto(a.months)}` : ''}`
    case 'goal-deposit': return `Guardar ${fmtBRL(a.amount)}${a.name ? ` na meta "${a.name}"` : ' na meta'}`
    case 'balance': return `Saldo em conta: ${fmtBRL(a.amount)}`
    case 'card-purchase':
      // No meio da frase, a descrição vai em minúscula (regra 13): "Compra de
      // celular", nunca "Compra de Celular". Sigla e marca ficam como estão.
      return `Compra${a.description ? ` de ${noMeioDaFrase(a.description)}` : ''} de ${fmtBRL(a.total)} em ${a.installments}x${a.cardName ? ` no ${a.cardName}` : ''}`
    case 'financed-cash-inflow':
      return `Entrada financiada: recebeu ${fmtBRL(a.netReceived)} e deve ${fmtBRL(a.total)} em ${a.installments}x`
    case 'card-payment':
      return `Pagar fatura${a.cardName ? ` do ${a.cardName}` : ''}${a.referenceMonth ? ` de ${a.referenceMonth.split('-').reverse().join('/')}` : ''}${a.amount ? ` — ${fmtBRL(a.amount)}`
        : a.expectedPending !== undefined ? ` — ${fmtBRL(a.expectedPending)} (todo o pendente)` : ' (valor pendente)'}`
    case 'card-charge':
      return `Assinatura${a.description ? ` ${a.description}` : ''} de ${fmtBRL(a.amount)}/mês${a.cardName ? ` no ${a.cardName}` : ''}`
    case 'reset': return 'Apagar TODOS os dados do app'
    case 'undo-batch': return 'Desfazer o último registro do assistente'
    case 'edit-work-hours': return `Corrigir horas trabalhadas de ${fmtNum(a.expectedHours, 3)}h para ${fmtNum(a.hours, 3)}h`
    case 'edit-work-measure': return a.km !== undefined
      ? `Corrigir km da jornada de ${fmtNum(a.expectedKm ?? 0)} km para ${fmtNum(a.km)} km`
      : `Corrigir viagens da jornada de ${fmtNum(a.expectedTrips ?? 0)} para ${fmtNum(a.trips ?? 0)}`
    case 'edit-transaction': return 'Corrigir um lançamento já salvo'
    case 'recurring-confirm': {
      const venc = /^\d{4}-\d{2}-\d{2}$/.test(a.occurrenceDate || '') ? a.occurrenceDate.split('-').reverse().join('/') : ''
      const title = a.transactionId ? 'Vincular lançamento existente à conta fixa' : 'Confirmar pagamento da conta fixa'
      return `${title}${a.description ? ` "${a.description}"` : ''}${a.amount ? ` — ${fmtBRL(a.amount)}` : ' (valor cadastrado)'}${venc ? ` · vencimento ${venc}` : ''}`
    }
  }
}
