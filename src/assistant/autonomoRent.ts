import { fmtBRL, parseMoney } from '../utils/format'
import { sentenceCase } from '../utils/text'
import { findDate } from './dates'
import { normalizeNumberWords } from './numbers'

const PROPERTY = String.raw`(?:casa|kitnet|apartamento|apto|apart|loja|sala|quarto)\s+\d{1,4}(?![\d.,]\d)`
const MONEY = String.raw`(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?:\s+reais)?(?![\d.,]\d)`
const SUBJECT = String.raw`(?:(?:o|a)\s+)?(?:inquilin[oa]\s+d[ao]\s+)?(${PROPERTY})\s+`
const RECEIPT = new RegExp(String.raw`^((?:(?:hoje|hj|ontem|anteontem|amanh[ãa])\s+)?)${SUBJECT}(?:j[áa]\s+)?(?:me\s+)?(?:pagou|depositou|transferiu|mandou|adiantou|antecipou)\s+(?:(?:s[óo]|apenas)\s+)?${MONEY}\s*(.*)$`, 'iu')
const UNPAID = new RegExp(String.raw`^${SUBJECT}(?:(?:ainda\s+)?(?:deve|n[ãa]o\s+(?:me\s+)?pagou)|ficou\s+devendo)\s+(?:os?\s+)?${MONEY}\s+`, 'iu')
const PARTIAL = new RegExp(String.raw`^(?:(?:de|dos)\s+${MONEY}|,?\s*(?:e\s+)?(?:ainda\s+)?(?:deve|ficou\s+devendo|faltam?)\s+${MONEY})\s+`, 'iu')
const RENT = /(?<![\p{L}])(?:d[eo]\s+)?aluguel(?:\s+d[eo]\s+(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))?(?![\p{L}])/iu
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
export function readAutonomoRentStatement(text: string, today: string): RentStatement | undefined {
  const said = normalizeNumberWords(text.trim()).text
  const unpaid = !said.includes('?') && said.match(UNPAID)
  if (unpaid && receiptDateText(said.slice(unpaid[0].length), today) !== undefined) {
    const amount = parseMoney(unpaid[2])
    if (amount > 0) return { kind: 'unpaid', note: `${sentenceCase(unpaid[1])}: você informou ${fmtBRL(amount)} de aluguel em aberto. Esse valor fica fora do saldo até você receber.` }
  }

  const question = said.endsWith('?')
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
