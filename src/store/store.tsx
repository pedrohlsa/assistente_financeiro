// Estado global + persistência local (localStorage) — funciona offline.
// Preparado para sincronização futura: cada mutação passa por dispatch,
// bastando acoplar uma fila de sync (INTEGRAÇÃO PENDENTE: backend/Supabase).
import React, { createContext, useContext, useLayoutEffect, useMemo, useReducer, useState } from 'react'
import { createDeferredSave } from './persistence'
import {
  AppState, Transaction, WorkSession, FuelRecord, MaintenanceItem, FinancialGoal,
  Deficit, RecurringExpense, RecurrenceOccurrence, Budget, ChatMessage, ProposedAction, Settings, Vehicle, ParsedAction, Category,
  CreditCard, InstallmentPlan, Installment, CardPayment, RecurringCardCharge,
  AssistantJournalEntry, AssistantPreference, BusinessClient, BusinessAppointment, VehicleDoc, Debt, Receivable, Property, Investment,
} from '../models/types'
import { DEFAULT_CATEGORIES, mergeDefaultCategories } from '../data/categories'
import { businessClientError, businessAppointmentError, linkDeposits, validBusinessClient, validBusinessAppointment } from '../services/businessCalendar'
import { buildDemoData } from '../data/demo'
import { validVehicleDoc } from '../services/vehicleDocs'
import { validDebt, validReceivable } from '../services/debts'
import { validProperty } from '../services/properties'
import { validInvestment } from '../services/investments'
import { addDays, isCalendarDate, monthKey, nowPaymentTime, nowStamp, nowTime, todayISO, uid } from '../utils/format'
import { normalizeName, sameName } from '../utils/text'
import { DEFAULT_WORK_DAYS, defaultIncomeCategory, isBusiness, isLegacyBusinessProfile, normalizeProfile } from '../services/profile'
import { nextCashEventTime, recurringOccurrenceState, transactionOccurrence } from '../services/calc'
import type { TransactionOccurrence } from '../services/calc'
import { canPayInstallment, cardInvoice, checkPlanRemoval, currentInvoice, directInstallmentPaidAmount, financingForTransaction,
  futureInstallmentsToCancel, futureInvoicePaymentDate, installmentLinkedToCardPayment, installmentRemaining,
  planProgress, validPaymentDate, buildInstallments, planStructureEditable } from '../services/cards'
import { applyActionPure, applyBatchPure, editBlockReason, linkedFuelRecord } from '../assistant/execute'
import type { BatchItem } from '../assistant/execute'
import type { ActionExecutionResult } from '../assistant/contracts'
import { isSafePreference, mergePreferenceLists } from '../assistant/preferences'

const STORAGE_KEY = 'assistfin-state-v1'

const defaultSettings: Settings = {
  name: '', currency: 'BRL', theme: 'light', profile: 'driver', priority: '',
  onboarded: false, demo: false,
  monthlyProfitTarget: 0, safetyMarginPct: 10,
  workDays: [...DEFAULT_WORK_DAYS],
  homeCards: ['km', 'trips', 'netkm', 'perhour'],
  fuelPricePerLiter: 0, kmPerLiter: 0, minPerKm: 0, comfortPerKm: 0,
  fixedMonthlyCosts: 0, notifications: true,
  balance: 0, ask99Fee: true, platform99Fee: 1, remoteAi: true,
}

const initialState: AppState = {
  settings: defaultSettings,
  transactions: [], categories: DEFAULT_CATEGORIES,
  workSessions: [], fuelRecords: [], vehicle: null, maintenance: [],
  goals: [], deficits: [], recurring: [], budgets: [], chat: [],
  dismissedDeficitDates: [],
  cards: [], installmentPlans: [], installments: [], cardPayments: [], cardCharges: [],
  assistantPreferences: [],
}

