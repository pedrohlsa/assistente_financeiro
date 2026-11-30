import type { AppState, BusinessAppointment, BusinessClient } from '../models/types'
import { addDays, fromISO, isCalendarDate, monthKey, toISO } from '../utils/format'
import { sameName } from '../utils/text'
import { isBusiness } from './profile'

const filled = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= max

const optionalText = (value: unknown, max: number) =>
  value === undefined || (typeof value === 'string' && value.length <= max)

export function validBusinessClient(client: BusinessClient): boolean {
  return filled(client.id, 100) && filled(client.name, 80) && optionalText(client.phone, 40)
}

export function validBusinessAppointment(appointment: BusinessAppointment): boolean {
  return filled(appointment.id, 100) && filled(appointment.clientId, 100) && filled(appointment.service, 100) &&
    isCalendarDate(appointment.date) && appointment.date >= '1900-01-01' &&
    (appointment.time === undefined || (typeof appointment.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(appointment.time))) &&
    (appointment.price === undefined || (Number.isFinite(appointment.price) && appointment.price > 0)) &&
    optionalText(appointment.notes, 300) &&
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
