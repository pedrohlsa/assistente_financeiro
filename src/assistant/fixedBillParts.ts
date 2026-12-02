import type { AppState, ParsedAction, RecurringExpense } from '../models/types'
import { parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { findAllDates, readPaidBillReference } from './dates'
import { normalizeNumberWords } from './numbers'

type BillPart = Extract<ParsedAction, { kind: 'expense' }> & { partialBillId: string; occurrenceDate: string }

export function billPart(action: Extract<ParsedAction, { kind: 'expense' }>): BillPart | undefined {
  return 'partialBillId' in action && typeof action.partialBillId === 'string'
    && 'occurrenceDate' in action && typeof action.occurrenceDate === 'string' ? action as BillPart : undefined
}

export function fixedBillRemaining(state: AppState, rec: RecurringExpense, due: string, today: string): number {
  const paid = state.transactions.reduce((total, t) =>
    t.type === 'expense' && t.occurrenceDate === due && 'partialBillId' in t && t.partialBillId === rec.id
    && t.date <= today && Number.isFinite(t.amount) && t.amount > 0 ? total + Math.round(t.amount * 100) : total, 0)
  return Math.max(0, Math.round(rec.amount * 100) - paid) / 100
}

export function fixedBillPartAction(rec: RecurringExpense, due: string, amount: number, date?: string): BillPart {
  return { kind: 'expense', partialBillId: rec.id, occurrenceDate: due, amount, date,
    description: `Parte de ${rec.name}`, category: rec.category, origin: rec.origin }
}

const AMOUNT = String.raw`(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+reais?)?`
const PAID = /^(?:(?:eu|ja)\s+)*(?:paguei|quitei)\s+/
const LEFTOVER = new RegExp(String.raw`(?:,\s*(?:e\s+)?|\s+(?:e|mas)\s+|\s+(?=o\s+(?:resto|restante)\s))(?:(?:ainda\s+)?faltam?\s+${AMOUNT}|o\s+(?:resto|restante)\s+(?:eu\s+)?(?:pago|vou\s+pagar)\s+.+)$`)
const PART_OF = new RegExp(String.raw`^${AMOUNT}\s+(?:de|dos)\s+${AMOUNT}\s+d[aeo]\s+(.+)$`)
const PAID_ONLY = new RegExp(String.raw`^(?:so|apenas)\s+${AMOUNT}\s+d[aeo]\s+(.+)$`)
const PAID_AMOUNT = new RegExp(String.raw`^(?:(?:so|apenas)\s+)?${AMOUNT}\s+d[aeo]\s+(.+)$`)
export const BILL_REMAINDER_PROMISE = /^o\s+(?:resto|restante)\s+(?:eu\s+)?(?:pago|vou\s+pagar)\s+(?:dia\s+\d{1,2}|hoje|amanha|depois\s+de\s+amanha|(?:na\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira)?)(?:[.!]*)$/

/** A data do restante não participa da leitura do desembolso já ocorrido. */
export function readFixedBillPart(text: string, today: string) {
  if (text.includes('?')) return undefined
  const said = normalizeName(normalizeNumberWords(text).text).replace(/[.!]+$/, '')
  const tail = said.match(LEFTOVER)
  const payment = tail ? said.slice(0, tail.index).trimEnd() : said
  const reference = readPaidBillReference(payment, today, { dueOnly: true })
  const paymentText = reference?.paymentText ?? payment
  const dates = findAllDates(paymentText, today)
  const [date] = dates
  const bare = date ? (paymentText.slice(0, date.start) + ' ' + paymentText.slice(date.end)).trim().replace(/\s+/g, ' ') : paymentText
  if (!PAID.test(bare)) return undefined
  const body = bare.replace(PAID, '').replace(/[,\s]+$/, '')
  const half = body.match(/^metade\s+d[aeo]\s+(.+)$/)
  const remainder = body.match(/^(?:o\s+)?(?:resto|restante)\s+d[aeo]\s+(.+)$/)
  const partOf = body.match(PART_OF)
  const explicit = body.match(tail ? PAID_AMOUNT : PAID_ONLY)
  const target = half?.[1] || remainder?.[1] || partOf?.[3] || explicit?.[2]
  if (!target) return undefined
  const description = target.replace(/^(?:conta|boleto)\s+d[aeo]\s+/, '')
  return { description, due: reference?.due, date, multipleDates: dates.length > 1, half: !!half, remainder: !!remainder,
    amount: partOf ? parseMoney(partOf[1]) : explicit ? parseMoney(explicit[1]) : undefined,
    total: partOf ? parseMoney(partOf[2]) : undefined, outstanding: tail?.[1] ? parseMoney(tail[1]) : undefined }
}
