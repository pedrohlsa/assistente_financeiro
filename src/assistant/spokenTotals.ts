import type { ParsedAction } from '../models/types'
import { fmtBRL, parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { analyzeMessage, looksLikeQuestion, looksPast, segment } from './clauses'
import { readRidePayoutApp } from './platformPayout'
import { normalizeNumberWords } from './numbers'
import { readDraftPurchaseDate, type IncompleteIntent } from './drafts'
import { parseDriverDay } from './semantic/driverDay'
import { findAllDates, findDate } from './dates'

const MONEY = String.raw`(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?!\d|[.,]\d)(?:\s+(?:reais?|contos?|pila))?`
const INCLUDED_ITEM = String.raw`${MONEY}\s+(?:d[eo]\s+(?:frete|entrega|taxas?|juros|servi[cç]o|gorjetas?)|(?:no|via|por)\s+pix|em\s+dinheiro)\b`
const INCLUDED = new RegExp(String.raw`(?:\s*,\s*|\s+)(?:e\s+)?(?:incluindo|contando(?:\s+com)?|dos\s+quais|dest[ea]s|dess[ea]s|j[áa]\s+com)\s+(?:[oa]s?\s+)?(${INCLUDED_ITEM}(?:(?:\s+e\s+|,\s*)${INCLUDED_ITEM})*)`, 'i')
const ITEMS = new RegExp(INCLUDED_ITEM, 'gi')
const TRAILING_TOTAL = new RegExp(String.raw`(?:,(?!\d)|(?<!\d),|;)\s*(?:(?:e\s+)?(?:tudo\s+deu|somando\s+d[aá]|total(?:\s+de|\s+foi)?|ao\s+todo|no\s+total)\s+${MONEY}|${MONEY}\s+(?:no\s+total|ao\s+todo))[.!]*$`, 'i')

const PAYMENT_HEAD = new RegExp(String.raw`^(\s*(?:(?:eu|hoje|ontem|anteontem)\s+){0,3}(?:gastei|paguei|comprei)\s+)${MONEY}((?:\s+(?!r\$|\d)[^,;!?]*)?)$`, 'i')
const PAYMENT_SHARE = new RegExp(String.raw`^${MONEY}\s+(?:(?:foi|paguei|passei)\s+)?(.+?)$`, 'i')
const CASH_METHOD = /^(?:(?:via|no|por|pelo)\s+pix|em\s+(?:dinheiro|especie)|(?:no|por|em)\s+debito|no\s+cartao\s+de\s+debito)$/
const CREDIT_PREFIX = /^(?:no|na|pelo|pela|em)\s+(?:(?:cartao\s+)(?:d[oa]\s+)?)?/
const CREDIT_GENERIC = /^(?:no|pelo)\s+(?:cartao(?:\s+de\s+credito)?|credito)$/
const SHARE_INSTALLMENTS = /\s+(?:em\s+)?\d+\s*(?:x|vezes|parcelas?)$/i
const PAYMENT_PREFIX = String.raw`(?<prefix>(?:(?:eu|hoje|hj|ontem|anteontem|agora|j[áa])\s+){0,4})(?<verb>paguei|recebi|me\s+pag(?:ou|aram))\s+(?:(?:s[óo]|apenas|somente)\s+)?`
const PARTIAL_FROM_TOTAL = new RegExp(String.raw`^${PAYMENT_PREFIX}(?<paid>${MONEY})\s+(?:dos|das|de\s+um\s+total\s+de)\s+(?<total>${MONEY})(?=$|[.,;!?]|\s+(?:d[aeo]s?|n[ao]|em|pel[ao]|hoje|ontem|e)\b)(?<tail>[\s\S]*)$`, 'i')
const HALF_FROM_TOTAL = new RegExp(String.raw`^${PAYMENT_PREFIX}(?:a\s+)?(?:metade|1\s*/\s*2)\s+(?:dos|das|de\s+um\s+total\s+de)\s+(?<total>${MONEY})(?<label>\s+d[aeo]s?\s+[^,;!?]+?)?(?:\s*[,;]\s*(?:deu|foram|ficou\s+em)\s+(?<paid>${MONEY}))?\s*[.!]*$`, 'i')
const NET_VALUE = String.raw`${MONEY}\s+(?:limp[oa]s?|l[íi]quid[oa]s?)(?![\wÀ-ÿ])`
const DRIVER_RESULT_START = String.raw`(?:(?:eu|hoje|hj|ontem|anteontem|agora|j[áa])\s+){0,4}(?:fiz|fechei|ganhei|faturei|tirei|recebi|deu|ficou|sobrou)\s+`
const FARE_SUBTOTAL = new RegExp(String.raw`^((?:(?:eu|hoje|hj|ontem|anteontem|agora|j[áa])\s+){0,4})(ganhei|faturei|recebi|fiz)\s+(.+?)(?:\s*[,;]\s*|\s+)(?:somando(?:\s+(?:deu|d[aá]))?|total(?:\s+(?:de|foi))?|ao\s+todo|no\s+total)\s+${MONEY}(?=$|[.,;!]|\s+e\s+)(.*)$`, 'i')
const OPERATING_COST = String.raw`(?:gastos?|custos?|despesas?|combust[íi]vel|gasolina|etanol|diesel|ped[áa]gio|aluguel\s+d[eo]\s+carro)(?![\wÀ-ÿ])`
const NET_WITH_COST = new RegExp(String.raw`(?:(?:^|[,;]\s*|\s+e\s+)${DRIVER_RESULT_START}|\b(?:sobrou|sobraram|ficou)\s+|[,;]\s*)${NET_VALUE}\s+(?:j[áa]\s+)?(?:com|depois\s+d[aeo]s?|descontando|tirando|abatendo)\s+(?:[ao]s?\s+)?(?:${MONEY}\s+(?:d[aeo]|em)\s+)?${OPERATING_COST}`, 'i')
const BOTH_NET_AND_GROSS = new RegExp(String.raw`^(?<lead>(?:(?:eu|hoje|hj|ontem|anteontem|agora|j[áa])\s+){0,4})(?:fechei(?:\s+o\s+dia)?(?:\s+(?:em|com))?|fiz|ganhei|faturei|tirei|recebi|deu|ficou|sobrou)\s+${MONEY}\s+brut[oa]s?(?:\s+(?:na|no|pela|pelo|da|do)\s+(?<platform>uber|99|in\s*drive[r]?))?(?:\s+e\s+|,\s*)(?:(?:ficou|sobrou|deu|recebi)\s+)?${NET_VALUE}(?:(?:\s*,\s*|\s+e\s+)(?<work>(?:rodei|trabalhei|dirigi|andei)\b[^?!]*?))?[.!]*$`, 'i')
const NET_AFTER_PAYMENTS = new RegExp(String.raw`(?:[,;]\s*|\s+e\s+)(?:sobrou|sobraram|ficou)\s+${NET_VALUE}[.!]*$`, 'i')
const CARD_PURCHASE_SAID = /^(?:(?:eu|hoje|hj|ontem|anteontem|j[áa])\s+){0,4}(?:comprei|parcelei|passei|paguei|financiei)\b/i
const CARD_INSTALLMENT_QUOTE = new RegExp(String.raw`(?<![\d.,])(\d+)\s*(?:x|vez(?:es)?|parcelas?)\s+(?:de|com|no\s+valor\s+de)\s+${MONEY}`, 'i')
const CARD_TOTAL_SAID = new RegExp(String.raw`\b(?:por|de|custou|total(?:\s+de|\s+foi)?|comprei|parcelei|passei|paguei|financiei)\s+${MONEY}(?=\s*(?:$|no\s|na\s|pelo\s|pela\s))`, 'i')
const AT_ONCE = /(?<![\wÀ-ÿ])[àa]\s+vista(?![\wÀ-ÿ])/i
const CASH_PURCHASE_TENDER = /(?<![\wÀ-ÿ])(?:(?:via|por|no|pelo)\s+pix|em\s+(?:dinheiro|esp[ée]cie)|(?:no|por|em)\s+(?:cart[ãa]o\s+de\s+)?d[ée]bito)(?![\wÀ-ÿ])/i
const INVOICE_LIST_HEAD = /^(?<lead>(?:(?:eu|hoje|hj|ontem|anteontem|j[áa])\s+){0,4})(?:paguei|quitei)\s+/i
const INVOICE_LIST_ITEM = new RegExp(String.raw`^(?:mais\s+)?(?:paguei\s+|quitei\s+)?${MONEY}\s+(?:(da\s+fatura|d[aeo]\s+faturas?)\s+)?d[ao]\s+(.+?)$`, 'i')
const PAYSLIP_NET = new RegExp(String.raw`^(?<lead>(?:(?:eu|hoje|hj|ontem|anteontem)\s+){0,3})(?:(?:a\s+empresa|o\s+patr[ãa]o)\s+)?(?:me\s+)?descont(?:ou|aram)\s+${MONEY}\s+(?:(?:na|em)\s+folha|d[eo]\s+(?:meu\s+)?sal[áa]rio|de\s+(?:inss|irrf))(?:\s+de\s+pagamento)?(?:\s*[,;]\s*(?:e\s+)?|\s+e\s+)(?<when>(?:hoje|hj|ontem|anteontem)\s+)?(?:recebi|caiu|entrou)\s+(?<received>${MONEY})(?:\s+l[íi]quid[oa]s?)?(?:\s+de\s+sal[áa]rio)?(?<after>\s+(?:hoje|hj|ontem|anteontem))?(?<rest>[.!]*|\s+e\s+(?:paguei|gastei|comprei|abasteci)\b[^?]*?)$`, 'i')

type ReconciledTotal = { text?: string; issue?: string; workText?: string; workPlatform?: string; receiptPlatform?: string; companionText?: string; dateQuestion?: IncompleteIntent['purchaseDateQuestion'] }

type PaymentShare = { amount: number; card?: string; installments?: string }

function linkedInvoicePayments(text: string, cardNames: string[]): ReconciledTotal | undefined {
  const lead = text.match(INVOICE_LIST_HEAD)
  if (!lead || !/\bfatura\b/i.test(text) || cardNames.length < 2) return undefined
  const parts = text.slice(lead[0].length).replace(/[.!]+$/, '').split(/\s+e\s+|[,;]\s+(?:e\s+)?/)
  if (parts.length < 2 || parts.length > 4) return undefined
  const bills = parts.map(part => part.trim().match(INVOICE_LIST_ITEM))
  if (!bills.every(Boolean) || !bills.some(item => item[2])) return undefined
  const known = bills.map(item => cardNames.find(name => normalizeName(name) === normalizeName(item[3])))
  if (!known.every(Boolean)) return undefined
  return { text: lead.groups.lead + bills.map((item, i) => `paguei R$ ${item[1]} da fatura do ${known[i]}`).join(' e ') }
}

function creditPurchaseTerms(text: string, today: string, cardNames: string[]): ReconciledTotal | undefined {
  if (!AT_ONCE.test(text) && !CARD_INSTALLMENT_QUOTE.test(text) && !CASH_PURCHASE_TENDER.test(text)) return undefined
  let rewritten = text
  for (const part of segment(text, today).reverse()) {
    const phrase = part.text
    if (!CARD_PURCHASE_SAID.test(phrase) || looksLikeQuestion(phrase)) continue
    const perInstallment = phrase.match(CARD_INSTALLMENT_QUOTE)
    if (perInstallment) {
      const before = phrase.slice(0, perInstallment.index).replace(/\s+em\s*$/i, '').trimEnd()
      const price = before.match(CARD_TOTAL_SAID)
      const itemized = Number(perInstallment[1]) * cents(parseMoney(perInstallment[2]))
      if (price && cents(parseMoney(price[1])) !== itemized) {
        return { issue: `As parcelas somam ${fmtBRL(itemized / 100)}, e você informou ${fmtBRL(parseMoney(price[1]))} no total. Qual foi o total cobrado no cartão?` }
      }
      continue
    }
    if (/\b(?:faturas?|parcelas?)\b|\d+\s*(?:x|vezes)\b/i.test(phrase)) continue
    const tender = phrase.match(CASH_PURCHASE_TENDER)
    const target = normalizeName(tender ? phrase.replace(tender[0], ' ') : phrase)
    const credit = /\b(?:no|pelo)\s+(?:cartao|credito)\b/.test(target)
      || cardNames.some(name => {
        const card = normalizeName(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(String.raw`(?<![\wÀ-ÿ])(?:n[ao]|pel[ao])\s+${card}(?![\wÀ-ÿ])`).test(target)
      })
    if (tender && !credit && /\bcomprei\b/i.test(phrase)
      && !/\b(?:mas|por[ée]m|s[óo]\s+que)\b/i.test(phrase)) {
      const replacement = phrase.replace(tender[0], ' ').replace(AT_ONCE, ' ')
      rewritten = rewritten.slice(0, part.start) + replacement + rewritten.slice(part.start + phrase.length)
    } else if (!tender && credit && AT_ONCE.test(phrase)) {
      const at = part.start + phrase.search(AT_ONCE)
      rewritten = rewritten.slice(0, at) + 'em 1x' + rewritten.slice(at + phrase.match(AT_ONCE)[0].length)
    }
  }
  return rewritten !== text ? { text: rewritten } : undefined
}

function partialSpokenPayment(text: string, driver: boolean): ReconciledTotal | undefined {
  const half = text.match(HALF_FROM_TOTAL)?.groups
  const part = half || text.match(PARTIAL_FROM_TOTAL)?.groups
  if (!part) return undefined
  const label = part.tail ?? part.label ?? ''
  const source = driver && /^(?:recebi|me\s+pag)/i.test(part.verb)
    ? normalizeName(label).match(/^(?:d[ao]|n[ao]|pel[ao])\s+(uber|99|in\s*drive[r]?)(?:\s+(?:hoje|ontem|anteontem))?[.!]*$/)?.[1] : undefined
  const receiptPlatform = source ? readRidePayoutApp(source) : undefined
  const total = cents(parseMoney(part.total))
  const paid = part.paid ? cents(parseMoney(part.paid)) : total / 2
  if (half && part.paid && Math.abs(paid - total / 2) > 0.5) {
    return { issue: `Você disse metade de ${fmtBRL(total / 100)} e informou ${fmtBRL(paid / 100)}. Qual valor realmente foi ${receiptPlatform ? 'recebido' : 'pago'}?`, receiptPlatform }
  }
  if (!(paid > 0) || paid > total || !Number.isInteger(paid)) {
    return { issue: receiptPlatform ? `Qual foi o valor recebido da ${receiptPlatform}, em reais e centavos?`
      : 'Qual foi o valor pago, em reais e centavos? Use o valor que entrou ou saiu da conta.', receiptPlatform }
  }
  const verb = /^me\s+/i.test(part.verb) ? 'recebi' : part.verb
  const partialBill = /^paguei$/i.test(verb) && paid < total && /^\s+d[aeo]s?\s+(?!fatura\b)/i.test(label)
  return { text: `${part.prefix}${verb} ${String(paid / 100).replace('.', ',')}${partialBill ? ' de parte' : ''}${label}` }
}

const HOUSE_BILL = new RegExp(String.raw`^(?:(?:a|o)\s+)?(?:conta\s+d[aeo]\s+)?(?<bill>[áa]gua|luz|energia|internet|condom[ií]nio|telefone|g[áa]s(?:\s+d[ae]\s+(?:casa|cozinha))?)\s+(?:de|era|deu|veio|chegou(?:\s+em)?|ficou\s+em|custou)\s+(?<total>${MONEY})(?<tail>.*)$`, 'iu')
const HOUSE_BILL_PAID = new RegExp(String.raw`^(?:(?:eu|j[áa])\s+)*(?:(?<firstDate>hoje|hj|ontem|anteontem)\s+)?paguei\s+(?:(?:s[óo]|apenas|somente)\s+)?(?:(?<paid>${MONEY})|(?<half>(?:a\s+)?metade)|(?<full>tud[oa]|o\s+total|a\s+conta\s+toda))\s*(?<when>.*)$`, 'iu')
const HOUSE_BILL_UNPAID = /^(?:(?:eu|ainda|j[áa])\s+)*(?:n[ãa]o|n|nem)\s+paguei\b/iu
const HOUSE_BILL_NEXT = /(?:[,;.!]\s*(?:e\s+)?|\s+e\s+)(?=(?:(?:eu|j[áa]|hoje|hj|ontem|anteontem)\s+){0,3}(?:paguei|gastei|comprei|recebi|quanto|qnto|qto|qual|quais|(?:ainda\s+)?faltam?)\b)/iu
const HOUSE_BILL_REMAINDER = new RegExp(String.raw`^(?:ainda\s+)?faltam?\s+${MONEY}[.!]*$`, 'iu')
const HOUSE_BILL_REMAINDER_QUESTION = /^(?:quanto|qnto|qto)\s+(?:ainda\s+)?falta\s*\??$/iu

/** Reaproveita a leitura de pagamento parcial quando o valor da conta veio primeiro. */
export function readQuotedUtilityPayment(input: string, today: string): {
  text?: string; note?: string; question?: string; questionField?: 'date'; pendingPaymentText?: string; answeredBalance?: boolean
} | undefined {
  const verb = /\bpaguei\b/i.exec(input)
  if (!verb || !/^\s*(?:(?:a|o)\s+)?(?:conta\b|[áa]gua\b|luz\b|energia\b|internet\b|condom[ií]nio\b|telefone\b|g[áa]s\b)/iu.test(input)) return undefined
  const fromVerb = verb.index + verb[0].length
  const boundary = input.slice(fromVerb).match(HOUSE_BILL_NEXT)
  const end = boundary ? fromVerb + (boundary.index || 0) : input.length
  const main = input.slice(0, end).trim()
  const isQuestion = /\?[!.?]*$/.test(main)
  const quoted = normalizeNumberWords(main.replace(/[.!?]+$/, '')).text.match(HOUSE_BILL)?.groups
  if (!quoted) return undefined
  const total = cents(parseMoney(quoted.total))
  if (!(total > 0)) return undefined
  let rest = boundary ? input.slice(end + boundary[0].length).trim() : ''
  const namedBill = normalizeName(quoted.bill)
  const bill = /^gas(?:\s+da\s+casa)?$/.test(namedBill) ? 'gás de cozinha' : quoted.bill
  const tail = quoted.tail.trim().replace(/^,\s*/, '')
  const contrast = /^(?:mas|por[ée]m)\b/i.test(tail)
  const statement = tail.replace(/^(?:e|mas|por[ée]m)\s+/i, '')
  if (HOUSE_BILL_UNPAID.test(statement) && !isQuestion) {
    return { text: rest || undefined, note: `A conta de ${bill} de ${fmtBRL(total / 100)} segue pendente pelo seu relato.` }
  }
  const paid = statement.match(HOUSE_BILL_PAID)?.groups
  if (!paid) return undefined
  const after = paid.when.replace(/\b(?:(?:no|via|pelo)\s+pix|em\s+dinheiro)\b/gi, '').trim()
  const date = after ? findDate(after, today) : null
  if (after && (!date || date.start !== 0 || date.end !== after.length)) {
    if (contrast && !isQuestion) return { text: [statement, rest].filter(Boolean).join('; '), note: `A conta de ${bill} veio em ${fmtBRL(total / 100)}.` }
    return { text: rest || undefined, question: `Qual foi o valor pago da conta de ${bill} e em que dia?` }
  }
  const firstDate = paid.firstDate ? findDate(paid.firstDate, today) : null
  const conflict = paid.firstDate && date && (firstDate?.kind !== 'date' || date.kind !== 'date' || firstDate.date !== date.date)
  const dateQuestion = `Em que dia o pagamento da conta de ${bill} aconteceu?`
  const when = after || paid.firstDate || ''
  if (isQuestion && conflict) return { text: rest || undefined, question: dateQuestion, questionField: 'date' }
  if (isQuestion) return { text: [`quanto gastei com ${bill} ${when}?`, rest].filter(Boolean).join('; ') }
  const amount = paid.paid ? cents(parseMoney(paid.paid)) : paid.half ? total / 2 : total
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > total) {
    return { text: rest || undefined, question: `Você informou uma conta de ${bill} de ${fmtBRL(total / 100)}. Qual foi o valor efetivamente pago, em reais e centavos?` }
  }
  const prep = /^(?:gas|condominio|telefone)\b/.test(namedBill) ? 'do' : 'da'
  const expense = `paguei ${String(amount / 100).replace('.', ',')} dos ${String(total / 100).replace('.', ',')} ${prep} ${bill}`
  const normalized = partialSpokenPayment(expense, false)?.text
  if (!normalized) return undefined
  if (conflict) return { text: rest || undefined, question: dateQuestion, questionField: 'date', pendingPaymentText: normalized }
  let note: string | undefined
  const asked = HOUSE_BILL_REMAINDER_QUESTION.test(rest)
  const reported = normalizeNumberWords(rest).text.match(HOUSE_BILL_REMAINDER)
  if (asked || reported) {
    const balance = total - amount
    note = `Pelos valores que você informou, ficam ${fmtBRL(balance / 100)} a pagar se confirmar esse pagamento.`
    if (reported && cents(parseMoney(reported[1])) !== balance) note += ' Confira o restante informado na conta.'
    rest = ''
  }
  const datedPayment = when ? `${when} ${normalized}` : normalized
  return { text: [datedPayment, rest].filter(Boolean).join('; '), note, answeredBalance: asked }
}

function paymentShare(text: string, cardNames: string[]): PaymentShare | undefined {
  const part = text.trim().replace(/[.!]+$/, '').match(PAYMENT_SHARE)
  if (!part) return undefined
  const amount = parseMoney(part[1])
  if (!(amount > 0)) return undefined
  const installments = part[2].match(SHARE_INSTALLMENTS)
  const method = normalizeName(installments ? part[2].slice(0, installments.index) : part[2])
  if (!installments && CASH_METHOD.test(method)) return { amount }
  const known = cardNames.find(name => normalizeName(name) === method.replace(CREDIT_PREFIX, ''))
  const credit = known ? `no ${known}` : CREDIT_GENERIC.test(method) ? method : undefined
  return credit ? { amount, card: credit, installments: installments?.[0].trim() } : undefined
}

function splitSpokenPayment(text: string, today: string, cardNames: string[]): ReconciledTotal | undefined {
  const separator = text.match(/(?:,(?!\d)|(?<!\d),|;)\s*(?=(?:r\$\s*)?\d)/i)
  if (!separator) return undefined
  const initial = text.slice(0, separator.index)
  const date = readDraftPurchaseDate(initial, today)
  const head = date.remaining.match(PAYMENT_HEAD)
  if (!head || looksLikeQuestion(head[0])) return undefined
  const tail = text.slice(separator.index + separator[0].length)
  const parts = tail.split(/(?:\s+e\s+|[,;]\s+)(?=(?:r\$\s*)?\d)/i)
  const totalSaid = /\b(?:no\s+total|ao\s+todo)\b/i.test(head[3])
  if (parts.length > 4 || (parts.length === 1 && !totalSaid)) return undefined
  const shares = parts.map(part => paymentShare(part, cardNames))
  if (!shares.every((part): part is PaymentShare => !!part)) return undefined
  const total = parseMoney(head[2])
  const sum = shares.reduce((amount, share) => amount + cents(share.amount), 0)
  if (cents(total) !== sum) {
    return { issue: `As partes do pagamento somam ${fmtBRL(sum / 100)}, e você disse ${fmtBRL(total)} no total. Quanto foi em cada meio de pagamento?` }
  }
  const cards = shares.filter(share => share.card)
  const label = head[3].replace(/\b(?:no\s+total|ao\s+todo)\b/gi, '').trim()
  const amountText = (amount: number) => String(amount).replace('.', ',')
  const statement = (amount: number) => [head[1].trim(), amountText(amount), label].filter(Boolean).join(' ')
  const dated = (body: string): ReconciledTotal => ({ text: date.date ? `em ${date.date} ${body}` : body, dateQuestion: date.question })
  if (!cards.length) return dated(statement(total))
  if (cards.length > 1 || /\b(?:fatura|presta[çc][ãa]o|parcelas?)\b/i.test(label)) {
    return { issue: 'Diga separadamente quanto saiu da conta e quanto foi cobrado em cada cartão.' }
  }
  const cash = shares.filter(share => !share.card).reduce((amount, share) => amount + cents(share.amount), 0)
  const [credit] = cards
  const hasInstallments = !!credit.installments
  const creditPrefix = hasInstallments ? head[1].replace(/(?:gastei|paguei|comprei)\s*$/i, 'comprei') : head[1].trim()
  const item = label.replace(/^(?:no|na|em|de|do|da)\s+/i, '')
  const cardStatement = hasInstallments
    ? [creditPrefix, item ? `um ${item}` : '', `por R$ ${amountText(credit.amount)}`, credit.installments, credit.card]
    : [creditPrefix, amountText(credit.amount), label, credit.card]
  const purchase = cardStatement.filter(Boolean).join(' ')
  return dated([cash > 0 ? statement(cash / 100) : '', purchase].filter(Boolean).join(' e '))
}

type Movement = { kind: 'in' | 'out'; amount: number }

function movement(a: ParsedAction): Movement | undefined {
  if (a.kind === 'income') return { kind: 'in', amount: a.amount }
  if (a.kind === 'expense' || a.kind === 'card-payment' || a.kind === 'fuel') {
    return a.amount > 0 ? { kind: 'out', amount: a.amount } : undefined
  }
  if (a.kind === 'card-purchase') return { kind: 'out', amount: a.total }
  return undefined
}

function movements(text: string, today: string, driver: boolean): Movement[] {
  const analysis = analyzeMessage(text, { today, driver })
  if (analysis.clauses.some(c => c.ambiguity || c.intention || c.approximateAmount || c.temporal?.plan)) return []
  // Data pendente segura o lançamento. Os valores ditos ainda podem ser conferidos.
  const stated = analysis.clauses.flatMap(c => c.temporal?.actions?.length ? c.temporal.actions : c.actions)
    .filter(a => a.kind !== 'work')
  const mapped = stated.map(movement)
  return mapped.every((m): m is Movement => !!m) ? mapped : []
}

const cents = (amount: number): number => Math.round(amount * 100)

function reconcileDriverResult(text: string, today: string): ReconciledTotal | undefined {
  if (text.includes('?')) return undefined
  const subtotal = text.match(FARE_SUBTOTAL)
  if (subtotal) {
    const [, lead, verb, rides, declared, after] = subtotal
    const confirmedHead = `${lead}${verb} ${rides}`
    const rest = after.replace(/^(?:\s|[.,;!]|e\s)+/, '').trim()
    const compactText = `${lead}${rides} ${rest}`.trim()
    const compact = parseDriverDay(compactText, { driver: true })
    const rideItems = compact?.actions.flatMap(a => a.kind === 'income' ? [{ kind: 'in', amount: a.amount }] : [])
      || movements(confirmedHead, today, true)
    if (rideItems.length >= 2 && rideItems.every(item => item.kind === 'in')) {
      const sum = rideItems.reduce((amount, item) => amount + cents(item.amount), 0)
      if (sum !== cents(parseMoney(declared))) return {
        issue: `As receitas informadas somam ${fmtBRL(sum / 100)}, e você disse ${fmtBRL(parseMoney(declared))} no total. Quais valores entraram em cada app?`,
      }
      if (!rest) return { text: confirmedHead }
      if (compact) return { text: compactText }
      if (/^(?:abasteci|gastei|paguei|comprei|rodei|trabalhei)\b/i.test(rest)) return { text: `${confirmedHead}; ${rest}` }
      return { issue: 'O total das receitas confere. Qual valor você gastou e quantos km ou horas dessa jornada quer lançar?' }
    }
  }
  const costsIncluded = text.match(NET_WITH_COST)
  if (costsIncluded && !looksLikeQuestion(text.slice(0, costsIncluded.index))) {
    return { issue: `Os ${fmtBRL(parseMoney(costsIncluded[1]))} são o valor que entrou ou quanto sobrou depois dos gastos? Diga quanto entrou e quais custos você pagou à parte.` }
  }
  const grossAndNet = text.match(BOTH_NET_AND_GROSS)
  if (grossAndNet) {
    const { lead, work, platform } = grossAndNet.groups
    const [, , gross, , net] = grossAndNet
    const workPlatform = platform ? (/^uber$/i.test(platform) ? 'Uber' : platform === '99' ? '99' : 'inDrive') : undefined
    return { issue: `Você informou ${fmtBRL(parseMoney(gross))} brutos e ${fmtBRL(parseMoney(net))} líquidos. Qual valor entrou? Se você pagou algo à parte, diga quanto saiu e com o quê.`,
      ...(work ? { workText: `${lead}${work}`.trim(), workPlatform } : {}) }
  }
  const summary = text.match(NET_AFTER_PAYMENTS)
  if (!summary) return undefined
  const body = text.slice(0, summary.index)
  if (looksLikeQuestion(body) || (!/\bbrut[oa]s?\b/i.test(body) && !new RegExp(OPERATING_COST, 'i').test(body))) return undefined
  const items = movements(body, today, true)
  if (!items.some(item => item.kind === 'in') || !items.some(item => item.kind === 'out')) return undefined
  const net = items.reduce((sum, { kind, amount }) => sum + (kind === 'in' ? 1 : -1) * cents(amount), 0)
  const reported = cents(parseMoney(summary[1]))
  return net === reported ? { text: body } : {
    issue: `As entradas menos os gastos informados dão ${fmtBRL(net / 100)}, e você disse que sobraram ${fmtBRL(reported / 100)}. Quais valores realmente entraram e saíram?`,
  }
}

const CARD_SETTLEMENT = new RegExp(String.raw`^(?<lead>(?:(?:eu|hoje|hj|ontem|anteontem)\s+)*)(?<verb>vendi|faturei|passei)\s+(?<gross>${MONEY})(?<subject>[^?;!]*?)\s+(?:e\s+)?(?:a\s+)?m[aá]quin(?:inha|a)\s+(?:reteve|descontou|tirou|cobrou)\s+(?<fee>${MONEY})(?:\s+d[ae]\s+taxa)?[\s,]+(?:e\s+)?(?<when>(?:(?:hoje|hj|ontem|anteontem)\s+)?)(?:caiu|ca[ií]ram|entrou|entraram|recebi|recebemos)\s+(?<net>${MONEY})(?<rest>.*)$`, 'i')
const AFTER_CARD_SETTLEMENT = /(?:[,;]\s*(?:e\s+)?|\s+e\s+)(?=(?:tamb[ée]m\s+)?(?:paguei|gastei|comprei|recebi|vendi|faturei|quanto|qual)\b)/i
const SETTLEMENT_PLACE = /^(?:(?:l[ií]quidos?|na\s+(?:minha\s+)?conta|(?:no|por|via)\s+pix)\s*)*$/i

function reconcileBusinessCardReceipt(text: string, today: string): ReconciledTotal | undefined {
  const known = text.match(CARD_SETTLEMENT)?.groups
  if (!known || [known.gross, known.fee, known.net].some(value => /,\d{3,}/.test(value))) return undefined
  const [gross, fee, net] = [known.gross, known.fee, known.net].map(parseMoney)
  if (!(gross > 0 && fee > 0 && net > 0)) return undefined

  const account = normalizeName(known.lead + known.subject)
  const soldDates = findAllDates(account, today)
  const withoutDates = (said: string, dates: ReturnType<typeof findAllDates>) =>
    dates.reduceRight((current, date) => current.slice(0, date.start) + ' ' + current.slice(date.end), said)
  if (/\d|\b(?:nao|nem|ou|se|paguei|gastei|comprei|recebi|estorn\w*)\b/.test(withoutDates(account, soldDates))) return undefined
  const products = /\b(?:produtos?|vendas?)\b/.test(account)
  const services = /\b(?:atendimentos?|servicos?|cilios|sobrancelhas?)\b/.test(account)
  if ((products && services) || (!products && !services && normalizeName(known.verb) !== 'vendi')) return undefined
  const subject = services ? 'atendimentos' : 'produtos vendidos'

  const separator = known.rest.search(AFTER_CARD_SETTLEMENT)
  const end = separator < 0 ? known.rest.length : separator
  const receiptDetails = (known.when + known.rest.slice(0, end)).trim().replace(/[,.!]+$/, '')
  const receiptDates = findAllDates(receiptDetails, today)
  const residue = withoutDates(receiptDetails, receiptDates).trim().replace(/\s+/g, ' ')
  if (!SETTLEMENT_PLACE.test(residue)) return undefined
  const tail = known.rest.slice(end)
  const date = receiptDates.length === 1 ? receiptDates[0] : undefined
  const amountDue = cents(gross) - cents(fee)
  if (amountDue !== cents(net)) {
    const companion = tail.replace(/^[\s,;]*(?:e\s+)?(?:tamb[ée]m\s+)?/i, '')
    return {
      issue: `O valor bruto de ${fmtBRL(gross)} menos a taxa de ${fmtBRL(fee)} dá ${fmtBRL(amountDue / 100)}, e você mencionou que entraram ${fmtBRL(net)}. Qual foi o valor efetivamente creditado e em que dia entrou?`,
      companionText: companion ? `${date?.kind === 'date' && !findAllDates(companion, today).length ? date.date + ' ' : ''}${companion}` : undefined,
    }
  }
  const payment = `recebi ${net.toFixed(2).replace('.', ',')} líquido de ${subject} já descontando ${fee.toFixed(2).replace('.', ',')} de taxa`
  if ((receiptDates.length && date?.kind !== 'date') || (!date && soldDates.length)) {
    return { text: payment + tail, dateQuestion: { question: 'Em que dia esse repasse entrou na sua conta?', options: [] } }
  }
  return { text: `${date?.kind === 'date' ? date.date + ' ' : ''}${payment}${tail}` }
}

/** Totais declarados e parcelas inclusas explicam os itens de um relato. */
export function reconcileSpokenTotals(message: string, today: string, driver: boolean, cardNames: string[], business = false): ReconciledTotal | undefined {
  const text = normalizeNumberWords(message).text.trim()
  const settlement = business ? reconcileBusinessCardReceipt(text, today) : undefined
  if (settlement) return settlement
  const payslip = text.match(PAYSLIP_NET)?.groups
  if (payslip) {
    const date = (payslip.after || payslip.when || payslip.lead).trim()
    return { text: `${date ? date + ' ' : ''}recebi ${payslip.received} líquido de salário${payslip.rest}` }
  }
  if (driver) {
    const result = reconcileDriverResult(text, today)
    if (result) return result
  }
  if (/\b(?:dos|das|de\s+um\s+total\s+de)\s+(?:r\$\s*)?\d/i.test(text)) {
    const parts = looksLikeQuestion(text) ? segment(text, today) : []
    const first = parts.length > 1 && !looksLikeQuestion(parts[0].text) ? parts[0] : undefined
    const partial = first ? partialSpokenPayment(first.text, driver) : !parts.length ? partialSpokenPayment(text, driver) : undefined
    if (partial?.text && first) return { text: `${partial.text.trimEnd()} ${text.slice(first.end).trimStart()}` }
    if (partial) return partial
  }
  if (!looksPast(message)) return undefined
  if (!looksLikeQuestion(text)) {
    const bills = linkedInvoicePayments(text, cardNames)
    if (bills) return bills
  }
  const credit = creditPurchaseTerms(text, today, cardNames)
  if (credit) return credit
  const split = splitSpokenPayment(text, today, cardNames)
  if (split) return split
  const included = text.match(INCLUDED)
  if (included) {
    const before = text.slice(0, included.index)
    const after = text.slice(included.index + included[0].length)
    const withheld = business && /\btaxas?$/i.test(included[1]) && /^\s+descontad[oa]s?\b/i.test(after)
    const parent = withheld || looksLikeQuestion(before) ? undefined : movements(before, today, driver).slice(-1)[0]
    if (parent) {
      const components = [...included[1].matchAll(ITEMS)].reduce((sum, item) => sum + cents(parseMoney(item[1])), 0)
      if (components > cents(parent.amount)) {
        return { issue: `Os valores incluídos somam ${fmtBRL(components / 100)}, acima do valor informado de ${fmtBRL(parent.amount)}. Qual foi o valor total?` }
      }
      const command = before + after
      // Um relato pode explicar inclusões e concluir com o total dos itens.
      return reconcileSpokenTotals(command, today, driver, cardNames, business) || { text: command }
    }
  }
  const total = text.match(TRAILING_TOTAL)
  if (!total) return undefined
  const body = text.slice(0, total.index).trim()
  if (looksLikeQuestion(body)) return undefined
  const items = movements(body, today, driver)
  if (items.length < 2 || items.some(item => item.kind !== items[0].kind)) return undefined
  const declared = parseMoney(total[1] || total[2])
  const sum = items.reduce((amount, item) => amount + cents(item.amount), 0)
  if (cents(declared) !== sum) {
    return { issue: `Os itens somam ${fmtBRL(sum / 100)}, e você disse ${fmtBRL(declared)} no total. Quais foram os valores corretos?` }
  }
  return { text: body }
}
