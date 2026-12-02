import type { AppState } from '../models/types'
import { readBusinessDeposit } from '../services/nlp'
import { fmtBRL } from '../utils/format'
import { normalizeName } from '../utils/text'
import { brDate, findAllDates } from './dates'
import { normalizeNumberWords } from './numbers'

const RATIO = /\b(?:metade|por\s*cento)\b|%/iu
const CHECK_PREFIX = /^(?:(?:tipo|ent[ãa]o|[ée]|eh)\s+)*(?:ser[áa]\s+que|confere\s+se|pode\s+conferir\s+se|me\s+diz\s+se)\s+/iu
const PAID_RATIO = /^(?<lead>[\p{L}\p{M}'’ -]+?),?\s+(?<ratio>\d{1,3}(?:[.,]\d{1,2})?\s*(?:%|por\s*cento)|metade)(?=$|\s)(?<tail>.*)$/iu
const PAID_VERB = /\b(?:recebi|entrou|caiu|pagou|deu|deixou)$/i
const DEPOSIT = /\b(?:sinal|entrada)\b/iu

function answerSingle(
  state: AppState, question: string, today: string, readPayer: (source: string) => string | undefined,
): string | undefined {
  const prefix = question.match(CHECK_PREFIX)?.[0]
  if (!prefix && !/\?[.!?]*$/.test(question)) return undefined
  const body = (prefix ? question.slice(prefix.length) : question).replace(/[?!.]+$/, '').trim()
  if (body.includes('?')) return undefined
  const said = normalizeNumberWords(body).text
  const dates = findAllDates(said, today)
  const [when] = dates
  const plain = dates.reduceRight((current, date) => current.slice(0, date.start) + ' ' + current.slice(date.end), said)
    .replace(/\s+/g, ' ').trim()
  const reading = plain.match(PAID_RATIO)?.groups
  if (!reading || !PAID_VERB.test(reading.lead.trim()) || /\b(?:quanto|qual|quais|se)\b/i.test(reading.lead)) return undefined

  if (dates.length > 1) return 'Qual das datas você quer conferir no histórico?'
  if (when?.kind === 'future') return 'Esse dia ainda não chegou. Qual dia passado você quer conferir?'
  if (when && when.kind !== 'date') return 'Qual a data exata que você quer conferir no histórico?'
  const explicit = DEPOSIT.test(reading.tail)
  const lead = reading.lead.replace(/\b(?:n[ãa]o|nem|n)\s+(?=(?:recebi|entrou|caiu|pagou|deu|deixou)\b)/iu, '')
  const tail = explicit ? reading.tail.replace(/\bd[oa]\s+(sinal|entrada)\b/iu, 'de $1') : ' de sinal' + reading.tail
  const receipt = readBusinessDeposit(lead + ' ' + reading.ratio + tail, readPayer)
  if (!receipt || receipt.rest || (!explicit && receipt.partial.category !== 'atendimentos')) return 'Qual é o valor total do atendimento e de quem foi o pagamento?'
  if (receipt.amount === undefined) return 'Qual valor exato em reais e centavos você quer conferir no histórico?'
  if (when?.kind !== 'date') return 'Qual dia você quer conferir no histórico?'
  const day = when.date

  const name = receipt.partial.origin
  const amount = fmtBRL(receipt.amount)
  const cents = Math.round(receipt.amount * 100)
  const recorded = state.transactions.find(tx => tx.type === 'income' && tx.date === day
    && Math.round(tx.amount * 100) === cents
    && (!name || normalizeName(tx.origin) === normalizeName(name))
    && (explicit ? DEPOSIT.test(tx.description || '') : tx.category === 'atendimentos'))
  const related = name ? ' de ' + (recorded?.origin || name) : ''
  return (recorded ? 'Encontrei' : 'Não encontrei') + ' um recebimento de ' + amount + related + ' em ' + brDate(day) + '.'
}

/** Uma pergunta sobre recebimento pode acompanhar um gasto separado na mesma mensagem. */
export function answerBusinessReceiptCheck(
  state: AppState, message: string, today: string, readPayer: (source: string) => string | undefined,
): { reply: string; independent?: string } | undefined {
  if (!RATIO.test(message)) return undefined
  const text = message.trim()
  const front = text.match(/^(.+?\?+)\s*(?:e\s+)?([^\s?!].*)$/u)
  if (front) {
    const reply = answerSingle(state, front[1], today, readPayer)
    if (reply) return { reply, independent: front[2].trim() }
  }
  const split = text.lastIndexOf(';')
  if (split >= 0) {
    const reply = answerSingle(state, text.slice(split + 1).trim(), today, readPayer)
    if (reply) return { reply, independent: text.slice(0, split).trim() }
  }
  const reply = answerSingle(state, text, today, readPayer)
  return reply ? { reply } : undefined
}
