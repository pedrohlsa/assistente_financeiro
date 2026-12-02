import type { AppState, ParsedAction } from '../models/types'
import { cardInvoice, currentInvoice } from '../services/cards'
import { segment } from './clauses'
import { brDate, findDate } from './dates'
import { readCardPurchaseDue } from './cardPurchaseDue'
import { fmtBRL, monthKey, parseMoney } from '../utils/format'
import { normalizeNumberWords, wordsToNumber } from './numbers'
import { parseFutureMonth, parsePeriod } from './query/period'
import { normalizeName, sentenceCase } from '../utils/text'

const NAME_END = '(?![\\p{L}\\p{M}\\d])'
const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const CARD_PREFIX = String.raw`(?<![\p{L}\p{M}])(?:no|na|pelo|pela)\s+`
const INSTALLMENT = /(?<![\p{L}\d])(?:em\s+\d{1,3}\s*(?:vezes|parcelas)|\d{1,3}\s*x)(?![\p{L}\d])/iu
const CREDIT = /(?<![\p{L}])(?:no|pelo)\s+(?:cart[ãa]o|cr[ée]dito)(?![\p{L}])/iu
const NEXT_STATEMENT = /;|[!?]|\.\s+|\s+e\s+(?=(?:recebi|paguei|comprei|passei|gastei|torrei)\b)/i
const CASH_PAYMENT = /(?<![\p{L}])(?:pix|d[ée]bito|dinheiro|fatura)(?![\p{L}])/iu

/** Prefere o nome completo no mesmo ponto da frase, mesmo com cartões parecidos. */
export function spokenPurchaseCardName(text: string, names: string[]): string | undefined {
  const normalized = normalizeName(text)
  const matches = names.flatMap(name => {
    const key = escape(normalizeName(name))
    const literal = new RegExp(CARD_PREFIX + key + NAME_END, 'u').exec(normalized)
    if (literal) return [{ name, match: literal, literal: true }]
    const alias = new RegExp(CARD_PREFIX + String.raw`cartao\s+(?:d[aeo]\s+)?` + key + NAME_END, 'u').exec(normalized)
    return alias ? [{ name, match: alias, literal: false }] : []
  }).sort((a, b) => a.match.index - b.match.index || b.match[0].length - a.match[0].length || Number(b.literal) - Number(a.literal))
  return matches[0]?.name
}

/** Verbos de gasto com crédito e parcelamento explícitos seguem o leitor de compras. */
export function normalizeInstallmentSpend(text: string, names: string[]): string {
  const first = text.split(NEXT_STATEMENT)[0]
  if (text.trim().endsWith('?') || CASH_PAYMENT.test(first) || !INSTALLMENT.test(first)
    || !(CREDIT.test(first) || spokenPurchaseCardName(first, names))) return text
  return text.replace(/^(\s*(?:(?:eu|j[áa]|hoje|hj|ontem|anteontem)\s+)*)(?:gastei|torrei)\b(?=\s)/i, '$1passei')
}

const MARKET_WORD = String.raw`(?:supermercado|minimercado|hipermercado|mercado|atacad[ãa]o|feira|mercearia|sacol[ãa]o)`
const MARKET = new RegExp(String.raw`(?<![\p{L}])(?:no|na)\s+(${MARKET_WORD}(?![\p{L}])[\p{L}\p{M}'’ -]*?)(?=\s+(?:com\s+vencimento|n[oa]|pel[oa]|d[ao]\s+compra|em|hoje|hj|ontem|anteontem|dia|por|via|foi|deu|ficou|gastei|paguei|comprei|passei|deixei)(?![\p{L}\p{M}])|\s+[rR]\$|\s*\d|[.,;!?]|$)`, 'iu')

export function spokenMarketName(text: string): string | undefined {
  return text.match(MARKET)?.[1].trim()
}

