import type { AppState } from '../models/types'

/** Cadastros antigos recebiam 4.500 automaticamente. Sem confirmação, o histórico
 * não permite distinguir esse padrão de um objetivo digitado com o mesmo valor. */
export function stateForGoalDisplay(state: AppState): AppState {
  const s = state.settings
  if (s.monthlyProfitTarget !== 4500 || s.monthlyTargetConfirmed === true || s.demo) return state
  return { ...state, settings: { ...s, monthlyProfitTarget: 0 } }
}
