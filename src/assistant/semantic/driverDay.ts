// O DIA DO MOTORISTA escrito como ele escreve de verdade.
//
//     hj deu 430 uber 399 99 163 de gasosa 24l 161km 8h
//
// Sem verbo, sem vírgula, sem conector: valor, plataforma, valor, plataforma,
// valor de combustível, litros, km, horas. É a mensagem que ele manda no fim do
// turno, com o celular numa mão e o cinto na outra.
//
// O parser de frases não dá conta disso, e não é por descuido: ele foi feito
// para ORAÇÕES ("ganhei 430 na uber E coloquei 163 de gasolina"), e essa forma
// não tem oração nenhuma. Na prática, ele lia o primeiro valor e as horas —
// R$ 399 da 99, R$ 163 de combustível, 24 litros e 161 km sumiam em silêncio.
// Perder metade do dia de trabalho de alguém é o pior tipo de defeito: o
// usuário confirma o que vê e nunca descobre o que faltou.
//
// TRÊS TRAVAS para isto não vazar para outras frases:
//   1. só no perfil MOTORISTA;
//   2. só quando a frase tem a FORMA telegráfica — ao menos três pares
//      número+unidade e nenhum verbo de comando estruturando orações;
//   3. só quando reconhece MAIS coisas do que o parser normal já tinha achado.
// Falhando qualquer uma delas, este módulo devolve `null` e nada muda.

import type { ParsedAction } from '../../models/types'
import { parseMoney } from '../../utils/format'
import { normalizeName } from '../../utils/text'
import { normalizeNumberWords, wordsToNumber } from '../numbers'
import { findAllDates } from '../dates'
import { ridePayoutPlatformName } from '../platformPayout'
import { COMPOUND_DURATION, elapsedMinutes } from './clock'
import { parseTypedPairs } from './pairs'

const REPORTED_MONEY = String.raw`(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais?)?`
const PLATFORM_PREPOSITION = String.raw`(?:na|no|da|do|de|pela|pelo)\s+`
const DRIVER_APP = String.raw`(?:uber|99|in\s*driver?)\b`
const PLATFORM_INCOME = String.raw`${PLATFORM_PREPOSITION}${DRIVER_APP}`
const RIDE_INCOME = String.raw`(?<income>${REPORTED_MONEY}\s+(?:de\s+corridas?(?:\s+${PLATFORM_INCOME})?|${PLATFORM_INCOME}))`
const FUEL_WORD = 'combust[íi]vel|gasolina|gasosa|etanol|[áa]lcool|diesel|gnv'
const GAS_EXPENSE = String.raw`g[áa]s(?:\s+(?:de\s+cozinha|d[aeo]\s+(?:casa|carro)|veicular))?`
const FUEL_EXPENSE = String.raw`(?<fuel>${REPORTED_MONEY}\s+de\s+(?:${FUEL_WORD}|gasoza|${GAS_EXPENSE}))`
const FUEL_RESULT = new RegExp(
  String.raw`(^|(?:[,;.]\s*|\s+e\s+))deu\s+(${REPORTED_MONEY})\s+(?:de\s+)?(${FUEL_WORD})(?=\s*(?:[.!]|$))`,
  'i',
)
const FUEL_SPEND = String.raw`(?:\s+e\s+(?:(?:gastei|paguei|abasteci)\s+)?${FUEL_EXPENSE})?`
const REPORTED_DURATION = String.raw`(?:${COMPOUND_DURATION}|\d+(?:[.,]\d+)?\s*(?:h|hrs?|horas?))`
const CLOSED_SHIFT = new RegExp(
  String.raw`^fechei\s+(?<duration>${REPORTED_DURATION})\s+(?:(?:no|de)\s+volante|de\s+trabalho|dirigindo)(?:(?:,\s*(?:(?:com|e)\s+)?|\s+(?:com|e)\s+)(?:(?:ganhei|faturei|recebi)\s+)?${RIDE_INCOME}${FUEL_SPEND})?[.!]*$`,
  'i',
)
const CLOSED_DAY_AFTER_WORK = new RegExp(
  String.raw`^fechei\s+(?:meu|o)\s+(?:dia|turno)\s+com\s+${RIDE_INCOME}(?:\s+e\s+(?:gastei|paguei|abasteci)\s+${FUEL_EXPENSE})?\s+depois\s+de\s+(?:trabalhar|rodar|dirigir)\s+(?<duration>${REPORTED_DURATION})[.!]*$`,
  'i',
)
const CLOSED_SHIFT_WITH_RESULT = new RegExp(
  String.raw`^(?:ent[aã]o\s+)?(?:eu\s+)?fechei\s+(?<duration>${REPORTED_DURATION})(?:\s+(?:(?:no|de)\s+volante|de\s+trabalho|dirigindo))?\s+e\s+(?:deu|rendeu|faturei|ganhei)\s+${RIDE_INCOME}${FUEL_SPEND}[.!]*$`,
  'i',
)
const SHIFT_DURATION_FIRST = new RegExp(
  String.raw`^(?:no\s+volante|dirigindo)\s+(?<duration>${REPORTED_DURATION})\s+(?:e\s+)?(?:no\s+fim(?:\s+(?:deu|rendeu))?|deu|rendeu)\s+${RIDE_INCOME}(?:\s+(?:e\s+)?${FUEL_EXPENSE})?[.!]*$`,
  'i',
)
const RIDE_RESULT_WITH_DURATION = new RegExp(
  String.raw`^(?:ganhei|faturei)\s+${RIDE_INCOME}${FUEL_SPEND}\s+(?:em|durante)\s+(?<duration>${REPORTED_DURATION})[.!]*$`,
  'i',
)
const RIDE_RESULT = new RegExp(String.raw`^(?:deu|deram)\s+${RIDE_INCOME}${FUEL_SPEND}[.!]*$`, 'i')
const HOURS_AFTER_PLATFORM = new RegExp(
  String.raw`(${REPORTED_MONEY}\s+${PLATFORM_INCOME}\s*,\s*)(${REPORTED_DURATION})(?=\s*(?:[,;.!]|e\s+(?:gastei|paguei|abasteci|rodei)\b|$))`,
  'i',
)

