import type { AppState, ParsedAction } from '../models/types'
import { occurrencesBetween, partialReceipts, recurringOccurrenceState } from '../services/calc'
import { addDays, dateForDayOfMonth, fmtBRL, fromISO, parseMoney, toISO } from '../utils/format'
import { normalizeName, sentenceCase } from '../utils/text'
import { brDate, findAllDates, findDate } from './dates'
import type { IncompleteIntent } from './drafts'
import { normalizeNumberWords, wordsToNumber } from './numbers'
import { normalizeQuery } from './query/parse'
import { monthPeriod, parsePeriod } from './query/period'

const PROPERTY = String.raw`(?:casa|kitnet|apartamento|apto|apart|loja|sala|quarto)\s+\d{1,4}(?![\d.,]\d)`
const MONEY = String.raw`(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+reais)?(?![\d.,]\d)`
const SUBJECT = String.raw`(?:(?:o|a)\s+)?(?:inquilin[oa]\s+d[ao]\s+)?(${PROPERTY})\s+`
const RECEIPT = new RegExp(String.raw`^((?:(?:hoje|hj|ontem|anteontem|amanh[ãa])\s+)?)${SUBJECT}(?:j[áa]\s+)?(?:me\s+)?(?:pagou|depositou|transferiu|mandou|adiantou|antecipou)\s+(?:(?:s[óo]|apenas)\s+)?${MONEY}\s*(.*)$`, 'iu')
const UNPAID = new RegExp(String.raw`^${SUBJECT}(?:(?:ainda\s+)?(?:deve|n[ãa]o\s+(?:me\s+)?pagou)|ficou\s+devendo)\s+(?:os?\s+)?${MONEY}\s+`, 'iu')
const PARTIAL = new RegExp(String.raw`^(?:(?:de|dos)\s+${MONEY}|,?\s*(?:e\s+)?(?:ainda\s+)?(?:deve|ficou\s+devendo|faltam?)\s+${MONEY})\s+`, 'iu')
const MONTH = String.raw`(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)`
const RENT = new RegExp(String.raw`(?<![\p{L}])(?:d[eo]\s+)?aluguel(?:\s+d[eo]\s+${MONTH})?(?![\p{L}])`, 'iu')
const RENT_MONTH = new RegExp(String.raw`\baluguel\s+d[eo]\s+${MONTH}\b`, 'iu')
const PAYMENT_METHOD = /(?<![\p{L}])(?:no\s+pix|via\s+pix|em\s+dinheiro)(?![\p{L}])/giu

function receiptDateText(detail: string, today: string): string | undefined {
  if (!RENT.test(detail)) return undefined
  const remainder = detail.replace(RENT, ' ').replace(PAYMENT_METHOD, ' ').replace(/^[,\s]+|[,\s.]+$/g, '').trim()
  if (!remainder) return ''
  const date = findDate(remainder, today)
  return date?.start === 0 && date.end === remainder.length ? remainder : undefined
}

type RentStatement =
  | { kind: 'receipt'; message: string; note?: string }
  | { kind: 'unpaid' | 'invalid'; note: string }
  | { kind: 'question'; property: string; amount: number; dateText: string }

/** Lê o pagamento de um imóvel identificado e separa a parte que segue em aberto. */
export function readAutonomoRentStatement(state: AppState, text: string, today: string): RentStatement | undefined {
  const said = normalizeNumberWords(text.trim()).text
  const part = !said.includes('?') && readRentFractionOrDifference(state, said, today)
  if (part) return part
  const unpaid = !said.includes('?') && said.match(UNPAID)
  if (unpaid && receiptDateText(said.slice(unpaid[0].length), today) !== undefined) {
    const amount = parseMoney(unpaid[2])
    if (amount > 0) return { kind: 'unpaid', note: `${sentenceCase(unpaid[1])}: você informou ${fmtBRL(amount)} de aluguel em aberto. Esse valor fica fora do saldo até você receber.` }
  }

  const question = said.endsWith('?')
  if (question) {
    const named = namedRentAmountQuestion(said.slice(0, -1).trim())
    if (named) return named
  }
  const match = (question ? said.slice(0, -1).trim() : said).match(RECEIPT)
  if (!match) return undefined
  const [, prefix, property, paid, detail] = match
  const partial = detail.match(PARTIAL)
  const date = receiptDateText(detail.slice(partial?.[0].length || 0), today)
  if (date === undefined) return undefined
  const amount = parseMoney(paid)
  if (!(amount > 0)) return undefined
  if (question) return { kind: 'question', property, amount, dateText: date || prefix.trim() }

  const outstanding = partial?.[1] ? Math.round(parseMoney(partial[1]) * 100) - Math.round(amount * 100)
    : partial?.[2] ? Math.round(parseMoney(partial[2]) * 100) : 0
  if (outstanding < 0) return { kind: 'invalid', note: 'O valor pago ficou maior que o aluguel informado. Quanto você recebeu de fato?' }
  const prep = /^(?:casa|kitnet|loja|sala)\s/i.test(property) ? 'da' : 'do'
  const message = `${prefix}recebi ${paid} de aluguel ${prep} ${property}${date ? ' ' + date : ''}`
  return { kind: 'receipt', message, note: outstanding > 0 ? `Ainda ficam ${fmtBRL(outstanding / 100)} pendentes desse aluguel.` : undefined }
}

