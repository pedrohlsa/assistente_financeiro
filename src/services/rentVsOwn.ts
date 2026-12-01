import type { AppState } from '../models/types'
import { kmCost, projectedMonthlyKm } from './calc'

// "Vale a pena alugar carro ou ter o próprio?" — uma SIMULAÇÃO com os números
// que o usuário informa (regra 54: nada é registrado). O combustível é igual
// nos dois lados e fica fora da conta; o que muda é o custo de TER o carro.
// O app não chuta preço de carro nem taxa de depreciação: sem valor, a parte
// fica zerada e a tela diz que faltou.

export interface RentVsOwnInput {
  /** Aluguel por semana (o mais comum para motorista de app). */
  rentWeekly: number
  /** O aluguel já inclui seguro e manutenção? Quase sempre sim. */
  rentIncludesUpkeep: boolean
  /** Parcela do financiamento por mês (0 para carro quitado). */
  ownInstallment: number
  ownInsuranceYear: number
  ownIpvaYear: number
  /** Manutenção e desgaste por km do carro próprio. */
  ownMaintenancePerKm: number
  /** Valor de mercado do carro, para a perda de valor. */
  ownCarValue: number
  /** Perda de valor por ano, em % do valor do carro. */
  ownDepreciationPct: number
  kmPerMonth: number
}

export interface RentVsOwnResult {
  rentMonthly: number
  ownMonthly: number
  ownParts: { installment: number; insurance: number; ipva: number; maintenance: number; depreciation: number }
  rentPerKm: number | null
  ownPerKm: number | null
  /** Positivo: alugar sai mais caro por mês. */
  difference: number
  cheaper: 'rent' | 'own' | 'tie'
  missing: string[]
}

const WEEKS_PER_MONTH = 52 / 12

export function compareRentVsOwn(i: RentVsOwnInput): RentVsOwnResult {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0)
  const km = n(i.kmPerMonth)
  const rentMonthly = round2(n(i.rentWeekly) * WEEKS_PER_MONTH + (i.rentIncludesUpkeep ? 0 : n(i.ownMaintenancePerKm) * km))
  const ownParts = {
    installment: round2(n(i.ownInstallment)),
    insurance: round2(n(i.ownInsuranceYear) / 12),
    ipva: round2(n(i.ownIpvaYear) / 12),
    maintenance: round2(n(i.ownMaintenancePerKm) * km),
    depreciation: round2((n(i.ownCarValue) * n(i.ownDepreciationPct)) / 100 / 12),
  }
  const ownMonthly = round2(Object.values(ownParts).reduce((a, v) => a + v, 0))
  const missing: string[] = []
  if (!n(i.rentWeekly)) missing.push('o valor do aluguel')
  if (!n(i.ownInsuranceYear)) missing.push('o seguro do carro próprio')
  if (!n(i.ownIpvaYear)) missing.push('o IPVA')
  if (!n(i.ownMaintenancePerKm)) missing.push('a manutenção por km')
  if (!n(i.ownCarValue) || !n(i.ownDepreciationPct)) missing.push('o valor do carro e a perda de valor por ano')
  if (!km) missing.push('os km rodados por mês')
  const difference = round2(rentMonthly - ownMonthly)
  // Diferença abaixo de 2% do maior custo é empate (regra 56).
  const tie = Math.abs(difference) < Math.max(rentMonthly, ownMonthly) * 0.02
  return {
    rentMonthly, ownMonthly, ownParts,
    rentPerKm: km ? round2(rentMonthly / km) : null,
    ownPerKm: km ? round2(ownMonthly / km) : null,
    difference, cheaper: tie ? 'tie' : difference > 0 ? 'own' : 'rent', missing,
  }
}

/** Valores iniciais tirados do que o app já sabe: km/mês, manutenção/km, seguro e IPVA anotados, aluguel registrado. */
export function rentVsOwnDefaults(state: AppState): RentVsOwnInput {
  const docs = state.vehicleDocs || []
  const latest = (kind: string) => docs.filter(d => d.kind === kind && d.amount).sort((a, b) => b.dueDate.localeCompare(a.dueDate))[0]?.amount || 0
  const rentTx = state.transactions.filter(t => t.type === 'expense' && t.category === 'aluguel-veiculo')
  const since = new Date(); since.setDate(since.getDate() - 56)
  const recent = rentTx.filter(t => t.date >= since.toISOString().slice(0, 10))
  return {
    rentWeekly: recent.length ? round2(recent.reduce((a, t) => a + t.amount, 0) / 8) : 0,
    rentIncludesUpkeep: true,
    ownInstallment: 0,
    ownInsuranceYear: latest('seguro'),
    ownIpvaYear: latest('ipva'),
    ownMaintenancePerKm: Math.round(kmCost(state).maintenancePerKm * 1000) / 1000,
    ownCarValue: 0,
    ownDepreciationPct: 0,
    kmPerMonth: Math.round(projectedMonthlyKm(state)),
  }
}

const round2 = (v: number) => Math.round(v * 100) / 100
