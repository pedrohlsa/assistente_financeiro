import type { AppState, Debt, DebtKind, Receivable } from '../models/types'
import { fromISO, isCalendarDate, todayISO } from '../utils/format'
import { cardOutstanding, currentInvoice } from './cards'

// Dívidas (o que o usuário deve) e "quem me deve" (o que emprestou ou cobrou
// e não recebeu). Nenhuma das duas listas é receita nem despesa por si só:
// - pagar uma parcela de dívida é dinheiro saindo da conta, então vira despesa
//   no momento em que o usuário confirma o pagamento;
// - emprestar e receber de volta NÃO é ganho nem gasto (regra 69): a lista só
//   lembra quem deve, e o saldo da conta continua sendo o que o usuário informa.

export const DEBT_KIND_LABEL: Record<DebtKind, string> = {
  cartao: 'Cartão (rotativo)', emprestimo: 'Empréstimo', 'cheque-especial': 'Cheque especial',
  acordo: 'Acordo', financiamento: 'Financiamento', pessoa: 'Pessoa', outro: 'Outro',
}

const KINDS = Object.keys(DEBT_KIND_LABEL) as DebtKind[]
const text = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.length <= max)
const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0
const optPositive = (v: unknown) => v === undefined || positive(v)
const nonNeg = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const id = (v: unknown) => typeof v === 'string' && !!v.trim() && v.length <= 100

export function validDebt(d: unknown): d is Debt {
  if (!d || typeof d !== 'object') return false
  const x = d as Record<string, unknown>
  return id(x.id) && typeof x.name === 'string' && !!x.name.trim() && x.name.length <= 80 &&
    KINDS.includes(x.kind as DebtKind) && nonNeg(x.balance) && optPositive(x.monthlyPayment) &&
    (x.interestMonthlyPct === undefined || (typeof x.interestMonthlyPct === 'number' && Number.isFinite(x.interestMonthlyPct) && x.interestMonthlyPct >= 0 && x.interestMonthlyPct <= 50)) &&
    (x.dueDay === undefined || (Number.isInteger(x.dueDay) && (x.dueDay as number) >= 1 && (x.dueDay as number) <= 31)) &&
    isCalendarDate(x.createdAt) && (x.closedAt === undefined || isCalendarDate(x.closedAt)) && text(x.notes, 300) &&
    (x.payments === undefined || (Array.isArray(x.payments) && x.payments.every(p => p && typeof p === 'object' &&
      id((p as any).id) && isCalendarDate((p as any).date) && positive((p as any).amount))))
}

export function validReceivable(r: unknown): r is Receivable {
  if (!r || typeof r !== 'object') return false
  const x = r as Record<string, unknown>
  return id(x.id) && typeof x.person === 'string' && !!x.person.trim() && x.person.length <= 80 &&
    positive(x.amount) && isCalendarDate(x.date) && (x.dueDate === undefined || isCalendarDate(x.dueDate)) &&
    (x.receivedAt === undefined || isCalendarDate(x.receivedAt)) && text(x.description, 120) && isCalendarDate(x.createdAt)
}

export const openDebts = (s: AppState) => (s.debts || []).filter(d => !d.closedAt && d.balance > 0.009)
export const openReceivables = (s: AppState) => (s.receivables || []).filter(r => !r.receivedAt)

/**
 * Ordem para quitar: maior juro primeiro (é a que mais cresce), e no empate o
 * menor saldo (sai da lista mais cedo). Dívida sem juro informado vai para o
 * fim — o app não chuta taxa.
 */
export function payoffOrder(s: AppState): Debt[] {
  return openDebts(s).slice().sort((a, b) => {
    const ja = a.interestMonthlyPct, jb = b.interestMonthlyPct
    if (ja === undefined && jb !== undefined) return 1
    if (jb === undefined && ja !== undefined) return -1
    if (ja !== undefined && jb !== undefined && Math.abs(ja - jb) > 1e-9) return jb - ja
    return a.balance - b.balance
  })
}

export interface DebtSummary {
  total: number
  monthly: number
  count: number
  first?: Debt
  /** Dívidas sem juro informado: a ordem sugerida não as compara. */
  withoutRate: number
}

export function debtSummary(s: AppState): DebtSummary {
  const open = openDebts(s)
  const order = payoffOrder(s)
  return {
    total: round2(open.reduce((a, d) => a + d.balance, 0)),
    monthly: round2(open.reduce((a, d) => a + (d.monthlyPayment || 0), 0)),
    count: open.length,
    first: order[0]?.interestMonthlyPct !== undefined ? order[0] : undefined,
    withoutRate: open.filter(d => d.interestMonthlyPct === undefined).length,
  }
}

/**
 * Meses para quitar no ritmo da parcela informada, com o juro mensal sobre o
 * saldo. Sem parcela, ou com parcela que não cobre nem o juro, não há prazo:
 * devolve null em vez de inventar.
 */
export function monthsToPayOff(d: Debt): number | null {
  const pay = d.monthlyPayment || 0
  if (!(pay > 0) || !(d.balance > 0)) return d.balance > 0 ? null : 0
  const r = (d.interestMonthlyPct || 0) / 100
  if (r === 0) return Math.ceil(d.balance / pay - 1e-9)
  if (pay <= d.balance * r) return null
  return Math.ceil(-Math.log(1 - (r * d.balance) / pay) / Math.log(1 + r) - 1e-9)
}