const RENT_STILL_UNPAID = /^(?:o\s+)?(?:aluguel|(?:pix|pagamento|dep[oó]sito|dinheiro)\s+(?:(?:\.(?=\d))|[^.?!;])*?\baluguel)(?![\p{L}])(?:(?:\.(?=\d))|[^.?!;])*?(?<![\p{L}])(?:n[ãa]o|nem)\s+(?:caiu|entrou|foi\s+creditado)(?![\p{L}])/iu

export function answerUnreceivedRent(text: string): string | undefined {
  if (!RENT_STILL_UNPAID.test(text)) return undefined
  return text.includes('?') ? 'O histórico mostra só os aluguéis já registrados. Diga o imóvel e a data que você quer conferir.'
    : 'O aluguel continua pendente pelo seu relato. Quando cair, me diga o valor e o dia em que entrou.'
}

const RENT_NAME = String.raw`[\p{L}][\p{L}\p{M}\d'’ -]{0,59}?`
const NEXT_RENT = new RegExp(String.raw`^(?:quando\s+(?:cai|entra|vou receber|recebo)|quanto\s+(?:tempo\s+)?falta\s+(?:pro|para o)\s+aluguel\s+cair(?:\s+d[ao])?)\s+(?:(?:o\s+)?aluguel\s+d[ao]\s+)?(${PROPERTY})$`, 'u')
const NEXT_NAMED_RENT = new RegExp(String.raw`^quando\s+(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:vai\s+pagar|paga)\s+(?:o\s+)?aluguel$`, 'u')
const RENT_DEPOSITED = new RegExp(String.raw`^(?:o\s+)?aluguel\s+d[ao]\s+(${RENT_NAME})\s+(?:ja\s+)?(?:caiu|entrou|pingou)(?:\s+(.*))?$`, 'u')
const TENANT_PAID = new RegExp(String.raw`^${SUBJECT}(?:ja\s+)?(?:(?:me\s+)?pagou|depositou)(?:\s+(?:o\s+)?aluguel)?(?:\s+(.*))?$`, 'u')
const NAMED_TENANT_PAID = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:ja\s+)?(?:me\s+)?pagou\s+(?:o\s+)?aluguel(?:\s+(.*))?$`, 'u')

const RENTAL_PROPERTY = new RegExp(String.raw`^${PROPERTY}$`, 'iu')
const RENT_HALF = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:me\s+)?pagou\s+(?:(hoje|hj|ontem|anteontem)\s+)?(?:a\s+)?metade\s+(?:d[eo]\s+aluguel\s+de|de)\s+${MONEY}(.*)$`, 'iu')
const RENT_DIFFERENCE = new RegExp(String.raw`^(?:(hoje|hj|ontem|anteontem)\s+)?recebi\s+(?:a\s+)?diferen[çc]a\s+d[eo]\s+aluguel\s+de\s+${MONEY}\s*,\s*(?:s[óo]|apenas|somente)\s+${MONEY}[.!]*$`, 'iu')

function readRentFractionOrDifference(state: AppState, text: string, today: string): RentStatement | undefined {
  const difference = text.match(RENT_DIFFERENCE)
  if (difference) {
    const [, when, stated, paid] = difference
    if (parseMoney(paid) > 0 && parseMoney(paid) <= parseMoney(stated)) {
      return { kind: 'receipt', message: `${when ? when + ' ' : ''}recebi ${paid} de aluguel` }
    }
    return { kind: 'invalid', note: 'Qual foi o valor que você recebeu de diferença?' }
  }
  const half = text.match(RENT_HALF)
  if (!half || !/\baluguel\b/i.test(text)) return undefined
  const [, property, before, total, rest] = half
  const origin = RENTAL_PROPERTY.test(property) ? sentenceCase(property) : rentPayer(state, normalizeName(property))?.origin
  const tailDate = receiptDateText('aluguel ' + rest.replace(RENT, ' ').trim(), today)
  if (!origin || tailDate === undefined) return undefined
  const cents = Math.round(parseMoney(total) * 100)
  if (cents <= 0 || cents % 2 !== 0) {
    return { kind: 'invalid', note: 'Qual foi o valor exato que você recebeu? Preciso do valor em centavos para registrar essa parte.' }
  }
  const value = (cents / 200).toFixed(2).replace('.', ',')
  const prefix = before ? before + ' ' : ''
  const suffix = tailDate ? ' ' + tailDate : ''
  return { kind: 'receipt', message: `${prefix}recebi ${value} de aluguel do ${origin}${suffix}` }
}