/** Mantém a primeira ocorrência de cada ID na ordem em que veio do disco. */
function savedObjects<T>(value: unknown): T[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.filter(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const id = item.id
    // Estados antigos podem ter objetos sem ID. Só deduplicar quando a
    // identidade é conhecida evita apagar linhas legadas por engano.
    if (typeof id !== 'string' || !id.trim()) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/**
 * Garante que todo array esperado existe, mesmo em estados salvos antes de uma
 * funcionalidade existir. Vale tanto para o localStorage quanto para um backup
 * antigo restaurado — sem isso, `state.cards.map(...)` quebraria o app inteiro.
 */
function normalizeState(raw: any): AppState {
  // Não basta "é array": um backup editado à mão, truncado ou vindo de outra
  // ferramenta pode trazer `null` no meio da lista, e daí em diante qualquer
  // `t.type` do app quebra a tela inteira em branco. O item que não é objeto é
  // descartado aqui, na fronteira — depois deste ponto o resto do código pode
  // confiar no que recebe. `dismissedDeficitDates` é lista de strings e usa o
  // filtro solto.
  const arr = <T,>(v: any, fallback: T[] = []): T[] =>
    (Array.isArray(v) ? v.filter(x => x !== null && x !== undefined) : fallback)
  const settings = { ...defaultSettings, ...raw?.settings, workPreferences:normalizeWorkPreferences(raw?.settings?.workPreferences), profile: normalizeProfile(raw?.settings?.profile ?? defaultSettings.profile) }
  // Serviços e visitas sem sinal vêm de backup: só o que tem a forma certa entra.
  const servicos = Array.isArray(settings.businessServices)
    ? settings.businessServices.filter((x: unknown): x is { name: string; price?: number } => !!x && typeof x === 'object'
      && typeof (x as { name?: unknown }).name === 'string' && !!(x as { name: string }).name.trim() && (x as { name: string }).name.length <= 60
      && ((x as { price?: unknown }).price === undefined || (typeof (x as { price?: unknown }).price === 'number' && Number.isFinite((x as { price: number }).price) && (x as { price: number }).price > 0)))
    : undefined
  settings.businessServices = servicos?.length ? servicos : undefined
  const visitas = settings.depositFreeAfterVisits
  settings.depositFreeAfterVisits = typeof visitas === 'number' && Number.isInteger(visitas) && visitas >= 1 && visitas <= 50 ? visitas : undefined
  const cdi = settings.cdiAnnualPct
  settings.cdiAnnualPct = typeof cdi === 'number' && Number.isFinite(cdi) && cdi > 0 && cdi <= 100 ? cdi : undefined
  return {
    ...initialState,
    ...raw,
    settings,
    transactions: savedObjects(raw?.transactions),
    // Fusão, não substituição: quem já usava o app recebe as categorias padrão
    // novas sem perder as personalizadas nem o estado "arquivada".
    // Negócio: categoria de ENTRADA que ela criou antes da pergunta "é do
    // salão?" existir era para atendimento ("Cílios", "Progressiva") — conta no salão.
    categories: mergeDefaultCategories(savedObjects<Category>(raw?.categories), settings)
      .map(c => isBusiness(settings) && c.custom && c.type === 'income' && c.salon === undefined ? { ...c, salon: 'service' as const } : c),
    businessClients: Array.isArray(raw?.businessClients) ? savedObjects<BusinessClient>(raw.businessClients).filter(validBusinessClient) : undefined,
    businessAppointments: Array.isArray(raw?.businessAppointments)
      ? savedObjects<BusinessAppointment>(raw.businessAppointments).filter(validBusinessAppointment) : undefined,
    workSessions: savedObjects(raw?.workSessions),
    fuelRecords: savedObjects(raw?.fuelRecords),
    maintenance: savedObjects(raw?.maintenance),
    vehicleDocs: Array.isArray(raw?.vehicleDocs) ? savedObjects<VehicleDoc>(raw.vehicleDocs).filter(validVehicleDoc) : undefined,
    debts: Array.isArray(raw?.debts) ? savedObjects<Debt>(raw.debts).filter(validDebt) : undefined,
    receivables: Array.isArray(raw?.receivables) ? savedObjects<Receivable>(raw.receivables).filter(validReceivable) : undefined,
    properties: Array.isArray(raw?.properties) ? savedObjects<Property>(raw.properties).filter(validProperty) : undefined,
    investments: Array.isArray(raw?.investments) ? savedObjects<Investment>(raw.investments).filter(validInvestment) : undefined,
    goals: savedObjects(raw?.goals),
    deficits: savedObjects(raw?.deficits),
    recurring: savedObjects(raw?.recurring),
    budgets: savedObjects(raw?.budgets),
    chat: savedObjects(raw?.chat),
    dismissedDeficitDates: arr(raw?.dismissedDeficitDates),
    // Backup anterior a esta versão não tem journal: o array nasce vazio e os
    // lotes antigos ficam sem entrada — o undo recusa em vez de adivinhar.
    assistantJournal: savedObjects(raw?.assistantJournal),
    assistantPreferences: mergePreferenceLists([], raw?.assistantPreferences),
    vehicle: raw?.vehicle ?? null,
    cards: savedObjects(raw?.cards),
    installmentPlans: savedObjects(raw?.installmentPlans),
    installments: savedObjects(raw?.installments),
    cardPayments: savedObjects(raw?.cardPayments),
    cardCharges: savedObjects(raw?.cardCharges),
  }
}

/**
 * Reidrata o estado salvo, APAGANDO toda proposta/pergunta pendente.
 *
 * Uma proposta é uma intenção da sessão anterior, calculada sobre um estado que
 * já mudou. Se ela sobreviver ao reload, o usuário reencontra um botão
 * "Confirmar" órfão — foi exatamente o que aconteceu no QA: a despesa de R$
 * 120,00 continuava clicável depois de recarregar. As mensagens antigas
 * continuam visíveis; só o que é acionável some.
 *
 * Exportada para o teste conseguir provar isso sem abrir o navegador.
 */
function normalizeWorkPreferences(raw:unknown): Settings['workPreferences'] {
  if(!raw||typeof raw!=='object') return undefined
  const p=raw as Record<string,unknown>
  return {vehicle:typeof p.vehicle==='string'&&['Próprio','Financiado','Alugado'].includes(p.vehicle)?p.vehicle:undefined,
    insurance:p.insurance==='Sim'||p.insurance==='Não'?p.insurance:undefined,
    platforms:Array.isArray(p.platforms)?['Uber','99','inDrive','Outro'].filter(app=>p.platforms instanceof Array && p.platforms.includes(app)):undefined,
    activity:typeof p.activity==='string'?p.activity.slice(0,80):undefined}
}

export function hydrateForTest(parsed: any): AppState {
  const state = normalizeState(parsed)
  const chat = state.chat.map(m =>
    (m.pending || m.choices || m.proposal || m.clarification || m.preferenceProposal)
      ? { ...m, pending: undefined, choices: undefined, proposal: undefined, clarification: undefined, preferenceProposal: undefined }
      : m)
  return { ...state, chat }
}

type ConfirmRecurring = {
  type: 'confirmRecurring'; action: Extract<ParsedAction, { kind: 'recurring-confirm' }>; id: string; stamp: string
}

export type Action =
  | { type: 'hydrate'; state: AppState }
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'saveBusinessClient'; client: BusinessClient }
  | { type: 'saveBusinessAppointment'; appointment: BusinessAppointment }
  | { type: 'addTx'; tx: Transaction }
  | { type: 'removeTx'; id: string }
  /** Corrigir um lançamento salvo. O TIPO nunca muda (regra 32). */
  | { type: 'editTx'; id: string; patch: Partial<Pick<Transaction, 'amount' | 'description' | 'category' | 'origin' | 'date' | 'paymentMethod' | 'note'>> }
  | { type: 'restoreTx'; tx: Transaction; occurrence?: TransactionOccurrence; fuel?: FuelRecord }
  | { type: 'addWork'; w: Partial<WorkSession> }
  | { type: 'addFuel'; f: FuelRecord }
  | { type: 'setVehicle'; v: Vehicle }
  | { type: 'addMaintenance'; m: MaintenanceItem }
  | { type: 'saveVehicleDoc'; doc: VehicleDoc }
  | { type: 'saveDebt'; debt: Debt }
  | { type: 'saveProperty'; property: Property }
  | { type: 'removeProperty'; id: string }
  | { type: 'saveInvestment'; investment: Investment }
  | { type: 'removeInvestment'; id: string }
  | { type: 'removeDebt'; id: string }
  | { type: 'payDebt'; id: string; amount: number; date: string; txId: string }
  | { type: 'undoDebtPayment'; id: string; paymentId: string }
  /** Abater: "eu devo 160 à Rose, ela me deve 1.100" — os dois lados diminuem, sem dinheiro saindo. */
  | { type: 'offsetDebt'; debtId: string; receivableId: string; amount: number; date: string }
  | { type: 'saveReceivable'; receivable: Receivable }
  | { type: 'removeReceivable'; id: string }
  | { type: 'removeVehicleDoc'; id: string }
  | { type: 'removeMaintenance'; id: string }
  | { type: 'addGoal'; g: FinancialGoal }
  | { type: 'updateGoal'; id: string; patch: Partial<FinancialGoal> }
  | { type: 'removeGoal'; id: string }
  | { type: 'addDeficit'; d: Deficit }
  | { type: 'dismissDeficit'; date: string }
  | { type: 'payDeficits'; amount: number }
  | { type: 'addRecurring'; r: RecurringExpense }
  | { type: 'removeRecurring'; id: string }
  | { type: 'addBudget'; b: Budget }
  | { type: 'removeBudget'; id: string }
  | { type: 'addCategory'; c: Category }
  | { type: 'archiveCategory'; id: string; archived: boolean }
  /** Só categoria criada pelo usuário: hoje, se conta no salão. */
  | { type: 'updateCategory'; id: string; patch: Pick<Category, 'salon'> }
  | { type: 'updateRecurring'; id: string; patch: Partial<RecurringExpense> }
  | { type: 'resolveOccurrence'; recurringId: string; occurrence: RecurrenceOccurrence }
  | ConfirmRecurring
  | { type: 'mergeState'; state: Partial<AppState> }
  | { type: 'assistantPreferenceUpsert'; preference: AssistantPreference }
  | { type: 'assistantPreferenceRemove'; id: string }
  // --- cartões e parcelamentos ---
  | { type: 'addCard'; card: CreditCard }
  | { type: 'updateCard'; id: string; patch: Partial<CreditCard> }
  | { type: 'removeCard'; id: string }
  | { type: 'addPlan'; plan: InstallmentPlan; installments: Installment[]; cashInflow?: Transaction }
  | { type: 'updatePlan'; id: string; patch: Partial<InstallmentPlan> }
  /** Editar pela tela: texto sempre; valor/parcelas/vencimento/cartão só sem parcela paga. */
  | { type: 'editPlan'; id: string; patch: Partial<Pick<InstallmentPlan, 'description' | 'categoryId' | 'source' | 'note' | 'totalAmount' | 'installmentCount' | 'firstDueDate' | 'cardId'>> }
  /** Remove o plano e TODAS as suas parcelas (histórico incluído). */
  | { type: 'removePlan'; id: string; legacyReceiptId?: string }
  /** Cancela apenas as parcelas ainda não pagas — preserva o histórico. */
  | { type: 'cancelFutureInstallments'; planId: string }
  | { type: 'payInstallment'; id: string; paidAt: string; paidTime?: string; paidAmount?: number }
  | { type: 'partialPayInstallment'; id: string; amount: number; paidAt: string; paidTime?: string }
  | { type: 'payInstallments'; planId: string; ids: string[]; paidAt: string; completePlan?: boolean }
  | { type: 'unpayInstallment'; id: string }
  | { type: 'updateInstallment'; id: string; patch: Partial<Installment> }
  | { type: 'addCardPayment'; payment: CardPayment; settleInstallmentIds: string[] }
  | { type: 'removeCardPayment'; id: string }
  | { type: 'addCardCharge'; charge: RecurringCardCharge }
  | { type: 'updateCardCharge'; id: string; patch: Partial<RecurringCardCharge> }
  | { type: 'removeCardCharge'; id: string }
  /**
   * Lote confirmado do assistente. É UMA action só de propósito: aplicar as
   * ações em dispatches separados devolveria o mesmo estado antigo para todas.
   */
  | { type: 'assistantBatch'; items: BatchItem[]; source: Transaction['source']; batchId: string;
      engine?: AssistantJournalEntry['engine']; messageId?: string; stamp?: string }
  | { type: 'chat'; msg: ChatMessage }
  | { type: 'chatUpdateProposal'; id: string; proposal: ProposedAction[] }
  | { type: 'chatClearClarification'; id: string }
  | { type: 'chatResolve'; id: string }
  | { type: 'chatClear' }
  | { type: 'clearActivity' }
  | { type: 'loadDemo' }
  | { type: 'reset' }

function withInstallmentProgress(s: AppState, installments: Installment[], plan: InstallmentPlan): AppState {
  const progress = planProgress({ ...s, installments }, plan)
  const status = progress.remainingCount ? 'active'
    : progress.installments.some(i => i.status !== 'cancelled') ? 'settled' : 'cancelled'
  return { ...s, installments, installmentPlans: s.installmentPlans.map(p => p.id === plan.id && p.status !== status
    ? { ...p, status } : p) }
}

function saveById<T extends { id: string }>(current: T[], item: T): T[] {
  return current.some(entry => entry.id === item.id)
    ? current.map(entry => entry.id === item.id ? item : entry)
    : [...current, item]
}

/**
 * Entrada de sinal (chat, "Entrou dinheiro" ou agenda) fica ligada ao próximo
 * horário da cliente. É feito depois de qualquer ação que crie entrada ou
 * horário, para valer igual em todos os caminhos.
 */
export function reducer(s: AppState, a: Action): AppState {
  const next = baseReducer(s, a)
  return next !== s && (a.type === 'addTx' || a.type === 'assistantBatch' || a.type === 'saveBusinessAppointment') ? linkDeposits(next) : next
}

function baseReducer(s: AppState, a: Action): AppState {
  switch (a.type) {
    // Backup antigo (sem cartões/parcelas) precisa ser normalizado, senão o app quebra.
    case 'hydrate': return hydrateForTest(a.state)
    case 'settings': {
      const stamp = a.patch.balanceAsOf
      const balanceAsOf = stamp?.includes('T')
        ? `${stamp.slice(0, 11)}${nextCashEventTime(s, stamp.slice(0, 10), stamp.slice(11))}`
        : stamp
      const settings = { ...s.settings, ...a.patch, ...(a.patch.monthlyProfitTarget !== undefined ? {monthlyTargetConfirmed:true} : {}), ...(stamp ? { balanceAsOf } : {}) }
      const categories = a.patch.profile && isBusiness(settings) ? mergeDefaultCategories(s.categories, settings) : s.categories
      return { ...s, settings, categories }
    }
    case 'assistantPreferenceUpsert': {
      if (!isSafePreference(a.preference)) return s
      return { ...s, assistantPreferences: mergePreferenceLists(s.assistantPreferences || [], [a.preference]) }
    }
    case 'assistantPreferenceRemove': return { ...s, assistantPreferences: (s.assistantPreferences || []).filter(p => p.id !== a.id) }
    case 'saveBusinessClient':
      return businessClientError(s, a.client) ? s : { ...s, businessClients: saveById(s.businessClients || [], a.client) }
    case 'saveBusinessAppointment':
      return businessAppointmentError(s, a.appointment) ? s
        : { ...s, businessAppointments: saveById(s.businessAppointments || [], a.appointment) }
    case 'addTx': {
      if (a.tx.businessAppointmentId) {
        const appointment=s.businessAppointments?.find(x=>x.id===a.tx.businessAppointmentId)
        if (!isBusiness(s.settings) || appointment?.status!=='completed' ||
          appointment.clientId!==a.tx.businessClientId || a.tx.type!=='income' || !Number.isFinite(a.tx.amount) || a.tx.amount<=0 ||
          s.transactions.some(t=>t.businessAppointmentId===appointment.id)) return s
      }
      if (!validPaymentDate(a.tx.date)) return s
      return { ...s, transactions: [{ ...a.tx,
        time: a.tx.time ? nextCashEventTime(s, a.tx.date, a.tx.time) : a.tx.time }, ...s.transactions] }
    }
    case 'editTx': {
      const alvo = s.transactions.find(t => t.id === a.id)
      if (!alvo || editBlockReason(s, alvo)) return s
      const p = a.patch
      if (p.amount !== undefined && !(Number.isFinite(p.amount) && p.amount > 0)) return s
      if (p.date !== undefined && !isCalendarDate(p.date)) return s
      if (p.category !== undefined) {
        const cat = s.categories.find(c => c.id === p.category)
        const esperado = alvo.type === 'income' ? 'income' : 'expense'
        if (!cat || (alvo.type !== 'saving' && cat.type !== esperado)) return s
      }
      const limpo = (v?: string) => (v ?? '').trim() || undefined
      const novo: Transaction = {
        ...alvo, ...p,
        ...(p.amount !== undefined ? { amount: Math.round(p.amount * 100) / 100 } : {}),
        ...('description' in p ? { description: limpo(p.description) } : {}),
        ...('origin' in p ? { origin: limpo(p.origin) } : {}),
        ...('note' in p ? { note: limpo(p.note) } : {}),
      }
      return { ...s, transactions: s.transactions.map(t => t.id === alvo.id ? novo : t) }
    }
    case 'removeTx': {
      const removed = s.transactions.find(t => t.id === a.id)
      if (!removed) return s
      if (financingForTransaction(s, removed)) return s
      const transactions = s.transactions.filter(t => t.id !== a.id)
      const fuel = linkedFuelRecord(s, removed)
      const fuelRecords = fuel ? s.fuelRecords.filter(f => f.id !== fuel.id) : s.fuelRecords
      const link = transactionOccurrence(s, removed)
      if (!link?.record) return { ...s, transactions, fuelRecords }
      const remaining = transactions.find(t => t.recurringId === link.recurringId && t.occurrenceDate === link.date)
      const recurring = s.recurring.map(r => r.id !== link.recurringId ? r : {
        ...r, occurrences: remaining
          ? r.occurrences?.map(o => o === link.record ? { ...o, txId: remaining.id, amount: remaining.amount } : o)
          : r.occurrences?.filter(o => o !== link.record),
      })
      return { ...s, transactions, recurring, fuelRecords }
    }
    case 'restoreTx': {
      if (s.transactions.some(t => t.id === a.tx.id || (a.tx.businessAppointmentId && t.businessAppointmentId===a.tx.businessAppointmentId))) return s
      const link = a.occurrence
      const rec = link && s.recurring.find(r => r.id === link.recurringId)
      if (link && (rec?.occurrences?.some(o => o.date === link.date)
        || s.transactions.some(t => t.recurringId === link.recurringId && t.occurrenceDate === link.date))) return s
      const record = link?.record
      const recurring = record && rec ? s.recurring.map(r => r === rec
        ? { ...r, occurrences: [...(r.occurrences || []), record] } : r) : s.recurring
      const fuelRecords = a.fuel && !s.fuelRecords.some(f => f.id === a.fuel!.id) ? [a.fuel, ...s.fuelRecords] : s.fuelRecords
      return { ...s, transactions: [a.tx, ...s.transactions], recurring, fuelRecords }
    }
    case 'addWork': {
      const date = a.w.date || todayISO()
      const existing = s.workSessions.find(w => w.date === date)
      if (existing) {
        return {
          ...s,
          workSessions: s.workSessions.map(w => w.date === date
            ? { ...w, km: w.km + (a.w.km || 0), trips: w.trips + (a.w.trips || 0), hours: w.hours + (a.w.hours || 0) }
            : w),
        }
      }
      return {
        ...s,
        workSessions: [{ id: uid(), date, km: a.w.km || 0, trips: a.w.trips || 0, hours: a.w.hours || 0 }, ...s.workSessions],
      }
    }
    case 'addFuel': {
      const v = a.f.odometer && a.f.odometer > (s.vehicle?.odometer || 0)
        ? { ...(s.vehicle || { brand: '', model: 'Meu veículo', odometer: 0 }), odometer: a.f.odometer }
        : s.vehicle
      return { ...s, fuelRecords: [a.f, ...s.fuelRecords], vehicle: v }
    }
    case 'setVehicle': return { ...s, vehicle: a.v }
    case 'addMaintenance': return { ...s, maintenance: [a.m, ...s.maintenance.filter(m => m.name !== a.m.name)] }
    case 'removeMaintenance': return { ...s, maintenance: s.maintenance.filter(m => m.id !== a.id) }
    case 'saveVehicleDoc': return validVehicleDoc(a.doc) ? { ...s, vehicleDocs: saveById(s.vehicleDocs || [], a.doc) } : s
    case 'removeVehicleDoc': return { ...s, vehicleDocs: (s.vehicleDocs || []).filter(d => d.id !== a.id) }
    case 'saveDebt': return validDebt(a.debt) ? { ...s, debts: saveById(s.debts || [], a.debt) } : s
    case 'saveProperty': return validProperty(a.property) ? { ...s, properties: saveById(s.properties || [], a.property) } : s
    case 'removeProperty': return { ...s, properties: (s.properties || []).filter(p => p.id !== a.id) }
    case 'saveInvestment': return validInvestment(a.investment) ? { ...s, investments: saveById(s.investments || [], a.investment) } : s
    case 'removeInvestment': return { ...s, investments: (s.investments || []).filter(i => i.id !== a.id) }
    case 'removeDebt': return { ...s, debts: (s.debts || []).filter(d => d.id !== a.id) }
    case 'payDebt': {
      // Pagar a parcela: a dívida diminui e a saída de caixa vira despesa, no
      // MESMO estado (as duas coisas acontecem juntas ou nenhuma).
      const debt = (s.debts || []).find(d => d.id === a.id)
      if (!debt || debt.closedAt || !(a.amount > 0) || a.amount > debt.balance + 0.009 || !validPaymentDate(a.date)) return s
      const balance = Math.round((debt.balance - a.amount) * 100) / 100
      const updated: Debt = { ...debt, balance: Math.max(balance, 0),
        payments: [...(debt.payments || []), { id: uid(), date: a.date, amount: a.amount, txId: a.txId }],
        ...(balance <= 0.009 ? { closedAt: a.date } : {}) }
      const tx: Transaction = { id: a.txId, type: 'expense', amount: a.amount, category: 'outros-out',
        description: `Parcela: ${debt.name}`.slice(0, 120), date: a.date, time: nowPaymentTime(), source: 'manual' }
      return { ...s, debts: saveById(s.debts || [], updated), transactions: [tx, ...s.transactions] }
    }
    case 'undoDebtPayment': {
      const debt = (s.debts || []).find(d => d.id === a.id)
      const payment = debt?.payments?.find(p => p.id === a.paymentId)
      if (!debt || !payment) return s
      const updated: Debt = { ...debt, balance: Math.round((debt.balance + payment.amount) * 100) / 100,
        payments: debt.payments!.filter(p => p.id !== payment.id), closedAt: undefined }
      // Desfazer um abatimento devolve o valor ao outro lado também.
      const rec = payment.offsetReceivableId ? (s.receivables || []).find(r => r.id === payment.offsetReceivableId) : undefined
      return { ...s, debts: saveById(s.debts || [], updated),
        // Quitado pelo abatimento, ele guardou o valor e só ganhou a data: volta a
        // ficar em aberto. Em parte, o valor abatido volta a ser devido.
        ...(rec ? { receivables: saveById(s.receivables || [], rec.receivedAt
          ? { ...rec, receivedAt: undefined }
          : { ...rec, amount: Math.round((rec.amount + payment.amount) * 100) / 100 }) } : {}),
        transactions: payment.txId ? s.transactions.filter(t => t.id !== payment.txId) : s.transactions }
    }
    case 'offsetDebt': {
      const debt = (s.debts || []).find(d => d.id === a.debtId)
      const rec = (s.receivables || []).find(r => r.id === a.receivableId)
      if (!debt || debt.closedAt || !rec || rec.receivedAt || !(a.amount > 0)) return s
      const valor = Math.round(Math.min(a.amount, debt.balance, rec.amount) * 100) / 100
      if (!(valor > 0)) return s
      const saldoDivida = Math.round((debt.balance - valor) * 100) / 100
      const saldoRec = Math.round((rec.amount - valor) * 100) / 100
      const novaDivida: Debt = { ...debt, balance: Math.max(saldoDivida, 0),
        payments: [...(debt.payments || []), { id: uid(), date: a.date, amount: valor, offsetReceivableId: rec.id }],
        ...(saldoDivida <= 0.009 ? { closedAt: a.date } : {}) }
      // Quem me deve guarda só o que ainda falta; zerado, conta como recebido.
      const novoRec = saldoRec <= 0.009 ? { ...rec, receivedAt: a.date } : { ...rec, amount: saldoRec }
      return { ...s, debts: saveById(s.debts || [], novaDivida), receivables: saveById(s.receivables || [], novoRec) }
    }
    case 'saveReceivable': return validReceivable(a.receivable) ? { ...s, receivables: saveById(s.receivables || [], a.receivable) } : s
    case 'removeReceivable': return { ...s, receivables: (s.receivables || []).filter(r => r.id !== a.id) }
    case 'addGoal': return { ...s, goals: [a.g, ...s.goals] }
    case 'updateGoal': return { ...s, goals: s.goals.map(g => g.id === a.id ? { ...g, ...a.patch } : g) }
    case 'removeGoal': return { ...s, goals: s.goals.filter(g => g.id !== a.id) }
    case 'addDeficit': return { ...s, deficits: [a.d, ...s.deficits], dismissedDeficitDates: [...s.dismissedDeficitDates, a.d.date] }
    case 'dismissDeficit': return { ...s, dismissedDeficitDates: [...s.dismissedDeficitDates, a.date] }
    case 'payDeficits': {
      let left = a.amount
      const deficits = s.deficits.map(d => {
        if (d.ignored || d.remaining <= 0 || left <= 0) return d
        const pay = Math.min(d.remaining, left); left -= pay
        const remaining = d.remaining - pay
        return { ...d, remaining, perDay: d.daysLeft > 0 ? remaining / d.daysLeft : remaining }
      })
      return { ...s, deficits }
    }
    case 'addRecurring': return { ...s, recurring: [a.r, ...s.recurring] }
    case 'removeRecurring': return { ...s, recurring: s.recurring.filter(r => r.id !== a.id) }
    case 'addBudget': return { ...s, budgets: [a.b, ...s.budgets.filter(b => b.category !== a.b.category)] }
    case 'removeBudget': return { ...s, budgets: s.budgets.filter(b => b.id !== a.id) }
    case 'addCategory': return { ...s, categories: [...s.categories, a.c] }
    case 'updateCategory':
      return { ...s, categories: s.categories.map(c => c.id === a.id && c.custom ? { ...c, salon: a.patch.salon } : c) }
    case 'archiveCategory':
      return { ...s, categories: s.categories.map(c => c.id === a.id ? { ...c, archived: a.archived } : c) }
    case 'updateRecurring':
      return { ...s, recurring: s.recurring.map(r => r.id === a.id ? { ...r, ...a.patch } : r) }
    case 'confirmRecurring':
      return applyRecurringConfirmation(s, a).state
    case 'resolveOccurrence':
      if (a.occurrence.status === 'skipped') {
        const rec = s.recurring.find(r => r.id === a.recurringId)
        if (!rec) return s
        const occurrence = recurringOccurrenceState(s, rec, a.occurrence.date, todayISO())
        if (occurrence.resolved || occurrence.futurePaymentDate) return s
      }
      // Chave única recurringId + date: reconfirmar a mesma ocorrência substitui
      // o registro em vez de criar um segundo.
      return {
        ...s,
        recurring: s.recurring.map(r => r.id !== a.recurringId ? r : {
          ...r,
          snoozeUntil: undefined,
          occurrences: [...(r.occurrences || []).filter(o => o.date !== a.occurrence.date), a.occurrence],
        }),
      }
    case 'mergeState': {
      // Importação "Mesclar": junta sem apagar, deduplicando por id (14.10).
      const byId = <T extends { id: string }>(cur: T[], inc?: T[]) => {
        const seen = new Set(cur.map(x => x.id))
        const added = savedObjects<T>(inc).filter(x => typeof x.id === 'string' && x.id.trim() && !seen.has(x.id))
        return added.length ? [...cur, ...added] : cur
      }
      const settings = { ...s.settings, ...a.state.settings, ...(a.state.settings?.monthlyProfitTarget!==undefined?{monthlyTargetConfirmed:a.state.settings.monthlyTargetConfirmed===true}:{}), workPreferences:normalizeWorkPreferences(a.state.settings?.workPreferences ?? s.settings.workPreferences), profile: normalizeProfile(a.state.settings?.profile ?? s.settings.profile) }
      const categories = byId(s.categories, a.state.categories)
      return {
        ...s,
        settings,
        transactions: byId(s.transactions, a.state.transactions),
        ...(a.state.businessClients && {
          businessClients: byId(s.businessClients || [], savedObjects<BusinessClient>(a.state.businessClients).filter(validBusinessClient)),
        }),
        ...(a.state.businessAppointments && {
          businessAppointments: byId(s.businessAppointments || [], savedObjects<BusinessAppointment>(a.state.businessAppointments).filter(validBusinessAppointment)),
        }),
        categories: isBusiness(settings) ? mergeDefaultCategories(categories, settings) : categories,
        workSessions: byId(s.workSessions, a.state.workSessions),
        fuelRecords: byId(s.fuelRecords, a.state.fuelRecords),
        maintenance: byId(s.maintenance, a.state.maintenance),
        ...(a.state.vehicleDocs && { vehicleDocs: byId(s.vehicleDocs || [], savedObjects<VehicleDoc>(a.state.vehicleDocs).filter(validVehicleDoc)) }),
        ...(a.state.debts && { debts: byId(s.debts || [], savedObjects<Debt>(a.state.debts).filter(validDebt)) }),
        ...(a.state.receivables && { receivables: byId(s.receivables || [], savedObjects<Receivable>(a.state.receivables).filter(validReceivable)) }),
        ...(a.state.properties && { properties: byId(s.properties || [], savedObjects<Property>(a.state.properties).filter(validProperty)) }),
        ...(a.state.investments && { investments: byId(s.investments || [], savedObjects<Investment>(a.state.investments).filter(validInvestment)) }),
        goals: byId(s.goals, a.state.goals),
        deficits: byId(s.deficits, a.state.deficits),
        recurring: byId(s.recurring, a.state.recurring),
        budgets: byId(s.budgets, a.state.budgets),
        vehicle: s.vehicle || a.state.vehicle || null,
        cards: byId(s.cards, a.state.cards),
        installmentPlans: byId(s.installmentPlans, a.state.installmentPlans),
        installments: byId(s.installments, a.state.installments),
        cardPayments: byId(s.cardPayments, a.state.cardPayments),
        cardCharges: byId(s.cardCharges, a.state.cardCharges),
        assistantPreferences: mergePreferenceLists(s.assistantPreferences || [], a.state.assistantPreferences),
        // O journal do backup NÃO é mesclado de propósito: as operações dele
        // descrevem um estado que não é este. Desfazer um lote apoiado em
        // retratos de outra base seria exatamente o chute que o journal existe
        // para impedir. Fica só o desta base.
        assistantJournal: s.assistantJournal || [],
      }
    }
    // ---------- cartões e parcelamentos ----------
    case 'addCard': return { ...s, cards: [...s.cards, a.card] }
    case 'updateCard': return { ...s, cards: s.cards.map(c => c.id === a.id ? { ...c, ...a.patch } : c) }
    case 'removeCard': {
      // O cartão some, mas os parcelamentos continuam existindo (viram "sem cartão")
      // para não apagar dívida real do usuário sem que ele peça.
      return {
        ...s,
        cards: s.cards.filter(c => c.id !== a.id),
        installmentPlans: s.installmentPlans.map(p => p.cardId === a.id ? { ...p, cardId: undefined } : p),
        cardCharges: s.cardCharges.filter(c => c.cardId !== a.id),
        cardPayments: s.cardPayments.filter(p => p.cardId !== a.id),
      }
    }
    case 'addPlan': {
      if (!validPaymentDate(a.plan.purchaseDate) || !validPaymentDate(a.plan.firstDueDate, a.plan.firstDueDate)
        || s.installmentPlans.some(plan => plan.id === a.plan.id)) return s
      const inflow = a.cashInflow
      if (a.plan.operationType === 'financed-cash-inflow') {
        if (!inflow || inflow.type !== 'financed-cash-inflow' || inflow.date !== a.plan.purchaseDate
          || s.transactions.some(tx => tx.id === inflow.id)
          || inflow.amount !== a.plan.netReceived || !(inflow.amount > 0) || inflow.amount > a.plan.totalAmount) return s
      } else if (inflow) return s
      const transactions = inflow ? [{ ...inflow,
        financedPlanId: a.plan.id,
        time: inflow.time ? nextCashEventTime(s, inflow.date, inflow.time) : undefined }, ...s.transactions] : s.transactions
      return { ...s, transactions, installmentPlans: [a.plan, ...s.installmentPlans], installments: [...s.installments, ...a.installments] }
    }
    case 'editPlan': {
      const plan = s.installmentPlans.find(p => p.id === a.id)
      if (!plan) return s
      const { totalAmount, installmentCount, firstDueDate, cardId, ...texto } = a.patch
      const estrutura = totalAmount !== undefined || installmentCount !== undefined || firstDueDate !== undefined || cardId !== undefined
      if (!estrutura) return { ...s, installmentPlans: s.installmentPlans.map(p => p.id === plan.id ? { ...p, ...texto } : p) }
      if (!planStructureEditable(s, plan)) return s
      const novo: InstallmentPlan = { ...plan, ...texto,
        ...(totalAmount !== undefined ? { totalAmount: Math.round(totalAmount * 100) / 100, principalAmount: undefined, interestAmount: undefined } : {}),
        ...(installmentCount !== undefined ? { installmentCount } : {}),
        ...(firstDueDate !== undefined ? { firstDueDate } : {}),
        ...(cardId !== undefined ? { cardId: cardId || undefined, operationType: cardId ? 'card-purchase' as const : 'standalone' as const } : {}) }
      if (!(novo.totalAmount > 0) || !(novo.installmentCount >= 1 && novo.installmentCount <= 120) || !isCalendarDate(novo.firstDueDate)) return s
      return { ...s,
        installmentPlans: s.installmentPlans.map(p => p.id === plan.id ? novo : p),
        installments: [...s.installments.filter(i => i.planId !== plan.id), ...buildInstallments(novo, uid)] }
    }
    case 'updatePlan':
      return { ...s, installmentPlans: s.installmentPlans.map(p => p.id === a.id ? { ...p, ...a.patch } : p) }
    case 'removePlan': {
      const plan = s.installmentPlans.find(p => p.id === a.id)
      if (!plan) return s
      const removal = checkPlanRemoval(s, plan, a.legacyReceiptId)
      if (removal.allowed === false) return s
      const receiptId = removal.receipt?.id
      return {
        ...s,
        installmentPlans: s.installmentPlans.filter(p => p.id !== a.id),
        installments: s.installments.filter(i => i.planId !== a.id),
        transactions: receiptId ? s.transactions.filter(t => t.id !== receiptId) : s.transactions,
      }
    }
    case 'cancelFutureInstallments': {
      const plan = s.installmentPlans.find(p => p.id === a.planId)
      if (!plan) return s
      const eligible = new Set(futureInstallmentsToCancel(s, plan).map(i => i.id))
      if (!eligible.size) return s
      const installments = s.installments.map(i => i.planId === plan.id && eligible.has(i.id)
        ? { ...i, status: 'cancelled' as const } : i)
      return withInstallmentProgress(s, installments, plan)
    }
    case 'payInstallment':
    case 'partialPayInstallment': {
      if (!validPaymentDate(a.paidAt)) return s
      const i = s.installments.find(i => i.id === a.id)
      const plan = i && s.installmentPlans.find(p => p.id === i.planId)
      if (!i || !plan || !canPayInstallment(s, i)) return s
      const remaining = installmentRemaining(s, i)
      const previous = Math.round((i.amount - remaining) * 100) / 100
      const requested = a.type === 'partialPayInstallment' ? a.amount : (a.paidAmount ?? i.amount) - previous
      const amount = Math.round(requested * 100) / 100
      if (!(amount > 0 && amount <= remaining) || (a.type === 'partialPayInstallment' && amount === remaining)) return s
      const history = i.directPayments?.length ? i.directPayments
        : i.paidAt && validPaymentDate(i.paidAt) && previous > 0 ? [{ amount: previous, date: i.paidAt }] : []
      const time = a.paidTime || (a.paidAt === todayISO() ? nowPaymentTime() : undefined)
      const paidTime = time ? nextCashEventTime(s, a.paidAt, time) : undefined
      const paidAt = i.paidAt && validPaymentDate(i.paidAt) && i.paidAt > a.paidAt ? i.paidAt : a.paidAt
      const installment: Installment = { ...i, status: amount === remaining ? 'paid' : 'pending', paidAt,
        paidAmount: Math.round((previous + amount) * 100) / 100, paidVia: 'direct',
        directPayments: [...history, { amount, date: a.paidAt, time: paidTime }] }
      return withInstallmentProgress(s, s.installments.map(other => other === i ? installment : other), plan)
    }
    case 'payInstallments': {
      const plan = s.installmentPlans.find(p => p.id === a.planId)
      if (!plan || !a.ids.length) return s
      let updated = s
      for (const id of a.ids) {
        if (!updated.installments.some(i => i.id === id && i.planId === plan.id)) return s
        const next = baseReducer(updated, { type: 'payInstallment', id, paidAt: a.paidAt })
        if (next === updated) return s
        updated = next
      }
      return a.completePlan && planProgress(updated, plan).remainingCount ? s : updated
    }
    case 'unpayInstallment': {
      // Uma fatura paga é um registro separado. Reabrir apenas a parcela
      // removeria o crédito direto mas deixaria o pagamento da fatura intacto.
      const installment = s.installments.find(i => i.id === a.id)
      const plan = installment && s.installmentPlans.find(p => p.id === installment.planId)
      if (!installment || !plan || plan.status === 'cancelled' || installment.status === 'cancelled'
        || installment.paidVia === 'invoice' || installmentLinkedToCardPayment(s, installment)) return s
      const installments = s.installments.map(i => i === installment
        ? { ...i, status: 'pending' as const, paidAt: undefined, paidAmount: undefined, paidVia: undefined, directPayments: undefined } : i)
      return withInstallmentProgress(s, installments, plan)
    }
    case 'updateInstallment':
      return { ...s, installments: s.installments.map(i => i.id === a.id ? { ...i, ...a.patch } : i) }
    case 'addCardPayment': {
      if (!validPaymentDate(a.payment.paymentDate)) return s
      if (s.cardPayments.some(p => p.id === a.payment.id)) return s
      const card = s.cards.find(c => c.id === a.payment.cardId)
      if (card && futureInvoicePaymentDate(s, card, a.payment.referenceMonth)) return s
      // Quitar a fatura marca as parcelas dela como pagas — a despesa já foi
      // contada como parcela, o pagamento NÃO cria despesa nova.
      const settle = new Set(a.settleInstallmentIds.filter(id => {
        const installment = s.installments.find(i => i.id === id)
        return !!installment && directInstallmentPaidAmount(s, installment) < installment.amount - 0.009
      }))
      return {
        ...s,
        cardPayments: [{ ...a.payment,
          paymentTime: a.payment.paymentTime
            ? nextCashEventTime(s, a.payment.paymentDate, a.payment.paymentTime)
            : undefined,
          settledInstallmentIds: [...settle] }, ...s.cardPayments],
        installments: settle.size
          ? s.installments.map(i => settle.has(i.id)
            ? directInstallmentPaidAmount(s, i) > 0
              ? { ...i, status: 'paid' as const, paidVia: 'direct' as const }
              : { ...i, status: 'paid' as const,
                paidAt: a.payment.paymentDate, paidAmount: i.amount, paidVia: 'invoice' as const }
            : i)
          : s.installments,
        // O saldo NÃO é alterado aqui: ele é derivado em currentBalance(), que já
        // desconta os pagamentos com `fromBalance`. Mexer nos dois lugares contaria duas vezes.
      }
    }
    case 'removeCardPayment': {
      const payment = s.cardPayments.find(p => p.id === a.id)
      if (!payment) return s
      // Sem os IDs quitados não é possível reabrir a parcela certa. Não
      // removemos só o dinheiro e deixamos a dívida falsamente como paga.
      if (payment.settledInstallmentIds === undefined) return s
      const cardPayments = s.cardPayments.filter(p => p.id !== a.id)
      const card = s.cards.find(c => c.id === payment.cardId)
      // Um parcial antigo pode ter permitido que a fatura posterior quitasse
      // parcelas sem registrar qual parte daquele parcial cabia a cada uma.
      // Removê-lo deixaria parcelas "paid" com saldo pendente. Sem proveniência
      // para redistribuir o restante, exigir reconciliação em vez de inventar.
      if (card && cardPayments.some(p => p.cardId === payment.cardId
        && p.referenceMonth === payment.referenceMonth && p.settledInstallmentIds?.length)
        && cardInvoice({ ...s, cardPayments }, card, payment.referenceMonth).pending > 0.009) return s
      const reopened = new Set<string>()
      const installments = s.installments.map(i => {
        if (!payment.settledInstallmentIds!.includes(i.id)
          || cardPayments.some(p => p.settledInstallmentIds?.includes(i.id))) return i
        const direct = directInstallmentPaidAmount(s, i)
        if (direct >= i.amount - 0.009) return i
        reopened.add(i.planId)
        if (direct > 0) return { ...i, status: 'pending' as const, paidVia: 'direct' as const }
        return { ...i, status: 'pending' as const, paidAt: undefined,
          paidAmount: undefined, paidVia: undefined, directPayments: undefined }
      })
      return { ...s, cardPayments, installments,
        installmentPlans: reopened.size ? s.installmentPlans.map(p => reopened.has(p.id) && p.status === 'settled'
          ? { ...p, status: 'active' as const } : p) : s.installmentPlans }
    }
    case 'addCardCharge': return { ...s, cardCharges: [a.charge, ...s.cardCharges] }
    case 'updateCardCharge':
      return { ...s, cardCharges: s.cardCharges.map(c => c.id === a.id ? { ...c, ...a.patch } : c) }
    case 'removeCardCharge': {
      const removedAt = todayISO()
      const charge = s.cardCharges.find(c => c.id === a.id)
      const card = charge ? s.cards.find(c => c.id === charge.cardId) : undefined
      // A cobrança feita antes do fechamento pertence à fatura cujo vencimento
      // pode cair no mês seguinte. Encerrar no dia da remoção apagaria justamente
      // essa fatura corrente; por isso preservamos até o vencimento calculado dela.
      const archiveThrough = card ? currentInvoice(s, card).dueDate : removedAt
      return {
        ...s,
        // Remoção lógica: a recorrência para hoje, some da lista ativa e continua
        // disponível para reconstruir faturas anteriores. O campo opcional mantém
        // compatibilidade com backups que já existiam.
        cardCharges: s.cardCharges.map(c => c.id === a.id
          ? {
              ...c,
              active: true,
              endDate: c.endDate && c.endDate < archiveThrough ? c.endDate : archiveThrough,
              removedAt,
            }
          : c),
      }
    }
    case 'assistantBatch': {
      // Atômico: `applyBatchPure` devolve o estado original quando qualquer
      // ação falha, então nunca sobra meio lote gravado.
      const out = applyBatchPure(s, a.items, {
        source: a.source, batchId: a.batchId, engine: a.engine, messageId: a.messageId, stamp: a.stamp,
      })
      return out.applied ? out.state : s
    }
    case 'chat': return { ...s, chat: [...s.chat, a.msg].slice(-200) }
    case 'chatUpdateProposal':
      return { ...s, chat: s.chat.map(m => (m.id === a.id ? { ...m, proposal: a.proposal } : m)) }
    case 'chatClearClarification':
      return { ...s, chat: s.chat.map(m => (m.id === a.id ? { ...m, clarification: undefined } : m)) }
    case 'chatResolve':
      return { ...s, chat: s.chat.map(m => m.id === a.id ? { ...m, pending: undefined, choices: undefined, proposal: undefined, clarification: undefined, preferenceProposal: undefined } : m) }
    case 'chatClear': return { ...s, chat: [] }
    case 'clearActivity':
      return {
        ...s,
        transactions: [],
        workSessions: [],
        fuelRecords: [],
        maintenance: [],
        deficits: [],
        chat: [],
        dismissedDeficitDates: [],
      }
    case 'loadDemo': {
      const demo = buildDemoData()
      return { ...s, ...demo, settings: { ...s.settings, demo: true } } as AppState
    }
    case 'reset': return { ...initialState, settings: { ...defaultSettings, onboarded: false } }
    default: return s
  }
}

interface StoreValue {
  state: AppState
  dispatch: React.Dispatch<Action>
  /**
   * Mensagem de falha ao GRAVAR no aparelho, ou `null`. Existe para que a tela
   * possa avisar: um app offline-first que para de salvar em silencio faz o
   * usuario registrar o dia inteiro achando que esta guardado.
   */
  storageError: string | null
}

const StoreCtx = createContext<StoreValue>({ state: initialState, dispatch: () => {}, storageError: null })

/**
 * Controle da gravação debounced. Precisa ser visível fora do provider porque o
 * reset tem que CANCELAR a gravação pendente do estado antigo — senão ela roda
 * 150ms depois e ressuscita tudo que acabou de ser apagado.
 */
let activeSave: ReturnType<typeof createDeferredSave<AppState>> | null = null

/**
 * ÚNICA operação de apagar tudo do app (item 38). Usada pelo botão das
 * Configurações e pelo comando confirmado da IA — os dois caminhos precisam ser
 * exatamente o mesmo, senão um apaga e o outro não.
 *
 * Ordem importa:
 * 1. cancela a gravação pendente do estado ANTIGO;
 * 2. remove imediatamente SÓ a chave do AssistFin (nunca `localStorage.clear()`,
 *    que apagaria dados de outros apps do mesmo domínio);
 * 3. restaura o estado inicial completo, o que devolve o usuário ao onboarding.
 * Com a chave já removida, um reload em qualquer instante encontra o app limpo.
 */
export function resetAllData(dispatch: React.Dispatch<Action>) {
  activeSave?.cancel()
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* storage indisponível */ }
  dispatch({ type: 'reset' })
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [loaded] = useState(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        return { state: hydrateForTest(parsed), legacyProfile: isLegacyBusinessProfile(parsed?.settings?.profile) }
      }
    } catch { /* estado corrompido → começa limpo */ }
    return { state: initialState, legacyProfile: false }
  })
  const [state, dispatch] = useReducer(reducer, loaded.state)

  /**
   * Falha ao GRAVAR. O `getItem` sempre teve `try`; o `setItem` não tinha, e
   * ele roda dentro de um `setTimeout` — a exceção não passa por nenhum limite
   * de erro do React. Quando o armazenamento enche (cota do WebView), está
   * bloqueado (navegação privada, política do aparelho) ou o disco acabou, o
   * app continuava respondendo normalmente enquanto NADA era salvo. Num app
   * offline-first de dinheiro esse é o pior desfecho possível: o usuário
   * registra o dia inteiro achando que está guardado.
   */
  const [storageError, setStorageError] = useState<string | null>(null)

  const save = useMemo(() => createDeferredSave<AppState>((snapshot) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
      setStorageError(prev => (prev ? null : prev))
    } catch (e: any) {
      const cheio = e?.name === 'QuotaExceededError' || e?.code === 22 || e?.code === 1014
      setStorageError(cheio
        ? 'O armazenamento do aparelho está cheio: os últimos registros NÃO foram salvos. Exporte um backup e apague o que não precisar mais.'
        : 'Não estou conseguindo salvar neste aparelho: os últimos registros podem se perder ao fechar o app. Exporte um backup por segurança.')
    }
  }), [])

  // O snapshot já está atualizado antes de o browser poder recarregar. O
  // debounce permanece durante o uso, mas sair/ocultar a página descarrega a
  // gravação imediatamente; reset cancela a fila antes de remover a chave.
  useLayoutEffect(() => {
    if (!loaded.legacyProfile || state !== loaded.state) save.queue(state)
  }, [state, save, loaded])
  useLayoutEffect(() => {
    activeSave = save
    const onHidden = () => { if (document.visibilityState === 'hidden') save.flush() }
    window.addEventListener('pagehide', save.flush)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('pagehide', save.flush)
      document.removeEventListener('visibilitychange', onHidden)
      save.flush()
      if (activeSave === save) activeSave = null
    }
  }, [save])

  const value = useMemo(() => ({ state, dispatch, storageError }), [state, storageError])
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>
}

