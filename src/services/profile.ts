// Regras de perfil — fonte única de verdade sobre o que cada tipo de usuário vê.
// profile: 'driver' (motorista de app) | 'autonomo' | 'clt' | 'negocio' | 'other'
import { AppState, ParsedAction, ProfileId, SavedProfileId, Settings, Transaction } from '../models/types'
import { normalizeName } from '../utils/text'

export type { ProfileId } from '../models/types'

export const PROFILE_LABEL: Record<SavedProfileId, string> = {
  driver: 'Motorista de aplicativo', autonomo: 'Autônomo', clt: 'CLT',
  negocio: 'Negócio próprio', other: 'Outro', business: 'Outro',
}

export const PROFILE_OPTIONS: ProfileId[] = ['driver', 'autonomo', 'clt', 'negocio', 'other']

export const isLegacyBusinessProfile = (profile: unknown): boolean => profile === 'business'

export function normalizeProfile(profile: unknown): ProfileId {
  if (isLegacyBusinessProfile(profile)) return 'negocio'
  return PROFILE_OPTIONS.find(option => option === profile) ?? 'other'
}

export const isBusiness = (s: Pick<Settings, 'profile'>): boolean => s.profile === 'negocio'

/**
 * Segunda a sábado: o padrão do estado inicial e de todo recomeço do cadastro.
 * Trocar de perfil no cadastro zerava os dias, e quem seguia sem mexer ficava
 * sem nenhum dia de trabalho.
 */
export const DEFAULT_WORK_DAYS: readonly number[] = [1, 2, 3, 4, 5, 6]

/** Único perfil que enxerga corridas, km, veículo, combustível e taxa da 99. */
export const isDriver = (s: Pick<Settings, 'profile'>): boolean => s.profile === 'driver'

/** Categorias de receita ligadas a transporte por aplicativo. */
export const RIDE_INCOME_CATEGORIES = ['corridas']
export const VEHICLE_EXPENSE_CATEGORIES = new Set(['combustivel', 'manutencao', 'estacionamento', 'pedagio', 'aluguel-veiculo'])

export const isDrivingExpense = (category?: string, description?: string): boolean =>
  VEHICLE_EXPENSE_CATEGORIES.has(category || '') || /^taxa\s+(?:d[ao]\s+)?99$/.test(normalizeName(description))

export const BUSINESS_CATEGORIES = {
  service: 'atendimentos',
  sale: 'venda-produtos',
  materials: 'material-produtos',
  expenses: 'despesas-salao',
} as const

export function businessMovementBucket(tx: Pick<Transaction, 'type' | 'category'>, categories?: { id: string; salon?: string; type: string }[]) {
  const { service, sale, materials, expenses } = BUSINESS_CATEGORIES
  // Categoria criada por ela e marcada como do salão conta junto.
  const propria = categories?.find(c => c.id === tx.category)?.salon
  if (propria) {
    if (tx.type === 'income' && (propria === 'service' || propria === 'sale')) return propria
    if (tx.type === 'expense' && (propria === 'materials' || propria === 'expenses')) return propria
  }
  if (tx.type === 'income') {
    if (tx.category === service) return 'service'
    if (tx.category === sale) return 'sale'
  }
  if (tx.type === 'expense') {
    if (tx.category === materials) return 'materials'
    if (tx.category === expenses) return 'expenses'
  }
}

/** Categoria padrão de receita quando o texto não deixa claro a origem. */
export function defaultIncomeCategory(s: Settings): string {
  if (isBusiness(s)) return BUSINESS_CATEGORIES.service
  return isDriver(s) ? 'corridas' : 'outros-in'
}

/**
 * A taxa de saque da 99 só existe para motorista, e só quando a receita
 * é de corridas OU o usuário citou a plataforma explicitamente.
 * Nunca vale para aluguel, salário, venda ou freelance.
 */
