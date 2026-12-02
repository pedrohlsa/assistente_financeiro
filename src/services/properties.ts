// Imóveis e as unidades dentro deles ("Cardoso Quintão" → "Apt 201",
// "Apt 202"). O cadastro guarda só a ESTRUTURA. Quanto entrou e saiu de cada
// imóvel é DERIVADO das movimentações — pela origem que o formulário grava
// ("Cardoso Quintão · Apt 202") ou pelo nome do imóvel dito na descrição
// ("Água da Cardoso Quintão"). Nada novo para sincronizar, backup antigo
// funciona, e a conta do aluguel recebido pelo assistente entra sozinha.
import type { AppState, Property, RecurringExpense, Transaction } from '../models/types'
import { isCalendarDate, todayISO } from '../utils/format'
import { normalizeName } from '../utils/text'
import { upcomingBills, upcomingIncomes } from './calc'

export const UNIT_SEP = ' · '

const MAX_UNITS = 200
const okText = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max

export function validProperty(p: unknown): p is Property {
  if (!p || typeof p !== 'object') return false
  const x = p as Record<string, unknown>
  return okText(x.id, 100) && okText(x.name, 60) && isCalendarDate(x.createdAt)
    && (x.notes === undefined || (typeof x.notes === 'string' && x.notes.length <= 300))
    && (x.units === undefined || (Array.isArray(x.units) && x.units.length <= MAX_UNITS && x.units.every(u => okText(u, 40))))
}

/** Origem gravada no lançamento: "Cardoso Quintão" ou "Cardoso Quintão · Apt 202". */
export const propertyOrigin = (p: Property, unit?: string) => unit ? `${p.name}${UNIT_SEP}${unit}` : p.name

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const temFrase = (alvo: string, termo: string) => !!termo && new RegExp(`(^|\\s)${esc(termo)}(\\s|$)`).test(alvo)

// Nome genérico demais para ser achado solto numa descrição: "Conta de luz da
// casa" não é o imóvel "Casa". Pela origem escolhida ele continua valendo.
const GENERICOS = new Set(['casa', 'apartamento', 'apto', 'apt', 'kitnet', 'kit', 'loja', 'sala', 'terreno', 'imovel', 'predio', 'edificio', 'galpao', 'quarto', 'lote'])
const nomeDistintivo = (n: string) => n.split(' ').length >= 2 || (n.length >= 6 && !GENERICOS.has(n))

function unidadeNoTexto(p: Property, texto: string): string | undefined {
  const units = p.units || []
  const exata = units.filter(u => temFrase(texto, normalizeName(u)))
  if (exata.length === 1) return exata[0]
  if (exata.length > 1) return exata.sort((a, b) => b.length - a.length)[0]
  // Só o número ("o 202 pagou"), quando ele aponta para UMA unidade.
  const porNumero = units.filter(u => {
    const num = normalizeName(u).match(/\d+[a-z]?$/)?.[0]
    return !!num && num.length >= 2 && temFrase(texto, num)
  })
  return porNumero.length === 1 ? porNumero[0] : undefined
}

/** De qual imóvel (e unidade) é este lançamento ou previsão? */
export function propertyMatch(properties: Property[] | undefined, item: { description?: string; origin?: string; name?: string }):
  { property: Property; unit?: string } | undefined {
  if (!properties?.length) return undefined
  const origem = normalizeName(item.origin)
  const texto = normalizeName(`${item.origin || ''} ${item.description || ''} ${item.name || ''}`)
  let melhor: { property: Property; unit?: string; peso: number } | undefined
  for (const p of properties) {
    const n = normalizeName(p.name)
    if (!n) continue
    const pelaOrigem = origem === n || origem.startsWith(`${n} `)
    const peloTexto = nomeDistintivo(n) && temFrase(texto, n)
    if (!pelaOrigem && !peloTexto) continue
    // Mais de um imóvel casando: o nome mais longo é o mais específico.
    const peso = n.length + (pelaOrigem ? 1000 : 0)
    if (!melhor || peso > melhor.peso) melhor = { property: p, unit: unidadeNoTexto(p, texto), peso }
  }
  return melhor && { property: melhor.property, unit: melhor.unit }
}

export interface PropertyReport {
  income: number
  expense: number
  net: number
  byUnit: { unit: string; income: number; expense: number }[]
  /** Gasto sem unidade (água do prédio inteiro, obra na entrada). */
  common: { income: number; expense: number }
  byCategory: { category: string; amount: number }[]
  transactions: Transaction[]
  expected: { name: string; amount: number; date: string; kind: 'income' | 'expense' }[]
  recurring: RecurringExpense[]
}

const round2 = (v: number) => Math.round(v * 100) / 100

export function propertyReport(state: AppState, property: Property, from: string, to: string, today = todayISO()): PropertyReport {
  const lista = state.properties || []
  const doImovel = (x: { description?: string; origin?: string; name?: string }) => propertyMatch(lista, x)?.property.id === property.id
  const txs = (state.transactions || []).filter(t => t && (t.type === 'income' || t.type === 'expense')
    && t.date >= from && t.date <= to && t.date <= today && doImovel(t))
    .sort((a, b) => b.date.localeCompare(a.date))
  const units = new Map<string, { income: number; expense: number }>((property.units || []).map(u => [u, { income: 0, expense: 0 }]))
  const common = { income: 0, expense: 0 }
  const cats = new Map<string, number>()
  let income = 0
  let expense = 0
  for (const t of txs) {
    const unit = propertyMatch(lista, t)?.unit
    const alvo = unit && units.has(unit) ? units.get(unit)! : common
    if (t.type === 'income') { income += t.amount; alvo.income += t.amount }
    else { expense += t.amount; alvo.expense += t.amount; cats.set(t.category, (cats.get(t.category) || 0) + t.amount) }
  }
  const recurring = (state.recurring || []).filter(r => r.active !== false && doImovel(r))
  const ids = new Set(recurring.map(r => r.id))
  const expected = [...upcomingIncomes(state, 30), ...upcomingBills(state, 30, today)]
    .filter(b => b.id && ids.has(b.id))
    .map(b => ({ name: b.name, amount: b.amount, date: b.date, kind: b.kind }))
    .sort((a, b) => a.date.localeCompare(b.date))
  return {
    income: round2(income), expense: round2(expense), net: round2(income - expense),
    byUnit: [...units.entries()].map(([unit, v]) => ({ unit, income: round2(v.income), expense: round2(v.expense) })),
    common: { income: round2(common.income), expense: round2(common.expense) },
    byCategory: [...cats.entries()].map(([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
    transactions: txs, expected, recurring,
  }
}
