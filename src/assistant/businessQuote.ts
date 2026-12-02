import { isSalonCount } from '../services/nlp'
import { fmtBRL, parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { normalizeNumberWords } from './numbers'

const PRICE = String.raw`(?:r\$\s*)?(?<amount>\d+(?:[.,]\d+)*)(?:\s+reais?)?(?=$|[\s,])`
const QUOTED_PRICE = new RegExp(String.raw`^(?:o\s+)?(?:combinado|orcamento|preco)(?:\s+[\p{L} -]{1,75}?)?\s+(?:foi|e(?:\s+de)?|ficou\s+em|de)\s+${PRICE}(?<tail>.*)$`, 'u')
const SERVICE_PRICE = new RegExp(String.raw`^(?:(?:a|o)\s+)?(?<service>[\p{L} -]{2,75}?)\s+(?:custa|custaria|vai\s+custar)\s+${PRICE}(?<tail>.*)$`, 'u')
const AGREED_PRICE = new RegExp(String.raw`^(?:eu\s+)?(?:combinei|acertei|acertamos|orcamos|orcei)\s+${PRICE}\s+(?:de|pel[ao]|por)\s+(?:(?:uma?|a|o)\s+)?(?<service>.+)$`, 'u')
const INDEPENDENT = /(?:[,;.]\s*(?:e\s+)?|\s+(?:e|mas|por[ée]m)\s+)(?=(?:(?:eu|j[áa]|hoje|hj|ontem|anteontem)\s+){0,3}(?:paguei|comprei|gastei|recebi|vendi|quanto|qnto|qto|qual|quais|como)\b)/iu
const EXPECTED = /\b(?:(?:ainda\s+)?(?:nao|n|nem)\s+(?:caiu|entrou|recebi|pagou|me\s+pagou)|(?:ficou\s+de|vai|vou|prometeu)\s+(?:me\s+)?pagar)\b/u
const CREDIT_CLAIM = /\b(?:pagou|depositou|deu|dado|caiu|entrou|recebi)\b/u

export function readBusinessQuote(input: string): { reply: string; independent?: string } | undefined {
  if (!/\b(?:combinado|or[çc]amento|pre[çc]o|custa|custar|custaria|combinei|acertei|acertamos|orcei|or[çc]amos)\b/i.test(input)) return undefined
  const next = input.match(INDEPENDENT)
  const at = next?.index ?? input.length
  const quote = input.slice(0, at).trim()
  if (quote.includes('?')) return undefined
  const text = normalizeName(normalizeNumberWords(quote).text).replace(/[.!]+$/, '')
  const groups = (text.match(QUOTED_PRICE) || text.match(SERVICE_PRICE) || text.match(AGREED_PRICE))?.groups
  if (!groups || (groups.service && !isSalonCount(groups.service))) return undefined
  const amount = parseMoney(groups.amount)
  if (!(amount > 0)) return undefined
  const tail = groups.tail || groups.service || ''
  const status = EXPECTED.test(tail) ? 'O pagamento ainda está pendente pelo seu relato.'
    : CREDIT_CLAIM.test(tail) ? 'Para conferir os pagamentos citados, diga quanto já entrou e a data de cada entrada.'
    : 'O preço fica separado das movimentações até haver um pagamento.'
  const independent = next ? input.slice(at + next[0].length).trim() : undefined
  return { reply: `Valor combinado de ${fmtBRL(amount)}. ${status}`, independent }
}