const SPOKEN_DAY = String.raw`(?:hoje|hj|ontem|anteontem)`
const AMOUNT = String.raw`(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais)?`
const SHOPPING = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)fiz\s+(?:(?:o|a|as)\s+)?(mercado|feira|compras?)\s+(?:(?:de|por)\s+)?(${AMOUNT})(?=\s|[.!]|$)(.*)$`, 'iu')
const SHOPPING_PLACE = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)fiz\s+(?:as?\s+)?compras?\s+(.+?)\s+(?:deu|ficou|foi)\s+(${AMOUNT})(?=\s|[.!]|$)(.*)$`, 'iu')
const WEIGHTED = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)comprei\s+(\d+(?:[.,]\d+)*)\s*(kg|quilo[s]?|g|grama[s]?)\s+d[eo]\s+([\p{L}][\p{L}\p{M}'’ -]*?)(?=\s+(?:a|por|e\s+paguei|no|na|${SPOKEN_DAY})\s|\s+${SPOKEN_DAY}$|\s+(?:r\$\s*)?\d|[.!]|$)(.*)$`, 'iu')
const WEIGHT_PRICE = new RegExp(String.raw`^\s+(?:(a|por|e\s+paguei)\s+)?(${AMOUNT})(?:\s+(?:(?:o|por(?:\s+o)?|cada)\s+(kg|quilo[s]?|g|grama[s]?)))?(?=\s|[.!]|$)(.*)$`, 'iu')
const UNPRICED_CONTAINERS = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)comprei\s+\d{1,4}\s+(?:caixas?|pacotes?|garrafas?|latas?|sacos?|bandejas?|unidades?)\s+d[eo]\s+([\p{L}][\p{L}\p{M}'’ -]*)[.!]*$`, 'iu')
const gramUnit = (unit: string) => /^(?:g|gramas?)$/i.test(unit)

/** Peso usa a vírgula como separador decimal, inclusive nos milésimos de kg. */
function weightedPrice(quantity: string, unit: string, price: number, billingUnit: string): number {
  const centsPerUnit = Math.round(price * 100)
  if (!Number.isSafeInteger(centsPerUnit) || centsPerUnit <= 0) return NaN
  const comma = quantity.lastIndexOf(',')
  const dot = quantity.lastIndexOf('.')
  const decimal = comma >= 0 ? comma : dot >= 0 && quantity.length - dot - 1 !== 3 ? dot : -1
  const places = decimal < 0 ? 0 : quantity.length - decimal - 1
  const weight = BigInt(quantity.replace(/[.,]/g, ''))
  const numerator = weight * BigInt(centsPerUnit) * (gramUnit(unit) ? 1n : 1000n)
  const scale = (10n ** BigInt(places)) * (gramUnit(billingUnit) ? 1n : 1000n)
  return Number((numerator * 2n + scale) / (scale * 2n)) / 100
}

const MARKET_FIRST_TOTAL = new RegExp(String.raw`^(n[oa]\s+.+?)\s+(?:foi|foram|deu|ficou)\s+(${AMOUNT})\s+(${SPOKEN_DAY})$`, 'iu')
const MARKET_FIRST_VERB = new RegExp(String.raw`^(?:${SPOKEN_DAY}\s+)?(?:gastei|paguei|comprei)\s+${AMOUNT}\s+`, 'iu')
const MARKET_NEXT_TOTAL = new RegExp(String.raw`^(${AMOUNT})\s+(${SPOKEN_DAY})(?:\s+(n[oa]\s+.+))?$`, 'iu')
const MARKET_NEXT_PLACE = new RegExp(String.raw`^(n[oa]\s+.+?)\s+(${AMOUNT})\s+(${SPOKEN_DAY})$`, 'iu')

function marketOnly(text: string): boolean {
  const name = spokenMarketName(text)
  return !!name && normalizeName(text).replace(/^n[ao]\s+/, '') === normalizeName(name)
}

/** Só completa a elipse quando o segundo trecho diz valor e dia. */
function normalizeDatedMarketPair(text: string): string | undefined {
  const pair = text.replace(/[.!]+$/, '').match(/^(.+?)\s+e\s+(?:mais\s+)?(.+)$/i)
  if (!pair) return undefined
  const [, before, after] = pair
  const first = before.match(MARKET_FIRST_TOTAL)
  const market = first ? (marketOnly(first[1]) ? first[1] : undefined)
    : MARKET_FIRST_VERB.test(before) ? spokenMarketName(before) : undefined
  if (!market) return undefined
  const follow = after.match(MARKET_NEXT_TOTAL)
  const ordered = after.match(MARKET_NEXT_PLACE)
  if (!follow && !ordered) return undefined
  const firstSpend = first ? `gastei ${first[2]} ${market} ${first[3]}` : before
  const nextAmount = follow ? follow[1] : ordered?.[2]
  const nextDay = follow ? follow[2] : ordered?.[3]
  const explicitPlace = follow ? follow[3] : ordered?.[1]
  if (explicitPlace && !marketOnly(explicitPlace)) return undefined
  const place = explicitPlace || (first ? market : `${/^(?:feira|mercearia)/i.test(market) ? 'na' : 'no'} ${market}`)
  return `${firstSpend} e gastei ${nextAmount} ${place} ${nextDay}`
}

const WEIGHT_PURCHASE_LEAD = String.raw`((?:${SPOKEN_DAY}\s+)?comprei\s+)`
const HALF_KILO = new RegExp(String.raw`^${WEIGHT_PURCHASE_LEAD}meio\s+(?:kg|quilo)(?=\s+d[eo]\s)`, 'iu')
const KILOS_PLUS_GRAMS = new RegExp(String.raw`^${WEIGHT_PURCHASE_LEAD}(\d{1,4}|[\p{L}\p{M} ]{1,30}?)\s*(?:kg|quilos?)\s+e\s+((?:meio)|\d{1,3}\s*(?:g|gramas?))(?=\s+d[eo]\s)`, 'iu')

function normalizeSpokenWeight(text: string): string {
  const said = normalizeNumberWords(text).text
  return said.replace(HALF_KILO, (_whole, lead: string) => `${lead}0,5 kg`)
    .replace(KILOS_PLUS_GRAMS, (whole, lead: string, kilos: string, tail: string) => {
      const integer = /^\d+$/.test(kilos) ? Number(kilos) : wordsToNumber(normalizeName(kilos).split(' '))
      if (integer === null || !Number.isInteger(integer) || integer < 0 || integer > 9999) return whole
      const grams = /^meio$/i.test(tail) ? '500' : tail.match(/^\d+/)?.[0].padStart(3, '0')
      return grams ? `${lead}${integer},${grams} kg` : whole
    })
}

function normalizeWeightedItem(text: string): string | undefined {
  const weight = normalizeSpokenWeight(text).match(WEIGHTED)
  if (!weight) return undefined
  const [, day, quantity, unit, item, tail] = weight
  const price = tail.match(WEIGHT_PRICE)
  if (!price) return `${day}comprei ${item}${tail}`
  const [, preposition, value, billingUnit, rest] = price
  const paid = parseMoney(value.replace(/^r\$\s*|\s+reais$/gi, ''))
  const connector = normalizeName(preposition)
  if (connector === 'e paguei' && rest.trim() && !spokenMarketName(rest)
    && !new RegExp(String.raw`^\s*${SPOKEN_DAY}[.!]*\s*$`, 'iu').test(rest)) return `${day}comprei ${item}${tail}`
  if (!billingUnit && connector !== 'por' && connector !== 'e paguei') return `${day}comprei ${item}${rest}`
  const total = billingUnit ? weightedPrice(quantity, unit, paid, billingUnit) : paid
  return Number.isFinite(total) && total > 0 ? `${day}gastei ${String(total).replace('.', ',')} de ${item}${rest}` : `${day}comprei ${item}${rest}`
}

const NEXT_WEIGHTED_ITEM = /\s+e\s+(?=(?:comprei\s+)?\d+(?:[.,]\d+)*\s*(?:kg|quilos?|gramas?|g)\s+d[eo]\s)/iu

function normalizeWeightedBasket(text: string): string | undefined {
  const pieces = text.split(NEXT_WEIGHTED_ITEM)
  if (pieces.length > 1) {
    const items = pieces.map((piece, i) => normalizeWeightedItem(i && !/^comprei\s/i.test(piece) ? 'comprei ' + piece : piece))
    if (items.every(Boolean)) return items.join(' e ')
  }
  return normalizeWeightedItem(text)
}

const PACKAGED_GROCERY = new RegExp(String.raw`^${WEIGHT_PURCHASE_LEAD}(\d{1,4}|[\p{L}\p{M} ]{1,30}?)\s+(?:pacotes?|caixas?|sacos?|bandejas?|latas?)\s+(?:de|com)\s+\d+(?:[.,]\d+)*\s*(?:kg|quilos?|gramas?|g)\s+d[eo]\s+([\p{L}][\p{L}\p{M}'’ -]*?)(?=\s+(?:a|por|no|na|${SPOKEN_DAY})\s|\s+${SPOKEN_DAY}$|[.!]|$)(.*)$`, 'iu')
const PACKAGE_PRICE = new RegExp(String.raw`^\s+(?:a|por)\s+(${AMOUNT})(?:\s+(cada(?:\s+um[a]?)?|por\s+(?:pacote|caixa|saco|lata)))?(?=\s|[.!]|$)(.*)$`, 'iu')

function normalizePackagedGrocery(text: string): string | undefined {
  const item = text.match(PACKAGED_GROCERY)
  if (!item) return undefined
  const [, lead, countText, product, tail] = item
  const count = /^\d+$/.test(countText) ? Number(countText) : wordsToNumber(normalizeName(countText).split(' '))
  if (!count || !Number.isInteger(count) || count > 9999) return undefined
  const price = tail.match(PACKAGE_PRICE)
  if (!price) return `${lead}${product}${tail}`
  const amount = parseMoney(price[1])
  if (!(amount > 0)) return undefined
  const total = (price[2] ? Math.round(amount * 100) * count / 100 : amount)
  return `${lead.replace(/comprei\s+$/i, 'gastei ')}${String(total).replace('.', ',')} de ${product}${price[3]}`
}

export function normalizeGrocerySpend(text: string): string {
  if (text.includes('?')) return text
  const said = normalizeNumberWords(text).text
  const pair = normalizeDatedMarketPair(said)
  if (pair) return pair
  const packageSpend = normalizePackagedGrocery(said)
  if (packageSpend) return packageSpend
  const containers = said.match(UNPRICED_CONTAINERS)
  if (containers) return `${containers[1]}comprei ${containers[2]}`
  const weight = normalizeWeightedBasket(text)
  if (weight) return weight
  const named = said.match(SHOPPING_PLACE)
  if (named && spokenMarketName(named[2])) return `${named[1]}gastei ${named[3]} ${named[2]}${named[4]}`
  const shopping = said.match(SHOPPING)
  if (shopping) {
    const [, day, kind, amount, tail] = shopping
    if (spokenMarketName(tail)) return `${day}gastei ${amount}${tail}`
    if (/^(?:mercado|feira)$/i.test(kind)) return `${day}gastei ${amount} n${kind.toLowerCase() === 'feira' ? 'a' : 'o'} ${kind}${tail}`
  }
  const market = spokenMarketName(said)
  if (!market) return text
  const placeFirst = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)(n[oa]\s+${escape(market)})\s+((?:${SPOKEN_DAY}\s+)?)(?:gastei|paguei|deixei)\s+(${AMOUNT})(?=\s|[.!]|$)(.*)$`, 'iu').exec(said)
  return placeFirst ? `${placeFirst[1]}${placeFirst[3]}gastei ${placeFirst[4]} ${placeFirst[2]}${placeFirst[5]}` : text
}

const MARKET_LEAD = new RegExp(String.raw`^(?:${SPOKEN_DAY}\s+)?${MARKET_WORD}(?![\p{L}])`, 'iu')
const SPOKEN_MARKET_TOTAL = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)(${MARKET_WORD}(?![\p{L}])[\p{L}\p{M}'’ -]*?)\s+(?:(?:deu|ficou|foi)\s+)?(${AMOUNT})(?=\s|[,;.!]|$)(.*)$`, 'iu')

/** O ditado curto só vira compra quando o meio de crédito e as parcelas estão na frase. */
export function normalizeTelegraphicGroceryCard(text: string, names: string[]): string {
  if (text.includes('?') || (!spokenMarketName(text) && !MARKET_LEAD.test(text))) return text
  const said = normalizeNumberWords(text).text
    .replace(/,\s*(?=cart[ãa]o\s+d[aoe]\s+)/iu, ' no ')
    .replace(/,\s*(\d{1,3})\s+(vezes|parcelas)\b/i, ' em $1 $2')
  const first = said.split(NEXT_STATEMENT)[0]
  if (CASH_PAYMENT.test(first) || !INSTALLMENT.test(first) || !(CREDIT.test(first) || spokenPurchaseCardName(first, names))) return text
  const match = said.match(SPOKEN_MARKET_TOTAL)
  if (!match) return said
  const [, day, market, amount, tail] = match
  const preposition = /^feira(?:\s|$)/i.test(market) ? 'na' : 'no'
  return `${day}passei ${amount} ${preposition} ${market}${tail}`
}

const SIMULATED_CARD = /^(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*(?:simulei|fiz\s+(?:uma\s+)?simula[çc][ãa]o)(?![\p{L}])/iu
const CARD_ATTEMPT = /^(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*(?:passei|parcelei|gastei|comprei|paguei|tentei\s+(?:passar|pagar|comprar))(?![\p{L}])/iu
const CARD_DECLINE = /(?:,?\s+(?:mas|e|s[óo]\s+que)\s+|,\s*)(?:(?:o\s+)?(cart[ãa]o)\s+)?(recusou|n[ãa]o\s+(?:aprovou|passou)|foi\s+(?:recusad[oa]|cancelad[oa]))(?:\s+a\s+(?:transa[çc][ãa]o|compra|cobran[çc]a))?(?=\s*(?:[,;.!?]|$)|\s+e\s+(?:paguei|gastei|passei|comprei|recebi)\b)/iu

const DENIED_CARD_AFTER_MARKET = /^(.+?)(?:,\s*|\s+)(?:mas\s+|e\s+)?(n[ãa]o\s+(?:passei|comprei|parcelei|paguei)\s+.+)$/iu

export function isCardDeclineFollowUp(text: string): boolean {
  return /^(?:mas\s+)?(?:(?:o\s+)?cartao\s+)?(?:recusou|nao\s+(?:aprovou|passou)|foi\s+recusad[oa])(?:\s+no\s+cartao)?[.!]*$/.test(normalizeName(text))
}

export function readUnexecutedCardSpend(text: string, names: string[], today: string): { note: string; end: number; before?: string } | undefined {
  const denied = !text.includes('?') && text.match(DENIED_CARD_AFTER_MARKET)
  if (denied) {
    const [, before, after] = denied
    if (MARKET_FIRST_VERB.test(before) && spokenMarketName(before) && !CREDIT.test(before)
      && !spokenPurchaseCardName(before, names) && after.split(NEXT_STATEMENT).length === 1
      && INSTALLMENT.test(after) && (CREDIT.test(after) || spokenPurchaseCardName(after, names))) {
      return { note: 'A compra negada no cartão ficou fora da proposta.', end: text.length, before }
    }
  }
  const attempted = text.match(CARD_DECLINE)
  if (attempted) {
    const lead = text.slice(0, attempted.index)
    if (lead.split(NEXT_STATEMENT).length === 1 && CARD_ATTEMPT.test(lead) && /\d/.test(lead)
      && (attempted[1] || CREDIT.test(lead) || spokenPurchaseCardName(lead, names))) {
      const note = /cancelad/i.test(attempted[2])
        ? 'A compra no cartão foi cancelada e ficou fora da proposta.'
        : 'A tentativa no cartão foi recusada. Se pagou de outro jeito, vale apenas o pagamento que passou.'
      return { note, end: (attempted.index || 0) + attempted[0].length }
    }
  }
  if (!SIMULATED_CARD.test(text)) return undefined
  const [first] = segment(text, today)
  if (first && /\d/.test(first.text) && (CREDIT.test(first.text) || spokenPurchaseCardName(first.text, names))) {
    return { note: 'Entendi que foi uma simulação. A compra simulada não entrou nos lançamentos.', end: first.end }
  }
  return undefined
}

const CASH_THEN_CREDIT = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?(?:gastei|paguei|comprei)\s+${AMOUNT}\s+.+?)\s+e\s+(?:mais\s+)?(${AMOUNT}\s+.+)$`, 'iu')

/** Repete o verbo só na segunda compra, que traz seu próprio valor e cartão. */
export function separateMarketCashFromCredit(text: string, names: string[]): string {
  if (text.includes('?')) return text
  const said = normalizeNumberWords(text).text
  const parts = said.match(CASH_THEN_CREDIT)
  if (!parts) return text
  const [, cash, credit] = parts
  const creditHead = credit.split(NEXT_STATEMENT)[0]
  if (!spokenMarketName(cash) || INSTALLMENT.test(cash) || CREDIT.test(cash) || spokenPurchaseCardName(cash, names)
    || CASH_PAYMENT.test(creditHead) || !INSTALLMENT.test(creditHead)
    || !(CREDIT.test(creditHead) || spokenPurchaseCardName(creditHead, names))) return text
  return `${cash} e passei ${credit}`
}

const NUMBERED_MARKET = String.raw`${MARKET_WORD}(?![\p{L}])[\p{L}\p{M}\d'’ -]*?`
const NUMBERED_SPEND_START = String.raw`^(?:(${SPOKEN_DAY})\s+)?(?:gastei|paguei)\s+`
const NUMBERED_MARKET_AT = String.raw`n[ao]\s+(${NUMBERED_MARKET})`
const NUMBERED_AMOUNT_FIRST = new RegExp(String.raw`${NUMBERED_SPEND_START}(${AMOUNT})\s+${NUMBERED_MARKET_AT}(?:\s+(${SPOKEN_DAY}))?[.!]*$`, 'iu')
const NUMBERED_MARKET_FIRST = new RegExp(String.raw`${NUMBERED_SPEND_START}${NUMBERED_MARKET_AT}\s+(${AMOUNT})(?:\s+(${SPOKEN_DAY}))?[.!]*$`, 'iu')

/** Só resolve o número como nome se o estabelecimento já estiver no histórico. */
export function readNumberedMarketExpense(state: AppState, text: string, today: string): ParsedAction | undefined {
  const amountFirst = text.match(NUMBERED_AMOUNT_FIRST)
  const marketFirst = amountFirst ? null : text.match(NUMBERED_MARKET_FIRST)
  const found = amountFirst || marketFirst
  if (!found) return undefined
  const label = normalizeName(amountFirst ? found[3] : found[2])
  if (!/\d/.test(label)) return undefined
  const recorded = state.transactions.find(tx => tx.type === 'expense' && tx.category === 'alimentacao'
    && normalizeName(tx.description) === label)
  if (!recorded) return undefined
  const amount = parseMoney(amountFirst ? found[2] : found[3])
  if (!(amount > 0)) return undefined
  const before = found[1] ? findDate(found[1], today) : undefined
  const after = found[4] ? findDate(found[4], today) : undefined
  const beforeDate = before?.kind === 'date' ? before.date : undefined
  const afterDate = after?.kind === 'date' ? after.date : undefined
  if ((found[1] && !beforeDate) || (found[4] && !afterDate)) return undefined
  if (beforeDate && afterDate && beforeDate !== afterDate) return undefined
  return { kind: 'expense', amount, description: recorded.description, category: 'alimentacao',
    date: beforeDate || afterDate || today }
}

const SHORT_CREDIT_COUNT = String.raw`(?:em\s+)?(\d{1,3})\s*(?:x|vezes|parcelas?)`

/** Preço, parcelas, cartão salvo e vencimento bastam no ditado financeiro curto. */
export function normalizeTelegraphicCardSpend(text: string, names: string[], today: string): string {
  if (text.includes('?') || !names.length) return text
  const mention = readCardPurchaseDue(normalizeNumberWords(text).text, today, true)
  if (!mention || !mention.answer) return text
  const body = normalizeName(mention.before)
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const full = escape(normalizeName(name))
    const alias = /^cartao\s/.test(full) ? full : String.raw`(?:${full}|cartao\s+(?:d[aoe]\s+)?${full})`
    const value = body.match(new RegExp(String.raw`^(${AMOUNT})\s+${SHORT_CREDIT_COUNT}\s+(?:no|na|pelo|pela)\s+${alias}$`, 'u'))
    const card = value ? null : body.match(new RegExp(String.raw`^(?:(?:no|na|pelo|pela)\s+)?${alias}\s+(${AMOUNT})(?:\s*,\s*|\s+)${SHORT_CREDIT_COUNT}$`, 'u'))
    const terms = value || card
    if (terms) return [`passei ${terms[1]} no ${name} em ${terms[2]}x, primeiro vencimento ${mention.answer}`, mention.after].filter(Boolean).join(' ')
  }
  return text
}

const SHORT_PARTS = /(\bem\s+)([2-9]|[1-9]\d|1[01]\d|120)\s+de\s+(?=(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais)?(?:\s+(?:n[oa]|pel[oa]|com\s+vencimento|vence|o\s+vencimento)\s|[.,;!]|$))/i

export function normalizeShortInstallments(text: string, names: string[]): string {
  if (text.includes('?') || !/^(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*(?:comprei|passei|parcelei|paguei|gastei)\s/i.test(text)) return text
  return CREDIT.test(text) || spokenPurchaseCardName(text, names) ? text.replace(SHORT_PARTS, '$1$2x de ') : text
}

export function answerNamedCardDue(state: AppState, text: string, today: string): string | undefined {
  const match = text.trim().match(/^(?:quando|que\s+dia|qual\s+dia)\s+vence\s+(?:(?:a\s+)?fatura\s+d[oa]\s+)?(?:o\s+)?(cart[ãa]o\s+.+?)[?!.]*$/iu)
  if (!match) return undefined
  const label = match[1]
  const cards = state.cards.filter(card => !card.archived)
  const full = normalizeName(label)
  const short = full.replace(/^cartao\s+(?:d[aoe]\s+)?/, '')
  const names = cards.map(card => ({ card, name: normalizeName(card.name) }))
    .sort((a, b) => b.name.length - a.name.length)
  let invoice = undefined
  const exact = names.find(({ name }) => name === full) || names.find(({ name }) => name === short)
  if (exact) invoice = currentInvoice(state, exact.card, today)
  else {
    for (const { card, name } of names) {
      const qualified = [full, short].find(candidate => candidate.startsWith(name + ' '))
      if (!qualified) continue
      const when = qualified.slice(name.length + 1)
      const month = parsePeriod(when, today)
      if (month?.period.grain !== 'month' || normalizeName(month.span || month.matched) !== when) continue
      const requested = parseFutureMonth(when, today) || month.period
      invoice = cardInvoice(state, card, monthKey(requested.from), today)
      break
    }
  }
  if (!invoice) return `Não encontrei um cartão cadastrado com o nome “${sentenceCase(label)}”.`
  const { card } = invoice
  const date = brDate(invoice.dueDate)
  if (invoice.dueDate < today) return `A fatura do ${card.name} venceu em ${date}. Em aberto: ${fmtBRL(invoice.pending)}.`
  return `A fatura do ${card.name} vence em ${date}. ${invoice.status === 'aberta' ? 'Total até agora' : 'Total da fatura'}: ${fmtBRL(invoice.total)}.`
}
