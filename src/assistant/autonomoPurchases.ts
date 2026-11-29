import { parseMoney } from '../utils/format'
import { normalizeNumberWords } from './numbers'
import { normalizeName } from '../utils/text'

const NAME_END = '(?![\\p{L}\\p{M}\\d])'
const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const CARD_PREFIX = String.raw`(?<![\p{L}\p{M}])(?:no|na|pelo|pela)\s+`
const INSTALLMENT = /(?<![\p{L}\d])(?:em\s+\d{1,3}\s*(?:vezes|parcelas)|\d{1,3}\s*x)(?![\p{L}\d])/iu
const CREDIT = /(?<![\p{L}])(?:no|pelo)\s+(?:cart[ãa]o|cr[ée]dito)(?![\p{L}])/iu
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
  const first = text.split(/;|[!?]|\.\s+|\s+e\s+(?=(?:recebi|paguei|comprei|passei|gastei|torrei)\b)/i)[0]
  if (text.trim().endsWith('?') || CASH_PAYMENT.test(first) || !INSTALLMENT.test(first)
    || !(CREDIT.test(first) || spokenPurchaseCardName(first, names))) return text
  return text.replace(/^(\s*(?:(?:eu|j[áa]|hoje|hj|ontem|anteontem)\s+)*)(?:gastei|torrei)\b(?=\s)/i, '$1passei')
}

const MARKET = /(?<![\p{L}])(?:no|na)\s+((?:supermercado|minimercado|hipermercado|mercado|atacad[ãa]o|feira|mercearia|sacol[ãa]o)(?![\p{L}])[\p{L}\p{M}'’ -]*?)(?=\s+(?:com\s+vencimento|n[oa]|pel[oa]|d[ao]\s+compra|em|hoje|hj|ontem|anteontem|dia|por|via|foi|deu|ficou|gastei|paguei|comprei|passei|deixei)(?![\p{L}\p{M}])|\s+[rR]\$|\s*\d|[.,;!?]|$)/iu

export function spokenMarketName(text: string): string | undefined {
  return text.match(MARKET)?.[1].trim()
}

const SPOKEN_DAY = String.raw`(?:hoje|hj|ontem|anteontem)`
const AMOUNT = String.raw`(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais)?`
const SHOPPING = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)fiz\s+(?:(?:o|a|as)\s+)?(mercado|feira|compras?)\s+(?:(?:de|por)\s+)?(${AMOUNT})(?=\s|[.!]|$)(.*)$`, 'iu')
const SHOPPING_PLACE = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)fiz\s+(?:as?\s+)?compras?\s+(.+?)\s+(?:deu|ficou|foi)\s+(${AMOUNT})(?=\s|[.!]|$)(.*)$`, 'iu')
const WEIGHTED = new RegExp(String.raw`^((?:${SPOKEN_DAY}\s+)?)comprei\s+(\d+(?:[.,]\d+)?)\s*(kg|quilo[s]?|g|grama[s]?)\s+d[eo]\s+([\p{L}][\p{L}\p{M}'’ -]*?)(?=\s+(?:a|por|no|na|${SPOKEN_DAY})\s|\s+${SPOKEN_DAY}$|[.!]|$)(.*)$`, 'iu')
const WEIGHT_PRICE = new RegExp(String.raw`^\s+(a|por)\s+(${AMOUNT})(?:\s+(?:(?:o|por(?:\s+o)?|cada)\s+(kg|quilo[s]?|g|grama[s]?)))?(?=\s|[.!]|$)(.*)$`, 'iu')
const gramUnit = (unit: string) => /^(?:g|gramas?)$/i.test(unit)

export function normalizeGrocerySpend(text: string): string {
  if (text.includes('?')) return text
  const said = normalizeNumberWords(text).text
  const weight = said.match(WEIGHTED)
  if (weight) {
    const [, day, quantity, unit, item, tail] = weight
    const price = tail.match(WEIGHT_PRICE)
    if (!price) return `${day}comprei ${item}${tail}`
    const [, preposition, value, billingUnit, rest] = price
    const paid = parseMoney(value.replace(/^r\$\s*|\s+reais$/gi, ''))
    if (!billingUnit && preposition.toLowerCase() === 'a') return `${day}comprei ${item}${rest}`
    const kilos = parseMoney(quantity) / (gramUnit(unit) ? 1000 : 1)
    const total = billingUnit ? Math.round((gramUnit(billingUnit) ? kilos * 1000 : kilos) * paid * 100) / 100 : paid
    return total > 0 ? `${day}gastei ${String(total).replace('.', ',')} de ${item}${rest}` : `${day}comprei ${item}${rest}`
  }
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