/** Dá verbos próprios aos valores e medidas em um relato compacto de uma só jornada. */
export function expandDriverReport(message: string, today: string): string {
  if (!/\b(?:fechei|deu|deram|fiz|faturei|ganhei)\b|^\s*(?:no\s+volante|dirigindo)\b/i.test(message)
    || /[?]|\b(?:n[aã]o|nem|nunca|se|talvez|ou)\b/i.test(message)) return message
  const normalized = normalizeNumberWords(message).text.trim().replace(/\s+e(?:\s+a[íi])?[.!]*$/i, '')
  const text = normalized.replace(FUEL_RESULT, '$1gastei $2 de $3')
  const withFuel = text === normalized ? message : text
  const dates = findAllDates(text, today)
  const [date] = dates
  if (dates.length > 1) return withFuel
  const withoutDate = (date ? text.slice(0, date.start) + text.slice(date.end) : text).trim().replace(/^,\s*|[,;]$/g, '').trim()
  // A transcrição pode separar a vírgula dos centavos ditados por extenso.
  const joinedCents = /\d,\s+\p{L}/u.test(message)
    ? withoutDate.replace(/(\d),\s+(\d{2})(?=\s+de\s+corridas?\b)/i, '$1,$2') : withoutDate
  const parts = (joinedCents.match(CLOSED_SHIFT) || withoutDate.match(CLOSED_DAY_AFTER_WORK)
    || withoutDate.match(CLOSED_SHIFT_WITH_RESULT) || withoutDate.match(SHIFT_DURATION_FIRST)
    || withoutDate.match(RIDE_RESULT_WITH_DURATION) || withoutDate.match(RIDE_RESULT))?.groups
  if (!parts) {
    if (!/^(?:eu\s+)?(?:fiz|faturei|ganhei)\s/i.test(withoutDate)) return withFuel
    const repaired = text.replace(HOURS_AFTER_PLATFORM, '$1trabalhei $2')
    return repaired === text ? withFuel : repaired
  }
  const { duration, income } = parts
  const fuel = parts.fuel?.replace(/\bgasoza\b/i, 'gasolina').replace(/\b[áa]lcool\b/i, 'etanol')
  const when = date ? text.slice(date.start, date.end) : ''
  return [when, duration && 'trabalhei ' + duration, income && (duration ? 'e ganhei ' : 'ganhei ') + income,
    fuel && 'e gastei ' + fuel].filter(Boolean).join(' ')
}

const CLOSED_RIDE_BATCH = /^(?:eu\s+)?fiz\s+(?<groups>.+)$/
const RIDE_BATCH_GROUP = new RegExp([
  String.raw`^(?<count>\d+)\s+(?:(?<rides>corridas?|viagens?)\s+)?`,
  String.raw`(?:${PLATFORM_PREPOSITION}(?<firstApp>${DRIVER_APP})\s+)?`,
  String.raw`(?<priceLink>de|a|por)\s+(?<price>${REPORTED_MONEY})(?:\s+(?<basis>cada|no total|ao todo))?`,
  String.raw`(?:\s+${PLATFORM_PREPOSITION}(?<lastApp>${DRIVER_APP}))?(?:\s+(?<trailingTotal>no total|ao todo))?$`,
].join(''))

