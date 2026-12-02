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