const RENT_RECEIVE_VERB = String.raw`(?:eu\s+)?(?:recebi|entrou|caiu|pingou)`
const RENT_PAIR_RECEIVED = new RegExp(String.raw`^${RENT_RECEIVE_VERB}\s+${MONEY}\s+d[ao]\s+(${RENT_NAME})$`, 'iu')
const RENT_PAIR_SHARED = new RegExp(String.raw`^${RENT_RECEIVE_VERB}\s+${MONEY}$`, 'iu')
const RENT_PAIR_PAID = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:me\s+)?pagou\s+${MONEY}$`, 'iu')
const RENT_PAIR_PROPERTY = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${PROPERTY})\s+${MONEY}$`, 'iu')
const RENT_PAIR_AMOUNT = new RegExp(String.raw`^${MONEY}(?:\s+d[ao]\s+(${RENT_NAME}))?$`, 'iu')
const APARTMENT = /^(?:apartamento|apto|ape|apart)$/u
const OTHER_RECEIPT = new RegExp(String.raw`^(?:s[óo]\s+)?${RENT_RECEIVE_VERB}\s+${MONEY}\s+d[eo]\s+(freela(?:nce)?|sal[áa]rio)$`, 'iu')
const MIXED_RENT_CONNECTOR = /(?:(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?:mais\s+)?|\s+(?=(?:r\$\s*)?\d))/giu
const MIXED_RENT_EXPENSE = /(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?=(?:paguei|gastei|comprei)\s)/iu

type DatedRentReceipt = Extract<ParsedAction, { kind: 'income' }> & { amount: number; date: string; origin: string }

function exactRentPlan(state: AppState, who: string) {
  const key = normalizeName(who)
  const { planned } = rentalPlans(state, key)
  const matches = !planned.length && key !== 'apartamento' && APARTMENT.test(key) ? rentalPlans(state, 'apartamento').planned : planned
  const active = matches.filter(item => item.active !== false)
  return active.length === 1 ? active[0] : undefined
}

function datedRentFragment(state: AppState, text: string, today: string, inherited?: string, knownOnly = false): DatedRentReceipt | undefined {
  const day = findDate(text, today)
  if (day?.kind !== 'date' || day.date > today) return undefined
  const said = (text.slice(0, day.start) + ' ' + text.slice(day.end)).replace(RENT, ' ')
    .replace(PAYMENT_METHOD, ' ').replace(/\s+/g, ' ').trim()
  const received = said.match(RENT_PAIR_RECEIVED)
  const paid = said.match(RENT_PAIR_PAID) || (inherited && said.match(RENT_PAIR_PROPERTY))
  const shared = !knownOnly && inherited && said.match(RENT_PAIR_SHARED)
  const hinted = !knownOnly && inherited && said.match(RENT_PAIR_AMOUNT)
  const who = received?.[2] || (paid ? paid[1] : undefined) || (hinted ? hinted[2] : undefined)
  const amount = parseMoney(received?.[1] || (paid ? paid[2] : '') || (hinted ? hinted[1] : '') || (shared ? shared[1] : '') || '')
  const plan = who ? exactRentPlan(state, who) : undefined
  if (knownOnly && !plan) return undefined
  const origin = (who && RENTAL_PROPERTY.test(who) ? sentenceCase(who) : undefined)
    || (plan && (plan.origin || plan.name.replace(/^aluguel\s+(?:d[ao]\s+)?/i, '')))
    || (who && rentPayer(state, normalizeName(who))?.origin)
    || (who && APARTMENT.test(normalizeName(who)) ? 'Apartamento' : undefined)
    || (!who && (hinted || shared) ? inherited : undefined)
  return amount > 0 && origin ? { kind: 'income' as const, amount, category: 'aluguel', date: day.date, origin } : undefined
}

export function readDatedRentPair(state: AppState, text: string, today: string): DatedRentReceipt[] | undefined {
  if (text.includes('?') || !RENT.test(text)) return undefined
  const said = normalizeNumberWords(text.trim()).text.replace(/[.!]+$/, '')
  const parts = said.match(/^(.+?)\s+e\s+(?:mais\s+)?(.+)$/i)
  if (!parts) return undefined
  const first = datedRentFragment(state, parts[1], today)
  if (first) {
    const second = datedRentFragment(state, parts[2], today, first.origin)
    return second ? [first, second] : undefined
  }
  // O nome pode vir depois do último valor. Só se estende ao primeiro
  // quando aquele já tem verbo de recebimento e nenhum outro assunto.
  if (!RENT.test(parts[2]) || RENT_MONTH.test(parts[2]) || !/\brecebi\b/i.test(parts[1])) return undefined
  const second = datedRentFragment(state, `recebi ${parts[2]}`, today)
  const shared = second && datedRentFragment(state, parts[1], today, second.origin)
  return shared && second ? [shared, second] : undefined
}

export function readKnownDatedRentReceipt(state: AppState, text: string, today: string): DatedRentReceipt | undefined {
  if (!/\b(?:recebi|entrou|caiu|pingou|pagou)\b/i.test(text) || /[?;]/.test(text) || RENT_MONTH.test(text)) return undefined
  return datedRentFragment(state, normalizeNumberWords(text.trim()).text.replace(/[.!]+$/, ''), today, undefined, true)
}

