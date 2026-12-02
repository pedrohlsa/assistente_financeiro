// FOCO CONVERSACIONAL — o mínimo que precisa sobreviver de uma pergunta para a
// próxima, e nada além disso.
//
// O que NÃO se faz aqui: despejar as últimas mensagens num prompt e torcer para
// o modelo descobrir do que se está falando. "E mês passado?" tem uma resposta
// exata — é a MESMA consulta com outro período — e adivinhar isso com um modelo
// seria trocar uma certeza barata por uma probabilidade cara.
//
// Três decisões:
//
// 1. ESTRUTURA, NÃO TEXTO. Guardamos o PLANO da última consulta e do último
//    cenário. O follow-up REFINA o plano; ele não reinterpreta a conversa.
// 2. EM MEMÓRIA, COMO O RASCUNHO. Não sobrevive a reload, de propósito: uma
//    referência pendente que ressuscita depois de o app fechar aponta para uma
//    conversa que o usuário já esqueceu.
// 3. DOIS CANDIDATOS PERGUNTAM. Referência ambígua sobre dinheiro nunca é
//    resolvida por probabilidade — a saída é a mesma do resto do app.

import type { AppState } from '../../models/types'
import { addDays, fmtBRL, fromISO, todayISO, toISO } from '../../utils/format'
import { normalizeName, sentenceCase } from '../../utils/text'
import { activeCards } from '../../services/cards'
import { isDriver } from '../../services/profile'
import { usableCategories } from '../../data/categories'
import { normalizeNumberWords } from '../numbers'
import { parsePeriod, previousPeriod } from '../query/period'
import { runQuery } from '../query/engine'
import { validateQueryPlan, isQueryFailure } from '../query/validate'
import { ehResiduo, isNumberedProperty, normalizePropertyNumber, PAYER_PRONOUN_QUERY, planQuery } from '../query/parse'
import type { PlannedQuery } from '../query/parse'
import type { AssistantQueryPlan, AssistantQueryResult, FactUnit, QueryFilter, QueryPeriod } from '../query/types'
import type { AssistantScenarioPlan, AssistantScenarioResult } from '../scenario/types'
import { parsePurchaseDelay } from '../scenario/parse'
import { readPayoffQuote } from '../scenario/payoff'
import { INCOME_LOSS_WINDOW_LIMIT, MISSING_RENTAL_PERIOD, readIncomeLossDuration, readIncomeLossTiming, validIncomeLossDuration } from '../scenario/incomeWindow'
import { answerVehicleCost } from '../vehicleCost'
import type { ChangeAnalysis } from '../drivers'
import type { ChangeScope } from '../drivers/engine'

/** Mesmo tempo do rascunho: uma conversa parada 20 minutos acabou. */
export const FOCUS_TTL_MINUTES = 20

export interface QuerySummary {
  label: string
  total: number
  /** Segundo número mostrado na última resposta, quando ela comparou períodos. */
  compareTotal?: number
  compareCount?: number
  unit: FactUnit
  period: QueryPeriod
  groups: { key: string; label: string; value: number; delta?: number }[]
  empty: boolean
  /** Frase pronta da explicação — evita reexecutar a consulta para o "por quê?". */
  explain: string
}

export interface ScenarioSummary {
  label: string
  facts: { label: string; value: number; unit: FactUnit }[]
  months: AssistantScenarioResult['months']
  explain: string
  /** O veredito do motor: "dá ruim?" e "qual mês fica pior?" respondem a partir dele. */
  feasible?: boolean
  tightest?: AssistantScenarioResult['tightest']
}

export interface DriverSummary {
  analysis: ChangeAnalysis
  explain: string
}

export interface ConversationFocus {
  /** Plano local aguardando resposta curta à pergunta de desambiguação. */
  pendingQueryClarification?: { kind: 'categories' | 'period' | 'day'; plan: AssistantQueryPlan; question: string }
  pendingDriverClarification?: ChangeScope
  lastQueryPlan?: AssistantQueryPlan
  lastQuery?: QuerySummary
  /** Explicação de uma resposta direta para o "por quê?". */
  lastAnswerExplanation?: string
  /**
   * Plano da consulta ANTERIOR. É ele que "qual a diferença?" e "compara os
   * dois" precisam: os dois períodos que o usuário acabou de ver, não o
   * período atual contra o imediatamente anterior a ele. Sem isto, depois de
   * "este mês" → "e mês passado?" → "qual a diferença?", o app comparava julho
   * com junho e o usuário lia sobre um mês que ninguém citou.
   */
  previousQueryPlan?: AssistantQueryPlan
  /** Resultado que o usuário viu antes do último período, para comparar sem inverter os lados. */
  previousQuery?: QuerySummary
  lastScenarioPlan?: AssistantScenarioPlan
  lastScenario?: ScenarioSummary
  /** Pilha curta para "volta pro cenário anterior". */
  scenarioHistory?: AssistantScenarioPlan[]
  lastDriver?: DriverSummary
  /** Assunto mais recente, para resolver referências de continuação. */
  last?: 'query' | 'scenario' | 'driver' | 'vehicle' | 'period-view' | 'rent-arrival'
  /** Lista ou comparação local que pode ser repetida para outro período. */
  lastPeriodView?: { kind: 'movements' | 'ride-apps'; question: string; periodText?: string }
  /** Entidades citadas — matéria-prima da elipse ("e o outro?"). */
  entities?: { cards?: string[]; categories?: string[]; goals?: string[]; origins?: string[] }
  /**
   * A última pergunta de FATURA de um cartão só, que o roteador respondeu sem
   * plano de consulta. É ela que "e o Inter?" repete com o outro cartão.
   */
  lastInvoiceQuestion?: string
  /** A origem anterior quando a conversa trocou de origem ("e da Casa 2?"). */
  previousOrigin?: string
  /**
   * A última corrida analisada por completo, só em memória: "na verdade o
   * retorno era 7 km" refaz a conta. Nunca vai ao remoto (regra 61).
   */
  lastRideOffer?: import('../contracts').PendingRideOffer
  /**
   * A meta de compra citada por NOME na última mensagem que citou uma só —
   * "essa meta" se refere a ela. Relógio próprio: lembrar a meta não pode
   * tornar fresco o foco de consulta, senão "e mês passado?" logo depois
   * viraria continuação de uma consulta que não houve.
   */
  lastGoal?: { name: string; at: number }
  updatedAt: number
}

export function rememberGoal(prev: ConversationFocus | undefined, name: string, now = Date.now()): ConversationFocus {
  return { ...prev, lastGoal: { name, at: now }, updatedAt: prev?.updatedAt ?? 0 }
}

export const goalInFocus = (f?: ConversationFocus, now = Date.now()): string | undefined =>
  f?.lastGoal && now - f.lastGoal.at < FOCUS_TTL_MINUTES * 60_000 ? f.lastGoal.name : undefined

export function rememberDriver(
  prev: ConversationFocus | undefined, analysis: ChangeAnalysis, explain: string, now = Date.now(),
): ConversationFocus {
  return { ...prev, pendingQueryClarification: undefined, pendingDriverClarification: undefined,
    lastDriver: { analysis, explain }, lastAnswerExplanation: undefined, last: 'driver', updatedAt: now }
}

export const isFocusFresh = (f?: ConversationFocus, now = Date.now()): boolean =>
  !!f && now - f.updatedAt < FOCUS_TTL_MINUTES * 60_000

function singleOrigin(filter?: QueryFilter): string | undefined {
  return filter?.origins?.length === 1 ? filter.origins[0] : filter?.origin
}

export function rememberQuery(
  prev: ConversationFocus | undefined,
  plan: AssistantQueryPlan,
  result: AssistantQueryResult,
  explain: string,
  now = Date.now(),
): ConversationFocus {
  const previousPayer = singleOrigin(prev?.lastQueryPlan?.filter)
  const payer = singleOrigin(plan.filter)
  return {
    ...prev,
    pendingQueryClarification: undefined,
    pendingDriverClarification: undefined,
    lastQueryPlan: plan,
    lastAnswerExplanation: undefined,
    // Só guarda como "anterior" quando o período mudou de verdade: refinar um
    // filtro sobre o mesmo mês não cria um segundo período para comparar.
    previousQueryPlan: prev?.lastQueryPlan && prev.lastQueryPlan.period.from !== plan.period.from
      ? prev.lastQueryPlan
      : prev?.previousQueryPlan,
    previousQuery: prev?.lastQueryPlan && prev.lastQueryPlan.period.from !== plan.period.from
      ? prev.lastQuery
      : prev?.previousQuery,
    // Casa 1 → Casa 2 troca a ORIGEM, não o período: "somando as duas" precisa
    // da que saiu.
    previousOrigin: previousPayer && payer && normalizeName(previousPayer) !== normalizeName(payer)
      ? previousPayer
      : prev?.previousOrigin,
    lastQuery: {
      label: plan.label || 'Total',
      total: result.total,
      compareTotal: result.compareTotal,
      compareCount: result.compareCount,
      unit: result.unit,
      period: plan.period,
      groups: result.groups.slice(0, 8).map(g => ({ key: g.key, label: g.label, value: g.value, delta: g.delta })),
      empty: result.empty,
      explain,
    },
    last: 'query',
    entities: {
      ...prev?.entities,
      cards: plan.filter.cardNames || prev?.entities?.cards,
      categories: plan.filter.categories || prev?.entities?.categories,
      origins: plan.filter.origins || (plan.filter.origin ? [plan.filter.origin] : prev?.entities?.origins),
    },
    updatedAt: now,
  }
}

export function rememberScenario(
  prev: ConversationFocus | undefined,
  plan: AssistantScenarioPlan,
  result: AssistantScenarioResult,
  explain: string,
  now = Date.now(),
): ConversationFocus {
  const pilha = [...(prev?.scenarioHistory || [])]
  // Plano IDÊNTICO não vira histórico: reler o mesmo cenário ("qual mês fica
  // pior?") empilhava uma cópia, e "volta pro anterior" devolvia exatamente o
  // que já estava na tela.
  const anterior = prev?.lastScenarioPlan
  if (anterior && JSON.stringify(anterior) !== JSON.stringify(plan)) pilha.unshift(anterior)
  return {
    ...prev,
    pendingQueryClarification: undefined,
    pendingDriverClarification: undefined,
    lastScenarioPlan: plan,
    lastAnswerExplanation: undefined,
    lastScenario: {
      label: plan.label,
      facts: result.facts.map(f => ({ label: f.label, value: f.value, unit: f.unit })),
      months: result.months,
      explain,
      feasible: result.feasible,
      tightest: result.tightest,
    },
    scenarioHistory: pilha.slice(0, 5),
    last: 'scenario',
    entities: {
      ...prev?.entities,
      cards: plan.cardName ? [plan.cardName] : prev?.entities?.cards,
      goals: plan.goalName ? [plan.goalName] : prev?.entities?.goals,
    },
    updatedAt: now,
  }
}