export function readPricedRideGroups(message: string, today: string, requireApp = true): ParsedAction[] | undefined {
  if (!/\bfiz\b/i.test(message) || !/\b(?:corridas?|viagens?)\b/i.test(message) || /[?]/.test(message)) return undefined
  const text = normalizeName(normalizeNumberWords(message).text)
  const dates = findAllDates(text, today)
  const [day] = dates
  if (dates.length > 1 || (day && day.kind !== 'date')) return undefined
  const date = day?.kind === 'date' ? day.date : undefined
  const withoutDate = day
    ? text.slice(0, day.start).replace(/\b(?:em|no|na)\s*$/, '') + ' ' + text.slice(day.end) : text
  const said = withoutDate.replace(/^[, ]+|[.,! ]+$/g, '').match(CLOSED_RIDE_BATCH)?.groups.groups
  if (!said) return undefined

  // "Vinte reais e cinquenta cada" só marca centavos quando "cada" fecha o preço.
  const groups = said.replace(/(?<![\d.,])(\d+)\s+reais?\s+e\s+(\d{2})\s+cada\b/g, '$1,$2 cada')
    .split(/[,;]\s+(?:e\s+)?|\s+e\s+/)
  const actions: ParsedAction[] = []
  let trips = 0
  for (const [index, group] of groups.entries()) {
    const fields = group.trim().match(RIDE_BATCH_GROUP)?.groups
    if (!fields || (index === 0 && !fields.rides)) return undefined
    const app = fields.firstApp || fields.lastApp
    if (!app && requireApp) return undefined
    const platform = app ? ridePayoutPlatformName(app) : undefined
    if (fields.firstApp && fields.lastApp && ridePayoutPlatformName(fields.lastApp) !== platform) return undefined
    const count = Number(fields.count)
    const explicitTotal = fields.trailingTotal || (fields.basis && fields.basis !== 'cada')
    if (fields.basis === 'cada' && explicitTotal) return undefined
    if (fields.priceLink === 'por' && !fields.basis && !explicitTotal) return undefined
    const price = parseMoney(fields.price)
    const amount = explicitTotal ? price : Math.round(price * 100) * count / 100
    if (!(count > 0 && count <= 999 && amount > 0 && Number.isFinite(amount))) return undefined
    actions.push({ kind: 'income', amount, category: 'corridas', description: platform, ...(date ? { date } : {}) })
    trips += count
  }
  return trips <= 999 ? [...actions, { kind: 'work', trips, ...(date ? { date } : {}) }] : undefined
}

const RIDE_COUNT = String.raw`\d{1,3}`
const RIDE_STATUS_UNIT = String.raw`(?:corridas?|viagens?)`
const RIDE_STATUS_JOIN = String.raw`(?:\s*[,;]\s*|\s+)(?:e\s+)?`
const COMPLETED_RIDE_WORD = String.raw`(?:concluidas?|completas?|finalizadas?|feitas?|pagas?)`
const CANCELLED_RIDE_COUNT = String.raw`(?<cancelled>\d{1,3}|uma?|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\s+(?:(?:(?<subset>dessas|delas)(?:\s+(?<subsetTotal>${RIDE_COUNT}))?|${RIDE_STATUS_UNIT})\s+)?(?:que\s+)?(?:(?:foi|foram)\s+)?cancelad[ao]s?`
const RIDES_PAID_AFTER_STATUS = String.raw`(?:${RIDE_STATUS_JOIN}(?:ganhei|recebi|faturei)\s+(?<paid>${REPORTED_MONEY})(?:\s+(?:de\s+corridas?|${PLATFORM_PREPOSITION}(?<app>${DRIVER_APP})))?)?`
const RIDE_STATUSES = new RegExp([
  String.raw`^(?:eu\s+)?(?<verb>fiz|conclui|completei)\s+(?<total>${RIDE_COUNT})\s+${RIDE_STATUS_UNIT}`,
  String.raw`(?:\s+(?<qualified>${COMPLETED_RIDE_WORD}))?(?:\s+${PLATFORM_INCOME})?${RIDE_STATUS_JOIN}(?<excluded>sem\s+contar\s+)?${CANCELLED_RIDE_COUNT}`,
  String.raw`(?:${RIDE_STATUS_JOIN}entao\s+(?:foram|ficaram)\s+(?<completed>${RIDE_COUNT})\s+(?:${RIDE_STATUS_UNIT}\s+)?${COMPLETED_RIDE_WORD})?${RIDES_PAID_AFTER_STATUS}$`,
].join(''))
const RIDE_STATUS_BREAKDOWN = new RegExp(String.raw`^(?<total>${RIDE_COUNT})\s+${RIDE_STATUS_UNIT}\s+(?:tocadas|oferecidas|chamadas)${RIDE_STATUS_JOIN}(?<completed>${RIDE_COUNT})\s+(?:${RIDE_STATUS_UNIT}\s+)?${COMPLETED_RIDE_WORD}${RIDE_STATUS_JOIN}${CANCELLED_RIDE_COUNT}${RIDES_PAID_AFTER_STATUS}$`)

