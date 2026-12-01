import type { AppState } from '../models/types'
import { MESES_PT_BR, todayISO, toISO, fromISO } from '../utils/format'
import { normalizeName } from '../utils/text'
import { periodStats } from './calc'
import { isDriver, isBusiness } from './profile'

// Quem trabalha por conta não recebe 13º nem férias pagas. O app sugere as
// duas metas prontas, com o valor tirado do histórico de quem pede — e, sem
// histórico bastante, sem valor nenhum (regra 43): o usuário digita.

export const OWN_13TH = 'Meu 13º'
export const OWN_VACATION = 'Minhas férias'

/** Só perfis sem carteira assinada. CLT recebe os dois por lei. */
export function suggestsOwnBenefits(state: AppState): boolean {
  const p = state.settings.profile
  return isDriver(state.settings) || isBusiness(state.settings) || p === 'autonomo'
}

export interface OwnBenefitBasis {
  /** Média da sobra mensal (entradas − despesas) nos meses usados. */
  monthlyAverage: number
  /** Meses completos usados, do mais antigo ao mais recente ("setembro"). */
  months: string[]
}

/**
 * Média da sobra dos últimos três meses COMPLETOS que tiveram entrada. Com
 * menos de dois meses, não sugere: um mês só é sorte ou azar.
 */
export function ownBenefitBasis(state: AppState, today = todayISO()): OwnBenefitBasis | null {
  const d = fromISO(today)
  const months: { label: string; profit: number }[] = []
  for (let back = 1; back <= 6 && months.length < 3; back++) {
    const first = new Date(d.getFullYear(), d.getMonth() - back, 1)
    const last = new Date(d.getFullYear(), d.getMonth() - back + 1, 0)
    const st = periodStats(state, toISO(first), toISO(last), today)
    if (st.income > 0) months.unshift({ label: MESES_PT_BR[first.getMonth()], profit: st.profit })
  }
  if (months.length < 2) return null
  const avg = months.reduce((a, m) => a + m.profit, 0) / months.length
  if (!(avg > 0)) return null
  return { monthlyAverage: Math.round(avg * 100) / 100, months: months.map(m => m.label) }
}

/** O 13º de quem é CLT sai em dezembro; com menos de 60 dias até lá, mira o do ano que vem. */
export function own13thDeadline(today = todayISO()): string {
  const year = Number(today.slice(0, 4))
  const thisYear = `${year}-12-20`
  const days = (fromISO(thisYear).getTime() - fromISO(today).getTime()) / 86400000
  return days >= 60 ? thisYear : `${year + 1}-12-20`
}

export function hasGoalNamed(state: AppState, name: string): boolean {
  const n = normalizeName(name)
  return state.goals.some(g => normalizeName(g.name) === n)
}
