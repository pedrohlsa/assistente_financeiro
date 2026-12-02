// Investimentos: quanto está aplicado, quanto deve render e QUANDO vence —
// para o dinheiro não ficar parado depois do vencimento.
//
// É ESTIMATIVA e diz que é. O app é offline e não sabe o CDI do dia: usa o
// que o usuário informou (`settings.cdiAnnualPct`). O CDI rende por dia ÚTIL
// (252 no ano), com o mesmo calendário bancário das contas (utils/holidays).
// Imposto de renda pela tabela regressiva e IOF nos primeiros 29 dias.
// Nada disso entra no saldo em conta nem vira receita (regra 20).
import type { Investment } from '../models/types'
import { addDays, fromISO, isCalendarDate, todayISO } from '../utils/format'
import { isBusinessDay } from '../utils/holidays'

const okText = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max
const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0

export function validInvestment(i: unknown): i is Investment {
  if (!i || typeof i !== 'object') return false
  const x = i as Record<string, unknown>
  return okText(x.id, 100) && okText(x.name, 60) && positive(x.amount) && (x.amount as number) <= 1e10
    && isCalendarDate(x.startDate) && (x.maturityDate === undefined || (isCalendarDate(x.maturityDate) && (x.maturityDate as string) > (x.startDate as string)))
    && (x.rateKind === 'cdi' || x.rateKind === 'prefixado') && positive(x.ratePct) && (x.ratePct as number) <= 1000
    && (x.taxFree === undefined || typeof x.taxFree === 'boolean')
    && (x.notes === undefined || (typeof x.notes === 'string' && x.notes.length <= 300))
    && (x.redeemedAt === undefined || isCalendarDate(x.redeemedAt))
    && (x.renewedFrom === undefined || okText(x.renewedFrom, 100))
    && isCalendarDate(x.createdAt)
}

/** Dias úteis bancários em [from, to): é neles que o CDI rende. */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0
  for (let d = from; d < to && n < 20000; d = addDays(d, 1)) if (isBusinessDay(d)) n++
  return n
}

const calendarDays = (from: string, to: string) =>
  Math.round((fromISO(to).getTime() - fromISO(from).getTime()) / 86400000)

/** Imposto de renda sobre o rendimento, pela tabela regressiva (dias corridos). */
export function incomeTaxRate(days: number): number {
  if (days <= 180) return 0.225
  if (days <= 360) return 0.2
  if (days <= 720) return 0.175
  return 0.15
}

// IOF regressivo sobre o rendimento resgatado antes de 30 dias (Decreto 6.306/2007).
const IOF = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3]
export const iofRate = (days: number) => days >= 30 || days < 1 ? 0 : IOF[days - 1] / 100

export interface InvestmentEstimate {
  /** Falta o CDI para estimar (aplicação em % do CDI sem `cdiAnnualPct`). */
  needsCdi: boolean
  matured: boolean
  daysToMaturity?: number
  /** Valor bruto estimado hoje (até o vencimento, no máximo). */
  valueToday: number
  grossAtMaturity?: number
  earnings?: number
  tax?: number
  netAtMaturity?: number
  businessDays?: number
}

function factor(inv: Investment, cdiAnnualPct: number | undefined, du: number): number | undefined {
  if (inv.rateKind === 'prefixado') return Math.pow(1 + inv.ratePct / 100, du / 252)
  if (!(typeof cdiAnnualPct === 'number' && cdiAnnualPct > 0)) return undefined
  const diario = Math.pow(1 + cdiAnnualPct / 100, 1 / 252) - 1
  return Math.pow(1 + diario * inv.ratePct / 100, du)
}

const round2 = (v: number) => Math.round(v * 100) / 100

export function investmentEstimate(inv: Investment, cdiAnnualPct: number | undefined, asOf = todayISO()): InvestmentEstimate {
  const ate = inv.maturityDate && inv.maturityDate < asOf ? inv.maturityDate : asOf
  const fHoje = factor(inv, cdiAnnualPct, businessDaysBetween(inv.startDate, ate))
  const needsCdi = fHoje === undefined
  const out: InvestmentEstimate = {
    needsCdi,
    matured: !!inv.maturityDate && inv.maturityDate <= asOf,
    valueToday: round2(inv.amount * (fHoje ?? 1)),
    ...(inv.maturityDate ? { daysToMaturity: calendarDays(asOf, inv.maturityDate) } : {}),
  }
  if (!inv.maturityDate || needsCdi) return out
  const du = businessDaysBetween(inv.startDate, inv.maturityDate)
  const bruto = inv.amount * (factor(inv, cdiAnnualPct, du) as number)
  const rendimento = bruto - inv.amount
  const dias = calendarDays(inv.startDate, inv.maturityDate)
  const iof = rendimento * iofRate(dias)
  const ir = inv.taxFree ? 0 : (rendimento - iof) * incomeTaxRate(dias)
  return {
    ...out, businessDays: du,
    grossAtMaturity: round2(bruto), earnings: round2(rendimento), tax: round2(iof + ir),
    netAtMaturity: round2(bruto - iof - ir),
  }
}

/** Aplicações ainda valendo (não resgatadas), vencimento mais perto primeiro. */
export const activeInvestments = (list: Investment[] | undefined) => (list || [])
  .filter(i => !i.redeemedAt)
  .sort((a, b) => (a.maturityDate || '9999').localeCompare(b.maturityDate || '9999'))
