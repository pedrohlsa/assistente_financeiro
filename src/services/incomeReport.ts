import type { AppState } from '../models/types'
import { catById } from '../data/categories'
import { periodStats } from './calc'
import { PROFILE_LABEL } from './profile'
import { A4, buildPdf, PdfItem } from './pdf'
import { fmtBRL, MESES_PT_BR, todayISO, toISO, fromISO } from '../utils/format'

// Comprovante de renda para quem não tem holerite (motorista, autônomo,
// salão): os meses fechados, com a receita REALIZADA de cada um. Os números
// saem de `periodStats`, a mesma régua da Home e do assistente (regra 58);
// entrada financiada não é receita (regra 11) porque `periodStats` só soma
// `type: 'income'`. O documento diz de onde veio: registros do próprio usuário.

export interface IncomeReportMonth {
  key: string
  label: string
  income: number
  expense: number
  profit: number
  /** Algum lançamento no mês. Sem nenhum, o PDF diz "sem registro" em vez de R$ 0,00. */
  hasRecords: boolean
}

export interface IncomeReport {
  months: IncomeReportMonth[]
  totalIncome: number
  averageIncome: number
  averageProfit: number
  /** Meses com alguma receita: a média só usa estes. */
  monthsWithIncome: number
  /** Origens da receita (plataforma, cliente, categoria), da maior para a menor. */
  sources: { name: string; amount: number; pct: number }[]
  from: string
  to: string
}

export function incomeReport(state: AppState, months: number, today = todayISO()): IncomeReport {
  const d = fromISO(today)
  const list: IncomeReportMonth[] = []
  for (let back = months; back >= 1; back--) {
    const first = new Date(d.getFullYear(), d.getMonth() - back, 1)
    const last = new Date(d.getFullYear(), d.getMonth() - back + 1, 0)
    const st = periodStats(state, toISO(first), toISO(last), today)
    list.push({
      key: toISO(first).slice(0, 7),
      label: `${MESES_PT_BR[first.getMonth()]} de ${first.getFullYear()}`,
      income: round2(st.income), expense: round2(st.expense), profit: round2(st.income - st.expense),
      hasRecords: state.transactions.some(t => t.date >= toISO(first) && t.date <= toISO(last)),
    })
  }
  const from = `${list[0].key}-01`
  const to = toISO(new Date(d.getFullYear(), d.getMonth(), 0))
  const withIncome = list.filter(m => m.income > 0)
  const totalIncome = round2(list.reduce((a, m) => a + m.income, 0))
  const bySource = new Map<string, number>()
  for (const t of state.transactions) {
    if (t.type !== 'income' || !(t.date >= from && t.date <= to)) continue
    const name = (t.origin && t.origin.trim()) || catById(state.categories, t.category).name
    bySource.set(name, (bySource.get(name) || 0) + t.amount)
  }
  const sources = [...bySource.entries()].sort((a, b) => b[1] - a[1])
    .map(([name, amount]) => ({ name, amount: round2(amount), pct: totalIncome > 0 ? Math.round((amount / totalIncome) * 100) : 0 }))
  return {
    months: list, totalIncome,
    averageIncome: withIncome.length ? round2(totalIncome / withIncome.length) : 0,
    averageProfit: withIncome.length ? round2(withIncome.reduce((a, m) => a + m.profit, 0) / withIncome.length) : 0,
    monthsWithIncome: withIncome.length, sources, from, to,
  }
}

const dateBR = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR')
const money = (v: number) => fmtBRL(v).replace(/ /g, ' ')

/** O PDF em si. Uma página dá para 12 meses e até 8 origens. */
export function incomeReportPdf(state: AppState, months: number, today = todayISO()): string {
  const r = incomeReport(state, months, today)
  const items: PdfItem[] = []
  const left = 50, right = A4.width - 50
  let y = A4.height - 60
  const text = (t: string, x: number, size = 10, bold = false, align: 'left' | 'right' = 'left') =>
    items.push({ kind: 'text', x, y, size, text: t, bold, align })
  const rule = (gray = 0.8) => items.push({ kind: 'line', x1: left, y1: y, x2: right, y2: y, gray })

  text('Relatório de renda', left, 20, true); y -= 22
  text(`${state.settings.name ? state.settings.name + ' · ' : ''}${PROFILE_LABEL[state.settings.profile] || ''}`.replace(/ · $/, ''), left, 11); y -= 16
  text(`Período: ${dateBR(r.from)} a ${dateBR(r.to)} (${months} meses completos)`, left, 10); y -= 26

  text('Mês', left, 10, true); text('Entradas', 330, 10, true, 'right'); text('Despesas', 430, 10, true, 'right'); text('Resultado', right, 10, true, 'right'); y -= 6
  rule(0.4); y -= 16
  for (const m of r.months) {
    text(m.label, left, 10)
    if (m.hasRecords) {
      text(money(m.income), 330, 10, false, 'right')
      text(money(m.expense), 430, 10, false, 'right')
      text(money(m.profit), right, 10, false, 'right')
    } else {
      text('sem registro no app', right, 9, false, 'right')
    }
    y -= 18
  }
  rule(0.4); y -= 18
  text('Total de entradas', left, 10, true); text(money(r.totalIncome), right, 10, true, 'right'); y -= 18
  if (r.monthsWithIncome) {
    text(`Média de entradas por mês (${r.monthsWithIncome} ${r.monthsWithIncome === 1 ? 'mês' : 'meses'} com entrada)`, left, 10, true)
    text(money(r.averageIncome), right, 10, true, 'right'); y -= 18
    text('Média do resultado por mês', left, 10); text(money(r.averageProfit), right, 10, false, 'right'); y -= 26
  } else {
    text('Nenhuma entrada registrada no período.', left, 10); y -= 26
  }

  if (r.sources.length) {
    text('De onde veio a renda', left, 12, true); y -= 18
    for (const s of r.sources.slice(0, 8)) {
      text(s.name, left, 10); text(`${money(s.amount)} (${s.pct}%)`, right, 10, false, 'right'); y -= 16
    }
    if (r.sources.length > 8) { text(`E mais ${r.sources.length - 8} origens.`, left, 9); y -= 16 }
    y -= 10
  }

  rule(); y -= 16
  for (const line of [
    'Gerado pelo AssistFin a partir dos registros feitos pelo próprio usuário neste aparelho.',
    'Os valores são os lançamentos realizados de cada mês. Previsões e entradas financiadas não entram.',
    'Este relatório não substitui extrato bancário, declaração de imposto ou documento oficial.',
  ]) { text(line, left, 8.5); y -= 12 }
  text(`Emitido em ${dateBR(today)}.`, left, 8.5)

  return buildPdf([items], 'Relatório de renda')
}

const round2 = (v: number) => Math.round(v * 100) / 100