/** O segundo valor herda o recebimento quando tem uma origem e data próprias. */
export function readMixedDatedRent(state: AppState, text: string, today: string): {
  cash: Extract<ParsedAction, { kind: 'income' }> & { amount: number; date: string }
  rent: DatedRentReceipt
  expense?: string
} | undefined {
  if (!RENT.test(text) || !/\b(?:freela(?:nce)?|sal[áa]rio)\b/iu.test(text) || text.includes('?')) return undefined
  const said = normalizeNumberWords(text.trim()).text.replace(/[.!]+$/, '')
  for (const join of said.matchAll(MIXED_RENT_CONNECTOR)) {
    const index = join.index ?? 0
    const first = said.slice(0, index).trim()
    const dates = findAllDates(first, today)
    const [when] = dates
    if (dates.length !== 1 || when.kind !== 'date' || when.date > today) continue
    const lead = (first.slice(0, when.start) + ' ' + first.slice(when.end)).replace(/\s+/g, ' ').trim().match(OTHER_RECEIPT)
    if (!lead) continue
    const amount = parseMoney(lead[1])
    if (!(amount > 0)) continue
    const rest = said.slice(index + join[0].length)
    const split = rest.match(MIXED_RENT_EXPENSE)
    const rental = rest.slice(0, split?.index ?? rest.length)
    if (!RENT.test(rental) || RENT_MONTH.test(rental) || findAllDates(rental, today).length !== 1) continue
    const words = rental.replace(/(\bcasa\s+)(um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove)(?=$|\s+(?:hoje|hj|ontem|anteontem|no|via)\b)/giu,
      (match, name: string, number: string) => {
        const value = wordsToNumber([number])
        return value === null ? match : name + value
      })
      .replace(/\b(me\s+)?(?:depositou|transferiu)\s+(?=(?:r\$\s*)?\d)/iu, '$1pagou ')
    const rent = datedRentFragment(state, words, today) || datedRentFragment(state, `recebi ${words}`, today)
    if (!rent) continue
    return {
      cash: { kind: 'income', amount, date: when.date, category: /^freela/iu.test(lead[2]) ? 'freelance' : 'salario' },
      rent,
      expense: split && rest.slice((split.index ?? 0) + split[0].length),
    }
  }
  return undefined
}