export function readRideStatusReport(message: string, today: string): {
  date?: string; total: number; cancelled: number; completed?: number; income?: Extract<ParsedAction, { kind: 'income' }>
} | undefined {
  if (!/\bcancelad[ao]s?\b/i.test(message) || message.includes('?')) return undefined
  let text = normalizeName(normalizeNumberWords(message).text)
  const dates = findAllDates(text, today)
  const [day] = dates
  if (dates.length > 1 || (day && day.kind !== 'date')) return undefined
  if (day) text = text.slice(0, day.start) + ' ' + text.slice(day.end)
  text = text.replace(/^[, ]+|[.,! ]+$/g, '').replace(/\s+/g, ' ')
  const fields = (text.match(RIDE_STATUSES) || text.match(RIDE_STATUS_BREAKDOWN))?.groups
  if (!fields) return undefined
  const total = Number(fields.total)
  const cancelled = /^\d+$/.test(fields.cancelled) ? Number(fields.cancelled) : wordsToNumber([fields.cancelled])
  if (!total || !cancelled || (fields.subsetTotal && Number(fields.subsetTotal) !== total)
    || (fields.subset && cancelled > total)) return undefined
  const completeAtStart = fields.verb && fields.verb !== 'fiz' || !!fields.qualified || !!fields.excluded
  let completed: number | undefined
  if (fields.completed !== undefined) {
    completed = Number(fields.completed)
    if (completed > total || (completeAtStart && completed !== total)) return undefined
  } else if (completeAtStart) completed = total
  else if (fields.subset) completed = total - cancelled
  const date = day?.kind === 'date' ? day.date : undefined
  const paid = fields.paid ? parseMoney(fields.paid) : undefined
  const income = paid && paid > 0 ? { kind: 'income' as const, amount: paid, category: 'corridas',
    description: fields.app ? ridePayoutPlatformName(fields.app) : undefined, date } : undefined
  return { total, cancelled, completed, date, income }
}

const NEED_TO_DRIVE = /^(?:eu\s+)?(?:preciso|tenho\s+que|devo)\s+fazer\s+(.+)$/
const RIDE_ESTIMATE_QUESTION = String.raw`(?:quanto\s+(?:da|(?:eu\s+)?(?:ganho|faturo|faco|vou\s+ganhar))|da\s+quanto)`
const RIDES_THEN_ESTIMATE = new RegExp(String.raw`^se\s+(?:eu\s+)?fizer\s+(.+?)(?:,\s*|\s+)${RIDE_ESTIMATE_QUESTION}$`)
const ESTIMATE_THEN_RIDES = new RegExp(String.raw`^${RIDE_ESTIMATE_QUESTION}\s+se\s+(?:eu\s+)?fizer\s+(.+)$`)

export function readPricedRideQuestion(message: string, today: string) {
  if (!/\b(?:preciso|tenho|devo|fizer)\b/i.test(message)) return undefined
  const said = normalizeName(message).replace(/[?.!]+$/, '').replace(/^e\s+/, '').trim()
  const need = said.match(NEED_TO_DRIVE)
  const group = need?.[1] || said.match(RIDES_THEN_ESTIMATE)?.[1] || said.match(ESTIMATE_THEN_RIDES)?.[1]
  if (!group) return undefined

  const actions = readPricedRideGroups(`fiz ${group}`, today, false)
  if (!actions) return undefined
  const trips = actions.find(action => action.kind === 'work')?.trips
  if (!trips) return undefined
  const gross = actions.reduce((cents, action) => action.kind === 'income' ? cents + Math.round(action.amount * 100) : cents, 0) / 100
  return { trips, gross, needsTarget: !!need }
}

const CLOSED_WORK_PERIOD = /^(?:(?:hoje|hj|ontem|anteontem)\s+)?(?:eu\s+)?(?:fechei|terminei|encerrei)\s+(?:a|o|uma|um|essa|esta|esse|este)\s+(?<period>semana|mes)(?:\s+(?:passad[ao]|inteir[ao]))?(?:\s+de\s+trabalho)?\s+(?:com|em)\s+(?<totals>.+)$/
const PERIOD_THEN_WORK = /^(?:nesta|nessa|esta|essa|na|no|neste|nesse|este|esse)\s+(?<period>semana|mes)(?:\s+passad[ao])?\s+(?:ate\s+agora\s+)?(?:eu\s+)?(?:fiz|ganhei|faturei|rodei|trabalhei)\s+(?<totals>.+)$/

export function readDriverPeriodReport(message: string, today: string): 'semana' | 'mês' | undefined {
  if (message.includes('?') || !/\b(?:semana|m[eê]s)\b/i.test(message)) return undefined
  const text = normalizeName(normalizeNumberWords(message).text)
  const reading = (text.match(CLOSED_WORK_PERIOD) || text.match(PERIOD_THEN_WORK))?.groups
  if (!reading || !/\d\s*(?:km|horas?|h|corridas?|viagens?)\b/.test(reading.totals)) return undefined
  if (/\b(?:paguei|gastei|abasteci|comprei|recebi|entrou|caiu|ou|talvez)\b/.test(reading.totals)) return undefined
  if (findAllDates(reading.totals, today).some(date => date.kind !== 'period')) return undefined
  return reading.period === 'semana' ? 'semana' : 'mês'
}

