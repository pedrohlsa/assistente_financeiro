import type { AppState, FinancialGoal } from '../models/types'
import { addDays, fmtBRL, fromISO, isCalendarDate, MESES_PT_BR, todayISO, toISO } from '../utils/format'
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
 * Abaixo disso o mês fica folgado. Entre SAFE e TIGHT a meta "cabe", mas no
 * limite: estender até 30% deixava R$ 800 de R$ 3.000 e o aviso sumia, sem
 * nenhuma saída mais folgada para quem achava isso pesado.
 */
export const SAFE_SHARE = 0.2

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

/**
 * Os meses de DEPÓSITO até o prazo, como chaves AAAA-MM: o mês corrente conta
 * quando ainda tem 7 dias ou mais, e o mês do prazo conta sempre. É a régua do
 * assistente ("São 13 depósitos…") e do card — com duas réguas, a mesma meta
 * pedia R$ 4.167 numa tela e R$ 4.142 na outra (regra 58). `null` quando o
 * prazo já passou.
 */
export function depositMonthKeys(deadline: string, today = todayISO()): string[] | null {
  if (deadline < today) return null
  const h = fromISO(today)
  const p = fromISO(deadline)
  const lastDay = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate()
  const start = lastDay - h.getDate() + 1 >= 7 ? 0 : 1
  const end = (p.getFullYear() - h.getFullYear()) * 12 + p.getMonth() - h.getMonth()
  const key = (n: number) => toISO(new Date(h.getFullYear(), h.getMonth() + n, 1)).slice(0, 7)
  if (end < start) return [key(end)]
  return Array.from({ length: end - start + 1 }, (_, i) => key(start + i))
}

/** Arredonda PARA CIMA no centavo: a soma dos depósitos nunca fica abaixo do que falta. */
export const perMonthCeil = (value: number, months: number) => Math.ceil((value / months) * 100) / 100

/** Prazo de uma meta dada em meses, como a execução grava (meses de 30 dias). */
export const goalDeadlineFromMonths = (date: string, months: number) => addDays(date, Math.round(months * 30))

/** Último dia do mês em que cai o N-ésimo depósito contado a partir de hoje. */
function deadlineForDeposits(n: number, today: string): string {
  const h = fromISO(today)
  const lastDay = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate()
  const start = lastDay - h.getDate() + 1 >= 7 ? 0 : 1
  return toISO(new Date(h.getFullYear(), h.getMonth() + start + n, 0))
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
  deadline: string
  /** O prazo já passou: o ritmo é o que falta, de uma vez. */
  overdue: boolean
  /** Meses de depósito até o prazo (1 quando já passou). */
  months: number
  /** Quanto separar por mês para chegar no prazo. */
  monthlyPace: number
  income: IncomeReference
  /** Fração do ritmo sobre a renda; ausente com renda desconhecida. */
  share?: number
  level: FeasibilityLevel
  /** O usuário já viu o peso e escolheu manter. */
  kept: boolean
  /** Prazo que deixa o ritmo em até 30% da renda (quando o mês aperta ou o prazo passou). */
  suggestedDeadline?: string
  /** Prazo que deixa o ritmo em até 20% da renda (quando o ritmo passa disso). */
  safeDeadline?: string
  /** O dia da avaliação: os meses de depósito contam a partir dele. */
  asOf?: string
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
  const deadline = goal.deadline
  const keys = depositMonthKeys(deadline, today)
  const overdue = !keys
  const months = keys ? keys.length : 1
  const monthlyPace = perMonthCeil(remaining, months)
  const income = incomeReference(state, today)
  // A escolha de manter valia para um prazo que ainda existia.
  const kept = !!goal.paceKeptAt && !overdue
  const base = { remaining, deadline, overdue, months, monthlyPace, income, kept, asOf: today }
  if (income.source === 'unknown') return { ...base, level: 'unknown' }
  const share = monthlyPace / income.monthly
  const level: FeasibilityLevel = share > FAR_SHARE ? 'far' : share > TIGHT_SHARE ? 'tight' : 'ok'
  const suggestedDeadline = level === 'ok' && !overdue ? undefined
    : deadlineForDeposits(Math.ceil(remaining / (income.monthly * TIGHT_SHARE)), today)
  const safeDeadline = share > SAFE_SHARE || overdue
    ? deadlineForDeposits(Math.ceil(remaining / (income.monthly * SAFE_SHARE)), today) : undefined
  return { ...base, share, level, suggestedDeadline, ...(safeDeadline && safeDeadline !== suggestedDeadline ? { safeDeadline } : {}) }
}

export interface GoalExtensionOption {
  kind: 'apertado' | 'seguro'
  deadline: string
  /** Ritmo por mês com esse prazo, na mesma régua do card. */
  monthlyPace: number
}

/**
 * Os prazos oferecidos lado a lado no aviso: "apertado" (até 30% da renda) e
 * "seguro" (até 20%). Com a meta já no limite, só o seguro. Quem escolheu
 * "Manter assim" não recebe mais oferta.
 */
export function goalExtensionOptions(f: GoalFeasibility | null): GoalExtensionOption[] {
  if (!f || f.level === 'unknown' || f.kept) return []
  const pace = (deadline: string) => perMonthCeil(f.remaining, depositMonthKeys(deadline, f.asOf || todayISO())?.length || 1)
  const out: GoalExtensionOption[] = []
  if (f.suggestedDeadline && (f.level !== 'ok' || f.overdue)) out.push({ kind: 'apertado', deadline: f.suggestedDeadline, monthlyPace: pace(f.suggestedDeadline) })
  if (f.safeDeadline) out.push({ kind: 'seguro', deadline: f.safeDeadline, monthlyPace: pace(f.safeDeadline) })
  return out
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
export function goalPaceMessage(f: GoalFeasibility | null): { tone: 'alert' | 'calm' | 'invite'; text: string; canKeep?: boolean } | undefined {
  if (!f) return undefined
  const pace = fmtBRL(f.monthlyPace, 0)
  if (f.overdue) {
    const passou = `O prazo dessa meta era ${monthYearLabel(f.deadline)} e já passou: faltam ${fmtBRL(f.remaining, 0)}.`
    if (f.level === 'unknown') return { tone: 'invite', text: `${passou} Me diga quanto entra por mês, em média, e eu sugiro um prazo novo.` }
    return { tone: 'alert', canKeep: false, text: `${passou} Guardando até 30% do que você recebe, dá para chegar em ${monthYearLabel(f.suggestedDeadline!)}.` }
  }
  if (f.level === 'unknown') {
    return { tone: 'invite', text: `Essa meta pede ${pace} por mês. Me diga quanto entra por mês, em média, e eu aviso se ela cabe no seu mês.` }
  }
  if (f.level === 'ok') {
    // Cabe, mas no limite: o aviso sumia exatamente quando o usuário aceitava
    // o prazo "apertado". Fica uma nota calma, com a opção mais folgada.
    if (!f.safeDeadline || f.kept) return undefined
    return { tone: 'calm', canKeep: true, text: `Cabe, mas no limite: essa meta pede ${pace} por mês, ${shareText(f)}. Para folgar, dá para estender.` }
  }
  if (f.kept) return { tone: 'calm', text: `Seu mês vai ficar apertado: essa meta pede ${pace} por mês, ${shareText(f)}.` }
  const abertura = f.level === 'far' ? 'Essa meta é bem distante da sua realidade' : 'Essa meta deixa seu mês apertado'
  return { tone: 'alert', canKeep: true, text: `${abertura}: pede ${pace} por mês, ${shareText(f)}. Quer estender o prazo?` }
}