// ---------------------------------------------------------------------------
// A mensagem é um follow-up?
// ---------------------------------------------------------------------------

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/**
 * Marcadores de continuação. Um follow-up REAL é curto e começa por um destes —
 * uma pergunta inteira e nova segue o caminho normal, mesmo que fale do mesmo
 * assunto. Reaproveitar o plano anterior numa frase completa arriscaria
 * carregar filtros que o usuário não repetiu.
 */
const CONTINUACAO = [
  /^e\b/, /^agora\b/, /^entao\b/, /^tirando\b/, /^sem\b/, /^so\b/, /^somente\b/,
  /^apenas\b/, /^qual\s+(?:a\s+)?diferenca/, /^compara/, /^por\s*que/, /^pq\b/,
  /^como\s+(?:voce\s+)?(?:chegou|calculou|fez)/, /^quais\s+dados/,
  // "De onde SAIU isso" pergunta pela conta anterior; "de onde VEM meu
  // dinheiro" e uma pergunta nova. So a primeira e continuacao.
  /^de\s+onde\s+(?:voce\s+)?(?:tirou|saiu|veio\s+(?:esse|essa|isso))/,
  /^volta\b/, /^e\s+se\b/, /^mesma\s+coisa\b/, /^(?:se\s+(?:eu\s+)?)?adiar\s+a\s+compra\b/,
  /^ate\b/,
  /^e\s+(?:qual\s+foi\s+)?o\s+segundo\b/, /^isso\b/,
  // "Onde?" SOZINHO, logo depois de um total: onde foi parar aquele dinheiro.
  // Só a forma curta — "onde gastei esse mês" é pergunta nova e segue o
  // caminho normal, com o próprio período.
  /^(?:e\s+)?(?:pra\s+|para\s+)?a?onde\s*\??$/,
  // "qual mês fica pior?" logo depois de uma simulação fala DA SIMULAÇÃO, não
  // do histórico. Mandar essa frase para o planner comum respondia com o pior
  // mês REAL do passado — um número correto sobre a pergunta errada.
  /^qual\s+mes\s+(?:fica|seria|vai\s+ficar|e)\s+(?:o\s+)?(?:pior|mais\s+apertado)/,
  // "Qual foi pior?" logo depois de ver dois períodos compara OS DOIS. Sem
  // isto a frase virava pergunta nova e o filtro do assunto se perdia — quem
  // acabou de falar de obra recebia o total do mês inteiro.
  /^qual\s+(?:foi\s+)?(?:o\s+)?(?:pior|melhor)\s*\??$/,
  /^qual\s+d[oa]s\s+(?:duas|dois)\b/,
  // "Qual rendeu mais?" logo depois de "e na Uber?": as plataformas em foco.
  /^qual\s+(?:(?:delas|deles|dos\s+dois|das\s+duas)\s+)?(?:rendeu|rende|pagou|paga|faturou)\s+(?:mais|melhor)\s*\??$/,
  // "Dá ruim?" depois de uma simulação pergunta pela simulação.
  /^(?:d[áa]\s+ruim|ficou\s+ruim|t[áa]\s+ruim|[ée]\s+ruim|vale\s+a\s+pena)\s*\??$/,
  // "O maior gasto DISSO" e "somando as duas" só fazem sentido sobre o que
  // acabou de ser mostrado.
  /\b(?:maior|menor)\s+(?:gasto|valor|lancamento|despesa|entrada|compra)\b.*\b(?:disso|desse|dessa|desses|dessas|daquilo|nisso|dele|dela|deles|delas)\b/,
  /^(?:e\s+)?(?:somando|soma|juntando|junta)\b|^(?:e\s+)?(?:os|as)\s+(?:dois|duas)\s+juntos?/,
]

/** "Disso", "desse", "deles": a frase fala do assunto anterior. */
const ANAFORA = /\b(?:disso|desse|dessa|desses|dessas|daquilo|nisso|dele|dela|deles|delas)\b/

/** Frase curta o bastante para ser continuação, e não uma pergunta nova. */
const MAX_FOLLOWUP_CHARS = 70

export const looksLikeFollowUp = (message: string): boolean => {
  const t = semAcento(message)
  if (t.length > MAX_FOLLOWUP_CHARS) return false
  return PAYER_PRONOUN_QUERY.test(t) || CONTINUACAO.some(re => re.test(t))
}

// ---------------------------------------------------------------------------
// Resolução
// ---------------------------------------------------------------------------

export type FollowUp =
  | { kind: 'query'; planned: PlannedQuery }
  | { kind: 'scenario'; plan: AssistantScenarioPlan }
  | { kind: 'explain'; text: string; followUpExplanation?: string }
  | { kind: 'ambiguous'; question: string; options: { label: string; value: string }[] }
  /** O refino acrescentaria um filtro feito de pedaço de pergunta não entendido. */
  | { kind: 'incomplete'; residuo: string }

const PEDE_EXPLICACAO = /^(?:por\s*que|pq|como\s+(?:voce\s+)?(?:chegou|calculou|fez)|de\s+onde|quais\s+dados)/

const MESES_DO_ANO = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

/**
 * O que pesou no período em destaque no ranking de lançamentos e, para
 * meses, a média de saídas dos outros meses inteiros.
 */
function porQueDoPeriodo(state: AppState, focus: ConversationFocus, hoje: string): string | null {
  const plan = focus.lastQueryPlan
  const q = focus.lastQuery
  if (!plan || !q || plan.comparePeriod || (plan.group !== 'month' && plan.group !== 'week')
    || plan.source !== 'transactions' || (plan.metric !== 'sum' && plan.metric !== 'net') || !q.groups.length) return null
  if (!plan.order || !/^value-/.test(plan.order)) return null
  const tipos = plan.filter.txType || []
  const liquido = plan.metric === 'net' || tipos.includes('income') && tipos.includes('expense')
  if (!liquido && !(tipos.length === 1 && tipos[0] === 'expense')) return null

  const group = plan.group
  const janela = (g: QuerySummary['groups'][number]): QueryPeriod => {
    const [y, m] = g.key.split('-').map(Number)
    const ini = group === 'month' ? `${g.key}-01` : g.key
    const fim = group === 'month' ? toISO(new Date(y, m, 0)) : addDays(g.key, 6)
    return {
      from: ini >= plan.period.from ? ini : plan.period.from,
      to: [fim, plan.period.to, hoje].sort()[0], label: g.label, grain: group,
    }
  }
  const top = q.groups[0]
  const recorte: AssistantQueryPlan = {
    ...plan, period: janela(top), metric: 'sum', group: 'none', comparePeriod: undefined, order: undefined, limit: 1,
  }
  const entradas = liquido
    ? runQuery(state, { ...recorte, filter: { ...recorte.filter, txType: ['income'] } }, hoje).total : 0
  const planoSaidas: AssistantQueryPlan = { ...recorte, filter: { ...recorte.filter, txType: ['expense'] } }
  const { total: totalSaidas, groups: pesos } = runQuery(state, { ...planoSaidas, group: 'category', order: 'value-desc', limit: 3 }, hoje)
  const nome = sentenceCase(top.label)
  const lead = liquido
    ? plan.order === 'value-asc'
      ? totalSaidas > entradas
        ? `Em ${top.label} as saídas (${fmtBRL(totalSaidas)}) passaram das entradas (${fmtBRL(entradas)}).`
        : `Em ${top.label} sobrou menos: entradas de ${fmtBRL(entradas)} e saídas de ${fmtBRL(totalSaidas)}.`
      : `Em ${top.label} sobrou mais: entradas de ${fmtBRL(entradas)} e saídas de ${fmtBRL(totalSaidas)}.`
    : plan.order === 'value-desc' ? `${nome} teve as maiores saídas: ${fmtBRL(totalSaidas)}.` : `${nome} teve as menores saídas: ${fmtBRL(totalSaidas)}.`
  const linhas = pesos.map(peso => {
    if (peso.key === '—') return `• ${peso.label}: ${fmtBRL(peso.value)}`
    const detalhes = runQuery(state, {
      ...planoSaidas, metric: 'max', group: 'description', order: 'value-desc', limit: 1,
      filter: { ...planoSaidas.filter, categories: [peso.key] },
    }, hoje)
    const maior = detalhes.groups[0]
    const destaque = maior && maior.value >= peso.value * 0.5
      ? ` (${sentenceCase(maior.label)}${peso.count > 1 ? `: ${fmtBRL(maior.value)}` : ''})` : ''
    return `• ${peso.label}: ${fmtBRL(peso.value)}${destaque}`
  })
  const mesesCompletos = group === 'month' ? q.groups.slice(1).map(janela)
    .filter(p => p.from.endsWith('-01') && p.to < hoje && addDays(p.to, 1).endsWith('-01')) : []
  const mediaOutros = mesesCompletos.length
    ? mesesCompletos.reduce((soma, period) => soma + runQuery(state, { ...planoSaidas, period }, hoje).total, 0) / mesesCompletos.length
    : undefined
  return [lead, linhas.length ? `O que mais pesou nas saídas:\n${linhas.join('\n')}` : '',
    mediaOutros !== undefined ? `Nos outros meses inteiros, as saídas ficaram em média em ${fmtBRL(mediaOutros)}.` : '']
    .filter(Boolean).join('\n\n')
}

/** O mês ('YYYY-MM') que a continuação pede dentro da simulação ativa. */
function mesDaSimulacao(t: string, today: string): string | null {
  const h = fromISO(today)
  const mk = (n: number) => toISO(new Date(h.getFullYear(), h.getMonth() + n, 1)).slice(0, 7)
  if (/\b(?:n|d)?(?:ess|est)[ea]\s+mes\b|\bmes\s+atual\b/.test(t)) return mk(0)
  if (/\bmes\s+que\s+vem\b|\bproximo\s+mes\b/.test(t)) return mk(1)
  const nome = t.match(/\b(?:em|de|no|para)\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/)
  if (nome) return mk((MESES_DO_ANO.indexOf(nome[1]) - h.getMonth() + 12) % 12)
  return null
}

/**
 * Interpreta a continuação sobre o foco. `null` quando não dá para resolver com
 * segurança — e aí a mensagem segue o caminho normal, que é sempre melhor do
 * que refinar o plano errado.
 */
