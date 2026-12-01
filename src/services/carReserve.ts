import type { AppState } from '../models/types'
import { projectedMonthlyKm } from './calc'

// Caixinha do carro: quanto separar por dia para as trocas que vão chegar.
// O km por dia é o MESMO do custo por km (`projectedMonthlyKm`): medido nos
// registros dos últimos 30 dias, ou a média informada no veículo. Assim o valor
// da caixinha e o custo de manutenção por km nunca contam histórias diferentes.

export const CAR_RESERVE_GOAL = 'Reserva do carro'

export interface CarReserveItem {
  id: string
  name: string
  cost: number
  kmLeft: number
  /** Dias até a troca pela média; null sem média de km. */
  daysLeft: number | null
  perDay: number
}

export interface CarReserve {
  kmPerDay: number
  perDay: number
  items: CarReserveItem[]
  /** Uma rodada de todas as trocas: o alvo sugerido para a meta. */
  roundCost: number
  next?: CarReserveItem
}

export function carKmPerDay(state: AppState): number {
  return projectedMonthlyKm(state) / 30
}

/** Sem manutenção com vida útil ou sem km por dia, não há conta: devolve null (regra 43). */
export function carReserve(state: AppState): CarReserve | null {
  const kmPerDay = carKmPerDay(state)
  const odometer = state.vehicle?.odometer || 0
  const withLife = state.maintenance.filter(m => m.lifeKm > 0 && m.cost > 0)
  if (!withLife.length || !(kmPerDay > 0)) return null
  const items = withLife.map(m => {
    const kmLeft = Math.max(m.kmInstalled + m.lifeKm - odometer, 0)
    return {
      id: m.id, name: m.name, cost: m.cost, kmLeft,
      daysLeft: Math.ceil(kmLeft / kmPerDay),
      perDay: (m.cost / m.lifeKm) * kmPerDay,
    }
  })
  const next = items.slice().sort((a, b) => a.kmLeft - b.kmLeft)[0]
  return {
    kmPerDay,
    perDay: items.reduce((a, i) => a + i.perDay, 0),
    items,
    roundCost: items.reduce((a, i) => a + i.cost, 0),
    next,
  }
}
