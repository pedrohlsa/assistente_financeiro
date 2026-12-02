import type { AppState, BusinessAppointment, BusinessClient, BusinessService } from '../models/types'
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
    optionalText(appointment.notes, 300) && optionalMoney(appointment.deposit) && optionalFlag(appointment.payLater) &&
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

/** Visitas concluídas da cliente até hoje. */
export function completedVisits(state: AppState, clientId: string, today: string): number {
  return (state.businessAppointments || []).filter(a => a && a.clientId === clientId && a.status === 'completed' && a.date <= today).length
}

/**
 * A cliente precisa deixar sinal? Cliente fixa não; com a configuração de
 * visitas, quem já voltou esse tanto de vezes também não. Nos dois casos o
 * app ainda deixa marcar o sinal, como opção.
 */
export function depositRequired(state: AppState, client: BusinessClient | undefined, today: string): boolean {
  if (!client || client.recurring === true) return false
  const limite = state.settings.depositFreeAfterVisits
  return !(limite && limite > 0 && completedVisits(state, client.id, today) >= limite)
}

/** Entrada já lançada para o atendimento (o restante, ao concluir). */
export const appointmentPaid = (state: AppState, appointment: BusinessAppointment): boolean =>
  (state.transactions || []).some(t => t && t.businessAppointmentId === appointment.id)

/** Terminou, ficou de pagar e ainda não pagou: "Fulana pagou?". */
export function unpaidAppointments(state: AppState, today: string): BusinessAppointment[] {
  return (state.businessAppointments || [])
    .filter(a => a && a.status === 'completed' && a.payLater && a.date <= today && !appointmentPaid(state, a) && remainingAfterDeposit(a) > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** A entrada do sinal ligada ao horário. */
export const depositTransaction = (state: AppState, appointment: BusinessAppointment) =>
  (state.transactions || []).find(t => t && t.businessDepositFor === appointment.id)

export interface ClientInsight {
  client: BusinessClient
  spent: number
  visits: number
  cancelled: number
  paidLater: number
  /** Ainda devendo agora. */
  owing: number
  /** Média de dias entre terminar e pagar, só de quem pagou depois. */
  daysToPay?: number
}

/**
 * Painel das clientes, derivado da agenda e das entradas — nada salvo à parte.
 * Sem amostra, cala (regra 43): "costuma atrasar" exige dois atendimentos
 * pagos depois, "sempre desmarca" exige duas desmarcações.
 */
export function clientInsights(state: AppState, today: string): ClientInsight[] {
  const clients = (state.businessClients || []).filter(Boolean)
  const appts = (state.businessAppointments || []).filter(Boolean)
  const txs = (state.transactions || []).filter(t => t && t.type === 'income' && t.date <= today)
  return clients.map(client => {
    const deles = appts.filter(a => a.clientId === client.id)
    const unico = clients.filter(c => sameName(c.name, client.name)).length === 1
    const spent = txs.filter(t => t.businessClientId ? t.businessClientId === client.id
      : unico && t.category === 'atendimentos' && !!t.origin && sameName(t.origin, client.name))
      .reduce((n, t) => n + t.amount, 0)
    const depois = deles.filter(a => a.payLater && a.status === 'completed')
    const dias = depois.flatMap(a => {
      const tx = txs.find(t => t.businessAppointmentId === a.id)
      return tx ? [Math.max(Math.round((fromISO(tx.date).getTime() - fromISO(a.date).getTime()) / 86400000), 0)] : []
    })
    return {
      client,
      spent: Math.round(spent * 100) / 100,
      visits: deles.filter(a => a.status === 'completed' && a.date <= today).length,
      cancelled: deles.filter(a => a.status === 'cancelled').length,
      paidLater: depois.length,
      owing: Math.round(unpaidAppointments(state, today).filter(a => a.clientId === client.id).reduce((n, a) => n + remainingAfterDeposit(a), 0) * 100) / 100,
      ...(dias.length >= 2 ? { daysToPay: Math.round(dias.reduce((n, d) => n + d, 0) / dias.length) } : {}),
    }
  })
}

/**
 * "Sinal de 90 da Jacare", pelo chat ou por "Entrou dinheiro": a entrada vira
 * o sinal do PRÓXIMO horário marcado daquela cliente que ainda não tem sinal.
 * Só liga quando não há dúvida — uma cliente com esse nome, um horário, valor
 * que cabe no preço. Ligar não muda a entrada: só marca o horário, para que ao
 * terminar entre apenas o restante.
 */
export function linkDeposits(state: AppState): AppState {
  if (!isBusiness(state.settings)) return state
  const clients = (state.businessClients || []).filter(Boolean)
  let appts = state.businessAppointments || []
  let changed = false
  const transactions = (state.transactions || []).map(t => {
    if (!t || t.type !== 'income' || t.businessDepositFor || t.businessAppointmentId || !/^sinal\b/i.test(normalizeName(t.description))) return t
    const donas = t.businessClientId ? clients.filter(c => c.id === t.businessClientId) : clients.filter(c => !!t.origin && sameName(c.name, t.origin))
    if (donas.length !== 1) return t
    const proximo = appts.filter(a => a && a.clientId === donas[0].id && a.status !== 'cancelled' && !a.deposit && a.date >= t.date
      && (!a.price || t.amount <= a.price + 0.009)).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))
    if (!proximo.length) return t
    changed = true
    const alvo = proximo[0]
    appts = appts.map(a => a === alvo ? { ...a, deposit: Math.round(t.amount * 100) / 100 } : a)
    return { ...t, businessDepositFor: alvo.id, businessClientId: donas[0].id }
  })
  return changed ? { ...state, transactions, businessAppointments: appts } : state
}

/**
 * Grava um serviço do catálogo. Editando (`original`), troca NO LUGAR — a
 * ordem é a dos chips na hora de marcar. Nome que já existe em outro item
 * junta os dois no lugar do primeiro. Sem valor, o serviço fica sem preço.
 */
export function saveBusinessService(list: BusinessService[], entry: BusinessService, original?: string): BusinessService[] {
  const name = entry.name.trim().slice(0, 60)
  if (!name) return list
  const price = typeof entry.price === 'number' && Number.isFinite(entry.price) && entry.price > 0 ? entry.price : undefined
  const item: BusinessService = { name, ...(price ? { price } : {}) }
  const alvo = (x: BusinessService) => (original !== undefined && sameName(x.name, original)) || sameName(x.name, name)
  const pos = list.findIndex(alvo)
  if (pos < 0) return [...list, item]
  return list.flatMap((x, i) => i === pos ? [item] : alvo(x) ? [] : [x])
}
