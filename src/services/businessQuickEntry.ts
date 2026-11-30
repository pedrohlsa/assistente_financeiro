import type { AppState } from '../models/types'
import { buildCapabilities } from '../assistant/capabilities'
import { validateAction } from '../assistant/contracts'
import { isCalendarDate, parseMoney } from '../utils/format'
import { BUSINESS_CATEGORIES, defaultIncomeCategory, isBusiness } from './profile'

export type BusinessQuickKind = 'income' | 'materials' | 'expenses'

export function prepareBusinessQuickEntry(
  state: AppState, kind: BusinessQuickKind, value: string, date: string, description: string, today: string,
) {
  if (!isBusiness(state.settings)) return { ok: false, code: 'profile-forbidden' } as const
  if (!isCalendarDate(date) || date > today) return { ok: false, code: 'invalid-date' } as const
  return validateAction({
    kind: kind === 'income' ? 'income' : 'expense',
    amount: parseMoney(value),
    category: kind === 'income' ? defaultIncomeCategory(state.settings) : BUSINESS_CATEGORIES[kind],
    date,
    description,
  }, buildCapabilities(state), today)
}