const RENT_AMOUNT_ARRIVAL = new RegExp(String.raw`^(?:o\s+)?aluguel\s+de\s+${MONEY}\s+d[ao]\s+(${RENT_NAME})\s+(?:ja\s+)?(?:caiu|entrou|pingou)(?:\s+(.*))?$`, 'u')
const RENT_AMOUNT_PAID = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:ja\s+)?(?:me\s+)?pagou\s+${MONEY}\s+d[eo]\s+aluguel(?:\s+(.*))?$`, 'u')

type RentAmountQuestion = Extract<RentStatement, { kind: 'question' }>

function namedRentAmountQuestion(text: string): RentAmountQuestion | undefined {
  const said = normalizeName(text)
  const arrival = said.match(RENT_AMOUNT_ARRIVAL)
  const paid = !arrival && said.match(RENT_AMOUNT_PAID)
  const property = arrival?.[2] || (paid ? paid[1] : undefined)
  const amount = parseMoney(arrival?.[1] || (paid ? paid[2] : '') || '')
  const dateText = arrival?.[3] || (paid ? paid[3] : '') || ''
  return property && amount > 0 ? { kind: 'question', property, amount, dateText } : undefined
}

function rentalPlans(state: AppState, property: string) {
  const rentals = state.recurring.filter(item => item.kind === 'income' && item.category === 'aluguel')
  const planned = rentals.filter(item => normalizeName(item.origin) === property
    || normalizeName(item.name).replace(/^aluguel\s+(?:d[ao]\s+)?/, '') === property)
  return { rentals, planned }
}

function recordedRent(state: AppState, property: string, { rentals, planned } = rentalPlans(state, property)) {
  // Um inquilino pode pagar mais de um imóvel. Sem vínculo no lançamento, a
  // origem pelo nome dele só pertence a uma casa quando o cadastro é unívoco.
  const planIds = new Set(planned.map(item => item.id))
  const payers = new Set(planned.map(item => normalizeName(item.origin)).filter(origin => origin
    && !rentals.some(item => !planIds.has(item.id) && normalizeName(item.origin) === origin)))
  return state.transactions.filter(tx => tx.type === 'income' && tx.category === 'aluguel'
    && (normalizeName(tx.origin) === property || planIds.has(tx.recurringId ?? '')
      || (!tx.recurringId && payers.has(normalizeName(tx.origin)))))
}

export function answerRentAmountQuestion(state: AppState, rent: RentAmountQuestion, today: string): string {
  const window = rent.dateText ? parsePeriod(rent.dateText, today) : undefined
  const exact = rent.dateText ? findDate(rent.dateText, today) : undefined
  const date = exact?.kind === 'date' && exact.start === 0 && exact.end === rent.dateText.length ? exact.date : undefined
  const period = window && normalizeName(window.span || window.matched) === normalizeName(rent.dateText) ? window.period : undefined
  if (rent.dateText && !date && !period) return 'Qual dia você quer conferir no histórico de aluguel?'
  const matched = recordedRent(state, normalizeName(rent.property)).some(tx => tx.amount === rent.amount && tx.date <= today
    && (date ? tx.date === date : period ? tx.date >= period.from && tx.date <= period.to : tx.date.slice(0, 7) === today.slice(0, 7)))
  const when = date ? `em ${brDate(date)}` : period ? period.label : 'este mês'
  const label = sentenceCase(rent.property)
  return matched ? `Está registrado o recebimento de ${fmtBRL(rent.amount)} de ${label} ${when}.`
    : `Não encontrei recebimento de ${fmtBRL(rent.amount)} de ${label} ${when}.`
}

const RENT_BALANCE_HEAD = /^(?:e\s+)?(?:quanto\s+(?:que\s+)?(?:ainda\s+)?falta|faltam?\s+quantos\s+reais|falta\s+quanto)\s+/u
const RENT_BALANCE_MONTH = /\s+([nd]?(?:este|esse)\s+mes|(?:no\s+)?mes\s+(?:passado|anterior))$/u
const RENT_BALANCE_PAYER = new RegExp(String.raw`^(?:(?:o|a)\s+)?(${RENT_NAME})\s+(?:me\s+)?pagar\s+(?:(?:d[eo]|o)\s+)?aluguel$`, 'u')
const RENT_BALANCE_FROM_PROPERTY = new RegExp(String.raw`^(?:receber\s+)?d[ao]\s+(${RENT_NAME})\s+de\s+aluguel$`, 'u')
const RENT_BALANCE_VALUE = new RegExp(String.raw`^(receber\s+)?(?:d[eo]s?\s+)?(?:aluguel|alugueis)(?:\s+d[ao]\s+(${RENT_NAME}))?$`, 'u')

/** Separa o valor que segue em aberto dos ajustes nas ocorrências já baixadas. */
export function answerRemainingRent(state: AppState, text: string, today: string, propertyInProposal?: string): string | undefined {
  if (!/^\s*(?:e\s+)?(?:(?:me\s+)?(?:lembra|diz|fala|conta|mostra)\s+)?(?:quanto|qnt[oa]?|qto|faltam?)\b/i.test(text)) return undefined
  const normalized = normalizeQuery(text)
  if (!RENT_BALANCE_HEAD.test(normalized)) return undefined
  const said = normalized.replace(/[?!.]+$/, '').replace(RENT_BALANCE_HEAD, '')
  const month = said.match(RENT_BALANCE_MONTH)
  const subject = month ? said.slice(0, month.index).trim() : said
  const value = subject.match(RENT_BALANCE_VALUE)
  const property = subject.match(RENT_BALANCE_PAYER)?.[1] || subject.match(RENT_BALANCE_FROM_PROPERTY)?.[1]
    || value?.[2] || (value && !value[1] ? normalizeName(propertyInProposal) : undefined)
  if (!property && !value) return undefined
  // «Cair» e «vencer» perguntam sobre tempo. O nome do imóvel não inclui esses verbos.
  if (property && /\b(?:cair|vencer|entrar|chegar|pagar)\b/.test(property)) return undefined
  if (!property && !value?.[1]) return 'É o aluguel a receber ou a pagar? Se for de um imóvel específico, diga qual.'

  const period = parsePeriod(month?.[1] || 'este mes', today)?.period
  if (!period) return undefined
  const reference = fromISO(period.from)
  const monthEnd = toISO(new Date(reference.getFullYear(), reference.getMonth() + 1, 0))
  const exact = rentalPlans(state, property || '')
  const spoken = property?.match(/^(casa|apartamento|apto|kitnet|kitinete|imovel|loja|sala|quarto)\s+(?:numero\s+)?(.+)$/u)
  const number = spoken && wordsToNumber(spoken[2].split(/\s+/))
  const key = spoken && number && !exact.planned.length ? `${spoken[1]} ${number}` : property
  const active = (key && key !== property ? rentalPlans(state, key).planned : property ? exact.planned : exact.rentals)
    .filter(item => item.active !== false)
  const label = key ? sentenceCase(key) : 'Aluguéis a receber'
  const when = period.label.replace(/^este mês$/, 'neste mês')
  if (!active.length) return `Não tenho previsão cadastrada para ${label}.`
  const expected = active.flatMap(item => occurrencesBetween(item, period.from, monthEnd, today).flatMap(date => {
    const occurrence = recurringOccurrenceState(state, item, date, today)
    return occurrence.record?.status === 'skipped' ? [] : [{ item, date, occurrence }]
  }))
  if (!expected.length) return `${label} · sem vencimento previsto ${when}.`

  let forecast = 0
  let received = 0
  let remaining = 0
  for (const { item, date, occurrence } of expected) {
    const plannedAmount = Math.round(item.amount * 100)
    const parts = partialReceipts(state, item, date, today).reduce((sum, tx) => sum + Math.round(tx.amount * 100), 0)
    forecast += plannedAmount
    received += parts
    if (occurrence.resolved) {
      const payment = occurrence.transaction
      if (payment?.type === 'income' && payment.date <= today) received += Math.round(payment.amount * 100)
      else if (!payment && date <= today) received += Math.round((occurrence.record?.amount || 0) * 100)
    } else {
      remaining += Math.max(0, plannedAmount - parts)
    }
  }
  const summary = `${label} ${when}. Previsto: ${fmtBRL(forecast / 100)}. Recebido: ${fmtBRL(received / 100)}.`
  if (remaining > 0) return summary + ` Falta receber ${fmtBRL(remaining / 100)} pela previsão cadastrada.`
  if (received >= forecast) return summary + ' O valor recebido cobre a previsão.'
  const difference = received > 0 ? ` A diferença para a previsão foi de ${fmtBRL((forecast - received) / 100)}.` : ''
  return summary + ' Sem valor em aberto no Planejamento.' + difference
}

/** Consulta só a origem identificada, usando a data do próprio turno. */
export function answerAutonomoRent(state: AppState, text: string, today: string): string | undefined {
  const said = normalizeName(text).replace(/[?!.]+$/, '')
  const next = said.match(NEXT_RENT) || said.match(NEXT_NAMED_RENT)
  const received = (text.trim().endsWith('?') || /\bja\b/.test(said))
    && (said.match(RENT_DEPOSITED) || said.match(TENANT_PAID) || said.match(NAMED_TENANT_PAID))
  const property = next?.[1] || (received ? received[1] : undefined)
  if (!property) return undefined
  const label = sentenceCase(property)
  const plans = rentalPlans(state, property)
  const { planned } = plans
  if (next) {
    const active = planned.filter(item => item.active !== false)
    if (!active.length) return `Não tenho previsão cadastrada para ${label}.`
    const nearest = active
      .flatMap(item => occurrencesBetween(item, today, addDays(today, 70))
        .filter(date => !item.occurrences?.some(o => o.date === date)
          && !state.transactions.some(tx => tx.recurringId === item.id && tx.occurrenceDate === date && tx.date <= today))
        .map(date => ({ date, amount: item.amount })))
      .sort((a, b) => a.date.localeCompare(b.date))[0]
    return nearest
      ? `${label} tem previsão de ${fmtBRL(nearest.amount)} para ${brDate(nearest.date)}. A entrada aparece no saldo depois que você confirmar o recebimento.`
      : `Não encontrei vencimento de ${label} nos próximos 70 dias.`
  }

  const when = received ? received[2]?.trim() : undefined
  const asked = when ? parsePeriod(when, today) : parsePeriod('este mês', today)
  const saidPeriod = normalizeName(asked?.span || asked?.matched)
  if (!asked || (when && when !== saidPeriod && when.replace(/^(?:n[ao]|em)\s+/, '') !== saidPeriod)) {
    return undefined
  }
  const { from, to, label: periodLabel } = asked.period
  const matches = recordedRent(state, property, plans).filter(tx => tx.date >= from && tx.date <= to && tx.date <= today)
  if (!matches.length) {
    const lead = when ? 'Não encontrei' : 'Ainda não. Não encontrei'
    return `${lead} recebimento de ${label} registrado ${periodLabel}.`
  }
  const total = matches.reduce((sum, tx) => sum + Math.round(tx.amount * 100), 0)
  return `Sim — está registrado: ${label} entrou ${fmtBRL(total / 100)} ${periodLabel} (dado real).`
}

const REFUNDABLE_DEPOSIT = new RegExp(String.raw`${MONEY}\s+de\s+cau[çc][ãa]o\s+(?:reembols[áa]vel|que\s+(?:vou|tenho\s+que)\s+devolver)(?:\s+d[ao]\s+${PROPERTY})?[.!]*$`, 'iu')

export function readRefundableRentDeposit(text: string): { rent?: string; amount: number } | undefined {
  const said = normalizeNumberWords(text).text
  const deposit = REFUNDABLE_DEPOSIT.exec(said)
  if (!deposit) return undefined
  const amount = parseMoney(deposit[1])
  if (!(amount > 0)) return undefined
  const before = said.slice(0, deposit.index).trim()
  if (/^(?:(?:hoje|hj|ontem|anteontem)\s+)?recebi$/i.test(before)) return { amount }
  const rent = before.match(/^(recebi\s+[^?!;]+?\baluguel\b[^?!;]*?)[,\s]+(?:e\s+mais|e|mais)$/i)?.[1]
  return rent ? { rent, amount } : undefined
}

// Relato sobre o inquilino, sem confirmação de entrada.
const TENANT_DELAY = /^(.+?)\s+enrolou(?:\s*[,;]\s*|\s+|$)(?:(?:e|mas)\s+)?(.*)$/u
const TENANT_PROMISE = /^(.+?)\s+((?:falou|disse|avisou)\s+que\s+.+|ficou\s+de\s+pagar.*|prometeu\s+(?:pagar|depositar|transferir).*)$/u
const PAYMENT_PROMISE = /^(?:(?:falou|disse|avisou)\s+que|ficou\s+de|prometeu)\s+(?:so\s+)?(?:(?:vai|ia)\s+pagar|paga|pagar|depositar|transferir)(?:\s+o\s+aluguel)?(?:\s+(.+))?$/u
const RESCHEDULED_PAYMENT = /^(?:falou|disse|avisou)\s+que\s+nao\s+(?:vai\s+mais|vai|ia)\s+pagar\s+[^;?!]+?(?:,\s*|\s+)(?:mas\s+(?:sim\s+)?|e\s+sim\s+)(?:vai\s+pagar\s+)?(.+)$/u
const WEEKDAY = /^(?:(?:na|no)\s+)?(?:domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:-feira)?$/u

function promisedDate(text: string, today: string): string | undefined {
  const nextMonth = text.match(/^(?:no\s+)?dia\s+(\d{1,2})\s+d[eo]\s+(?:mes\s+(?:que\s+vem|seguinte)|proximo\s+mes)$/)
  if (nextMonth) {
    const day = Number(nextMonth[1])
    const from = fromISO(today)
    const date = dateForDayOfMonth(from.getFullYear(), from.getMonth() + 1, day)
    return date.getDate() === day ? toISO(date) : undefined
  }
  const bare = text.match(/^(?:no\s+)?dia\s+(\d{1,2})$/)
  if (bare) {
    const day = Number(bare[1])
    if (day < 1 || day > 31) return undefined
    const from = fromISO(today)
    for (let offset = 0; offset < 3; offset++) {
      const date = dateForDayOfMonth(from.getFullYear(), from.getMonth() + offset, day)
      const iso = toISO(date)
      if (date.getDate() === day && iso >= today) return iso
    }
    return undefined
  }
  const when = WEEKDAY.test(text) ? text + ' que vem' : text
  const date = findDate(when, today)
  if (!date || date.start !== 0 || date.end !== when.length) return undefined
  if (date.kind === 'ambiguous') return date.options.find(option => option.value >= today)?.value
  if ((date.kind === 'date' || (date.kind === 'future' && !date.imprecise)) && date.date >= today) return date.date
  return undefined
}

function rentPayer(state: AppState, text: string): { origin?: string } | undefined {
  const subject = text.replace(/^(?:o|a)\s+/, '')
  const tenant = subject.match(/^inquilin[oa](?:\s+(?:d[ao]\s+)?(.+))?$/u)
  const named = state.recurring.find(item => item.kind === 'income' && item.category === 'aluguel' && normalizeName(item.origin) === subject)?.origin
    || state.transactions.find(item => item.type === 'income' && item.category === 'aluguel' && normalizeName(item.origin) === subject)?.origin
  if (!tenant && !named) return undefined
  return { origin: named || (tenant?.[1] ? sentenceCase(tenant[1]) : undefined) }
}

const ADVANCE_PAID = /^(?<origin>.+?)\s+(?:ja\s+)?(?:me\s+)?pagou\s+(?:o\s+)?aluguel\s+d[eo]\s+(?:mes\s+que\s+vem|proximo\s+mes)(?<when>\s+(?:hoje|ontem|anteontem))?$/u
const ADVANCE_RECEIVED = new RegExp(String.raw`^(?:(?<when>hoje|ontem|anteontem)\s+)?recebi\s+(?<amount>${MONEY})\s+adiantad[oa]\s+d[ao]\s+(?<origin>${RENT_NAME})$`, 'u')

export function readAdvancedRent(state: AppState, text: string, today: string) {
  if (text.includes('?')) return undefined
  const said = normalizeName(normalizeNumberWords(text).text).replace(/[.!]+$/, '')
  const advance = (said.match(ADVANCE_PAID) || said.match(ADVANCE_RECEIVED))?.groups
  if (!advance) return undefined
  const named = rentPayer(state, advance.origin)
  const literalProperty = RENTAL_PROPERTY.test(advance.origin) || /^(?:apartamento|apto|kitnet)$/.test(advance.origin)
  const label = named?.origin || (literalProperty ? sentenceCase(advance.origin) : undefined)
  if (!label) return undefined
  const next = monthPeriod(today, -1, today)
  const property = normalizeName(label)
  const rent = state.recurring.filter(r => {
    if (r.kind !== 'income' || r.category !== 'aluguel') return false
    const registered = normalizeName(r.origin) || normalizeName(r.name).replace(/^aluguel\s+(?:d[aoe]\s+)?/, '')
    return registered === property
  })
    .flatMap(rec => occurrencesBetween(rec, next.from, next.to, today).map(due => ({ rec, due })))
  if (rent.length !== 1) return { note: 'Qual é o vencimento do aluguel do mês que vem? Confira a previsão no Planejamento.' }
  const [{ rec, due }] = rent
  const status = recurringOccurrenceState(state, rec, due, today)
  if (status.futurePaymentDate) return { note: 'Esse vencimento já tem um recebimento com data futura. Confira em Movimentações.' }
  if (status.resolved) return { note: `O aluguel de ${label} com vencimento em ${brDate(due)} já tem baixa.` }
  const amount = advance.amount ? parseMoney(advance.amount) : rec.amount
  if (amount !== rec.amount || !(amount > 0)) return { note: `O aluguel de ${label} que vence em ${brDate(due)} está cadastrado em ${fmtBRL(rec.amount)}. Quanto entrou para esse vencimento?` }
  const paid = advance.when ? findDate(advance.when.trim(), today) : undefined
  const date = paid?.kind === 'date' ? paid.date : today
  const action = { kind: 'recurring-confirm' as const, recurringId: rec.id, occurrenceDate: due, amount, date,
    description: rec.name, advancedRent: true }
  return { action }
}

const PROMISED_AMOUNT = new RegExp(String.raw`^${MONEY}\s+(.+)$`, 'iu')
const PAID_AMOUNT = new RegExp(String.raw`^${MONEY}$`, 'iu')
const PAID_AFTER_DELAY = /^(.+?)\s+(?:enrolou(?:\s+(?:hoje|ontem|anteontem))?|ficou\s+de\s+pagar\s+[^?;]+?)(?:\s*[,;]\s*(?:mas\s+)?|\s+mas\s+)(?:so\s+)?(?:caiu|entrou|pagou)\s+(.+)$/u

export function normalizeReceiptAfterDelay(state: AppState, text: string, today: string): string | undefined {
  if (text.includes('?')) return undefined
  const said = normalizeName(normalizeNumberWords(text).text).replace(/[.!]+$/, '')
  const match = said.match(PAID_AFTER_DELAY)
  const origin = match && rentPayer(state, match[1])?.origin
  if (!match || !origin) return undefined
  const tail = match[2]
  const date = findDate(tail, today)
  if (!date) return undefined
  const left = [tail.slice(0, date.start), tail.slice(date.end)].join(' ').trim()
    .replace(/^,\s*/, '').replace(/\s*,?\s+d[eo]\s+aluguel$/, '').trim()
  if (!left) return `o aluguel do ${origin} caiu ${date.text}`
  const paid = left.match(PAID_AMOUNT)?.[1]
  return paid && parseMoney(paid) > 0 ? `recebi ${paid} de aluguel do ${origin} ${date.text}` : undefined
}

const EXPECTED_RENT = new RegExp(String.raw`^(?:o\s+)?aluguel\s+d[ao]\s+(${RENT_NAME})\s+(?:deve|vai)\s+(?:cair|entrar)\s+(.+)$`, 'u')
const PROMISED_REMAINDER = /^(?:ficou\s+de\s+pagar|prometeu\s+pagar)\s+o\s+(?:resto|restante)(?:\s+(.+))?$/
const PROPERTY_IN_PROMISE = new RegExp(String.raw`(?:^(?:a\s+|o\s+)?|\s+d[ao]\s+)(${PROPERTY})$`, 'u')
const WAITING_FOR_RENT = new RegExp(String.raw`^(?:(?:to|estou)\s+)?aguardando\s+(?:os?\s+)?${MONEY}\s+d[eo]\s+aluguel\s+d[ao]\s+(.+)$`, 'u')

function pendingRentNote(label: string | undefined, when: string | undefined, today: string, expected = false): string {
  const quoted = when?.match(PROMISED_AMOUNT)
  const promisedAmount = quoted ? parseMoney(quoted[1]) : 0
  const date = when ? promisedDate(quoted?.[2] || when, today) : undefined
  const value = promisedAmount > 0 ? ` de ${fmtBRL(promisedAmount)}` : ''
  const owner = label ? ` do aluguel ligado a ${label}` : ' do aluguel'
  if (date) {
    const kind = expected ? 'previsão' : 'promessa'
    return `Você informou uma ${kind} de pagamento${value}${owner} para ${brDate(date)}. Continua pendente até o dinheiro entrar.`
  }
  if (when) return `O pagamento${owner} continua pendente. Qual é a data que combinaram? Nenhum valor entrou no saldo.`
  return `O pagamento${owner} continua pendente pelo seu relato. Quando cair, diga o valor e em que dia entrou.`
}

export function answerTenantPromise(state: AppState, text: string, today: string): string | undefined {
  if (text.includes('?')) return undefined
  const said = normalizeName(normalizeNumberWords(text).text).replace(/[.!]+$/, '')
  const remainder = said.match(PROMISED_REMAINDER)
  if (remainder) {
    const date = remainder[1] && promisedDate(remainder[1], today)
    return date ? `O restante ficou pendente, com pagamento prometido para ${brDate(date)}.`
      : 'O restante ficou pendente. Qual foi a data combinada?'
  }
  const expected = said.match(EXPECTED_RENT)
  if (expected) return pendingRentNote(sentenceCase(expected[1]), expected[2], today, true)
  const waiting = said.match(WAITING_FOR_RENT)
  if (waiting) {
    const rest = waiting[2]
    const due = findDate(rest, today)
    if (due && due.start > 0 && due.end === rest.length) {
      return pendingRentNote(sentenceCase(rest.slice(0, due.start)), waiting[1] + ' ' + due.text, today, true)
    }
  }
  const delay = said.match(TENANT_DELAY)
  const report = delay || said.match(TENANT_PROMISE)
  if (!report) return undefined
  const tenant = rentPayer(state, report[1])
  const property = report[1].match(PROPERTY_IN_PROMISE)?.[1]
  if (!tenant && !property) return undefined
  const label = property ? sentenceCase(property) : tenant?.origin
  const promise = report[2]?.match(PAYMENT_PROMISE) || report[2]?.match(RESCHEDULED_PAYMENT)
  if (!promise && (!delay || report[2])) return undefined
  const when = promise?.[1]?.replace(/^o\s+(?:resto|restante)(?:\s+|$)/, '')
  return pendingRentNote(label, when, today)
}

export function incompleteRentArrival(text: string, today: string): IncompleteIntent | undefined {
  const match = text.trim().match(/^(?:o\s+)?aluguel\s+d[ao]\s+([\p{L}][\p{L}\p{M}\d'’ -]*?)\s+(?:j[áa]\s+)?(?:caiu|entrou|pingou)\s+([^?!;]+?)[.!]*$/iu)
  if (!match) return undefined
  const [, origin, when] = match
  const ambiguous = /^(?:(?:em|num|no)\s+)?(?:algum\s+|um\s+)?dia\s+(?:de|da)\s+semana$/i.test(when)
  const date = ambiguous ? undefined : findDate(when, today)
  if (!ambiguous && (!date || date.start !== 0 || date.end !== when.length)) return undefined
  const exact = date?.kind === 'date' ? date.date : undefined
  return { partial: { kind: 'income', origin: sentenceCase(origin), category: 'aluguel', date: exact },
    missing: exact ? ['amount'] : ['date', 'amount'] }
}