export function resolveFollowUp(
  state: AppState,
  focus: ConversationFocus | undefined,
  message: string,
  today = todayISO(),
): FollowUp | null {
  if (!isFocusFresh(focus) || !focus) return null
  if (!looksLikeFollowUp(message)) return null
  // "E dando MIL de entrada?" — o número por extenso vira algarismo aqui, pelo
  // mesmo conversor que o parser de registro usa. Sem isso o refino não achava
  // valor nenhum e a continuação caía como pergunta nova.
  const spoken = semAcento(message)
  const propertyFollowUp = state.settings.profile === 'autonomo' && focus.last === 'query'
    && /^e\s+(?:(?:[ao]|d[ao]|n[ao]|so)\s+)?(?:casa|apartamento|apto|kitnet|kitinete|imovel)\b/.test(spoken)
  const t = propertyFollowUp ? normalizePropertyNumber(state, spoken) : semAcento(normalizeNumberWords(message).text)

  if (focus.last === 'driver' && /^e\s+(?:qual\s+foi\s+)?o\s+segundo\b/.test(t)) {
    const d = focus.lastDriver?.analysis.drivers[1]
    if (d) {
      const movimento = d.delta >= 0 ? 'subiu' : 'caiu'
      return { kind: 'explain', text: `O segundo maior fator foi ${d.label}: ${movimento} ${fmtBRL(Math.abs(d.delta))} e teve efeito de ${d.contribution >= 0 ? '+' : '−'}${fmtBRL(Math.abs(d.contribution))} no resultado.` }
    }
  }

  // ---- "por quê?" / "como chegou nisso?" --------------------------------
  if (PEDE_EXPLICACAO.test(t)) {
    if (focus.lastAnswerExplanation) {
      return { kind: 'explain', text: focus.lastAnswerExplanation, followUpExplanation: focus.lastAnswerExplanation }
    }
    // "Pq?" depois de "qual foi meu pior mês" quer o que pesou NAQUELE mês;
    // a metodologia ("subtraí as saídas das entradas de 46 registros") não diz.
    const doPeriodo = focus.last === 'query' ? porQueDoPeriodo(state, focus, today) : null
    if (doPeriodo) return { kind: 'explain', text: doPeriodo }
    const texto = focus.last === 'scenario' ? focus.lastScenario?.explain
      : focus.last === 'driver' ? focus.lastDriver?.explain
        : focus.lastQuery?.explain
    return texto ? { kind: 'explain', text: texto } : null
  }

  if (focus.last === 'vehicle') {
    const periodo = t.replace(/^(?:e|agora|entao)\s+/, '')
    const custo = periodo !== t && answerVehicleCost(state, `quanto meu carro custou por km ${periodo}`, today)
    if (custo) return { kind: 'explain', text: custo.text, followUpExplanation: custo.explanation }
  }

  // ---- cenário ----------------------------------------------------------
  if (focus.last === 'scenario' && focus.lastScenarioPlan) {
    const refinado = refinaCenario(focus, t, today)
    if (refinado) return { kind: 'scenario', plan: refinado }
    // "Volta" sem simulação anterior: repetir a mesma conta parecia que o app
    // não tinha ouvido. Nada foi gravado — é isso que a pessoa precisa saber.
    if (/^(?:volta|esquece|deixa\s+(?:pra|para)\s+la|cancela)\b/.test(t)) {
      return { kind: 'explain', text: 'Ok, deixei a simulação de lado. Nada foi registrado — era só uma conta.' }
    }
    // "E quanto fica nesse mês?", "e no mês que vem?", "e em dezembro?": a
    // linha DAQUELE mês da simulação na tela. Antes: "você quer mudar a
    // simulação atual?", para quem só queria ler um mês dela.
    const mes = mesDaSimulacao(t, today)
    const linha = mes ? focus.lastScenario?.months.find(m => m.monthKey === mes) : undefined
    if (linha && focus.lastScenario) {
      const compra = focus.lastScenarioPlan.kind === 'purchase'
      const primeira = focus.lastScenario.months.find(m => m.added > 0.005)
      const efeito = linha.added > 0.005
        ? `, ${compra ? 'com a parcela de' : 'com'} ${fmtBRL(linha.added)}${compra ? '' : ' da simulação'}`
        : compra && primeira && primeira.monthKey > linha.monthKey ? `; a primeira parcela só cai em ${primeira.label}` : ''
      const sem = Math.abs(linha.before - linha.after) > 0.005 ? ` (seriam ${fmtBRL(linha.before)} sem a hipótese)` : ''
      return { kind: 'explain', text: `${sentenceCase(linha.label)}: saldo estimado de ${fmtBRL(linha.after)}${efeito}${sem}.\n\nSimulação — nada foi registrado.` }
    }
    const gasto = t.match(/^(?:e\s+)?(?:tirando|sem)\s+(.+?)\s*\??$/)?.[1]?.replace(/\?$/, '').trim()
    if (gasto) return {
      kind: 'ambiguous',
      question: `Você quer tirar ${gasto} da simulação atual? Só posso retirar despesas futuras cadastradas. Confirme o gasto ou diga qual outro devo usar.`,
      options: [],
    }
    // Uma continuação não compreendida pertence ao cenário ativo. Não se
    // pode ressuscitar uma consulta antiga só porque ela ainda está no foco.
    return {
      kind: 'ambiguous',
      question: 'Você quer mudar a simulação atual? Diga qual gasto futuro cadastrado devo tirar ou reduzir.',
      options: [
        { label: 'Mudar simulação', value: 'scenario' },
        { label: 'Nova consulta real', value: 'query' },
      ],
    }
  }

  // ---- consulta ---------------------------------------------------------
  if (focus.lastQueryPlan) {
    const r = refinaConsulta(state, focus, focus.lastQueryPlan, t, today)
    if (r) return r.kind === 'query' ? semSobra(r, focus.lastQueryPlan) : r
  }

  // Cenário como segunda tentativa: o usuário pode ter feito uma consulta no
  // meio e voltado à hipótese.
  if (focus.lastScenarioPlan) {
    const refinado = refinaCenario(focus, t, today)
    if (refinado) return { kind: 'scenario', plan: refinado }
  }
  return null
}

/**
 * A mesma trava do planejador, no refino: "e na 99" depois de "quanto fiz na
 * uber" mantinha a Uber E buscava o texto "99" — e o app afirmava que não havia
 * lançamento. Um filtro de texto NOVO feito de pedaço de pergunta deixa o
 * refino incompleto, e a frase vai para quem sabe lê-la.
 */
function semSobra(r: Extract<FollowUp, { kind: 'query' }>, base: AssistantQueryPlan): FollowUp {
  const f = r.planned.plan.filter
  for (const campo of ['text', 'excludeText'] as const) {
    const novo = f[campo]
    if (campo === 'excludeText' && novo && ehNomeDeOrigem(novo)) continue
    if (novo && novo !== base.filter[campo] && ehResiduo(novo)) return { kind: 'incomplete', residuo: novo }
  }
  return r
}

// ---------------------------------------------------------------------------
// Refino do cenário
// ---------------------------------------------------------------------------

const NUM = String.raw`(\d+(?:[.,]\d+)*)`

