// Ações da agenda que mexem em mais de uma coisa ao mesmo tempo (horário e
// entrada). Ficam aqui para a Agenda e a tela inicial fazerem igual.
import type { AppState, BusinessAppointment } from '../models/types'
import { depositTransaction, remainingAfterDeposit } from '../services/businessCalendar'
import { fmtBRL, nowTime, uid } from '../utils/format'
import type { Action } from './store'

/**
 * Ela desmarcou. Com sinal, a pessoa escolhe: fica com ele (a entrada segue
 * no saldo) ou devolveu (a entrada do sinal sai; sinal antigo, sem vínculo,
 * vira uma saída para o saldo fechar). Nunca some dinheiro sem perguntar.
 */
export function cancelAppointment(state: AppState, item: BusinessAppointment, devolverSinal: boolean, today: string): { actions: Action[]; message: string } {
  const sinal = depositTransaction(state, item)
  const actions: Action[] = [{ type: 'saveBusinessAppointment', appointment: { ...item, status: 'cancelled', payLater: undefined, ...(devolverSinal ? { deposit: undefined } : {}) } }]
  if (devolverSinal && sinal) actions.push({ type: 'removeTx', id: sinal.id })
  if (devolverSinal && !sinal && item.deposit) {
    const cliente = (state.businessClients || []).find(c => c.id === item.clientId)?.name
    actions.push({ type: 'addTx', tx: { id: uid(), type: 'expense', amount: item.deposit, category: 'outros-out', date: today, time: nowTime(),
      description: `Sinal devolvido · ${item.service}`, origin: cliente, source: 'quick', profileAtCreation: state.settings.profile } })
  }
  const message = devolverSinal ? `Desmarcado. O sinal de ${fmtBRL(item.deposit || 0)} saiu do saldo.`
    : item.deposit ? `Desmarcado. O sinal de ${fmtBRL(item.deposit)} continua com você.` : 'Desmarcado.'
  return { actions, message }
}

/** Recebeu na hora: conclui e lança o restante (o sinal já entrou no dia dele). */
export function receiveAppointment(state: AppState, item: BusinessAppointment, today: string): { actions: Action[]; amount: number; txId?: string } {
  const amount = remainingAfterDeposit(item)
  const actions: Action[] = [{ type: 'saveBusinessAppointment', appointment: { ...item, status: 'completed', payLater: undefined } }]
  if (!(amount > 0)) return { actions, amount }
  const cliente = (state.businessClients || []).find(c => c.id === item.clientId)?.name
  const txId = uid()
  actions.push({ type: 'addTx', tx: { id: txId, type: 'income', amount, category: 'atendimentos', date: item.payLater ? today : item.date, time: nowTime(),
    description: item.service, origin: cliente, businessAppointmentId: item.id, businessClientId: item.clientId, source: 'quick', profileAtCreation: state.settings.profile } })
  return { actions, amount, txId }
}

/**
 * Reabrir um atendimento já recebido DESFAZ o recebimento: a entrada do
 * atendimento sai do saldo (o sinal, que entrou no dia dele, fica). Antes o
 * horário voltava a "Agendado" e o dinheiro continuava somado — e ao marcar
 * Recebi de novo, entrava duas vezes.
 */
export function reopenAppointment(state: AppState, item: BusinessAppointment): { actions: Action[]; removed: number; message: string } {
  const recebimentos = state.transactions.filter(t => t.businessAppointmentId === item.id && !t.businessDepositFor)
  const removed = Math.round(recebimentos.reduce((n, t) => n + t.amount, 0) * 100) / 100
  const actions: Action[] = [
    ...recebimentos.map(t => ({ type: 'removeTx', id: t.id }) as Action),
    { type: 'saveBusinessAppointment', appointment: { ...item, status: 'scheduled', payLater: undefined } },
  ]
  return { actions, removed, message: removed > 0 ? `Horário reaberto. ${fmtBRL(removed)} saíram do saldo.` : 'Horário reaberto.' }
}
