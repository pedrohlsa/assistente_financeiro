import { currentMonthToDate, parsePeriod } from './period'
import { QUERY_DSL_VERSION, type AssistantQueryPlan } from './types'
import type { PlannedQuery } from './parse'

type Measure = Pick<AssistantQueryPlan, 'businessScope' | 'metric' | 'label' | 'shareBase'> &
  { txType?: 'income' | 'expense'; group?: AssistantQueryPlan['group']; order?: AssistantQueryPlan['order'] }

const venue = '(?:salao|estudio|negocio)'
const netQuestions = [
  'quanto (?:eu )?lucrei',
  `quanto (?:eu )?(?:lucrei|sobrou) (?:no|do|pro|para(?: o)?) ${venue}`,
  `quanto (?:o )?${venue} deu de lucro`,
  `(?:o )?${venue} deu (?:lucro|prejuizo)(?: ou (?:lucro|prejuizo))?`,
  `(?:qual (?:foi|e)|(?:me )?mostra) o (?:lucro|resultado) do ${venue}`,
]
const businessNet = new RegExp(`^(?:${netQuestions.join('|')})$`)

const readings: [RegExp, Measure][] = [
  [businessNet, { businessScope: 'all', metric: 'net', label: 'Lucro do salão' }],
  [/^(?:qual|ql) cliente (?:mais gastou|gastou mais)$|^quem gastou mais no (?:salao|estudio|negocio)$/,
    { businessScope: 'all', metric: 'sum', label: 'Receita por cliente', txType: 'income', group: 'origin', order: 'value-desc' }],
  [/^quanto (?:o )?produto representa do que entrou$|^qual (?:e )?a porcentagem (?:de|do) produto (?:do que entrou|sobre o faturamento)$/,
    { businessScope: 'materials', metric: 'share', shareBase: 'income', label: 'Produto sobre as entradas do salão', txType: 'expense' }],
  [/^quanto (?:eu )?(?:gastei|paguei|saiu) (?:de|em|com) (?:produtos?|materiais?|material e produtos)$/,
    { businessScope: 'materials', metric: 'sum', label: 'Saiu em produto', txType: 'expense' }],
  [/^quanto (?:eu )?(?:gastei|paguei|saiu) (?:de|em|com|nas?) (?:gastos|despesas) do (?:salao|estudio|negocio)$/,
    { businessScope: 'expenses', metric: 'sum', label: 'Saiu em gastos do salão', txType: 'expense' }],
  [/^quanto (?:eu )?(?:entrou|recebi|faturei|ganhei) (?:no|do|com o) (?:salao|estudio|negocio)$/,
    { businessScope: 'all', metric: 'sum', label: 'Entrou no salão', txType: 'income' }],
  [/^quanto (?:eu )?(?:entrou|recebi|faturei|ganhei) (?:de|em|com) atendimentos?$/,
    { businessScope: 'service', metric: 'sum', label: 'Entrou em atendimentos', txType: 'income' }],
  [/^quanto (?:eu )?(?:entrou|recebi|faturei|ganhei) (?:de|em|com) vendas? de produtos?$/,
    { businessScope: 'sale', metric: 'sum', label: 'Entrou em venda de produtos', txType: 'income' }],
]

export function planBusinessQuery(text: string, today: string): PlannedQuery | undefined {
  const time = parsePeriod(text, today)
  const withoutPeriod = (time ? text.replace(time.span || time.matched, ' ') : text)
    .replace(/[?!.]+\s*$/, '').replace(/\s+/g, ' ').trim()
  const subject = time ? withoutPeriod.replace(/\s+(?:no|na|em)$/, '') : withoutPeriod
  const reading = readings.find(([pattern]) => pattern.test(subject))?.[1]
  if (!reading) return undefined
  const { txType, group = 'none', ...measure } = reading
  return {
    plan: {
      version: QUERY_DSL_VERSION, source: 'transactions', group,
      period: time?.period || currentMonthToDate(today), filter: { realizedOnly: true, ...(txType && { txType: [txType] }) },
      ...measure,
    },
    recognized: [subject], confidence: 'high', beyondLegacy: true,
  }
}
