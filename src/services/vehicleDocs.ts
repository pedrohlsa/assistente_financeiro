import type { AppState, VehicleDoc, VehicleDocKind } from '../models/types'
import { fromISO, isCalendarDate, todayISO } from '../utils/format'

// Documentos com data do veículo e do motorista: seguro, IPVA, licenciamento,
// CNH, vistoria e multas. São LEMBRETES: nada aqui mexe no saldo nem vira
// despesa sozinho (regra 18). A despesa só nasce quando o usuário marca
// "Paguei", com o valor e o dia que ele confirmar.

export const DOC_KIND_LABEL: Record<VehicleDocKind, string> = {
  seguro: 'Seguro', ipva: 'IPVA', licenciamento: 'Licenciamento', cnh: 'CNH',
  vistoria: 'Vistoria', multa: 'Multa', outro: 'Outro',
}

/** Tipos que se pagam: o botão "Paguei" só aparece neles. */
export const PAYABLE_KINDS: VehicleDocKind[] = ['seguro', 'ipva', 'licenciamento', 'multa', 'outro']

/** Antecedência do aviso, em dias. */
export const DOC_WARN_DAYS: Record<VehicleDocKind, number> = {
  seguro: 30, ipva: 15, licenciamento: 30, cnh: 30, vistoria: 15, multa: 10, outro: 15,
}

const KINDS = Object.keys(DOC_KIND_LABEL) as VehicleDocKind[]
const text = (v: unknown, max: number) => v === undefined || (typeof v === 'string' && v.length <= max)
const money = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v > 0)
const date = (v: unknown) => v === undefined || isCalendarDate(v)

/** Fronteira do backup e do formulário (regra 46): o que não passa é descartado. */
export function validVehicleDoc(d: unknown): d is VehicleDoc {
  if (!d || typeof d !== 'object') return false
  const x = d as Record<string, unknown>
  return typeof x.id === 'string' && !!x.id.trim() && x.id.length <= 100 &&
    KINDS.includes(x.kind as VehicleDocKind) &&
    typeof x.title === 'string' && !!x.title.trim() && x.title.length <= 80 &&
    isCalendarDate(x.dueDate) && date(x.appealUntil) && date(x.paidAt) && isCalendarDate(x.createdAt) &&
    money(x.amount) && money(x.franchise) &&
    text(x.insurer, 80) && text(x.policy, 60) && text(x.assistancePhone, 30) && text(x.notes, 300) &&
    (x.ear === undefined || typeof x.ear === 'boolean')
}

const daysUntil = (iso: string, today: string) =>
  Math.round((fromISO(iso).getTime() - fromISO(today).getTime()) / 86400000)

export type DocState = 'done' | 'expired' | 'soon' | 'ok'

export interface DocStatus {
  doc: VehicleDoc
  state: DocState
  /** Dias até o vencimento (negativo: venceu). */
  days: number
  /** Multa: dias até o fim do prazo de recurso, quando ainda corre. */
  appealDays?: number
  label: string
}

export function docStatus(doc: VehicleDoc, today = todayISO()): DocStatus {
  const days = daysUntil(doc.dueDate, today)
  const appealDays = doc.appealUntil && !doc.paidAt ? daysUntil(doc.appealUntil, today) : undefined
  const appealOpen = appealDays !== undefined && appealDays >= 0
  if (doc.paidAt) return { doc, state: 'done', days, label: 'Pago' }
  const validity = doc.kind === 'cnh' || doc.kind === 'vistoria'
  const venceu = validity ? 'Vencida' : 'Venceu'
  const label = days < 0 ? `${venceu} há ${-days} ${-days === 1 ? 'dia' : 'dias'}`
    : days === 0 ? (validity ? 'Vence hoje' : 'Vence hoje')
      : days === 1 ? 'Vence amanhã' : `Vence em ${days} dias`
  const soon = days <= DOC_WARN_DAYS[doc.kind] || (appealOpen && appealDays! <= 5)
  return { doc, state: days < 0 ? 'expired' : soon ? 'soon' : 'ok', days, appealDays: appealOpen ? appealDays : undefined, label }
}

/** Lista ordenada: vencidos primeiro, depois por data; pagos no fim. */
export function vehicleDocsStatus(state: AppState, today = todayISO()): DocStatus[] {
  const rank: Record<DocState, number> = { expired: 0, soon: 1, ok: 2, done: 3 }
  return (state.vehicleDocs || []).map(d => docStatus(d, today))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.doc.dueDate.localeCompare(b.doc.dueDate))
}

/** O que merece aviso agora: vencido, perto de vencer ou prazo de recurso acabando. */
export function docsNeedingAttention(state: AppState, today = todayISO()): DocStatus[] {
  return vehicleDocsStatus(state, today).filter(s => s.state === 'expired' || s.state === 'soon')
}
