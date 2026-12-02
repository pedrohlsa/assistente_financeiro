import { isSalonCount } from '../services/nlp'
import { fmtBRL, parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { normalizeNumberWords } from './numbers'
import { normalizeQuery } from './query/parse'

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

const SIGNAL_WORD = /\b(?:metade|por\s*cento)\b|%/iu
const SIGNAL_DIRECT = /^quanto\s+(?:seria|fica|da|e)\s+(?:o\s+|a\s+)?(?:sinal|entrada)\s+de\s+/u
const SIGNAL_ASK = new RegExp(String.raw`\s+(?:(?:quanto(?:\s+que)?\s+(?:ainda\s+)?(?:falta|fica|resta|sobra)(?:\s+.+)?)|qual\s+(?:o\s+)?resto|(?:cliente\s+)?paga\s+quanto|(?<balance>entra\s+no\s+saldo)|(?:ainda\s+)?faltam?\s+${PRICE})$`, 'u')
const SIGNAL_IF = /\b(?:se|caso)\s+(?:[\p{L}\p{M}'’-]+\s+){0,5}?(?:pagar|pagarem|pague|der|adiantar|adiantasse|depositar|receber)\s+/u
const SIGNAL_PRICE_FIRST = new RegExp(String.raw`^${PRICE}\s+d[aeo]s?\s+(?<service>.+?)\s+com\s+`, 'u')
const SIGNAL_PART = /^(?:(?<rate>-?(?:\d{1,3}(?:[.,]\d{1,2})?|zero))\s*(?:%|por\s*cento\b)|(?<half>metade)\b)\s*/u
const SIGNAL_TOTAL = new RegExp(String.raw`^d[eo]s?\s+(?:valor\s+de\s+)?${PRICE}(?<tail>.*)$`, 'u')
const OPPOSITE_EVENT = /\b(?:paguei|gastei|comprei|recebi|vendi|atendi|foi pago)\b/u
const WITH_EXPENSE = /^(.+?)\s+e\s+((?:paguei|gastei|comprei)\s+.+?)\s+((?:quanto|qnto|qto)\s+.+)$/iu

function signalEstimate(question: string): string | undefined {
  const text = normalizeQuery(normalizeNumberWords(question).text).replace(/[.!?]+$/, '').trim()
  if (OPPOSITE_EVENT.test(text)) return undefined
  const direct = text.match(SIGNAL_DIRECT)
  const asked = direct ? null : text.match(SIGNAL_ASK)
  if (!direct && !asked) return undefined
  const context = direct ? text.slice(direct[0].length) : text.slice(0, asked?.index).replace(/[,\s]+$/, '')
  const conditional = context.match(SIGNAL_IF)
  if (conditional && /\b(?:se|caso)\s+eu\s+(?:pagar|der|adiantar|depositar)\b/.test(conditional[0])) return undefined
  const pricing = !conditional && !direct ? context.match(SIGNAL_PRICE_FIRST) : undefined
  const simple = !conditional && !direct && context.match(/^(?:o\s+|a\s+)?(?:sinal|entrada)\s+de\s+/)
  const lead = conditional ? context.slice(0, conditional.index).replace(/[,\s]+$/, '') : ''
  const quote = lead ? lead.match(SERVICE_PRICE)?.groups : undefined
  if (lead && (!quote?.service || quote.tail.trim() || !isSalonCount(quote.service))) return undefined
  if (pricing?.groups?.service && !isSalonCount(pricing.groups.service)) return undefined
  if (!conditional && !pricing && !direct && !simple) return undefined
  const terms = conditional ? context.slice((conditional.index || 0) + conditional[0].length)
    : pricing ? context.slice(pricing[0].length) : simple ? context.slice(simple[0].length) : context
  const rateRead = terms.match(SIGNAL_PART)
  if (!rateRead?.groups) return undefined
  const { rate, half } = rateRead.groups
  const percent = half ? 50 : rate === 'zero' ? 0 : parseMoney(rate)
  if (rate?.startsWith('-') || percent < 0 || percent > 100) return 'Qual é o percentual do sinal? Informe um valor entre 0 e 100 por cento.'

  const after = terms.slice(rateRead[0].length).replace(/^d[eo]\s+(?:sinal|entrada)\b\s*/, '')
  const model = after.match(SIGNAL_TOTAL)?.groups
  const quoted = quote ? parseMoney(quote.amount) : pricing?.groups?.amount ? parseMoney(pricing.groups.amount) : undefined
  const typed = model ? parseMoney(model.amount) : undefined
  const price = typed ?? quoted
  if (price === undefined || !(price > 0)) return 'Qual é o valor total do atendimento para eu calcular o sinal?'
  if (typed !== undefined && quoted !== undefined && Math.round(typed * 100) !== Math.round(quoted * 100)) {
    return 'Você disse dois valores totais. Qual é o preço certo para calcular esse sinal?'
  }
  const label = (model ? model.tail : after).trim()
  if (/\d|\b(?:ou|pagar|der|pague|vai|parcela|taxa)\b/.test(label)) {
    return 'Diga o valor total e o percentual de cada atendimento separadamente.'
  }
  const cents = Math.round(price * 100)
  const product = cents * Math.round(percent * 100)
  if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(product)) return 'Qual é o valor total em reais e centavos para calcular o sinal?'
  const raw = product / 10000
  const signal = Math.round(raw)
  const left = cents - signal
  const stated = asked?.groups?.amount
  const verdict = stated ? (Math.round(parseMoney(stated) * 100) === left ? 'Sim. ' : 'Não. ') : ''
  const approximate = Number.isInteger(raw) ? '' : 'aproximadamente '
  const reply = verdict + 'O sinal seria de ' + approximate + fmtBRL(signal / 100) + '. Ficariam ' + fmtBRL(left / 100) + ' a receber.'
  return asked?.groups?.balance ? reply + ' O valor entra no saldo depois que você receber e confirmar o registro.' : reply
}

/** Calcula um sinal usando o preço e o percentual informados na própria pergunta. */
export function readBusinessSignalEstimate(input: string): { reply: string; independent?: string } | undefined {
  if (!SIGNAL_WORD.test(input)) return undefined
  const text = input.trim()
  const mixed = text.match(WITH_EXPENSE)
  if (mixed) {
    const reply = signalEstimate(mixed[1] + ' ' + mixed[3])
    if (reply) return { reply, independent: mixed[2] }
  }
  const split = text.lastIndexOf(';')
  if (split >= 0) {
    const reply = signalEstimate(text.slice(split + 1))
    if (reply) return { reply, independent: text.slice(0, split).trim() }
  }
  const reply = signalEstimate(text)
  return reply ? { reply } : undefined
}