const SHIFT_WITH_APP_HOURS = new RegExp([
  String.raw`^(?:eu\s+)?(?:fiquei|passei|trabalhei|dirigi|fechei)\s+(?:por\s+)?(?<duration>${REPORTED_DURATION})`,
  String.raw`(?:\s+(?:no\s+volante|dirigindo|de\s+trabalho))?`,
  String.raw`(?:\s*[,;:]\s*(?:sendo\s+)?|\s+(?:sendo|dividid[oa]s?\s+em)\s+)(?<rest>.+)$`,
].join(''), 'i')
const APP_NAMES = String.raw`(?:uber|99|in\s*driver?|ifood|rappi)\b`
const APP_DURATION = String.raw`(?:${REPORTED_DURATION}|(?:uma\s+)?hora\s+e\s+meia|\d{1,2}\s+e\s+meia)`
const DRIVER_REPORT_APP_FIRST = new RegExp(String.raw`^(?<finances>${APP_NAMES}\s+.+?)\s+(?<hours>${REPORTED_DURATION})[.!]*$`, 'i')
const HOURS_THEN_APP = new RegExp(String.raw`^(?<duration>${APP_DURATION})\s+(?:(?:na|no|pela|pelo|de)\s+)?(?<platform>${APP_NAMES})`, 'i')
const APP_THEN_HOURS = new RegExp(String.raw`^(?:(?:na|no|pela|pelo)\s+)?(?<platform>${APP_NAMES})\s+(?:por\s+)?(?<duration>${APP_DURATION})`, 'i')
const SHIFT_CLAUSE_START = /^(?:ganhei|faturei|recebi|fiz|gastei|paguei|abasteci|rodei|dirigi)\b/i

/** Lê uma duração de jornada em minutos, inclusive decimal e meia hora elíptica. */
export function reportedWorkMinutes(text: string): number | undefined {
  const said = normalizeNumberWords(text).text.trim().replace(/[.!]+$/, '').replace(/^(?:foram|foi|deu|trabalhei(?:\s+por)?)\s+/i, '')
  const duration = said.replace(/^(?:uma\s+)?hora\s+e\s+meia$/i, '1 hora e meia')
    .replace(/^(\d{1,2})\s+e\s+meia$/i, '$1 horas e meia')
  const simple = duration.match(/^(\d+(?:[.,]\d+)?)\s*(?:h|hrs?|horas?)$/i)
  const minutes = simple ? Math.round(Number(simple[1].replace(',', '.')) * 60) : elapsedMinutes(duration)
  return minutes > 0 && minutes <= 1440 ? minutes : undefined
}

type WorkMeasures = Pick<Extract<ParsedAction, { kind: 'work' }>, 'hours' | 'km' | 'trips'>
const WORK_MEASURE_FIELDS = ['hours', 'km', 'trips'] as const
const WORK_MEASURE = new RegExp(
  String.raw`^(?:(?<duration>${REPORTED_DURATION})|(?<amount>\d+(?:[.,]\d+)?)(?:\s*(?:(?<km>km|quilometros?)|(?<trips>corridas?|viagens?)))?)(?![\p{L}\p{M}\d]|[.,]\d)`,
  'iu',
)
const WORK_MEASURE_CONTEXT = /^(?:(?:eu|e|com|rodei|trabalhei|dirigi|andei|percorri|fiz|fechei|completei|realizei|foram|deu|deram|por|durante)\s+)+/i
const WORK_MEASURE_WORD = /(?:\d\s*km\b|\d\s*h(?:\b|\d)|\b(?:horas?|quilometros?|km|corridas?|viagens?)\b)/i

function readWorkMeasures(text: string, previous: WorkMeasures = {}): WorkMeasures | undefined {
  const raw = normalizeName(text).replace(/\s+(?:no\s+volante|dirigindo|de\s+trabalho|no\s+total)$/, '').trim()
  let remaining = normalizeNumberWords(raw).text.trim().replace(/^[\s,;]+|[\s,.!;]+$/g, '')
  const measures: WorkMeasures = {}
  let bare: number | undefined
  while (remaining) {
    remaining = remaining.replace(WORK_MEASURE_CONTEXT, '')
    const found = remaining.match(WORK_MEASURE)
    const groups = found?.groups
    if (!groups) {
      // "e duas hoje" deixa de ter unidade antes da normalização de números.
      const spoken = wordsToNumber(remaining.split(/\s+/))
      if (bare !== undefined || !(spoken > 0)) return undefined
      bare = spoken
      break
    }
    const field = groups.duration ? 'hours' : groups.km ? 'km' : groups.trips ? 'trips' : undefined
    const value = groups.duration ? reportedWorkMinutes(groups.duration) / 60 : parseMoney(groups.amount)
    if (!(value > 0) || (field === 'trips' && !Number.isInteger(value))) return undefined
    if (field) {
      if (measures[field] !== undefined) return undefined
      measures[field] = value
    } else {
      if (bare !== undefined) return undefined
      bare = value
    }
    remaining = remaining.slice(found[0].length).trim().replace(/^[,;]\s*/, '')
  }
  if (bare !== undefined) {
    const implied = WORK_MEASURE_FIELDS.filter(field => previous[field] !== undefined && measures[field] === undefined)
    if (implied.length !== 1 || (implied[0] === 'trips' && !Number.isInteger(bare))) return undefined
    measures[implied[0]] = bare
  }
  return WORK_MEASURE_FIELDS.some(field => measures[field] !== undefined) ? measures : undefined
}