export function shouldAsk99Fee(state: AppState, action: ParsedAction): boolean {
  const s = state.settings
  if (!isDriver(s)) return false
  if (!s.ask99Fee || !(s.platform99Fee > 0)) return false
  if (action.kind !== 'income' || action.feeAlreadyWithheld) return false
  return RIDE_INCOME_CATEGORIES.includes(action.category || defaultIncomeCategory(s))
}

/** A taxa só pode ser efetivamente aplicada no perfil motorista. */
export const can99FeeApply = (s: Settings): boolean => isDriver(s) && s.platform99Fee > 0

/**
 * Menção EXPLÍCITA à plataforma 99 ("saque da 99", "pela 99", "caiu da 99").
 * Não casa com o número 99 usado como valor ("recebi 99 reais").
 */
export const MENTIONS_99 = /\b(?:d[ao]|pel[ao]|n[ao]|via|app|aplicativo|plataforma)\s*99\b|\b99\s*(?:app|pay|pop)\b|saque\s*(?:d[ao]\s*)?99\b|\bnoventa e nove\b(?!\s*(?:reais|conto))/i

/**
 * Procura um lançamento muito parecido já registrado (14.8): mesmo tipo,
 * mesmo valor, data igual ou próxima e descrição/origem semelhante.
 * Não bloqueia — serve para pedir confirmação extra.
 */
export function findPossibleDuplicate(state: AppState, action: ParsedAction, exactDate?: string) {
  // Abastecimento repetido ("abasteci 120" duas vezes) também merece o aviso:
  // ele vira uma despesa de Combustível, e é com ela que se compara.
  const abastecimento = action.kind === 'fuel'
  if (action.kind !== 'income' && action.kind !== 'expense' && !abastecimento) return undefined
  const kind = abastecimento ? 'expense' : action.kind
  const today = new Date()
  const norm = (x?: string) => (x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()
  const a = action as any
  if (!(a.amount > 0)) return undefined
  return state.transactions.find(t => {
    if (t.type !== kind) return false
    if (abastecimento && t.category !== 'combustivel') return false
    if (Math.abs(t.amount - action.amount) > 0.009) return false
    if (exactDate) {
      if (t.date !== exactDate) return false
    } else {
      const diffDays = Math.abs((today.getTime() - new Date(t.date + 'T12:00:00').getTime()) / 86400000)
      if (diffDays > 1.5) return false
    }
    // Origem/descrição só DESCARTAM o alerta quando ambas existem e divergem.
    // Ausentes = não discriminam (valor + tipo + data já bastam para avisar).
    const o1 = norm(t.origin), o2 = norm(a.origin)
    if (o1 && o2 && o1 !== o2) return false
    const d1 = norm(t.description), d2 = abastecimento ? '' : norm(a.description)
    if (d1 && d2 && !(d1 === d2 || d1.includes(d2) || d2.includes(d1))) return false
    return true
  })
}

/** Rótulo do objetivo mensal conforme o perfil. */
export function monthlyTargetLabel(s: Settings): string {
  if (isBusiness(s)) return 'Meta de lucro do mês'
  return isDriver(s) ? 'Objetivo de lucro mensal' : 'Quanto deseja guardar por mês'
}

export type GoalCadence = 'daily' | 'weekly' | 'monthly'

/**
 * Ritmo exibido nos objetivos de compra. Estados salvos antes desta preferência
 * existir não têm o campo — o fallback é por perfil, nunca um erro.
 */
export function goalCadenceOf(s: Settings): GoalCadence {
  return s.goalCadence || (isDriver(s) ? 'daily' : 'monthly')
}

export const GOAL_CADENCE_LABEL: Record<GoalCadence, string> = {
  daily: 'Por dia', weekly: 'Por semana', monthly: 'Por mês',
}

/** Divisor de dias para converter "quanto falta" no ritmo escolhido. */
export const GOAL_CADENCE_DAYS: Record<GoalCadence, number> = { daily: 1, weekly: 7, monthly: 30 }

export const GOAL_CADENCE_SUFFIX: Record<GoalCadence, string> = {
  daily: 'por dia', weekly: 'por semana', monthly: 'por mês',
}
