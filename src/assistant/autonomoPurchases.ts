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

const MARKET = /(?<![\p{L}])(?:no|na)\s+((?:supermercado|minimercado|hipermercado|mercado|atacad[ãa]o|feira|mercearia|sacol[ãa]o)(?![\p{L}])[\p{L}\p{M}'’ -]*?)(?=\s+(?:com\s+vencimento|n[oa]|pel[oa]|d[ao]\s+compra|em|hoje|hj|ontem|anteontem|dia|por|via|foi|deu|gastei|paguei|comprei|passei|deixei)\s|\s+[rR]\$|\s*\d|[.,;!?]|$)/iu

export function spokenMarketName(text: string): string | undefined {
  return text.match(MARKET)?.[1].trim()
}
