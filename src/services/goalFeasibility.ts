import type { AppState, FinancialGoal } from '../models/types'
import { fmtBRL, fromISO, isCalendarDate, MESES_PT_BR, todayISO, toISO } from '../utils/format'
import { periodStats } from './calc'
import { isDriver } from './profile'

// Uma casa de R$ 700 mil para 2040 pedia ~R$ 4.200 por mês e nenhum aviso
// aparecia: o card só comparava com o lucro médio por dia, que é zero para
// quem não é motorista e ainda não tem histórico. A referência aqui é o que
// ENTRA por mês — medido nos registros quando há base, dito pelo usuário
// quando não há — e, sem nenhuma das duas, o app não alarma (regra 43): só
// convida a informar. O aviso nunca bloqueia (regra 38). Motorista fica de
// fora: a meta dele já é medida contra o lucro diário (regra 2).

export type IncomeReference =
  | { source: 'history'; monthly: number; months: string[] }
  | { source: 'informed'; monthly: number }
  | { source: 'unknown' }

/** Acima disso a meta é "distante da realidade"; acima de TIGHT, aperta o mês. */
export const FAR_SHARE = 0.5
export const TIGHT_SHARE = 0.3

/**
 * Média das entradas dos últimos três meses COMPLETOS que tiveram entrada
 * (mesma régua de `ownBenefitBasis`). Com menos de dois meses, vale o que o
 * usuário informou; sem isso, a renda é desconhecida.
 */
export function incomeReference(state: AppState, today = todayISO()): IncomeReference {
  const d = fromISO(today)
  const months: { label: string; income: number }[] = []
  for (let back = 1; back <= 6 && months.length < 3; back++) {
    const first = new Date(d.getFullYear(), d.getMonth() - back, 1)
    const last = new Date(d.getFullYear(), d.getMonth() - back + 1, 0)
    const st = periodStats(state, toISO(first), toISO(last), today)
    if (st.income > 0) months.unshift({ label: MESES_PT_BR[first.getMonth()], income: st.income })
  }
  if (months.length >= 2) {
    const avg = months.reduce((a, m) => a + m.income, 0) / months.length
    return { source: 'history', monthly: Math.round(avg * 100) / 100, months: months.map(m => m.label) }
  }
  const informed = state.settings.monthlyIncomeEstimate
  if (typeof informed === 'number' && Number.isFinite(informed) && informed > 0) return { source: 'informed', monthly: informed }
  return { source: 'unknown' }
}

/** Meses de calendário inteiros até o prazo, nunca menos de 1. */
export function monthsUntil(deadline: string, today = todayISO()): number {
  const a = fromISO(today)
  const b = fromISO(deadline)
  let m = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth())
  if (b.getDate() < a.getDate()) m -= 1
  return Math.max(1, m)
}

/** Soma meses preservando o dia, reduzido ao último dia do mês quando preciso. */
export function addMonthsISO(iso: string, months: number): string {
  const d = fromISO(iso)
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1)
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  return toISO(new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last)))
}

export type FeasibilityLevel = 'far' | 'tight' | 'ok' | 'unknown'

export interface GoalFeasibility {
  remaining: number
  months: number
  /** Quanto separar por mês para chegar no prazo. */
  monthlyPace: number
  income: IncomeReference
  /** Fração do ritmo sobre a renda; ausente com renda desconhecida. */
  share?: number
  level: FeasibilityLevel
  /** O usuário já viu o peso e escolheu manter. */
  kept: boolean
  /** Prazo que deixa o ritmo em ~30% da renda (só quando o mês aperta). */
  suggestedDeadline?: string
}

/**
 * Avalia uma meta com prazo. `null` quando não há o que avaliar: perfil
 * motorista, meta concluída, sem prazo ou com prazo ilegível.
 */
export function goalFeasibility(state: AppState, goal: Pick<FinancialGoal, 'target' | 'saved' | 'deadline' | 'done' | 'paceKeptAt'>, today = todayISO()): GoalFeasibility | null {
  if (isDriver(state.settings)) return null
  if (!goal.deadline || !isCalendarDate(goal.deadline)) return null
  const remaining = Math.max((goal.target || 0) - (goal.saved || 0), 0)
  if (goal.done || !(remaining > 0)) return null
  const months = monthsUntil(goal.deadline, today)
  const monthlyPace = remaining / months
  const income = incomeReference(state, today)
  const kept = !!goal.paceKeptAt
  if (income.source === 'unknown') return { remaining, months, monthlyPace, income, level: 'unknown', kept }
  const share = monthlyPace / income.monthly
  const level: FeasibilityLevel = share > FAR_SHARE ? 'far' : share > TIGHT_SHARE ? 'tight' : 'ok'
  const suggestedDeadline = level === 'ok' ? undefined
    : addMonthsISO(today, Math.ceil(remaining / (income.monthly * TIGHT_SHARE)))
  return { remaining, months, monthlyPace, income, share, level, kept, suggestedDeadline }
}

/** "dezembro de 2040". */
export function monthYearLabel(iso: string): string {
  const d = fromISO(iso)
  return `${MESES_PT_BR[d.getMonth()]} de ${d.getFullYear()}`
}

const fonte = (income: IncomeReference) =>
  income.source === 'history' ? 'pelo seu histórico' : income.source === 'informed' ? 'pelo que você informou' : ''

/** "cerca de 70% do que você recebe, pelo que você informou" */
export function shareText(f: GoalFeasibility): string {
  if (f.share === undefined || f.income.source === 'unknown') return ''
  const quanto = f.share >= 1
    ? `mais do que tudo o que você recebe (${fmtBRL(f.income.monthly, 0)} por mês)`
    : `cerca de ${Math.round(f.share * 100)}% do que você recebe`
  return `${quanto}, ${fonte(f.income)}`
}

/** O que o card e o formulário mostram. `undefined` = nada a dizer. */
export function goalPaceMessage(f: GoalFeasibility | null): { tone: 'alert' | 'calm' | 'invite'; text: string } | undefined {
  if (!f) return undefined
  const pace = fmtBRL(f.monthlyPace, 0)
  if (f.level === 'unknown') {
    return { tone: 'invite', text: `Essa meta pede ${pace} por mês. Me diga quanto entra por mês, em média, e eu aviso se ela cabe no seu mês.` }
  }
  if (f.level === 'ok') return undefined
  if (f.kept) return { tone: 'calm', text: `Seu mês vai ficar apertado: essa meta pede ${pace} por mês, ${shareText(f)}.` }
  const abertura = f.level === 'far' ? 'Essa meta é bem distante da sua realidade' : 'Essa meta deixa seu mês apertado'
  return { tone: 'alert', text: `${abertura}: pede ${pace} por mês, ${shareText(f)}. Quer estender o prazo?` }
}
