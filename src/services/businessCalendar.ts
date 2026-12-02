import type { AppState, BusinessAppointment, BusinessClient } from '../models/types'
import { addDays, fromISO, isCalendarDate, monthKey, toISO } from '../utils/format'
import { normalizeName, sameName } from '../utils/text'
import { isBusiness } from './profile'

const filled = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= max

const optionalText = (value: unknown, max: number) =>
  value === undefined || (typeof value === 'string' && value.length <= max)

const optionalMoney = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v > 0)
const optionalFlag = (v: unknown) => v === undefined || typeof v === 'boolean'

export function validBusinessClient(client: BusinessClient): boolean {
  return filled(client.id, 100) && filled(client.name, 80) && optionalText(client.phone, 40)
    && optionalMoney(client.price) && optionalFlag(client.maintenance) && optionalFlag(client.recurring)
}

/** O que falta receber no atendimento depois do sinal. Nunca negativo. */
export function remainingAfterDeposit(appointment: BusinessAppointment): number {
  const price = appointment.price || 0
  return Math.max(Math.round((price - (appointment.deposit || 0)) * 100) / 100, 0)
}

/** Metade do valor, em centavos exatos: o sinal de 50%. */
export const halfDeposit = (price: number): number => Math.round(price * 50) / 100

export function validBusinessAppointment(appointment: BusinessAppointment): boolean {
  return filled(appointment.id, 100) && filled(appointment.clientId, 100) && filled(appointment.service, 100) &&
    isCalendarDate(appointment.date) && appointment.date >= '1900-01-01' &&
    (appointment.time === undefined || (typeof appointment.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(appointment.time))) &&
    (appointment.price === undefined || (Number.isFinite(appointment.price) && appointment.price > 0)) &&
    optionalText(appointment.notes, 300) && optionalMoney(appointment.deposit) &&
    (appointment.deposit === undefined || appointment.price === undefined || appointment.deposit <= appointment.price + 0.009) &&
    (appointment.status === undefined || ['scheduled', 'completed', 'cancelled'].includes(appointment.status))
}

const phoneDigits = (phone?: string) => (phone || '').replace(/\D/g, '')

export function businessClientError(state: AppState, client: BusinessClient): string | undefined {
  if (!isBusiness(state.settings)) return 'Abra o perfil Negócio próprio para editar clientes.'
  if (!validBusinessClient(client)) return 'Informe um nome de até 80 caracteres.'
  if (state.businessClients?.some(c => c.id !== client.id && sameName(c.name, client.name) && phoneDigits(c.phone) === phoneDigits(client.phone))) {
    return 'Já existe uma cliente com esse nome e telefone.'
  }
}

export function businessAppointmentError(state: AppState, appointment: BusinessAppointment): string | undefined {
  if (!isBusiness(state.settings)) return 'Abra o perfil Negócio próprio para editar a agenda.'
  if (!state.businessClients?.some(c => c.id === appointment.clientId)) return 'Selecione uma cliente cadastrada.'
  if (!validBusinessAppointment(appointment)) return 'Confira o serviço, a data e o horário.'
  if (appointment.status !== 'cancelled' && state.businessAppointments?.some(a =>
    a.id !== appointment.id && a.status !== 'cancelled' && a.clientId === appointment.clientId &&
    sameName(a.service, appointment.service) && a.date === appointment.date && a.time === appointment.time)) {
    return 'Esse atendimento já está agendado para a cliente.'
  }
}

export function calendarMonth(day: string) {
  const first = monthKey(day) + '-01'
  const date = fromISO(first)
  const count = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  const offset = date.getDay()
  const start = addDays(first, -offset)
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
    const date = addDays(start, i)
    return { date, day: Number(date.slice(8, 10)), inMonth: i >= offset && i < offset + count }
  })
}

export function adjacentCalendarMonth(day: string, delta: number): string {
  const date = fromISO(day)
  return toISO(new Date(date.getFullYear(), date.getMonth() + delta, 1))
}

/** Retorno da manutenção de cílios: o meio da faixa de duas a três semanas. */
export const MAINTENANCE_RETURN_DAYS = 21

/**
 * "Marcar manutenção de novo" já preenchida: o serviço de manutenção que ela
 * fez por último (senão "Manutenção de cílios"), o valor cobrado da última vez
 * nesse serviço e a data de retorno contada da última visita. Retorno que já
 * passou é hoje. Sem valor anterior, o valor fica vazio — nunca um chute.
 */
export function nextMaintenance(state: AppState, clientId: string, today: string): { service: string; price?: number; date: string; lastVisit?: string } {
  const visitas = (state.businessAppointments || [])
    .filter(a => a && a.clientId === clientId && a.status !== 'cancelled' && a.date <= today)
    .sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')))
  const ultimaManutencao = visitas.find(a => /\bmanuten/.test(normalizeName(a.service)))
  const service = ultimaManutencao?.service || 'Manutenção de cílios'
  const price = visitas.find(a => sameName(a.service, service) && a.price && a.price > 0)?.price
    ?? (state.transactions || []).filter(t => t && t.type === 'income' && t.businessClientId === clientId && sameName(t.description, service) && t.date <= today)
      .sort((a, b) => b.date.localeCompare(a.date))[0]?.amount
  const retorno = visitas[0] ? addDays(visitas[0].date, MAINTENANCE_RETURN_DAYS) : today
  return { service, ...(price ? { price } : {}), date: retorno < today ? today : retorno, ...(visitas[0] ? { lastVisit: visitas[0].date } : {}) }
}