function refinaCenario(focus: ConversationFocus, t: string, today: string): AssistantScenarioPlan | null {
  const base = focus.lastScenarioPlan!

  if (base.kind === 'income-missing' && base.origin && base.incomeLossForRent) {
    const period = t.replace(/^(?:e(?:\s+se)?|agora|entao)\s+(?:no\s+)?/, '').replace(/[.!?]+$/, '').trim()
    if (period !== t) {
      const { remaining, window, start, issue } = readIncomeLossTiming(period, today)
      if (!remaining.trim() && (window || start || issue)) {
        return { ...base, incomeLossDuration: undefined, incomeLossWindow: window, incomeLossStart: start,
          planningIssue: issue || (start ? MISSING_RENTAL_PERIOD : undefined) }
      }
    }
  }

  if (base.kind === 'income-missing' && base.origin
    && /^(?:(?:e(?:\s+se)?|agora|entao)\s+)(?:(?:por|durante)\s+)?(?:mais\s+)?(?:\d+(?:[.,]\d+)?|um|uma)\s+(?:dias?|semanas?|mes(?:es)?)\s*[.!?]*$/.test(t)) {
    const { duration, issue } = readIncomeLossDuration(t)
    if (issue) return { ...base, planningIssue: issue }
    if (duration && /\bmais\b/.test(t)) {
      if (base.incomeLossDuration?.unit !== duration.unit) {
        return { ...base, planningIssue: 'Qual é o prazo total da entrada ausente? Diga em dias, semanas ou meses.' }
      }
      duration.value += base.incomeLossDuration.value
    }
    return duration && validIncomeLossDuration(duration) ? { ...base, incomeLossDuration: duration, incomeLossWindow: undefined, planningIssue: undefined }
      : { ...base, planningIssue: INCOME_LOSS_WINDOW_LIMIT }
  }

  if (base.kind === 'payoff' && base.description
    && /^(?:e(?:\s+se)?|agora|entao)\s+(?:(?:sair|for|ficar)\s+)?(?:por|com\s+desconto\s+de)\b/.test(t)) {
    const revised = readPayoffQuote(t)
    if (revised.quote && !revised.conflict) return { ...base, payoffQuote: revised.quote, planningIssue: undefined }
  }

  const atraso = base.kind === 'purchase' && parsePurchaseDelay(t)
  if (atraso && !/\d+\s*(?:x\b|vezes\b|parcelas\b)/.test(t)) {
    const purchaseDelayMonths = atraso.months + (atraso.additional ? base.purchaseDelayMonths || 0 : 0)
    return { ...base, purchaseDelayMonths, months: Math.max(base.months || 6, Math.min(12, purchaseDelayMonths + 3)) }
  }

  // Horizonte é um refinamento do cenário já calculado. Propaga para todos os
  // passos para não deixar um subcenário preso no padrão de seis meses.
  const ateMes = t.match(/^(?:e\s+)?ate\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*\??$/)
  if (ateMes) {
    const nomes = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
    const alvo = nomes.indexOf(ateMes[1])
    const atual = Number(today.slice(5, 7)) - 1
    const months = Math.min((alvo >= atual ? alvo - atual : alvo + 12 - atual) + 1, 12)
    return { ...base, months, steps: base.steps?.map(step => ({ ...step, months })) }
  }

  // "Qual mês fica pior?" é a MESMA simulação, relida pelo mês mais apertado —
  // o motor já calcula isso e a resposta o destaca.
  if (/^qual\s+mes\s+(?:fica|seria|vai\s+ficar|e)\s+(?:o\s+)?(?:pior|mais\s+apertado)/.test(t)) {
    return { ...base }
  }

  // "Dá ruim?" e "vale a pena?" perguntam pela MESMA simulação — o motor já
  // calcula a viabilidade e a resposta a destaca.
  if (/^(?:d[áa]\s+ruim|ficou\s+ruim|t[áa]\s+ruim|[ée]\s+ruim|vale\s+a\s+pena)\s*\??$/.test(t)) {
    return { ...base }
  }
  if (/^isso\s+(?:ainda\s+)?cabe\s+(?:n[oa]\s+)?mes/.test(t)) return { ...base }

  const shareFollowup = t.match(/^e\s+(?:se\s+)?(?:eu\s+)?guardar\s+(?:(?:a\s+)?metade\s+(?:disso|do\s+que\s+sobrar)|tudo\s+(?:o\s+)?que\s+sobrar|(\d{1,3})\s*%\s+d(?:a|o)\s+sobra)/)
  if (shareFollowup) {
    const ratio = /\btudo\b/.test(t) ? 1 : shareFollowup[1] ? Math.min(Number(shareFollowup[1]) / 100, 1) : 0.5
    const share: AssistantScenarioPlan = {
      version: base.version, kind: 'save-share', ratio,
      months: base.months, label: `guardar ${Math.round(ratio * 100)}% do que sobrar`,
    }
    return base.kind === 'compound'
      ? { ...base, steps: [...(base.steps || []), share], label: `cenário com ${(base.steps?.length || 0) + 1} mudanças` }
      : { version: base.version, kind: 'compound', steps: [base, share], months: base.months, label: 'cenário com 2 mudanças' }
  }

  if (/^volta\b/.test(t) && focus.scenarioHistory?.[0]) {
    return { ...focus.scenarioHistory[0] }
  }

  // "e em 12?" / "agora em 6x" / "e em 10 vezes"
  const parcelas = t.match(new RegExp(String.raw`^(?:e|agora|entao)?\s*(?:em|com)?\s*${NUM}\s*(?:x|vezes|parcelas)?\s*\??$`))
    || t.match(new RegExp(String.raw`\b(?:em|para)\s+${NUM}\s*(?:x|vezes|parcelas)\b`))
  if (parcelas && base.kind === 'purchase') {
    const n = Math.round(Number(parcelas[1].replace(/[.,]/g, '')))
    if (n >= 1 && n <= 120) return { ...base, installments: n, downPayment: base.downPayment, label: `comprar ${base.amount} em ${n}x` }
  }

  // "e dando mil de entrada?" / "e com 1000 de entrada"
  const entrada = t.match(new RegExp(String.raw`\b(?:dando|com|de)\s+${NUM}\s*(?:reais\s*)?de\s+entrada\b`))
    || t.match(new RegExp(String.raw`\bentrada\s+de\s+(?:r\$\s*)?${NUM}`))
    || t.match(new RegExp(String.raw`^e\s+(?:dando|com)\s+${NUM}\s*(?:de\s+entrada)?\s*\??$`))
  if (entrada && base.kind === 'purchase') {
    const v = Number(entrada[1].replace(/\./g, '').replace(',', '.'))
    if (v > 0) return { ...base, downPayment: v, label: `${base.label} com ${v} de entrada` }
  }
  // "e sem entrada?"
  if (/\bsem\s+entrada\b/.test(t) && base.kind === 'purchase') {
    return { ...base, downPayment: undefined, label: `${base.label} sem entrada` }
  }

  // "e se for 3500?" — troca o VALOR, mantendo o resto do cenário.
  const valor = t.match(new RegExp(String.raw`\bse\s+(?:for|fosse|custar|custasse)\s+(?:r\$\s*)?${NUM}`))
    || t.match(new RegExp(String.raw`^e\s+(?:r\$\s*)?${NUM}\s*(?:reais)?\s*\??$`))
  if (valor) {
    const v = Number(valor[1].replace(/\./g, '').replace(',', '.'))
    if (v > 0) return { ...base, amount: v, label: base.label.replace(/\d[\d.,]*/, String(v)) }
  }

  // "e mais 3 horas?" / "e mais 80 km?"
  const horas = t.match(new RegExp(String.raw`\bmais\s+${NUM}\s*(?:h|horas?)\b`))
  if (horas && base.kind === 'extra-work') {
    return { ...base, hoursPerDay: Number(horas[1].replace(',', '.')), extraKm: undefined,
      driving: undefined, fuelOnly: undefined, label: `mais ${horas[1]}h` }
  }
  const km = t.match(new RegExp(String.raw`\bmais\s+${NUM}\s*km\b`))
  if (km && base.kind === 'extra-work') {
    const driving = base.driving ? { ...base.driving, distanceChange: undefined, extraDaysPerWeek: undefined } : undefined
    return { ...base, extraKm: Number(km[1].replace(',', '.')), hoursPerDay: undefined, driving, label: `mais ${km[1]} km` }
  }

  return null
}

// ---------------------------------------------------------------------------
// Refino da consulta
// ---------------------------------------------------------------------------

const RENTAL_ORIGINS = /^(?:(?:separad[oa]s?\s+)?por\s+(?:origem|casa|imovel|apartamento|apto|kitnet)|(?:de\s+)?cada\s+(?:casa|imovel|apartamento|apto|kitnet|um\s+dos\s+imoveis)|(?:imoveis\s+separados|casas\s+separadas))$/

