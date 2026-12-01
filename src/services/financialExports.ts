import { catById } from '../data/categories'
import type { AppState, TxType } from '../models/types'
import { fmtNum, monthKey } from '../utils/format'
import { csvCell } from '../utils/text'
import { businessMonthStats, monthStats, monthlySavingGoal } from './calc'
import { isBusiness, isDriver, monthlyTargetLabel } from './profile'

export const backupJson = (state: AppState) => JSON.stringify(state, null, 2)

const csvNumber = (value: number, separator = '.') =>
  Number.isFinite(value) ? `"${(Object.is(value, -0) ? 0 : value).toFixed(2).replace('.', separator)}"` : '""'

const csv = (rows: string[][], separator: string) => '\uFEFF' + rows.map(row => row.join(separator)).join('\n')

const ANALYTICS_TYPE: Record<TxType, string> = {
  income: 'receita', expense: 'despesa', saving: 'guardado', 'financed-cash-inflow': 'entrada financiada',
}

const SOURCE_LABEL: Record<string, string> = {
  manual: 'formulário', quick: 'lançamento rápido', ai: 'assistente', voice: 'voz', recurring: 'conta recorrente', demo: 'demonstração',
}

// Planilha em português do Brasil: o Excel com idioma pt-BR separa colunas por
// ";" e lê "284,00" como número. Com "," e "284.00" a planilha abria inteira
// numa coluna só, com o valor como texto. As três exportações usam o mesmo formato.
export function transactionsCsv(state: AppState): string {
  return csv([
    ['data', 'hora', 'tipo', 'valor', 'categoria', 'descricao', 'origem', 'pagamento', 'registrado_por'].map(csvCell),
    ...state.transactions.slice()
      .sort((a, b) => `${a.date ?? ''} ${a.time ?? ''}`.localeCompare(`${b.date ?? ''} ${b.time ?? ''}`)).map(t => [
        csvCell(t.date), csvCell(t.time), csvCell(ANALYTICS_TYPE[t.type] || t.type), csvNumber(t.amount, ','),
        csvCell(catById(state.categories, t.category).name), csvCell(t.description), csvCell(t.origin),
        csvCell(t.paymentMethod), csvCell(t.source ? SOURCE_LABEL[t.source] ?? t.source : ''),
      ]),
  ], ';')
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
  const month = [['indicador', 'valor'].map(csvCell), [csvCell('Mês'), csvCell(monthKey(today))]]
  const row = (label: string, amount: number | undefined) => [csvCell(label), amount === undefined ? '""' : csvNumber(amount, ',')]
  if (isBusiness(state.settings)) {
    const summary = businessMonthStats(state, today)
    return csv([...month, row('Entrou', summary.income), row('Saiu em produto', summary.materials),
      row('Saiu em gastos do salão', summary.expenses), row('Lucro do salão no mês', summary.profit),
      row('Produto (% do que entrou)', summary.materialPct), row(monthlyTargetLabel(state.settings), goal.target)], ';')
  }
  const stats = monthStats(state)
  return csv([...month, row('Entradas', stats.income), row('Despesas', stats.expense),
    row('Resultado líquido', stats.profit), row('Guardado de verdade', goal.saved),
    row('Ainda disponível', goal.stillAvailable), row('Meta mensal', goal.target),
    ...(isDriver(state.settings) ? [['KM', fmtNum(stats.km)].map(csvCell), ['Viagens', String(stats.trips)].map(csvCell)] : []),
  ], ';')
}
