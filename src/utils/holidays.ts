// Dia útil BANCÁRIO no Brasil. Conta, boleto e aluguel que vencem em fim de
// semana ou feriado podem ser pagos no próximo dia útil sem atraso — então a
// previsão não pode chamar de "atrasado" um aluguel que vence num sábado.
//
// Só feriados NACIONAIS e os dias sem expediente bancário no país inteiro
// (Carnaval, Sexta-feira Santa, Corpus Christi e 31/12, este último sem
// atendimento ao público). Feriado municipal e estadual ficam de fora: o app
// não sabe a cidade, e adivinhar seria pior que errar por um dia.
import { addDays, fromISO, toISO } from './format'

/** Domingo de Páscoa (algoritmo gregoriano anônimo). */
export function easterSunday(year: number): string {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return toISO(new Date(year, month - 1, day))
}

const FIXOS = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '12-25', '12-31']
const cache = new Map<number, Set<string>>()

function bankHolidays(year: number): Set<string> {
  const cached = cache.get(year)
  if (cached) return cached
  const pascoa = easterSunday(year)
  const set = new Set(FIXOS.map(md => `${year}-${md}`))
  // Consciência Negra é feriado nacional desde 2024 (Lei 14.759/2023).
  if (year >= 2024) set.add(`${year}-11-20`)
  for (const delta of [-48, -47, -2, 60]) set.add(addDays(pascoa, delta)) // Carnaval (seg e ter), Sexta Santa, Corpus Christi
  cache.set(year, set)
  return set
}

export function isBankHoliday(iso: string): boolean {
  return bankHolidays(Number(iso.slice(0, 4))).has(iso)
}

export function isBusinessDay(iso: string): boolean {
  const dow = fromISO(iso).getDay()
  return dow !== 0 && dow !== 6 && !isBankHoliday(iso)
}

/** A própria data, se for dia útil; senão o primeiro dia útil depois dela. */
export function nextBusinessDay(iso: string): string {
  let d = iso
  for (let i = 0; i < 10 && !isBusinessDay(d); i++) d = addDays(d, 1)
  return d
}

/** Por que a data não é dia útil — para o texto da tela ("sábado", "feriado"). */
export function nonBusinessReason(iso: string): 'sábado' | 'domingo' | 'feriado' | undefined {
  const dow = fromISO(iso).getDay()
  if (dow === 6) return 'sábado'
  if (dow === 0) return 'domingo'
  return isBankHoliday(iso) ? 'feriado' : undefined
}
