// O que a tela inicial simples (perfis que não são motorista) diz em poucas
// linhas: a semana numa frase, quanto cada casa rendeu e quantos atendimentos.
import type { AppState } from '../models/types'
import { addDays, fmtBRL, fromISO, todayISO, toISO } from '../utils/format'
import { normalizeName, sentenceCase } from '../utils/text'
import { cashObligationsUntil, upcomingIncomes } from './calc'

const listaCurta = (itens: { name: string }[]) => {
  const nomes = [...new Set(itens.map(i => sentenceCase(i.name)))]
  return nomes.length === 1 ? nomes[0] : `${nomes.length} itens`
}

/**
 * "Esta semana entra R$ 1.750,00 (Aluguel casa 2) e vence R$ 120,00 (IPTU
 * casa 1)." Entra = o que está cadastrado para cair nos próximos 7 dias, pelo
 * que ainda falta (parte recebida já é saldo); vence = o compromisso certo do
 * mesmo período (contas, faturas, parcelas), pela mesma fonte da cobertura do
 * saldo. Conta vencida sem confirmação fica com o card "Para confirmar".
 */
export function weekSentence(state: AppState, today = todayISO()): string {
  const ate = addDays(today, 7)
  const entra = upcomingIncomes(state, 7).filter(b => b.date <= ate && b.amount > 0.009)
  const vence = cashObligationsUntil(state, ate, today).filter(b => !b.unconfirmed && b.inDays >= 0 && b.amount > 0.009)
  const soma = (xs: { amount: number }[]) => Math.round(xs.reduce((n, x) => n + x.amount, 0) * 100) / 100
  const partes: string[] = []
  if (entra.length) partes.push(`entra ${fmtBRL(soma(entra))} (${listaCurta(entra)})`)
  if (vence.length) partes.push(`vence ${fmtBRL(soma(vence))} (${listaCurta(vence)})`)
  if (!partes.length) return 'Nada cadastrado para entrar ou vencer nos próximos 7 dias.'
  return `Esta semana ${partes.join(' e ')}.`
}

export interface OriginResult { key: string; label: string; income: number; expense: number; net: number }

/**
 * Quanto cada fonte (casa, cliente) rendeu nos últimos 3 meses, já tirando o
 * gasto registrado com o nome dela. Gasto sem origem não tem dono e fica de
 * fora; fonte que só aparece em gasto não é fonte de renda. A grafia mostrada
 * é a das entradas ("Casa 2", mesmo com o telhado gravado como "casa 2").
 */
export function resultByOrigin(state: AppState, today = todayISO()): OriginResult[] {
  const d = fromISO(today)
  const desde = toISO(new Date(d.getFullYear(), d.getMonth() - 2, 1))
  const grupos = new Map<string, OriginResult & { grafias: Map<string, number> }>()
  for (const t of state.transactions || []) {
    if (!t || !t.origin?.trim() || t.date < desde || t.date > today || !(t.amount > 0)) continue
    if (t.type !== 'income' && t.type !== 'expense') continue
    const key = normalizeName(t.origin)
    const g = grupos.get(key) || { key, label: t.origin.trim(), income: 0, expense: 0, net: 0, grafias: new Map() }
    if (t.type === 'income') {
      g.income += t.amount
      g.grafias.set(t.origin.trim(), (g.grafias.get(t.origin.trim()) || 0) + 1)
    } else g.expense += t.amount
    grupos.set(key, g)
  }
  return [...grupos.values()]
    .filter(g => g.income > 0)
    .map(({ grafias, ...g }) => ({
      ...g,
      label: [...grafias.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || g.label,
      income: Math.round(g.income * 100) / 100,
      expense: Math.round(g.expense * 100) / 100,
      net: Math.round((g.income - g.expense) * 100) / 100,
    }))
    .sort((a, b) => b.net - a.net)
}

/** Atendimentos do mês: "3 manicures" num lançamento são três; venda de produto não conta. */
export function salonServicesThisMonth(state: AppState, today = todayISO()): number {
  const inicio = today.slice(0, 8) + '01'
  return (state.transactions || []).reduce((n, t) => {
    if (!t || t.type !== 'income' || t.category !== 'atendimentos' || t.date < inicio || t.date > today) return n
    const q = Number(t.description?.match(/^(\d{1,2})\s+\p{L}/u)?.[1])
    return n + (q >= 2 && q <= 30 ? q : 1)
  }, 0)
}