type DatedWorkMeasures =
  | { kind: 'days'; actions: Extract<ParsedAction, { kind: 'work' }>[] }
  | { kind: 'total'; window: { from: string; to: string }; measure: Extract<ParsedAction, { kind: 'work' }> }

/** Relatos que dizem as medidas da jornada em dois ou mais dias. */
export function readDatedWorkMeasures(message: string, today: string): DatedWorkMeasures | undefined {
  const text = normalizeName(message).trim().replace(/[.!]+$/, '')
  if (!WORK_MEASURE_WORD.test(text) || /\?|\b(?:nao|nunca|nem|ou|se|talvez|amanha|vou|pretendo)\b/i.test(text)) return undefined
  const resolved = findAllDates(text, today)
  const dates = resolved.filter((date): date is Extract<typeof date, { kind: 'date' }> => date.kind === 'date')
  if (dates.length < 2 || dates.length !== resolved.length || dates.length !== new Set(dates.map(date => date.date)).size) return undefined
  const [first, second] = dates
  const before = text.slice(0, first.start)
  const between = text.slice(first.end, second.start)
  if (dates.length === 2 && /\bentre\s*$/.test(before) && /^\s+e\s+$/.test(between)) {
    const total = readWorkMeasures(before.replace(/\bentre\s*$/, '') + ' ' + text.slice(second.end))
    if (!total) return undefined
    const [from, to] = [first.date, second.date].sort()
    return { kind: 'total', window: { from, to }, measure: { kind: 'work', ...total } }
  }

  const separators = [...text.matchAll(/(?:[;,]\s*|(?<!\d)\.\s*|\.\s+)(?:e\s+)?|\s+e\s+/gi)]
  const actions: Extract<ParsedAction, { kind: 'work' }>[] = []
  let start = 0
  for (const [index, date] of dates.entries()) {
    const next = dates[index + 1]
    const ends = next ? separators.filter(m => m.index >= date.end && m.index + m[0].length <= next.start).reverse() : []
    const head = text.slice(start, date.start).replace(/(?:^|\s+)(?:de|em|no|na|nest[ae]|ness[ae])\s*$/, '')
    const read = (end: number) => readWorkMeasures(head + ' ' + text.slice(date.end, end), actions[index - 1])
    const boundary = next ? ends.find(m => read(m.index)) : undefined
    const measures = next ? boundary && read(boundary.index) : read(text.length)
    if (!measures) return undefined
    actions.push({ kind: 'work', ...measures, date: date.date })
    if (boundary) start = boundary.index + boundary[0].length
  }
  return { kind: 'days', actions }
}

export function matchesWorkTotal(total: WorkMeasures, days: WorkMeasures[]): boolean {
  return WORK_MEASURE_FIELDS.every(field => {
    const resolved = days.filter(day => day[field] !== undefined)
    if (total[field] === undefined) return !resolved.length
    const unit = field === 'hours' ? 60 : 100
    const sum = resolved.reduce((amount, day) => amount + Math.round(day[field] * unit), 0)
    return resolved.length === days.length && sum === Math.round(total[field] * unit)
  })
}

export function readShiftWithAppHours(message: string, today: string) {
  if (!/\b(?:uber|99|noventa|in\s*drive[r]?|ifood|rappi)\b/i.test(message) || message.includes('?')) return undefined
  const text = normalizeNumberWords(message).text.trim()
  const dates = findAllDates(text, today)
  const [day] = dates
  if (dates.length > 1 || (day && day.kind !== 'date')) return undefined
  let body = text
  if (day) {
    const before = text.slice(0, day.start).trim()
    const after = text.slice(day.end).trim()
    if (before && !/^[.!]*$/.test(after) && !(/(?:no volante|dirigindo|de trabalho)$/i.test(before) && /^[,;:]/.test(after))) {
      return undefined
    }
    body = before ? `${before} ${after}` : after.replace(/^[,;:]\s*/, '')
  }
  const head = body.match(SHIFT_WITH_APP_HOURS)?.groups
  if (!head) return undefined
  const minutes = reportedWorkMinutes(head.duration)
  if (!minutes) return undefined

  let rest = head.rest
  let sum = 0
  let longest = 0
  let simultaneous = false
  const apps = new Set<string>()
  while (rest) {
    const part = rest.match(HOURS_THEN_APP) || rest.match(APP_THEN_HOURS)
    if (!part) return undefined
    const portion = reportedWorkMinutes(part.groups.duration)
    const app = normalizeName(part.groups.platform).replace(/\s+/g, '').replace(/^indriver$/, 'indrive')
    if (!portion || apps.has(app)) return undefined
    apps.add(app)
    sum += portion
    longest = Math.max(longest, portion)
    let after = rest.slice(part[0].length).trim()
    const overlap = after.match(/^(?:ao\s+mesmo\s+tempo|simultaneamente)\b/i)
    if (overlap) {
      simultaneous = true
      after = after.slice(overlap[0].length).trim()
    }
    if (!after || /^[.!]+$/.test(after)) {
      rest = ''
      break
    }
    const separator = after.match(/^(?:[,;.]\s*(?:e\s+)?|e\s+)/i)?.[0]
    if (!separator) return undefined
    rest = after.slice(separator.length)
    if (SHIFT_CLAUSE_START.test(rest)) break
  }
  const confirmHours = longest > minutes || (apps.size > 1 && !simultaneous && minutes !== sum)
  return { minutes, sum, confirmHours, rest, date: day?.kind === 'date' ? day.date : undefined, when: day?.text }
}