function refinaConsulta(
  state: AppState,
  focus: ConversationFocus,
  base: AssistantQueryPlan,
  t: string,
  today: string,
): FollowUp | null {
  const planned = (plan: AssistantQueryPlan, motivo: string): FollowUp =>
    ({ kind: 'query', planned: { plan, confidence: 'high', recognized: [motivo] } })

  const nomeDaPlataforma = (p: string) => /in\s*drive/i.test(p) ? 'inDrive' : /^uber$/i.test(p) ? 'Uber' : p
  const p = parsePeriod(t, today)
  const recorte = p && t.replace(normalizeName(p.span || p.matched), ' ').replace(/[?,.!]/g, ' ')
    .trim().replace(/^e\s+/, '').replace(/\s+(?:n[ao]|em)\s*$/, '').replace(/\s+/g, ' ')
  const transacoes = base.source === 'transactions'
  // “E para a feira anteontem?” troca o destino e a data do gasto em foco.
  const outroDestino = state.settings.profile === 'clt' && transacoes && base.group === 'none'
    && (base.metric === 'share' || base.metric === 'sum') && base.filter.txType?.length === 1 && base.filter.txType[0] === 'expense'
    ? t.match(/^e\s+((?:para|pra|pro|no|na|nos|nas)\s+(?!(?:a?onde|pagar|quitar|guardar|investir|economizar|receber|transferir)\b)\p{L}.+)$/u)?.[1] : undefined
  if (outroDestino) {
    const consulta = planQuery(state, `quanto gastei ${outroDestino.replace(/^pro\s+/, 'para o ')}`, { today })
    const novo = consulta?.plan
    if (consulta && novo?.source === 'transactions' && !consulta.incompleto && !consulta.clarification
      && (novo.filter.text || novo.filter.categories?.length)) {
      const period = novo.period.implicit ? base.period : novo.period
      if (period.future) return { kind: 'explain', text: 'Esse período ainda não aconteceu. O histórico mostra o que aconteceu até hoje.' }
      const comparePeriod = novo.comparePeriod
        || (base.comparePeriod && (novo.period.implicit ? base.comparePeriod : previousPeriod(period)))
      const filter = { ...base.filter, text: novo.filter.text, categories: novo.filter.categories }
      const label = novo.label.replace(/^[^-]+ - /, `${base.label.split(' - ')[0]} - `)
      return { kind: 'query', planned: { ...consulta, plan: { ...base, period, comparePeriod, filter, label } } }
    }
  }
  const rentalReceipts = state.settings.profile === 'autonomo' && transacoes
    && base.filter.txType?.length === 1 && base.filter.txType[0] === 'income'
    && base.filter.categories?.length === 1 && base.filter.categories[0] === 'aluguel'
  if (rentalReceipts && base.metric === 'sum') {
    const view = (recorte || t).replace(/^(?:e|agora|entao)\s+/, '').replace(/[?.!]+$/, '').trim()
    if (RENTAL_ORIGINS.test(view)) {
      if (p?.period.future) return { kind: 'explain', text: 'Esse período ainda não aconteceu. Os recebimentos futuros ficam no Planejamento.' }
      const filter = { ...base.filter }
      delete filter.origin
      delete filter.origins
      const period = p?.period || base.period
      const comparePeriod = p && base.comparePeriod ? previousPeriod(period) : base.comparePeriod
      return planned({ ...base, filter, period, comparePeriod, group: 'origin', order: undefined, limit: Math.max(8, base.limit),
        label: 'Total recebido - Aluguéis' }, 'aluguel por origem')
    }
    if (base.group === 'origin' && /^(?:no\s+)?total$/.test(view) && !p) {
      return planned({ ...base, group: 'none', order: undefined, limit: 1, label: 'Total recebido - Aluguéis' }, 'total de aluguéis')
    }
  }
  if ((transacoes || base.source === 'work') && /^e\s+(?:amanha|depois\s+de\s+amanha)\s*[?.!]*$/.test(t)) {
    return { kind: 'explain', text: 'Ainda é cedo para consultar amanhã. O histórico mostra o que aconteceu até hoje.' }
  }
  if (p && !p.period.future && /^e\s+/.test(t) && (transacoes || base.source === 'work')) {
    const moved = { ...base, period: p.period, comparePeriod: base.comparePeriod ? previousPeriod(p.period) : undefined }
    if (/^(?:compara|comparando)$/.test(recorte) && (base.period.from !== p.period.from || base.period.to !== p.period.to)) {
      return planned({ ...moved, comparePeriod: base.period }, 'comparação com o período anterior da conversa')
    }
    const plain = recorte.match(/^quanto\s+(?:eu\s+)?(recebi|recebemos|ganhei|entrou|entraram|caiu|cairam|faturei|gastei|paguei|saiu|sairam)$/)
    if (transacoes && plain) {
      const type = /^(?:gastei|paguei|saiu|sairam)$/.test(plain[1]) ? 'expense' : 'income'
      if (base.filter.txType?.length === 1 && base.filter.txType[0] === type) return planned(moved, 'mesma consulta em outro período')
      const next = planQuery(state, `quanto ${type === 'expense' ? 'gastei' : 'recebi'} ${p.period.label}`, { today })
      if (next && !next.incompleto && !next.clarification) return planned(next.plan, 'tipo de movimento e período informados')
    }
    const income = transacoes && base.filter.txType?.length === 1 && base.filter.txType[0] === 'income'
    if (income && base.metric === 'sum') {
      const otherApp = recorte.match(/^(?:(?:so|somente|apenas)\s+)?(?:(?:[ao]|n[ao]|d[ao]|pel[ao]|via)\s+)?(uber|99|in\s*drive[r]?)(?:\s+quanto)?$/)
      if (otherApp && isDriver(state.settings)) {
        const platform = nomeDaPlataforma(otherApp[1])
        const label = base.label.replace(/\s+n[ao]\s+(?:uber|99|in\s*drive)\b/i, '')
        const filter = { ...base.filter, platform }
        if (base.filter.platform && normalizeName(filter.text) === normalizeName(base.filter.platform)) delete filter.text
        return planned({ ...moved, filter, label: `${label} na ${platform}` }, `plataforma ${platform} e período informados`)
      }
      if (/^(?:de\s+tudo|no\s+geral|total\s+geral)$/.test(recorte)) {
        return planned({ ...moved, filter: { txType: ['income'] }, comparePeriod: undefined, label: 'Total recebido' }, 'total geral do período')
      }
      const origin = recorte.match(/^((?:casa|cliente|apartamento|kitnet|sala|loja|empresa|obra)\s+[\p{L}\d][\p{L}\d\s.'-]*)$/u)
      if (singleOrigin(base.filter) && origin) {
        const scoped = refinaConsulta(state, focus, base, `e da ${origin[1]}?`, today)
        if (scoped?.kind === 'query') {
          return planned({ ...scoped.planned.plan, period: p.period, comparePeriod: moved.comparePeriod }, 'outra origem e outro período')
        }
      }
    }
  }

  // ---- "e na Uber?" depois de "quanto fiz na 99": TROCA a plataforma -------
  // A elipse virava filtro de texto "uber" somado à plataforma 99, e a resposta
  // dizia que não havia lançamento — para quem tinha Uber registrada.
  const outraPlataforma = base.filter.platform
    ? t.match(/^(?:e\s+)?(?:n[ao]|d[ao]|pel[ao]|com\s+[ao])\s+(uber|99|indrive|in\s*drive)\s*[?.!]*$/) : null
  if (outraPlataforma) {
    const nova = /in\s*drive/.test(outraPlataforma[1]) ? 'inDrive' : outraPlataforma[1]
    const anterior = base.filter.platform!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const prefixo = base.label.replace(new RegExp(`\\s+n[ao]\\s+${anterior}$`, 'i'), '')
    return planned({ ...base, filter: { ...base.filter, platform: nova }, label: `${prefixo} na ${nomeDaPlataforma(nova)}` }, `plataforma ${nova}`)
  }
  // "Qual rendeu mais?" com uma plataforma em foco: as plataformas lado a lado
  // no mesmo período. Comparava o mês com o anterior.
  if (base.filter.platform && base.source === 'transactions'
    && /^(?:e\s+)?qual\s+(?:(?:delas|deles|dos\s+dois|das\s+duas)\s+)?(?:rendeu|rende|deu|pagou|paga|faturou|fez)\s+(?:mais|melhor)\b/.test(t)) {
    const filter = { ...base.filter }
    delete filter.platform
    const anterior = base.filter.platform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const prefixo = base.label.replace(new RegExp(`\\s+n[ao]\\s+${anterior}$`, 'i'), '')
    return planned({ ...base, filter, group: 'platform', order: 'value-desc', limit: 6, comparePeriod: undefined,
      label: `${prefixo} por plataforma` }, 'por plataforma')
  }

  // A modalidade dita agora prevalece sobre o plano anterior. Trocar só o
  // período deixava "recebi" preso em recorrências e "previsão" no passado.
  const incomeFocus = (base.source === 'transactions' || base.source === 'recurring')
    && base.filter.txType?.length === 1 && base.filter.txType[0] === 'income'
  const named = singleOrigin(base.filter)
  const actor = focus.last === 'query' ? t.match(PAYER_PRONOUN_QUERY) : null
  if (actor && (!incomeFocus || !named || /\b(?:eles|elas)\b/.test(t))) {
    return { kind: 'ambiguous', question: 'De quem você quer consultar os recebimentos? Diga o nome da pessoa.', options: [] }
  }
  const referredProperty = state.settings.profile === 'autonomo' && named && isNumberedProperty(named)
    ? t.match(/^e\s+([ao]\s+(?:casa|apartamento|apto|kitnet|kitinete|imovel)\s+.+?)\s*[.!?]*$/)?.[1] : undefined
  const other = t.match(/^e\s+(d[aoe]\s+.+?)\s*[.!?]*$/)?.[1] || (referredProperty ? `d${referredProperty}` : undefined)
  if (incomeFocus && base.source === 'transactions' && named && (actor || other)) {
    const query = actor ? `quanto ${named}${actor[2]}` : `quanto recebi ${other}`
    const next = planQuery(state, query, { today })
    const nextName = singleOrigin(next?.plan.filter)
    if (next && nextName && !next.incompleto && !next.clarification) {
      const filter = { ...base.filter, ...next.plan.filter }
      if (next.plan.filter.origins) delete filter.origin
      if (next.plan.filter.origin) delete filter.origins
      const explicitPeriod = !next.plan.period.implicit
      const period = explicitPeriod ? next.plan.period : base.period
      const comparePeriod = explicitPeriod ? next.plan.comparePeriod : base.comparePeriod
      const plan = actor ? next.plan : base
      const scope = [sentenceCase(nextName),
        ...(filter.categories || []).map(id => state.categories.find(c => c.id === id)?.name || id),
        ...(filter.text ? [sentenceCase(filter.text)] : [])]
      const label = `${plan.label.split(' - ')[0]} - ${scope.join(' · ')}`
      return planned({ ...plan, period, comparePeriod, filter, label }, `recebimentos de ${nextName}`)
    }
  }
  if (incomeFocus && named && /^(?:e\s+)?(?:s[oó]\s+)?(?:por|via|de)\s+pix\s*\??$/.test(t)) {
    return planned({ ...base, filter: { ...base.filter, text: 'pix' }, label: `${base.label.split(' - ')[0]} - ${named} por Pix` }, 'por Pix')
  }
  if (incomeFocus && named && /^e\s+total\s*\??$/.test(t)) {
    return planned({ ...base, metric: 'sum', group: 'none', order: undefined, limit: 1,
      label: `Total recebido - ${named}` }, 'total da mesma origem')
  }
  const realizedIncome = /\b(?:recebi|recebemos|ganhei|entrou|entraram|caiu|cairam)\b/.test(t)
  const forecastIncome = /\b(?:vou|vamos)\s+receber\b|\b(?:vai|vao)\s+(?:entrar|cair)\b|\bprevisao\b/.test(t)
  if (incomeFocus && (realizedIncome || forecastIncome) && !/\b(?:se|nao)\b/.test(t)) {
    const input = forecastIncome && /\bprevisao\b/.test(t)
      ? t.replace(/^(?:e\s+)?(?:a\s+)?previsao(?:\s+de\s+receita)?\b/, 'quanto vou receber')
      : t.replace(/^e\s+/, '')
    const novo = planQuery(state, input, { today })
    if (novo && !novo.incompleto && !novo.clarification
      && (novo.plan.source === 'transactions' || novo.plan.source === 'recurring')) {
      const filter = { ...base.filter, ...novo.plan.filter }
      delete filter.status
      delete filter.plannedOnly
      delete filter.realizedOnly
      if (novo.plan.filter.plannedOnly) filter.plannedOnly = true
      if (novo.plan.filter.realizedOnly) filter.realizedOnly = true
      if (novo.plan.filter.origin) delete filter.origins
      if (novo.plan.filter.origins) delete filter.origin
      const scopes = [
        ...(filter.categories || []).map(id => state.categories.find(c => c.id === id)?.name || id),
        ...(filter.origins || (filter.origin ? [filter.origin] : [])).map(sentenceCase),
        ...(filter.text ? [sentenceCase(filter.text)] : []),
      ]
      const prefix = novo.plan.label.split(' - ')[0]
      return planned({ ...novo.plan, filter,
        label: scopes.length ? `${prefix} - ${scopes.join(' - ')}` : prefix }, 'modalidade explícita da receita')
    }
  }

  // O acumulado das metas é uma foto atual, disponível mesmo quando a consulta
  // anterior pediu depósitos por mês (histórico que o app ainda não possui).
  if (base.source === 'goals' && base.field === 'saved'
    && /^(?:e\s+)?(?:(?:no\s+)?total|ao\s+todo|ate\s+agora)\s*\??$/.test(t)) {
    const snapshot = planQuery(state, 'quanto já guardei nas metas', { today })
    if (snapshot) return planned({ ...base, period: snapshot.plan.period, comparePeriod: undefined,
      label: base.filter.goalName ? `Guardado nas metas - ${base.filter.goalName}` : 'Guardado nas metas',
    }, 'saldo acumulado atual das metas')
  }

  // ---- "qual foi o maior gasto disso?" — o recorte em foco -------------
  // O "disso" é o assunto anterior: sem esta leitura, saía o maior gasto dos
  // últimos 7 dias de qualquer categoria.
  const extremo = t.match(/\b(maior|menor)\s+(?:gasto|valor|lancamento|despesa|entrada|compra)\b/)
  if (extremo && ANAFORA.test(t) && base.source === 'transactions') {
    const maior = extremo[1] === 'maior'
    // O rótulo leva o assunto: "Maior valor este mês" não dizia de quê.
    const assunto = base.label?.includes(' - ') ? ` - ${base.label.split(' - ').slice(1).join(' - ')}` : ''
    return planned({ ...base, metric: maior ? 'max' : 'min', order: maior ? 'value-desc' : 'value-asc', limit: 3,
      group: 'none', comparePeriod: undefined, label: `${maior ? 'Maior valor' : 'Menor valor'}${assunto}` }, `${extremo[1]} valor do recorte`)
  }

  // ---- "somando as duas?" — a origem anterior e a atual juntas ---------
  // "Quanto recebi da Casa 1" → "e da Casa 2?" → "somando as duas?": as duas
  // origens que ele acabou de ver, numa soma só.
  if (/^(?:e\s+)?(?:somando|soma|juntando|junta)\b|^(?:e\s+)?(?:os|as)\s+(?:dois|duas)\s+juntos?|^(?:e\s+)?no\s+total\s*\??$/.test(t)) {
    const antes = focus.previousOrigin
    const agora = singleOrigin(base.filter)
    if (antes && agora && normalizeName(antes) !== normalizeName(agora)) {
      const filtro = { ...base.filter, origins: [antes, agora] }
      delete filtro.origin
      return planned({ ...base, filter: filtro, comparePeriod: undefined,
        label: `${base.label.split(' - ')[0]} - ${sentenceCase(antes)} e ${sentenceCase(agora)}` }, 'as duas origens')
    }
  }

  // ---- "qual foi pior?" — os DOIS períodos que ele acabou de ver -------
  if (/^qual\s+(?:foi\s+)?(?:o\s+)?(?:pior|melhor)\s*\??$/.test(t)) {
    const anterior = focus.previousQuery
    const atual = focus.lastQuery
    const outroPlano = focus.previousQueryPlan
    const mesmoRecorte = outroPlano && outroPlano.source === base.source
      && outroPlano.metric === base.metric && outroPlano.field === base.field
      && JSON.stringify(outroPlano.filter) === JSON.stringify(base.filter)
    const tipo = base.filter.txType
    // A última resposta pode já ter mostrado DOIS períodos. Nesse caso o
    // comparativo visível vence uma consulta ainda mais antiga da conversa.
    const comparado = atual?.compareTotal !== undefined && base.comparePeriod
      ? { ...atual, total: atual.compareTotal, period: base.comparePeriod, empty: atual.compareCount === 0 }
      : mesmoRecorte ? anterior : undefined
    if (comparado && atual && base.metric === 'sum'
      && tipo?.length === 1 && (tipo[0] === 'expense' || tipo[0] === 'income')) {
      const maiorPior = tipo[0] === 'expense'
      const querPior = /pior/.test(t)
      const aVence = querPior
        ? (maiorPior ? atual.total > comparado.total : atual.total < comparado.total)
        : (maiorPior ? atual.total < comparado.total : atual.total > comparado.total)
      const vencedor = aVence ? atual : comparado
      const perdedor = aVence ? comparado : atual
      const nome = (q: QuerySummary) => q.period.grain === 'month'
        ? fromISO(q.period.from).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
        : q.period.label
      const medida = maiorPior ? 'gastos' : 'receitas'
      if (comparado.empty || atual.empty) {
        const ausente = comparado.empty ? comparado : atual
        const text = `Ainda não consigo comparar. Não há registros para ${nome(ausente)} nesse recorte.`
        return { kind: 'explain', text, followUpExplanation: text }
      }
      if (atual.total === comparado.total) {
        const text = `Empataram em ${medida}: ${nome(atual)} e ${nome(comparado)} tiveram ${fmtBRL(atual.total)}.`
        return { kind: 'explain', text, followUpExplanation: text }
      }
      const dif = fmtBRL(Math.abs(vencedor.total - perdedor.total))
      const direcao = vencedor.total > perdedor.total ? 'a mais' : 'a menos'
      return { kind: 'explain',
        // Sentence case (regra 13): o mês por extenso vinha em minúscula no começo.
        text: `${sentenceCase(nome(vencedor))} foi ${querPior ? 'pior' : 'melhor'} em ${medida}: ${fmtBRL(vencedor.total)}, contra ${fmtBRL(perdedor.total)} em ${nome(perdedor)}.`,
        followUpExplanation: `No mesmo recorte, ${nome(vencedor)} teve ${fmtBRL(vencedor.total)} em ${medida}, ${dif} ${direcao} que os ${fmtBRL(perdedor.total)} de ${nome(perdedor)}. Usei só os registros desses dois períodos.`,
      }
    }
    const cmp = focus.previousQueryPlan?.period || base.comparePeriod || previousPeriod(base.period)
    return planned({ ...base, comparePeriod: cmp }, `comparação com ${cmp.label}`)
  }

  // ---- "qual das duas rende mais?" — agrupa pela entidade em foco ------
  if (/^qual\s+d[oa]s\s+(?:duas|dois)\b/.test(t)) {
    const explicit = incomeFocus ? planQuery(state, t, { today }) : undefined
    if (explicit?.plan.filter.origins?.length > 1) return { kind: 'query', planned: explicit }
    if (incomeFocus && named && focus.previousOrigin && normalizeName(named) !== normalizeName(focus.previousOrigin)) {
      const filter = { ...base.filter, origins: [focus.previousOrigin, named] }
      delete filter.origin
      const label = base.label.split(' - ')[0]
      return planned({ ...base, filter, label, group: 'origin', order: 'value-desc', limit: 2, comparePeriod: undefined }, 'comparação das duas origens')
    }
    if (incomeFocus && named && base.filter.origins?.length === 1) {
      return { kind: 'ambiguous', question: `Com quem você quer comparar ${named}?`, options: [] }
    }
    const porOrigem = !!base.filter.origin || !!focus.entities?.origins?.length
    const grupo = porOrigem ? 'origin' : base.filter.cardNames?.length ? 'card' : 'category'
    // A origem que estava filtrando SAI: comparar duas exige ver as duas.
    const filtro = { ...base.filter }
    delete filtro.origin
    delete filtro.cardNames
    return planned({ ...base, group: grupo, filter: filtro, order: 'value-desc', limit: 6 }, `por ${grupo}`)
  }

  // ---- "qual a diferença?" / "compara os dois" --------------------------
  if (/^(?:qual\s+(?:a\s+)?diferenca|compara)/.test(t)) {
    // Dois meses citados nesta pergunta vencem o foco anterior. Sem isso,
    // "quanto gastei em julho" → "compara julho com junho" comparava julho
    // com o mês que estava no foco antes da conversa.
    if (/^compar[ao]\s+(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b.*\bcom\s+(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/.test(t)) {
      const novo = planQuery(state, t, { today })
      if (novo) {
        const explicitCategory = !!novo.plan.filter.categories?.length
        const allCategories = /\b(?:todas?\s+as\s+categorias|no\s+total|total\s+geral|em\s+geral|de\s+tudo)\b/.test(t)
        const explicitOrigin = !!novo.plan.filter.origin || !!novo.plan.filter.origins?.length
        const explicitType = /\b(?:gastos?|despesas?|receitas?|entradas?|renda|ganhos?|recebid[oa]s?|receb(?:i|o|er)|ganh(?:ei|o|ar)|gast(?:ei|o|ar)|pagu(?:ei|e)|pagar)\b/.test(t)
        // O plano novo serve para identificar um recorte explicitamente pedido.
        // Seus defaults (como txType=expense) e texto residual não podem trocar
        // a medida da consulta anterior nem contaminar os próximos turnos.
        const filter = { ...base.filter }
        if (explicitCategory) filter.categories = novo.plan.filter.categories
        if (explicitOrigin) {
          filter.origin = novo.plan.filter.origin
          filter.origins = novo.plan.filter.origins
        }
        if (explicitType) filter.txType = novo.plan.filter.txType
        if (allCategories) {
          delete filter.categories
          delete filter.text
          if (!explicitOrigin) {
            delete filter.origin
            delete filter.origins
          }
        }
        const basePrefix = base.label.split(' - ')[0]
        const sumPrefix = filter.txType?.length === 1
          ? filter.txType[0] === 'income' ? 'Total recebido'
            : filter.txType[0] === 'saving' ? 'Total guardado' : 'Total gasto'
          : basePrefix
        const prefix = base.source === 'transactions' && base.metric === 'sum' ? sumPrefix : basePrefix
        const scopes = [
          ...(filter.categories || []).map(id => state.categories.find(c => c.id === id)?.name || id),
          ...(filter.origins || (filter.origin ? [filter.origin] : [])).map(sentenceCase),
          ...(filter.text ? [sentenceCase(filter.text)] : []),
        ]
        const label = scopes.length ? `${prefix} - ${scopes.join(' - ')}` : prefix
        return { kind: 'query', planned: { ...novo, plan: { ...novo.plan,
          source: base.source, metric: base.metric, field: base.field, filter,
          label } } }
      }
    }
    // "Compara COM SETEMBRO": o período dito é o comparado. Sem isto valia o
    // foco antigo — "Em agosto foi exatamente o mesmo valor", ou julho.
    const dito = t.match(/^compar[ao]\s+com\s+(.+)$/)
    const periodoDito = dito ? parsePeriod(dito[1], today) : null
    if (periodoDito) {
      // Grãos diferentes ("este mês" contra "a semana passada") comparavam um
      // mês com uma semana (+691%): o período em foco vira o atual do mesmo grão.
      const atualDoGrao: Record<string, string> = { day: 'hoje', week: 'esta semana', month: 'este mes', year: 'este ano' }
      const mesmoGrao = periodoDito.period.grain !== base.period.grain && atualDoGrao[periodoDito.period.grain]
        ? parsePeriod(atualDoGrao[periodoDito.period.grain], today)?.period : undefined
      return planned({ ...base, ...(mesmoGrao ? { period: mesmoGrao } : {}), comparePeriod: periodoDito.period },
        `comparação com ${periodoDito.period.label}`)
    }
    // "Os dois" são os DOIS PERÍODOS que o usuário acabou de ver. Só na falta
    // de um segundo período é que cai no imediatamente anterior.
    const cmp = focus.previousQueryPlan?.period || base.comparePeriod || previousPeriod(base.period)
    return planned({ ...base, comparePeriod: cmp }, `comparação com ${cmp.label}`)
  }

  // ---- elipse: "e o outro?" --------------------------------------------
  // ANTES da restrição: "e o outro" casava com o padrão de restrição e
  // "outro" virava a categoria "Outros" — a pergunta sobre o segundo cartão
  // devolvia o total da categoria Outros, com cara de resposta.
  if (/^e\s+(?:o\s+|a\s+)?outr[oa]\b/.test(t)) {
    const cartoes = activeCards(state).map(c => c.name)
    const citado = base.filter.cardNames?.[0] || focus.lastQuery?.groups[0]?.label || focus.entities?.cards?.[0]
    const restantes = cartoes.filter(c => normalizeName(c) !== normalizeName(citado || ''))
    if (citado && restantes.length === 1) {
      return planned({ ...base, group: 'none', filter: { ...base.filter, cardNames: restantes } }, `cartão ${restantes[0]}`)
    }
    if (restantes.length > 1) {
      // Dois candidatos possíveis: perguntar. Chute probabilístico sobre
      // dinheiro é proibido (regra da fase 11).
      return { kind: 'ambiguous', question: 'Qual deles?', options: restantes.map(c => ({ label: c, value: c })) }
    }
    return null
  }

  // ---- aprofundar, ANTES do período -------------------------------------
  // "E por dia da semana?" contém "da semana", que o leitor de período casa
  // como "esta semana": a pergunta sobre AGRUPAMENTO virava uma troca de
  // período e a resposta vinha sem nenhum agrupamento.
  // ---- "onde?" — o destino, dentro do assunto que está na tela ----------
  // Depois de "quanto gastei com obra", "onde?" pergunta EM QUE dentro da obra
  // (cimento, pedreiro, loja); sem assunto filtrado, em que categoria. Somar de
  // novo o mesmo total respondia "quanto" a quem perguntou "onde".
  if (/^(?:e\s+)?(?:pra\s+|para\s+)?a?onde\s*\??$/.test(t)) {
    const dentroDoAssunto = !!base.filter.categories?.length
    return planned({ ...base, group: dentroDoAssunto ? 'description' : 'category', order: 'value-desc', limit: 6 },
      dentroDoAssunto ? 'onde, dentro do assunto' : 'por categoria')
  }

  // ---- "e o lucro?", "e os gastos?" — o mesmo período, outra medida -------
  // Depois de "quanto fiz no mês", "e o lucro?" virava filtro de texto "lucro"
  // e a resposta dizia que não havia lançamento.
  const medida = base.source === 'transactions' && base.group === 'none' && base.metric !== 'count'
    ? t.match(/^(?:e\s+)?(?:o\s+|a\s+|os\s+|as\s+|meu\s+|minha\s+)?(lucro|liquido|resultado|sobra|gastos?|despesas?|custos?|faturamento|bruto|receitas?|entradas?)\s*[?.!]*$/) : null
  if (medida) {
    const m = medida[1]
    const liquido = /^(?:lucro|liquido|resultado|sobra)$/.test(m)
    const gasto = /^(?:gastos?|despesas?|custos?)$/.test(m)
    const porUnidadeBase = (['per-km', 'per-hour', 'per-trip', 'per-day'] as AssistantQueryPlan['metric'][]).includes(base.metric)
    const filter = { ...base.filter, txType: liquido ? ['income', 'expense'] as const : gasto ? ['expense'] as const : ['income'] as const }
    delete filter.text
    // Gasto não tem plataforma: "e o lucro?" depois de "quanto fiz na 99"
    // mostrava a receita da 99 com o nome de "Resultado". O lucro e o gasto
    // são do período inteiro, e o rótulo diz isso.
    const tinhaApp = !!filter.platform && (liquido || gasto)
    if (tinhaApp) delete filter.platform
    const metric = porUnidadeBase ? base.metric : liquido ? 'net' : 'sum'
    const nome = porUnidadeBase ? `${liquido ? 'Líquido' : gasto ? 'Gasto' : 'Recebido'} por ${base.label.split(' por ')[1] || ''}`.trim()
      : liquido ? 'Resultado' : gasto ? 'Total gasto' : 'Total recebido'
    const assunto = tinhaApp ? ' (todas as plataformas)' : base.label?.includes(' - ') ? ` - ${base.label.split(' - ').slice(1).join(' - ')}` : ''
    return planned({ ...base, metric, filter: filter as any, comparePeriod: undefined, label: `${nome}${assunto}` }, m)
  }

  // ---- "e por km?" — o mesmo recorte, outra unidade ---------------------
  // Depois de "quanto ganhei por hora", o motorista pergunta "e por km?" e
  // "e por corrida?". Sem esta troca a elipse caía no texto genérico de ajuda.
  const unidade = t.match(/^(?:e\s+)?(?:(?:o|a)\s+)?(?:por|cada|o|a)\s+(km|quilometro|hora|corrida|viagem|dia)\s*[?.!]*$/)
  const porUnidade = (['per-km', 'per-hour', 'per-trip', 'per-day'] as AssistantQueryPlan['metric'][]).includes(base.metric)
  if (unidade && base.source === 'transactions' && (porUnidade || base.metric === 'sum')
    && (porUnidade || !/^(?:e\s+)?(?:o|a)\s/.test(t))) {
    const nome = unidade[1] === 'quilometro' ? 'km' : unidade[1] === 'corrida' ? 'viagem' : unidade[1]
    const metric = ({ km: 'per-km', hora: 'per-hour', viagem: 'per-trip', dia: 'per-day' } as const)[nome as 'km' | 'hora' | 'viagem' | 'dia']
    const tipo = base.filter.txType || []
    const prefixo = tipo.length > 1 ? 'Líquido por ' : tipo[0] === 'income' ? 'Recebido por ' : tipo[0] === 'saving' ? 'Guardado por ' : 'Gasto por '
    const assunto = base.label?.includes(' - ') ? ` - ${base.label.split(' - ').slice(1).join(' - ')}` : ''
    return planned({ ...base, metric, group: 'none', order: undefined, comparePeriod: undefined,
      label: `${prefixo}${nome}${assunto}` }, `por ${nome}`)
  }

  const agrupamento = grupoPedido(t)
  if (agrupamento) {
    const cmp = agrupamento.exigeComparacao ? (base.comparePeriod || previousPeriod(base.period)) : base.comparePeriod
    return planned({
      ...base, group: agrupamento.group, comparePeriod: cmp,
      order: agrupamento.order, limit: 6,
      period: agrupamento.janela ? agrupamento.janela(today) : base.period,
    }, agrupamento.rotulo)
  }

  // ---- elipse de período: "e na passada?", "e a anterior?" -----------------
  // "Semana" ficou implícita: o período em foco anda um passo para trás no
  // mesmo grão. "Retrasada" anda dois.
  const elipse = t.match(/^(?:e\s+)?(?:n[ao]|[ao]|d[ao])\s+(passad[ao]|anterior|retrasad[ao])\s*[?.!]*$/)
  if (elipse) {
    const um = previousPeriod(base.period)
    const alvo = /retrasad/.test(elipse[1]) ? previousPeriod(um) : um
    return planned({ ...base, period: alvo, comparePeriod: base.comparePeriod ? previousPeriod(alvo) : undefined }, `período ${alvo.label}`)
  }

  // ---- "sem contar terça": tira um dia da semana do recorte ----------------
  const semDia = t.match(/^(?:e\s+)?(?:sem\s+(?:contar\s+)?|tirando\s+|fora\s+|menos\s+|exceto\s+)(?:a\s+|o\s+|as\s+|os\s+)?(segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:s|-feira|s-feiras|\s+feira)?\s*[?.!]*$/)
  if (semDia) {
    const idx = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'].indexOf(semDia[1])
    const atuais = base.filter.weekdays?.length ? base.filter.weekdays : [0, 1, 2, 3, 4, 5, 6]
    const restantes = atuais.filter(d => d !== idx)
    if (!restantes.length) return { kind: 'explain', text: 'Tirando esse dia não sobra nenhum dia no recorte.' }
    return planned({ ...base, filter: { ...base.filter, weekdays: restantes } }, `sem ${semDia[1]}`)
  }

  // ---- "agora compara com alimentação": outra categoria, mesmo recorte -----
  // A DSL compara PERÍODOS; duas categorias lado a lado são duas consultas
  // iguais com o filtro trocado, respondidas juntas. Período dito ("compara
  // com setembro") continua sendo tratado adiante.
  const comparaCom = t.match(/^(?:e\s+|agora\s+)?compar[ao](?:r|ndo)?\s+(?:isso\s+)?com\s+(?:a\s+|o\s+|as\s+|os\s+)?(.+?)\s*[?.!]*$/)
  if (comparaCom && !parsePeriod(comparaCom[1], today) && base.source === 'transactions' && base.metric === 'sum' && base.group === 'none') {
    const outra = planQuery(state, `quanto gastei com ${comparaCom[1]}`, { today })
    const categorias = outra?.plan.filter.categories
    if (categorias?.length && !outra?.incompleto) {
      const planoA = validateQueryPlan({ ...base, comparePeriod: undefined }, state, today)
      const planoB = validateQueryPlan({ ...base, comparePeriod: undefined, filter: { ...base.filter, categories: categorias, text: undefined }, label: undefined }, state, today)
      if (!isQueryFailure(planoA) && !isQueryFailure(planoB)) {
        const ra = runQuery(state, planoA.plan, today)
        const rb = runQuery(state, planoB.plan, today)
        // "Gasolina" soma a categoria Combustível; o nome é o que ele disse.
        const nomeA = (base.filter.categories?.[0] === 'combustivel' && /\bGasolina\b/.test(base.label || '') ? 'Gasolina' : undefined)
          || base.filter.categories?.map(id => state.categories.find(c => c.id === id)?.name || id).join(', ')
          || (base.filter.text ? sentenceCase(base.filter.text) : 'o assunto anterior')
        const nomeB = categorias.map(id => state.categories.find(c => c.id === id)?.name || id).join(', ')
        const dif = Math.round((ra.total - rb.total) * 100) / 100
        const selo = ra.estimated || rb.estimated ? ' (previsão)' : ' (dado real)'
        const comparacao = ra.empty && rb.empty
          ? `Não tenho lançamento nem de ${nomeA} nem de ${nomeB} ${base.period.label}.`
          : `${nomeA}: ${fmtBRL(ra.total)} · ${nomeB}: ${fmtBRL(rb.total)} ${base.period.label}${selo}. `
            + (dif === 0 ? 'Empataram.' : `${dif > 0 ? nomeA : nomeB} fica ${fmtBRL(Math.abs(dif))} acima.`)
        return { kind: 'explain', text: comparacao }
      }
    }
  }

  // ---- outro período: "e mês passado?", "e em outubro?" -----------------
  if (p) {
    // Período e assunto podem mudar juntos: "e da Casa 2 este mês?".
    // O reconhecedor de período não deve consumir a troca explícita de origem.
    const rest = p.span ? t.replace(p.span, ' ').replace(/\s+\?/g, '?').replace(/\s+/g, ' ').trim() : t
    if (rest !== t && /^(?:e\s+)?(?:(?:so|somente|apenas)\s+|(?:com|de|em|n[oa]s?|d[oa]s?)\s+)/.test(rest)) {
      const scoped = refinaConsulta(state, focus, base, rest, today)
      if (scoped?.kind === 'query') base = scoped.planned.plan
      else if (scoped) return scoped
    }
    // "E este mês?" herda a previsão, inclusive sua janela de hoje até o
    // fim do mês; a janela realizada (dia 1 até hoje) excluía o que vai entrar.
    if (incomeFocus && base.source === 'recurring' && base.filter.plannedOnly && !base.filter.status?.includes('overdue')) {
      const forecast = planQuery(state, `quanto vou receber ${p.span || p.matched}`, { today })
      if (forecast && !forecast.incompleto && forecast.plan.source === 'recurring') {
        return planned({ ...base, period: forecast.plan.period,
          comparePeriod: base.comparePeriod ? previousPeriod(forecast.plan.period) : undefined }, 'período da previsão')
      }
    }
    // Quando já havia comparação, trocar o período principal mantém o
    // comparativo relativo — "e mês passado?" depois de "e mês retrasado?"
    // continua comparando com o anterior imediato.
    const cmp = base.comparePeriod ? previousPeriod(p.period) : undefined
    // `plans` é uma foto da dívida ATUAL: mudar o período não muda nada, e a
    // resposta saía idêntica à anterior como se o app tivesse ignorado a
    // pergunta. O que cabe num mês é a PARCELA.
    if (base.source === 'plans') {
      return planned({
        ...base, source: 'installments', field: 'amount', period: p.period,
        comparePeriod: cmp, filter: { ...base.filter, status: undefined },
        label: 'Parcelas',
      }, p.matched)
    }
    return planned({ ...base, period: p.period, comparePeriod: cmp }, p.matched)
  }

  // ---- exclusão: "e tirando obra?", "e sem cimento?" --------------------
  const excluir = t.match(/\b(?:tirando|sem|fora|exceto|desconsiderando)\s+(?:contar\s+|considerar\s+|incluir\s+)?(?:o\s+|a\s+|os\s+|as\s+)?([a-z0-9çãõáéíóúâê][a-z0-9\s\-çãõáéíóúâê]{1,30}?)\s*\??$/)
  if (excluir) {
    // "tirando cimento da conta" tem uma cauda que não faz parte do nome:
    // procurar por "cimento da conta" não acha nada e a exclusão vira letra
    // morta — a resposta sai idêntica e parece que o app ignorou o pedido.
    const alvo = excluir[1].trim().replace(/\s+d[aeo]s?\s+\S+$/, '').trim()
    const cartao = achaCartao(state, alvo)
    const origem = ehNomeDeOrigem(alvo)
    const cat = cartao || origem ? undefined : achaCategoria(state, alvo)
    const filtro = { ...base.filter }
    if (cartao) filtro.excludeCardNames = [...(filtro.excludeCardNames || []), cartao]
    else if (origem) filtro.excludeText = alvo
    else if (cat) filtro.excludeCategories = [...(filtro.excludeCategories || []), cat]
    else filtro.excludeText = alvo
    // Excluir o que estava incluído seria pedir um conjunto vazio: o usuário
    // quer trocar o recorte, não zerá-lo.
    if (cat && filtro.categories?.includes(cat)) delete filtro.categories
    return planned({ ...base, filter: filtro }, `sem ${alvo}`)
  }

  if (rentalReceipts) {
    const rentalSite = t.match(/^e\s+(?:(?:d[ao]|n[ao]|so)\s+)?((?:casa|apartamento|apto|kitnet|imovel)\s+[\p{L}\d][\p{L}\d\s.'-]*?)\s*[?.!]*$/u)?.[1]
    if (rentalSite) {
      const filter = { ...base.filter }
      const known = state.transactions.find(t => t.type === 'income' && t.category === 'aluguel'
        && normalizeName(t.origin) === rentalSite)?.origin
      const name = known || sentenceCase(rentalSite)
      if (known || isNumberedProperty(rentalSite)) {
        delete filter.origin
        filter.origins = [name]
      } else {
        delete filter.origins
        filter.origin = rentalSite
      }
      return planned({ ...base, group: 'none', filter, label: `Total recebido - Aluguel · ${name}` }, `origem ${name}`)
    }
  }

  // ---- restrição: "e só aluguel?", "e no Nubank?" -----------------------
  // "E alimentação?", "e com lazer?", "e de mercado?": sem "no/na", só vale
  // quando o nome É uma categoria ou um cartão — senão a elipse é outra coisa.
  const tipoDaConsulta = base.filter.txType?.length === 1 && (base.filter.txType[0] === 'income' || base.filter.txType[0] === 'expense')
    ? base.filter.txType[0] : undefined
  const nuaOuComDe = t.match(/^e\s+(?:(?:com|de|em)\s+)?([a-z0-9çãõáéíóúâê][a-z0-9\s\-çãõáéíóúâê]{1,30}?)\s*\??$/)
  const restringir = t.match(/^(?:e\s+)?(?:so|somente|apenas)\s+(?:o\s+|a\s+)?([a-z0-9çãõáéíóúâê][a-z0-9\s\-çãõáéíóúâê]{1,30}?)\s*\??$/)
    || t.match(/^e\s+(?:n?[oa]s?|d[oa]s?)\s+([a-z0-9çãõáéíóúâê][a-z0-9\s\-çãõáéíóúâê]{1,30}?)\s*\??$/)
    || (nuaOuComDe && (achaCategoria(state, nuaOuComDe[1].trim(), tipoDaConsulta) || achaCartao(state, nuaOuComDe[1].trim())
      || (base.source === 'transactions' && /^e\s+(?:com|de|em)\s/.test(t) && estaNoHistorico(state, nuaOuComDe[1].trim()))) ? nuaOuComDe : null)
  if (restringir) {
    const alvo = restringir[1].trim()
    // "Quanto falta pro notebook" → "e a viagem?": TROCA a meta. Somar o texto
    // "viagem" por cima da meta Notebook não achava nada, e a resposta dizia
    // que não existia meta com esse nome — existindo.
    const meta = base.source === 'goals'
      ? (state.goals || []).find(g => !g.done && normalizeName(g.name) === normalizeName(alvo))
      : undefined
    if (meta) {
      const filtro = { ...base.filter, goalName: meta.name }
      delete filtro.text
      return planned({ ...base, filter: filtro }, `meta ${meta.name}`)
    }
    const cartao = achaCartao(state, alvo)
    const cat = cartao ? undefined : achaCategoria(state, alvo, tipoDaConsulta)
    const filtro = { ...base.filter }
    if (cartao) { filtro.cardNames = [cartao]; delete filtro.excludeCardNames }
    else if (cat) { filtro.categories = [cat]; delete filtro.excludeCategories }
    else if (base.filter.origin && ehNomeDeOrigem(alvo)) {
      // "quanto a Casa 1 rendeu?" → "e a Casa 2": o usuário TROCOU de imóvel.
      // Somar um filtro de texto por cima da origem antiga procurava as duas
      // ao mesmo tempo e não achava nada.
      filtro.origin = alvo
    } else filtro.text = alvo
    // O filtro e o cabeçalho precisam mudar juntos: antes a Casa 2 tinha o
    // valor certo, mas a resposta dizia "Casa 1" por herdar o rótulo antigo. A
    // busca por texto também: "e no mercado?" saía como "Total gasto este mês".
    const label = (cat || filtro.text || (base.filter.origin && ehNomeDeOrigem(alvo))) && base.label
      ? `${base.label.split(' - ')[0]} - ${cat
        ? state.categories.find(c => c.id === cat)?.name || sentenceCase(alvo)
        : sentenceCase(alvo)}`
      : base.label
    // Cartão sobre lançamentos é a FATURA dele, como na consulta direta:
    // lançamento não carrega cartão, e "e só no nubank?" depois de um gasto
    // dizia "não tenho nenhum lançamento".
    if (cartao && base.source === 'transactions') {
      delete filtro.txType
      return planned({ ...base, source: 'invoices', field: 'amount', filter: filtro, label: 'Faturas', group: 'none' }, `só ${alvo}`)
    }
    return planned({ ...base, filter: filtro, label, group: cartao || cat ? 'none' : base.group }, `só ${alvo}`)
  }

  // ---- "e <pergunta nova curta>?": tenta o planner completo -------------
  // Cobre "e o maior gasto?" e afins sem inventar refino nenhum: o planner
  // normal responde, e o único empréstimo do foco é o PERÍODO.
  const semE = t.replace(/^e\s+/, '')
  if (semE !== t && semE.length > 6) {
    const novo = planQuery(state, semE, { today })
    if (novo) {
      const herdaPeriodo = !parsePeriod(semE, today)
      return {
        kind: 'query',
        planned: herdaPeriodo
          ? { ...novo, plan: { ...novo.plan, period: base.period }, confidence: 'high' }
          : novo,
      }
    }
  }

  return null
}

/**
 * Pedido de AGRUPAMENTO numa continuação. Fica junto porque a mesma frase
 * precisa ser reconhecida antes do leitor de período — ver o comentário no
 * ponto onde é usada.
 */
function grupoPedido(t: string): {
  group: AssistantQueryPlan['group']
  rotulo: string
  order?: AssistantQueryPlan['order']
  exigeComparacao?: boolean
  janela?: (hoje: string) => QueryPeriod
} | null {
  if (/\bdia\s+da\s+semana\b/.test(t)) {
    return { group: 'weekday', rotulo: 'por dia da semana', order: 'value-desc', janela: janelaSessentaDias }
  }
  if (/\bo\s+que\s+mais\s+(?:aumentou|subiu|cresceu|pesou)\b/.test(t)) {
    return { group: 'category', rotulo: 'o que mais aumentou', order: 'delta-desc', exigeComparacao: true }
  }
  if (/\bo\s+que\s+mais\s+(?:caiu|diminuiu|desceu)\b/.test(t)) {
    return { group: 'category', rotulo: 'o que mais caiu', order: 'delta-asc', exigeComparacao: true }
  }
  if (/\bpor\s+categoria\b|\bcategorias?\b/.test(t)) {
    return { group: 'category', rotulo: 'por categoria', order: 'value-desc' }
  }
  if (/\bpor\s+mes\b|\bmes\s+a\s+mes\b/.test(t)) {
    return { group: 'month', rotulo: 'por mês', janela: janelaSeisMeses }
  }
  if (/\bpor\s+cartao\b/.test(t)) return { group: 'card', rotulo: 'por cartão', order: 'value-desc' }
  if (/\bpor\s+origem\b/.test(t)) return { group: 'origin', rotulo: 'por origem', order: 'value-desc' }
  return null
}

const janelaSessentaDias = (hoje: string): QueryPeriod =>
  ({ from: addDays(hoje, -59), to: hoje, label: 'nos últimos 60 dias', grain: 'day' })

const janelaSeisMeses = (hoje: string): QueryPeriod => {
  const d = fromISO(hoje)
  return {
    from: toISO(new Date(d.getFullYear(), d.getMonth() - 5, 1)),
    to: hoje, label: 'nos últimos 6 meses', grain: 'month',
  }
}

/**
 * "E de mercado?": com preposição, o nome vale como restrição quando está nas
 * descrições ou origens dos lançamentos dele. Sem evidência ("e de novo?",
 * "e com isso?"), a elipse é outra coisa.
 */
const estaNoHistorico = (state: AppState, nome: string): boolean => {
  const alvo = normalizeName(nome)
  if (alvo.length < 3 || ehResiduo(alvo)) return false
  const palavra = new RegExp(`(?:^|\\s)${alvo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`)
  return (state.transactions || []).some(t => palavra.test(normalizeName(t.description || '')) || palavra.test(normalizeName(t.origin || '')))
}

/** "casa 2", "cliente joão": substantivo de fonte seguido de identificador. */
const ehNomeDeOrigem = (s: string): boolean =>
  /^(?:casa|cliente|empresa|loja|apart\w*|kitnet|sala|ponto|unidade|inquilin\w+|contrato)\s+\S+/i.test(s.trim())

const achaCartao = (state: AppState, nome: string): string | undefined =>
  activeCards(state).find(c => normalizeName(c.name) === normalizeName(nome)
    || normalizeName(nome).includes(normalizeName(c.name)))?.name

/**
 * A categoria pelo nome — ou pelo id, no tipo da consulta: "e de aluguel?"
 * depois de "quanto recebi" (id "aluguel", nome "Aluguéis") caía na ajuda.
 * Palavra-chave não entra: "sem cimento" excluiria a Obra inteira, e "de
 * mercado" buscaria toda a Alimentação em vez do texto.
 */
const achaCategoria = (state: AppState, nome: string, tipo?: 'income' | 'expense'): string | undefined => {
  const alvo = normalizeName(nome)
  if (alvo.length < 3) return undefined
  const usaveis = usableCategories(state.categories || [])
  return usaveis.find(c => normalizeName(c.name) === alvo
      || (alvo.length >= 4 && normalizeName(c.name).includes(alvo)))?.id
    || (tipo ? usaveis.find(c => c.type === tipo && c.id === alvo)?.id : undefined)
}

export { addDays }
