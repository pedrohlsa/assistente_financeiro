import { catById } from '../data/categories'
import type { AppState, TxType } from '../models/types'
import { monthKey } from '../utils/format'
import { csvCell } from '../utils/text'
import { businessMonthStats, monthStats, monthlySavingGoal } from './calc'
import { isBusiness, isDriver, monthlyTargetLabel } from './profile'

export const backupJson = (state: AppState) => JSON.stringify(state, null, 2)

const csvNumber = (value: number, separator = '.') =>
  Number.isFinite(value) ? `"${(Object.is(value, -0) ? 0 : value).toFixed(2).replace('.', separator)}"` : '""'

const csv = (rows: string[][], separator: string) => '\uFEFF' + rows.map(row => row.join(separator)).join('\n')

export function transactionsCsv(state: AppState): string {
  return csv([
    ['data', 'tipo', 'valor', 'categoria', 'descricao', 'origem', 'pagamento', 'origem_registro'],
    ...state.transactions.slice().sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? ''))).map(t => [
      csvCell(t.date), csvCell(t.type), csvNumber(t.amount), csvCell(catById(state.categories, t.category).name),
      csvCell(t.description), csvCell(t.origin), csvCell(t.paymentMethod), csvCell(t.source),
    ]),
  ], ',')
}

const ANALYTICS_TYPE: Record<TxType, string> = {
  income: 'receita', expense: 'despesa', saving: 'guardado', 'financed-cash-inflow': 'entrada financiada',
}

export function analyticsCsv(state: AppState, from: string, to: string): string {
  return csv([
    ['data', 'hora', 'tipo', 'categoria', 'descricao', 'valor', 'pagamento'].map(csvCell),
    ...state.transactions.filter(t => t.date >= from && t.date <= to).map(t => [
      csvCell(t.date), csvCell(t.time), csvCell(ANALYTICS_TYPE[t.type] || t.type),
      csvCell(catById(state.categories, t.category).name), csvCell(t.description), csvNumber(t.amount, ','), csvCell(t.paymentMethod),
    ]),
  ], ';')
}

export function monthlySummaryCsv(state: AppState, today: string): string {
  const goal = monthlySavingGoal(state, today)
  const month = [['indicador', 'valor'], [csvCell('Mês'), csvCell(monthKey(today))]]
  const row = (label: string, amount: number | undefined) => [csvCell(label), amount === undefined ? '""' : csvNumber(amount)]
  if (isBusiness(state.settings)) {
    const summary = businessMonthStats(state, today)
    return csv([...month, row('Entrou', summary.income), row('Saiu em produto', summary.materials),
      row('Saiu em gastos do salão', summary.expenses), row('Lucro do salão no mês', summary.profit),
      row('Produto (% do que entrou)', summary.materialPct), row(monthlyTargetLabel(state.settings), goal.target)], ',')
  }
  const stats = monthStats(state)
  return csv([...month, row('Entradas', stats.income), row('Despesas', stats.expense),
    row('Resultado líquido', stats.profit), row('Guardado de verdade', goal.saved),
    row('Ainda disponível', goal.stillAvailable), row('Meta mensal', goal.target),
    ...(isDriver(state.settings) ? [['KM', String(stats.km)].map(csvCell), ['Viagens', String(stats.trips)].map(csvCell)] : []),
  ], ',')
}