/** Plataformas de onde o dinheiro vem. O nome vira a descrição do lançamento. */
const PLATAFORMAS: [RegExp, string][] = [
  [/^uber$/i, 'Uber'],
  [/^99$|^noventa\s*e\s*nove$/i, '99'],
  [/^in\s*driver?$/i, 'inDrive'],
  [/^ifood$/i, 'iFood'],
  [/^rappi$/i, 'Rappi'],
  [/^particular(?:es)?$/i, 'Particular'],
  [/^app$/i, 'App'],
]

/** Palavras que significam combustível na boca dele, gíria incluída. */
const COMBUSTIVEL = /^(?:gasolina|gasosa|alcool|etanol|gnv|diesel|combustivel|suco)$/i
const LIQUIDO = /^(?:liquid[oa]s?|limp[oa]s?)$/

const plataformaDe = (token: string): string | null => {
  for (const [re, nome] of PLATAFORMAS) if (re.test(token)) return nome
  return null
}

export interface DriverDay {
  actions: ParsedAction[]
  /** Quantos tokens da frase foram efetivamente entendidos. */
  reconhecidos: number
  unclassifiedAmounts: number[]
  invalidWork: boolean
}

/** Verbo que estrutura oração: com ele, quem lê a frase é o parser normal. */
const TEM_ORACAO = /\b(?:ganhei|recebi|faturei|coloquei|botei|abasteci|rodei|andei|trabalhei|gastei|paguei|comprei|guardei|troquei)\b/i
const NAO_E_RELATO = /\?|\b(?:nao|nem|nunca|se|talvez|ou|quanto|qual|compara|compensa|vale|somando|total|vou|pretendo)\b/
const DURACAO = new RegExp(String.raw`(?<![\d.,])${COMPOUND_DURATION}(?![\p{L}\p{M}\d]|[.,]\d)`, 'gu')

/**
 * Lê o dia telegráfico. `null` quando a frase não tem essa forma — e "não tem
 * essa forma" é a resposta certa para quase tudo.
 */