export const useStore = () => useContext(StoreCtx)

// ---------- Helpers de alto nível ----------

// Os resolvedores de referência e a aplicação das ações vivem em
// `src/assistant/execute.ts`, em forma PURA. O store apenas os expõe para quem
// já os importava daqui — nenhuma tela precisou mudar de import.
export { findCardByName, findGoalByName, findGoalByExactName } from '../assistant/execute'

/**
 * Aplica um LOTE de ações confirmadas do assistente, de forma atômica.
 *
 * Substitui o antigo `applyParsedAction` chamado em `forEach`: aquele passava o
 * MESMO estado para todas as ações (o React só reprocessa depois), então dois
 * depósitos na mesma meta se sobrescreviam e uma falha no meio deixava o lote
 * pela metade. Aqui o reducer aplica tudo em sequência, sobre o estado que a
 * ação anterior produziu, e só grava se o lote inteiro passar.
 *
 * Devolve o resultado POR AÇÃO — a interface consegue dizer exatamente o que
 * falhou e por quê, em vez de uma mensagem genérica para tudo.
 */
export function applyAssistantBatch(
  dispatch: React.Dispatch<Action>,
  state: AppState,
  items: BatchItem[],
  source: Transaction['source'] = 'ai',
  /** Auditoria: motor que produziu o lote e ID (nunca o texto) da mensagem. */
  meta: { engine?: AssistantJournalEntry['engine']; messageId?: string } = {},
): { results: ActionExecutionResult[]; applied: boolean; batchId: string } {
  const batchId = uid()
  const stamp = nowStamp()
  // Simulação antes de despachar: o resultado por ação vem daqui, e o reducer
  // repete exatamente o mesmo cálculo de forma determinística.
  const dry = applyBatchPure(state, items, { source, batchId, stamp, ...meta })
  if (dry.applied) dispatch({ type: 'assistantBatch', items, source, batchId, stamp, ...meta })
  return { results: dry.results, applied: dry.applied, batchId }
}

