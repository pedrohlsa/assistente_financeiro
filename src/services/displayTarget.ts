import type { AppState } from '../models/types'
import { monthlyTarget } from './calc'

/** As telas que leem o campo direto veem o mesmo objetivo que o cálculo usa. */
export function stateForGoalDisplay(state: AppState): AppState {
  const target = monthlyTarget(state.settings)
  if (target === state.settings.monthlyProfitTarget) return state
  return { ...state, settings: { ...state.settings, monthlyProfitTarget: target } }
}