export function parseDriverDay(message: string, opts: { driver: boolean }): DriverDay | null {
  if (!opts.driver) return null
  const raw = normalizeNumberWords(normalizeName(message)).text
  if (TEM_ORACAO.test(raw) || NAO_E_RELATO.test(raw)) return null

  const labelsFirst = raw.trim().match(DRIVER_REPORT_APP_FIRST)?.groups
  if (labelsFirst) {
    const amounts = parseTypedPairs(labelsFirst.finances.replace(/r\$(?=\d)/g, 'r$ '), { driver: true })
    if (amounts && amounts.filter(action => action.kind === 'income' && action.category === 'corridas').length >= 2
      && amounts.every(action => action.kind === 'income' || action.kind === 'fuel')) {
      const minutes = reportedWorkMinutes(labelsFirst.hours)
      const actions: ParsedAction[] = minutes ? [...amounts, { kind: 'work', hours: minutes / 60 }] : amounts
      return { actions, invalidWork: !minutes, reconhecidos: raw.split(/\s+/).length, unclassifiedAmounts: [] }
    }
  }

  // Normaliza só o suficiente para tokenizar: separa número de unidade colada
  // ("161km" → "161 km", "24l" → "24 l", "8h" → "8 h").
  const texto = raw
    .replace(/(\d)\s+reais?\s+(?=(?:de|da|do|na|no|pela|pelo)\s)/g, '$1 ')
    .replace(DURACAO, duration => ` ${elapsedMinutes(duration) ?? 0} min-jornada `)
    .replace(/(\d)\s*(km|l|h|hrs?|horas?|litros?)\b/gi, '$1 $2')
    .replace(/(?<!\d)[.,]|[.,](?!\d)|[;!?:]/g, ' ')
  const tokens = texto.split(/\s+/).filter(Boolean)

  const actions: ParsedAction[] = []
  let reconhecidos = 0
  const work: { km?: number; hours?: number; trips?: number } = {}
  const fuel: { amount?: number; liters?: number } = {}
  const fuels = new Set<string>()
  const unclassifiedAmounts: number[] = []
  let invalidWork = false
  let rendaSemPlataforma = 0
  const saidLiters = /\d\s+(?:l|litros?)\b/.test(texto)
  const isFuel = (t: string) => COMBUSTIVEL.test(t) || t === 'gas' && saidLiters

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (!/^\d[\d.,]*$/.test(t)) continue
    const valor = parseMoney(t)
    const seguinte = tokens[i + 1] || ''
    const depois = tokens[i + 2] || ''
    if (seguinte === 'min-jornada') {
      if (valor > 0) work.hours = (work.hours || 0) + valor / 60
      else invalidWork = true
      reconhecidos += 2; i++; continue
    }
    if (!Number.isFinite(valor) || valor <= 0) continue

    // --- quantidade com unidade -----------------------------------------
    if (/^km$/i.test(seguinte)) { work.km = (work.km || 0) + valor; reconhecidos += 2; i++; continue }
    if (/^(?:h|hrs?|horas?)$/i.test(seguinte)) { work.hours = (work.hours || 0) + valor; reconhecidos += 2; i++; continue }
    if (/^(?:l|litros?)$/i.test(seguinte)) { fuel.liters = (fuel.liters || 0) + valor; reconhecidos += 2; i++; continue }
    if (/^(?:corridas?|viagens?|chamadas?)$/i.test(seguinte)) {
      if (Number.isInteger(valor)) work.trips = (work.trips || 0) + valor
      else invalidWork = true
      reconhecidos += 2; i++; continue
    }

    // --- combustível: "163 de gasosa" ou "163 gasolina" ------------------
    if (isFuel(seguinte) || (seguinte === 'de' && isFuel(depois))) {
      fuels.add((seguinte === 'de' ? depois : seguinte).replace(/^alcool$/, 'etanol'))
      fuel.amount = (fuel.amount || 0) + valor
      reconhecidos += /^de$/i.test(seguinte) ? 3 : 2
      i += /^de$/i.test(seguinte) ? 2 : 1
      continue
    }

    // --- receita por plataforma: "430 uber" ------------------------------
    const directApp = plataformaDe(seguinte)
    const depoisDoApp = tokens[i + 3] || ''
    const countInsteadOfApp = seguinte === 'de' && depois === '99' && /^(?:corridas?|viagens?|reais?|km|horas?)$/.test(depoisDoApp)
    const plat = directApp || (!countInsteadOfApp && /^(?:na|no|de|da|do|pela|pelo)$/.test(seguinte) ? plataformaDe(depois) : null)
    if (plat) {
      const used = directApp ? 1 : 2
      const reportedNet = LIQUIDO.test(tokens[i + used + 1] || '')
      actions.push({ kind: 'income', amount: valor, category: 'corridas', description: plat, ...(reportedNet ? { reportedNet } : {}) })
      reconhecidos += 1 + used + Number(reportedNet)
      i += used + Number(reportedNet)
      continue
    }

    // --- valor solto logo depois do verbo de resultado --------------------
    // "hj DEU 430 ..." — o primeiro número da frase é o faturamento quando
    // nenhuma plataforma o acompanha. Um número solto no MEIO da frase não
    // vira nada: adivinhar ali seria inventar dinheiro.
    const anterior = tokens[i - 1] || ''
    if (/^(?:deu|foi|fiz|saiu|deram)$/i.test(anterior)) {
      rendaSemPlataforma += valor
      reconhecidos += 2
      continue
    }
    unclassifiedAmounts.push(valor)
  }

  if (rendaSemPlataforma > 0) {
    actions.unshift({ kind: 'income', amount: rendaSemPlataforma, category: 'corridas' })
  }
  if (fuel.amount !== undefined || fuel.liters !== undefined) {
    const [type] = fuels
    const fuelType = fuels.size === 1 ? { etanol: 'Etanol', diesel: 'Diesel', gnv: 'GNV' }[type] : undefined
    actions.push({ kind: 'fuel', ...fuel, ...(fuelType ? { fuelType } : {}) })
  }
  if (work.km !== undefined || work.hours !== undefined || work.trips !== undefined) {
    actions.push({ kind: 'work', ...work } as ParsedAction)
  }

  // A forma telegráfica precisa estar ali de verdade: três coisas entendidas e
  // pelo menos metade da frase consumida. Abaixo disso é uma frase comum com um
  // número dentro, e quem lê é o parser normal.
  const medidas = Object.keys(work).length
  const partes = actions.length + Math.max(0, medidas - 1) + Number(invalidWork)
  if (partes < 3) return null
  if (reconhecidos < tokens.length * 0.5) return null

  return { actions, reconhecidos, unclassifiedAmounts, invalidWork }
}