export function receivableSummary(s: AppState, today = todayISO()) {
  const open = openReceivables(s)
  const overdue = open.filter(r => r.dueDate && r.dueDate < today)
  return { total: round2(open.reduce((a, r) => a + r.amount, 0)), count: open.length, overdue: overdue.length }
}

export const daysSince = (iso: string, today = todayISO()) =>
  Math.round((fromISO(today).getTime() - fromISO(iso).getTime()) / 86400000)

const round2 = (v: number) => Math.round(v * 100) / 100

/**
 * Quem não sabe o total da dívida quase sempre sabe "faltam 3 parcelas de
 * 150". O total dito manda; sem ele, o total é parcelas × valor. Sem nenhum
 * dos dois, NaN — nunca um zero silencioso (regra 12).
 */
export function saldoPelasParcelas(total: number, parcelasQueFaltam?: number, parcela?: number): number {
  if (Number.isFinite(total) && total > 0) return round2(total)
  if (parcelasQueFaltam && parcelasQueFaltam > 0 && parcela && parcela > 0) return round2(parcelasQueFaltam * parcela)
  return NaN
}

/**
 * O cartão também é o que se deve: a lista "Eu devo" mostra cada cartão
 * ativo com o que falta pagar nele (parcelas e saldo anterior) e a próxima
 * fatura. Os números saem de `services/cards.ts`, a mesma fonte da tela de
 * Cartões (regra 10): aqui só se lê, nada é somado de novo ao saldo.
 */
export function cardDebts(s: AppState, today = todayISO()): { id: string; name: string; owed: number; invoice: number; dueDate: string }[] {
  return (s.cards || []).filter(c => c && !c.archived).map(card => {
    const inv = currentInvoice(s, card, today)
    const owed = round2(Math.max(cardOutstanding(s, card.id), inv.pending))
    return { id: card.id, name: card.name, owed, invoice: round2(inv.pending), dueDate: inv.dueDate }
  }).filter(c => c.owed > 0.009)
}

export interface DebtLoadItem { name: string; amount: number; dueDate?: string; kind: 'debt' | 'card'; noInstallment?: boolean }

/**
 * Quanto é preciso pagar NESTE MÊS: a parcela de cada dívida anotada (menos o
 * que já foi pago dela no mês) e as faturas de cartão que vencem até o fim do
 * mês. Dívida sem parcela anotada entra pelo que falta, marcada, porque o app
 * não sabe dividir o que a pessoa não disse. É a MESMA conta da tela "Eu
 * devo" e da resposta do assistente — "esse mês" nunca vira o total.
 */
export function monthDebtLoad(s: AppState, today = todayISO()): { items: DebtLoadItem[]; total: number } {
  const mes = today.slice(0, 7)
  const items: DebtLoadItem[] = []
  for (const d of openDebts(s)) {
    const pagoNoMes = (d.payments || []).filter(p => p.date.slice(0, 7) === mes).reduce((n, p) => n + p.amount, 0)
    const parcela = d.monthlyPayment && d.monthlyPayment > 0 ? Math.min(d.monthlyPayment, d.balance + pagoNoMes) : undefined
    const falta = parcela !== undefined ? round2(Math.max(parcela - pagoNoMes, 0)) : round2(d.balance)
    if (falta > 0.009) items.push({ name: d.name, amount: Math.min(falta, round2(d.balance)), kind: 'debt', ...(parcela === undefined ? { noInstallment: true } : {}) })
  }
  const [y, m] = mes.split('-').map(Number)
  const fimDoMes = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
  for (const c of cardDebts(s, today)) {
    if (c.invoice > 0.009 && c.dueDate <= fimDoMes) items.push({ name: `Fatura do ${c.name}`, amount: c.invoice, dueDate: c.dueDate, kind: 'card' })
  }
  return { items, total: round2(items.reduce((n, i) => n + i.amount, 0)) }
}

/** Tudo o que se deve: dívidas anotadas + o que falta nos cartões (a fatura já está dentro). */
export function totalDebtLoad(s: AppState, today = todayISO()): { debts: number; cards: number; total: number } {
  const debts = round2(openDebts(s).reduce((n, d) => n + d.balance, 0))
  const cards = round2(cardDebts(s, today).reduce((n, c) => n + c.owed, 0))
  return { debts, cards, total: round2(debts + cards) }
}

/**
 * A parcela de uma dívida a partir do que a pessoa disse: a parcela dita
 * manda; sem ela, "1.100 em 3 parcelas" é 366,67. Antes o número de parcelas
 * nem era guardado, e a dívida sem parcela entrava inteira no mês.
 */
export function parcelaDaDivida(total: number, parcelasQueFaltam?: number, parcela?: number): number | undefined {
  if (parcela && Number.isFinite(parcela) && parcela > 0) return round2(parcela)
  if (Number.isFinite(total) && total > 0 && parcelasQueFaltam && parcelasQueFaltam > 0) return round2(total / parcelasQueFaltam)
  return undefined
}

/** Quantas parcelas ainda faltam no ritmo da parcela anotada (para mostrar ao editar). */
export const parcelasQueFaltam = (d: Pick<Debt, 'balance' | 'monthlyPayment'>): number | undefined =>
  d.monthlyPayment && d.monthlyPayment > 0 && d.balance > 0 ? Math.ceil(d.balance / d.monthlyPayment - 1e-9) : undefined