function applyRecurringConfirmation(state: AppState, command: ConfirmRecurring) {
  const date = command.stamp.slice(0, 10)
  return applyActionPure(state, command.action, command.id, {
    source: 'recurring', newId: () => command.id,
    now: { date, time: nextCashEventTime(state, date, command.stamp.slice(11)) },
  })
}

export function confirmRecurringPayment(
  dispatch: React.Dispatch<Action>, state: AppState, action: ConfirmRecurring['action'],
): ActionExecutionResult {
  const command: ConfirmRecurring = { type: 'confirmRecurring', action, id: uid(), stamp: nowStamp() }
  const { result } = applyRecurringConfirmation(state, command)
  if (result.ok) dispatch(command)
  return result
}

/**
 * Compatibilidade: aplica UMA ação. Mantida porque o reset tem caminho próprio
 * e alguns fluxos antigos ainda registram uma coisa de cada vez.
 */
export function applyParsedAction(
  dispatch: React.Dispatch<Action>,
  state: AppState,
  a: ParsedAction,
  source: Transaction['source'] = 'ai',
): boolean {
  if (a.kind === 'reset') {
    // Mesmo caminho do botão das Configurações — destrutivo, nunca em lote.
    resetAllData(dispatch)
    return true
  }
  return applyAssistantBatch(dispatch, state, [{ id: uid(), action: a }], source).applied
}
