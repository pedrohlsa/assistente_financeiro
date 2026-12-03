import { CreditCard as CardGlyph } from 'lucide-react'
import { Chip, ChipRow, Picker } from '../components/design'
import { DateField } from '../components/DateField'
import { sentenceCase } from '../utils/text'
// Cartões e Parcelamentos — visão geral, cartões, parcelamentos e projeções.
// Regra central: a compra vira dívida parcelada (InstallmentPlan) e só as
// PARCELAS entram no fluxo mensal. Pagar a fatura quita a dívida sem gerar
// despesa nova — ver services/cards.ts.
import React, { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { reducer, useStore } from '../store/store'
import { CreditCard, Installment, InstallmentPlan } from '../models/types'
import { fmtBRL, fmtDateShort, formatMoneyInput, isCalendarDate, nowPaymentTime, todayISO, toISO, fromISO, parseMoney, uid } from '../utils/format'
import { ConfirmDialog, EmptyState, MoneyInput, Progress, Sheet, useToast } from '../components/ui'
import {
  CardChargeForm, CardForm, CardPaymentForm, type CardPaymentMode, FinancedInflowForm, PurchaseForm, StandalonePlanForm,
} from '../components/cardForms'
import {
  canPayInstallment, cardInvoice, cardLimits, cardsOverview, checkPlanRemoval, commitmentTimeline, currentInvoice,
  planProgress, upcomingInvoices, planInstallments, splitInstallmentAmounts, installmentLinkedToCardPayment, installmentRemaining,
  futureInstallmentPaymentDate, futureInstallmentsToCancel, validPaymentDate, planStructureEditable,
} from '../services/cards'
import { monthlyProjections, hasProjectionData } from '../services/calc'
import { catById, profileCategories } from '../data/categories'
import { isBusiness, isDriver } from '../services/profile'

type Tab = 'overview' | 'cards' | 'plans' | 'projections'

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'cards', label: 'Cartões' },
  { id: 'plans', label: 'Parcelamentos' },
  { id: 'projections', label: 'Projeções' },
]

/** Fora do motorista, as abas com nome do dia a dia (regra 2: motorista igual). */
const TABS_SIMPLES: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Resumo' },
  { id: 'cards', label: 'Cartões' },
  { id: 'plans', label: 'Compras parceladas' },
  { id: 'projections', label: 'Próximos meses' },
]

/** Fora do motorista, nomes do dia a dia para a situação da fatura e das compras parceladas. */
const PALAVRA_SIMPLES: Record<string, string> = {
  'Parcialmente paga': 'Paga em parte', Quitados: 'Pagos', Ativos: 'Pagando', 'Maior saldo': 'Mais falta pagar',
  'Menor saldo': 'Menos falta pagar', 'Mais parcelas faltando': 'Mais parcelas faltando', Quitado: 'Pago', Ativo: 'Pagando',
}
const simplificar = (simples: boolean, texto: string) => (simples && PALAVRA_SIMPLES[texto]) || texto

const INVOICE_BADGE: Record<string, { label: string; cls: string }> = {
  aberta: { label: 'Aberta', cls: 'neutral' },
  fechada: { label: 'Fechada', cls: 'warn' },
  paga: { label: 'Paga', cls: 'pos' },
  parcial: { label: 'Parcialmente paga', cls: 'warn' },
  atrasada: { label: 'Atrasada', cls: 'neg' },
}

/** 'YYYY-MM' do mês seguinte. */
const mesSeguinte = (mk: string): string => {
  const [y, m] = mk.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

export default function Cards() {
  const { state } = useStore()
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>(() => isBusiness(state.settings) ? 'cards' : 'overview')
  const [cardOpen, setCardOpen] = useState(false)
  const [purchase, setPurchase] = useState<{ cardId?: string }>()
  const [financedOpen, setFinancedOpen] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [charge, setCharge] = useState<{ cardId: string }>()

  const ov = useMemo(() => cardsOverview(state), [state])
  const simples = !isDriver(state.settings)

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>{simples ? 'Cartões e compras parceladas' : 'Cartões e parcelamentos'}</h1>
      </div>

      <div className="chips" style={{ marginBottom: 14 }}>
        {(simples ? TABS_SIMPLES : TABS).map(t => (
          <button key={t.id} className={`chip ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </div>

      {tab === 'overview' && <Overview ov={ov} onAddCard={() => setCardOpen(true)} onAddPurchase={() => setPurchase({})} onAddFinanced={() => setFinancedOpen(true)} onAddPlan={() => setPlanOpen(true)} onSeePlans={() => setTab('plans')} />}
      {tab === 'cards' && <CardsTab onAddCard={() => setCardOpen(true)} onAddPurchase={cardId => setPurchase({ cardId })} onAddCharge={cardId => setCharge({ cardId })} />}
      {tab === 'plans' && <PlansTab ov={ov} onAddPurchase={() => setPurchase({})} onAddPlan={() => setPlanOpen(true)} />}
      {tab === 'projections' && <ProjectionsTab />}

      <Sheet open={cardOpen} onClose={() => setCardOpen(false)} title="Novo cartão"><CardForm onDone={() => setCardOpen(false)} /></Sheet>
      <Sheet open={!!purchase} onClose={() => setPurchase(undefined)} title="Compra no crédito">
        {purchase && <PurchaseForm defaultCardId={purchase.cardId} onDone={() => setPurchase(undefined)} />}
      </Sheet>
      <Sheet open={financedOpen} onClose={() => setFinancedOpen(false)} title={simples ? 'Dinheiro que peguei no cartão' : 'Entrada financiada pelo cartão'}><FinancedInflowForm onDone={() => setFinancedOpen(false)} /></Sheet>
      <Sheet open={planOpen} onClose={() => setPlanOpen(false)} title={simples ? 'Compra parcelada sem cartão' : 'Parcelamento sem cartão'}><StandalonePlanForm onDone={() => setPlanOpen(false)} /></Sheet>
      <Sheet open={!!charge} onClose={() => setCharge(undefined)} title="Assinatura no cartão">
        {charge && <CardChargeForm defaultCardId={charge.cardId} onDone={() => setCharge(undefined)} />}
      </Sheet>
    </div>
  )
}

// ---------------- VISÃO GERAL ----------------

function Overview({ ov, onAddCard, onAddPurchase, onAddFinanced, onAddPlan, onSeePlans }: {
  ov: ReturnType<typeof cardsOverview>
  onAddCard: () => void; onAddPurchase: () => void; onAddFinanced: () => void; onAddPlan: () => void; onSeePlans: () => void
}) {
  const { state } = useStore()
  const [showMath, setShowMath] = useState(false)
  const proj = useMemo(() => monthlyProjections(state, 2), [state])
  const thisMonth = proj[0]
  const driverMode = isDriver(state.settings)

  if (!ov.hasData) {
    return (
      <div className="card">
        <EmptyState
          scene="cartoes"
          text="Cadastre seu primeiro cartão para acompanhar faturas e parcelas futuras."
          cta="Cadastrar cartão"
          onCta={onAddCard}
        />
        <button className="btn btn-soft btn-block" onClick={onAddPlan}>{driverMode ? 'Registrar parcelamento sem cartão' : 'Compra parcelada no boleto ou carnê'}</button>
      </div>
    )
  }

  return (
    <>
      <div className="card">
        <h3 className="muted">{driverMode ? 'Faturas em aberto' : 'Faturas para pagar'}</h3>
        <div className="big-number" style={{ fontSize: '1.9rem' }}>{fmtBRL(ov.openInvoicesTotal)}</div>
        <div className="tiny">a pagar agora · próximas faturas somam {fmtBRL(ov.nextInvoicesTotal)}</div>
        <div className="grid-3" style={{ margin: '16px 0 4px' }}>
          <div><div className="tiny">Parcelas deste mês</div><div className="mono-num" style={{ fontWeight: 700 }}>{fmtBRL(ov.installmentsThisMonth)}</div></div>
          <div><div className="tiny">Próximo mês</div><div className="mono-num" style={{ fontWeight: 700 }}>{fmtBRL(ov.installmentsNextMonth)}</div></div>
          <div><div className="tiny">{driverMode ? 'Dívida parcelada' : 'Ainda falta pagar'}</div><div className="mono-num amount-neg" style={{ fontWeight: 700 }}>{fmtBRL(ov.totalDebt)}</div></div>
        </div>
      </div>

      {/* PARCELAMENTOS ATIVOS — resumo rápido (seção 8.1) */}
      <div className="card tappable" onClick={onSeePlans}>
        <div className="spread">
          <h3>{driverMode ? 'Parcelamentos ativos' : 'Compras parceladas'}</h3>
          <span className="muted">›</span>
        </div>
        {ov.activePlanCount === 0 ? (
          <p className="small muted" style={{ marginTop: 6 }}>Você ainda não possui parcelamentos ativos.</p>
        ) : (
          <div className="stack small" style={{ marginTop: 8, gap: 4 }}>
            <div className="spread"><span className="muted">{ov.activePlanCount} parcelamento(s) ativo(s)</span></div>
            <div className="spread"><span className="muted">Ainda a pagar</span><span className="mono-num" style={{ fontWeight: 700 }}>{fmtBRL(ov.totalDebt)}</span></div>
            <div className="spread"><span className="muted">Vence neste mês</span><span className="mono-num">{fmtBRL(ov.installmentsThisMonth)}</span></div>
            {ov.overdueCount > 0 && (
              <div className="spread"><span style={{ color: 'var(--danger)' }}>{ov.overdueCount} parcela(s) atrasada(s)</span><span className="mono-num amount-neg">{fmtBRL(ov.overdueAmount)}</span></div>
            )}
          </div>
        )}
      </div>

      {/* LIMITES */}
      {ov.totalLimit > 0 && (
        <div className="card">
          <h3 className="muted">Limite dos cartões</h3>
          <div className="stack small" style={{ marginTop: 8, gap: 4 }}>
            <div className="spread"><span className="muted">Limite total</span><span className="mono-num">{fmtBRL(ov.totalLimit)}</span></div>
            <div className="spread"><span className="muted">{driverMode ? 'Comprometido' : 'Usado'}</span><span className="mono-num amount-neg">{fmtBRL(ov.usedLimit)}</span></div>
            <div className="spread" style={{ fontWeight: 700 }}><span>Disponível</span><span className="mono-num amount-pos">{fmtBRL(ov.availableLimit)}</span></div>
          </div>
          <div style={{ marginTop: 10 }}>
            <Progress pct={ov.totalLimit > 0 ? (ov.usedLimit / ov.totalLimit) * 100 : 0} tone={ov.usedLimit / ov.totalLimit >= 0.8 ? 'danger' : ov.usedLimit / ov.totalLimit >= 0.5 ? 'warn' : undefined} />
          </div>
        </div>
      )}

      {/* COMPROMETIMENTO DA RENDA (seção 14) */}
      {thisMonth && thisMonth.incomes > 0 && (
        <div className="card">
          <h3 className="muted">{driverMode ? 'Comprometimento previsto do mês' : 'Já comprometido este mês'}</h3>
          <div className="big-number" style={{ fontSize: '1.7rem' }}>{thisMonth.commitmentPct}%</div>
          <div className="tiny">{driverMode ? 'das entradas previstas deste mês' : 'do dinheiro que deve entrar este mês vai para contas, parcelas e assinaturas'}</div>
          <button className="link tiny" style={{ marginTop: 8 }} onClick={() => setShowMath(m => !m)}>
            {showMath ? 'Ocultar cálculo' : 'Como foi calculado?'}
          </button>
          {showMath && (
            <div className="stack tiny" style={{ marginTop: 8, gap: 3 }}>
              <div className="spread"><span>{driverMode ? 'Contas recorrentes previstas' : 'Contas de todo mês'}</span><span className="mono-num">{fmtBRL(thisMonth.bills)}</span></div>
              <div className="spread"><span>+ Parcelas e assinaturas do mês</span><span className="mono-num">{fmtBRL(thisMonth.installments)}</span></div>
              <div className="spread" style={{ fontWeight: 700 }}><span>= Obrigações previstas</span><span className="mono-num">{fmtBRL(thisMonth.outflow)}</span></div>
              <div className="spread"><span>÷ Entradas previstas</span><span className="mono-num">{fmtBRL(thisMonth.incomes)}</span></div>
              <div className="spread" style={{ fontWeight: 700 }}><span>= Comprometimento</span><span className="mono-num">{thisMonth.commitmentPct}%</span></div>
              <p style={{ marginTop: 4 }}>
                Este percentual é uma projeção com base no que você cadastrou. Ele não é bom nem ruim
                por si só — depende dos seus planos e do seu momento.
              </p>
            </div>
          )}
        </div>
      )}

      <div className="section-title"><h2>Registrar</h2></div>
      <div className="stack">
        <button className="btn btn-soft btn-block" onClick={onAddPurchase}>Compra no crédito</button>
        <button className="btn btn-soft btn-block" onClick={onAddPlan}>{driverMode ? 'Parcelamento sem cartão' : 'Compra parcelada no boleto ou carnê'}</button>
        <button className="btn btn-soft btn-block" onClick={onAddCard}>Novo cartão</button>
        <button className="btn btn-soft btn-block" onClick={onAddFinanced}>{driverMode ? 'Entrada financiada pelo cartão' : 'Dinheiro que peguei no cartão'}</button>
      </div>
      <p className="tiny" style={{ marginTop: 12 }}>
        {driverMode
          ? 'As parcelas entram nas suas obrigações mensais e já são consideradas na sua meta diária.'
          : 'As parcelas entram na projeção de quanto você poderá guardar nos próximos meses.'}
      </p>
    </>
  )
}

// ---------------- CARTÕES ----------------

function CardsTab({ onAddCard, onAddPurchase, onAddCharge }: {
  onAddCard: () => void; onAddPurchase: (cardId: string) => void; onAddCharge: (cardId: string) => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const simples = !isDriver(state.settings)
  const [editing, setEditing] = useState<CreditCard | null>(null)
  const [paying, setPaying] = useState<{ card: CreditCard; mk: string; modo: CardPaymentMode } | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const cards = (state.cards || []).filter(c => showArchived || !c.archived)

  if ((state.cards || []).length === 0) {
    return (
      <div className="card">
        <EmptyState scene="cartoes" text="Cadastre seu primeiro cartão para acompanhar faturas e parcelas futuras." cta="Cadastrar cartão" onCta={onAddCard} />
      </div>
    )
  }

  return (
    <>
      <div className="spread" style={{ marginBottom: 10 }}>
        <button className="link" onClick={onAddCard}>+ Novo cartão</button>
        <button className="link" onClick={() => setShowArchived(v => !v)}>
          {showArchived ? 'Ocultar arquivados' : 'Mostrar arquivados'}
        </button>
      </div>

      <div className="stack">
        {cards.map(card => {
          const inv = currentInvoice(state, card)
          const lim = cardLimits(state, card)
          // Pagou uma parte ANTES de fechar: é adiantamento, não fatura atrasada pela metade.
          const badge = inv.status === 'parcial' && todayISO() <= inv.closingDate ? { label: 'Adiantada', cls: 'neutral' } : INVOICE_BADGE[inv.status]
          const isOpen = expanded === card.id
          const future = isOpen ? upcomingInvoices(state, card, 6) : []
          const hoje = todayISO()
          // Adiantar só existe antes do fechamento: a fatura atual, se ainda
          // está aberta, ou a seguinte, se a atual já fechou.
          const proxima = hoje > inv.closingDate ? cardInvoice(state, card, mesSeguinte(inv.monthKey), hoje) : inv
          const adiantavel = hoje <= proxima.closingDate && proxima.pending > 0.009 ? proxima : undefined
          const aPagar = hoje > inv.closingDate && inv.pending > 0.009 ? inv : undefined
          const temOutroCartao = cards.some(c => c.id !== card.id && !c.archived)
          return (
            <div key={card.id} className="card bank-card" style={{'--bank-color':card.color || 'var(--accent)'} as React.CSSProperties}>
              <div className="spread">
                <div>
                  <h3><CardGlyph size={19} aria-hidden="true"/> {card.name}{card.lastFourDigits ? <span className="tiny"> ····{card.lastFourDigits}</span> : null}</h3>
                  <div className="tiny">
                    {card.institution ? `${card.institution} · ` : ''}fecha dia {card.closingDay} · vence dia {card.dueDay}
                    {card.archived ? ' · arquivado' : ''}
                  </div>
                </div>
                <span className={`badge ${badge.cls}`}>{simplificar(simples, badge.label)}</span>
              </div>

              <div className="stack small" style={{ marginTop: 12, gap: 4 }}>
                <div className="spread"><span className="muted">{simples ? 'Total da fatura' : 'Total previsto da fatura'}</span><span className="mono-num" style={{ fontWeight: 700 }}>{fmtBRL(inv.total)}</span></div>
                {inv.paid > 0 && <div className="spread"><span className="muted">Valor pago</span><span className="mono-num amount-pos">{fmtBRL(inv.paid)}</span></div>}
                <div className="spread"><span className="muted">{simples ? 'Falta pagar' : 'Valor pendente'}</span><span className="mono-num amount-neg" style={{ fontWeight: 700 }}>{fmtBRL(inv.pending)}</span></div>
                <div className="spread"><span className="muted">{simples ? 'Fecha · vence' : 'Fechamento / vencimento'}</span><span className="tiny">{fmtDateShort(inv.closingDate)} · {fmtDateShort(inv.dueDate)}</span></div>
              </div>

              {lim.limit > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Progress pct={lim.pct} tone={lim.pct >= 80 ? 'danger' : lim.pct >= 50 ? 'warn' : undefined} />
                  <div className="spread" style={{ marginTop: 6 }}>
                    <span className="tiny">{fmtBRL(lim.used)} de {fmtBRL(lim.limit)} {simples ? 'usado' : 'comprometido'}</span>
                    <span className="tiny" style={{ fontWeight: 650 }}>{fmtBRL(lim.available)} disponível</span>
                  </div>
                </div>
              )}

              <button className="link tiny" style={{ marginTop: 10 }} onClick={() => setExpanded(isOpen ? null : card.id)}>
                {isOpen ? 'Ocultar detalhes' : 'Ver compras e próximas faturas'}
              </button>

              {isOpen && (
                <>
                  <div className="divider" />
                  <p className="tiny" style={{ fontWeight: 650, marginBottom: 4 }}>Nesta fatura ({fmtDateShort(inv.dueDate)})</p>
                  {inv.items.length === 0 ? (
                    <p className="tiny">Nenhuma compra ou parcela nesta fatura.</p>
                  ) : inv.items.map((it, i) => (
                    <div key={i} className="row list-item">
                      <div className="grow">
                        <div className="small" style={{ fontWeight: 650 }}>{it.label}</div>
                        <div className="tiny">
                          {it.kind === 'installment' ? `parcela ${it.installmentNumber} de ${it.installmentTotal}` : it.kind === 'charge' ? 'assinatura' : 'saldo anterior'}
                        </div>
                      </div>
                      <span className="mono-num small">{fmtBRL(it.amount)}</span>
                    </div>
                  ))}

                  <p className="tiny" style={{ fontWeight: 650, margin: '12px 0 4px' }}>Próximas faturas</p>
                  {future.slice(1).map(f => (
                    <div key={f.monthKey} className="row list-item">
                      <div className="grow">
                        <div className="small">{fmtDateShort(f.dueDate)}</div>
                        <div className="tiny">{f.items.length} item(ns) · {simplificar(simples, INVOICE_BADGE[f.status].label).toLowerCase()}</div>
                      </div>
                      <span className="mono-num small">{fmtBRL(f.total)}</span>
                    </div>
                  ))}
                  {future.slice(1).every(f => f.total === 0) && <p className="tiny">Nenhuma parcela prevista para os próximos meses.</p>}

                  {/* Faturas de meses anteriores: o que já foi pago, e quando. */}
                  {(() => {
                    const pagos = (state.cardPayments || []).filter(p => p && p.cardId === card.id)
                      .sort((a, b) => (b.paymentDate + (b.paymentTime || '')).localeCompare(a.paymentDate + (a.paymentTime || ''))).slice(0, 12)
                    if (!pagos.length) return null
                    return <>
                      <p className="tiny" style={{ fontWeight: 650, margin: '12px 0 4px' }}>Pagamentos feitos</p>
                      {pagos.map(p => {
                        const [y, m] = p.referenceMonth.split('-').map(Number)
                        const ref = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace(/\.? de /, '/')
                        return (
                          <div key={p.id} className="row list-item">
                            <div className="grow">
                              <div className="small">{fmtDateShort(p.paymentDate)}</div>
                              <div className="tiny">Fatura de {ref}{p.paymentDate < cardInvoice(state, card, p.referenceMonth).closingDate ? ' · adiantado' : ''}</div>
                            </div>
                            <span className="mono-num small">{fmtBRL(p.amount)}</span>
                          </div>
                        )
                      })}
                    </>
                  })()}
                </>
              )}

              <div className="suggestion-row" style={{ marginTop: 12 }}>
                {aPagar && (
                  <button className="btn btn-primary btn-sm" onClick={() => setPaying({ card, mk: aPagar.monthKey, modo: 'pagar' })}>{simples ? 'Paguei a fatura' : 'Pagar fatura'}</button>
                )}
                {adiantavel && (
                  <button className="btn btn-soft btn-sm" onClick={() => setPaying({ card, mk: adiantavel.monthKey, modo: 'adiantar' })}>Adiantar fatura</button>
                )}
                {(aPagar || adiantavel) && temOutroCartao && !card.archived && (
                  <button className="btn btn-soft btn-sm" onClick={() => setPaying({ card, mk: (aPagar || adiantavel)!.monthKey, modo: 'outro-cartao' })}>Paguei com outro cartão</button>
                )}
                {!card.archived && <button className="btn btn-soft btn-sm" onClick={() => onAddPurchase(card.id)}>Nova compra</button>}
                {!card.archived && <button className="btn btn-soft btn-sm" onClick={() => onAddCharge(card.id)}>Assinatura</button>}
                <button className="btn btn-soft btn-sm" onClick={() => setEditing(card)}>Editar</button>
                <button className="btn btn-soft btn-sm" onClick={() => {
                  dispatch({ type: 'updateCard', id: card.id, patch: { archived: !card.archived } })
                  toast({ text: card.archived ? 'Cartão reativado.' : 'Cartão arquivado. O histórico e as parcelas futuras foram preservados.' })
                }}>{card.archived ? 'Reativar' : 'Arquivar'}</button>
              </div>
            </div>
          )
        })}
      </div>

      <ChargesList />

      <Sheet open={!!editing} onClose={() => setEditing(null)} title="Editar cartão">
        {editing && <CardForm card={editing} onDone={() => setEditing(null)} />}
      </Sheet>
      <Sheet open={!!paying} onClose={() => setPaying(null)} title={paying?.modo === 'adiantar' ? `Adiantar fatura do ${paying.card.name}` : paying?.modo === 'outro-cartao' ? `Pagar a fatura do ${paying.card.name} com outro cartão` : 'Pagar fatura'}>
        {paying && <CardPaymentForm card={paying.card} referenceMonth={paying.mk} modo={paying.modo} onDone={() => setPaying(null)} />}
      </Sheet>
    </>
  )
}

/** Assinaturas recorrentes — não são parcelamentos (não têm fim definido). */
function ChargesList() {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const toast = useToast()
  const charges = (state.cardCharges || []).filter(c => !c.removedAt)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const removing = charges.find(c => c.id === removingId)
  if (!charges.length) return null
  return (
    <>
      <div className="section-title"><h2>Assinaturas no cartão</h2></div>
      <div className="card" style={{ padding: '4px 16px' }}>
        {charges.map(c => {
          const card = (state.cards || []).find(x => x.id === c.cardId)
          return (
            <div key={c.id} className="row list-item">
              <div className="grow">
                <div className="small" style={{ fontWeight: 650 }}>{c.description}</div>
                <div className="tiny">
                  {card?.name || 'cartão removido'} · {c.frequency === 'monthly' ? 'Mensal' : 'Anual'}
                  {c.active === false ? ' · pausada' : ''}
                  {c.endDate ? ` · até ${fmtDateShort(c.endDate)}` : ''}
                </div>
              </div>
              <span className="mono-num small">{fmtBRL(c.amount)}</span>
              <button className="link tiny" onClick={() => {
                dispatch({ type: 'updateCardCharge', id: c.id, patch: { active: c.active === false } })
                toast({ text: c.active === false ? 'Assinatura retomada.' : 'Assinatura pausada. As cobranças anteriores foram preservadas.' })
              }}>{c.active === false ? 'Retomar' : 'Pausar'}</button>
              <button className="link tiny" onClick={() => setRemovingId(c.id)}>{simples ? 'Apagar' : 'Remover'}</button>
            </div>
          )
        })}
      </div>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemovingId(null)}
        title={`Remover "${removing?.description || 'assinatura'}"?`}
        text="As cobranças já lançadas nas faturas anteriores continuarão no histórico."
        actions={[{
          label: 'Remover assinatura',
          tone: 'danger',
          onClick: () => {
            if (!removing) return
            dispatch({ type: 'removeCardCharge', id: removing.id })
            setRemovingId(null)
            toast({ text: 'Assinatura removida.' })
          },
        }]}
      />
    </>
  )
}

// ---------------- PARCELAMENTOS ----------------

type PlanFilter = 'all' | 'active' | 'settled' | 'overdue' | 'with-card' | 'without-card'
type PlanSort = 'next-due' | 'biggest' | 'smallest' | 'most-left' | 'recent'

const FILTERS: { id: PlanFilter; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'active', label: 'Ativos' },
  { id: 'settled', label: 'Quitados' },
  { id: 'overdue', label: 'Atrasados' },
  { id: 'with-card', label: 'Com cartão' },
  { id: 'without-card', label: 'Sem cartão' },
]

const SORTS: { id: PlanSort; label: string }[] = [
  { id: 'next-due', label: 'Próximo vencimento' },
  { id: 'biggest', label: 'Maior saldo' },
  { id: 'smallest', label: 'Menor saldo' },
  { id: 'most-left', label: 'Mais parcelas faltando' },
  { id: 'recent', label: 'Mais recente' },
]

function PlansTab({ ov, onAddPurchase, onAddPlan }: { ov: ReturnType<typeof cardsOverview>; onAddPurchase: () => void; onAddPlan: () => void }) {
  const { state } = useStore()
  const simples = !isDriver(state.settings)
  const [filter, setFilter] = useState<PlanFilter>('active')
  const [sort, setSort] = useState<PlanSort>('next-due')
  const [openPlan, setOpenPlan] = useState<string | null>(null)

  const plans = useMemo(() => {
    const all = (state.installmentPlans || []).map(p => planProgress(state, p))
    const filtered = all.filter(pp => {
      switch (filter) {
        case 'active': return pp.plan.status !== 'cancelled' && pp.remainingCount > 0
        case 'settled': return pp.plan.status !== 'cancelled' && pp.remainingCount === 0
        case 'overdue': return pp.plan.status !== 'cancelled' && pp.overdueCount > 0
        case 'with-card': return !!pp.plan.cardId
        case 'without-card': return !pp.plan.cardId
        default: return true
      }
    })
    return filtered.sort((a, b) => {
      switch (sort) {
        case 'biggest': return b.remainingAmount - a.remainingAmount
        case 'smallest': return a.remainingAmount - b.remainingAmount
        case 'most-left': return b.remainingCount - a.remainingCount
        case 'recent': return b.plan.createdAt.localeCompare(a.plan.createdAt)
        default: return (a.nextDueDate || '9999').localeCompare(b.nextDueDate || '9999')
      }
    })
  }, [state, filter, sort])

  if ((state.installmentPlans || []).length === 0) {
    return (
      <div className="card">
        <EmptyState scene="cartoes" text={simples ? 'Nenhuma compra parcelada por enquanto.' : 'Você ainda não possui parcelamentos ativos.'} cta="Registrar compra parcelada" onCta={onAddPurchase} />
        <button className="btn btn-soft btn-block" onClick={onAddPlan}>{simples ? 'Compra parcelada no boleto ou carnê' : 'Parcelamento sem cartão'}</button>
      </div>
    )
  }

  return (
    <>
      {/* RESUMO DO TOPO (seção 8.1) */}
      <div className="card">
        <div className="stack small" style={{ gap: 4 }}>
          <div className="spread"><span className="muted">{simples ? 'Compras parceladas' : 'Parcelamentos ativos'}</span><span style={{ fontWeight: 700 }}>{ov.activePlanCount}</span></div>
          <div className="spread"><span className="muted">{simples ? 'Ainda falta pagar' : 'Dívida parcelada restante'}</span><span className="mono-num amount-neg" style={{ fontWeight: 700 }}>{fmtBRL(ov.totalDebt)}</span></div>
          <div className="spread"><span className="muted">Parcelas deste mês</span><span className="mono-num">{fmtBRL(ov.installmentsThisMonth)}</span></div>
          <div className="spread"><span className="muted">Previsto para o próximo mês</span><span className="mono-num">{fmtBRL(ov.installmentsNextMonth)}</span></div>
          {ov.overdueCount > 0 && (
            <div className="spread"><span style={{ color: 'var(--danger)' }}>Parcelas atrasadas</span><span className="mono-num amount-neg" style={{ fontWeight: 700 }}>{ov.overdueCount} · {fmtBRL(ov.overdueAmount)}</span></div>
          )}
        </div>
      </div>

      <div className="chips" style={{ margin: '12px 0 8px' }}>
        {FILTERS.map(f => <button key={f.id} className={`chip ${filter === f.id ? 'active' : ''}`} onClick={() => setFilter(f.id)}>{simplificar(simples, f.label)}</button>)}
      </div>
      <div className="field" style={{ marginBottom: 12 }}>
        <label>Ordenar por</label>
        <Picker label="Ordenar por" value={sort} onChange={v=>setSort(v as PlanSort)} options={[...SORTS.map(s=>({value:s.id,label:simplificar(simples, s.label)}))]}/>
      </div>

      {plans.length === 0 ? (
        <div className="card"><p className="small muted" style={{ margin: 0 }}>{simples ? 'Nenhuma compra parcelada neste filtro.' : 'Nenhum parcelamento neste filtro.'}</p></div>
      ) : (
        <div className="stack">
          {plans.map(pp => (
            <PlanCard key={pp.plan.id} pp={pp} open={openPlan === pp.plan.id} onToggle={() => setOpenPlan(openPlan === pp.plan.id ? null : pp.plan.id)} />
          ))}
        </div>
      )}
    </>
  )
}

function PlanCard({ pp, open, onToggle }: { pp: ReturnType<typeof planProgress>; open: boolean; onToggle: () => void }) {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const stateRef = useRef(state)
  stateRef.current = state
  const toast = useToast()
  const [finalDelete,setFinalDelete]=useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [legacyReceiptId, setLegacyReceiptId] = useState('')
  const [confirmAction, setConfirmAction] = useState<'settle' | 'cancel-future' | null>(null)
  const [partialId, setPartialId] = useState<string>()
  const [editingPlan, setEditingPlan] = useState(false)
  const plan = pp.plan
  const cat = plan.categoryId ? catById(state.categories, plan.categoryId) : undefined
  const t = todayISO()
  const futurePaid = pp.installments.some(i => !!futureInstallmentPaymentDate(state, i, t))
  const remaining = open ? pp.installments.filter(i => installmentRemaining(state, i, t) > 0) : []
  const payable = remaining.filter(i => canPayInstallment(state, i, t))
  const advanceable = payable.filter(i => i.dueDate > t && isCalendarDate(i.dueDate)).sort((a, b) => b.dueDate.localeCompare(a.dueDate))
  const partial = payable.find(i => i.id === partialId)
  const cancellable = open ? futureInstallmentsToCancel(state, plan, t).length : 0
  const removalStart = confirmDelete ? checkPlanRemoval(state, plan) : undefined
  const removal = confirmDelete && legacyReceiptId ? checkPlanRemoval(state, plan, legacyReceiptId) : removalStart
  const receipts = removalStart?.allowed === false ? removalStart.legacyOptions?.map(tx => ({
    id: tx.id, label: [fmtDateShort(tx.date), tx.time?.slice(0, 8), fmtBRL(tx.amount),
      tx.source === 'manual' ? 'Formulário' : tx.source === 'ai' ? 'Assistente' : undefined, tx.origin, tx.note].filter(Boolean).join(' · '),
  })) : undefined
  const identifiableReceipts = receipts?.filter(option => receipts.filter(other => other.label === option.label).length === 1)

  const statusLabel = plan.status === 'cancelled' ? 'Cancelado'
    : futurePaid ? 'Pagamento futuro'
    : pp.remainingCount === 0
      ? (pp.installments.some(i => i.status === 'cancelled') ? 'Encerrado' : 'Quitado')
    : pp.overdueCount > 0 ? 'Atrasado' : 'Ativo'
  const statusCls = statusLabel === 'Quitado' ? 'pos' : statusLabel === 'Atrasado' ? 'neg'
    : statusLabel === 'Cancelado' || statusLabel === 'Encerrado' ? 'neutral' : 'warn'

  const markPaid = (i: Installment) => {
    const paidAt = todayISO()
    const current = stateRef.current.installments.find(x => x.id === i.id)
    if (!current || !canPayInstallment(stateRef.current, current, paidAt)) return
    const firstPayment = installmentRemaining(stateRef.current, current, paidAt) === current.amount
    dispatch({ type: 'payInstallment', id: i.id, paidAt })
    const undo = firstPayment ? () => {
      const current = stateRef.current.installments.find(x => x.id === i.id)
      const event = current?.directPayments?.[0]
      if (!current || current.directPayments?.length !== 1 || event?.date !== paidAt
        || event.amount !== i.amount || installmentLinkedToCardPayment(stateRef.current, current)) {
        toast({ text: 'Confira o histórico da parcela antes de reabrir. O registro mudou.' })
        return
      }
      dispatch({ type: 'unpayInstallment', id: i.id })
    } : undefined
    toast({ text: `Parcela ${i.number} marcada como paga.`, undo })
  }

  const paySelection = (installments: Installment[], completePlan?: boolean) => {
    const action = { type: 'payInstallments' as const, planId: plan.id, ids: installments.map(i => i.id),
      paidAt: todayISO(), completePlan }
    const current = stateRef.current
    if (reducer(current, action) === current) {
      toast({ text: 'Confira o saldo e os pagamentos já registrados antes de continuar.' })
      return false
    }
    dispatch(action)
    return true
  }

  const anticipate = (n: number) => {
    const selection = advanceable.slice(0, n)
    if (paySelection(selection)) toast({ text: `${selection.length} parcela(s) antecipada(s).` })
  }

  const settleAll = () => {
    setConfirmAction(null)
    if (paySelection(remaining, true)) toast({ text: 'Parcelamento quitado.' })
  }

  const cancelFuture = () => {
    const current = stateRef.current.installmentPlans.find(p => p.id === plan.id)
    if (!current || !futureInstallmentsToCancel(stateRef.current, current).length) {
      setConfirmAction(null)
      toast({ text: 'Confira as parcelas antes de cancelar. Os vencimentos elegíveis mudaram.' })
      return
    }
    dispatch({ type: 'cancelFutureInstallments', planId: plan.id })
    setConfirmAction(null)
    setConfirmDelete(false)
    toast({ text: 'Parcelas futuras em aberto e sem pagamento canceladas.' })
  }

  return (
    <div className="card">
      <button onClick={onToggle} style={{ background: 'none', border: 'none', padding: 0, width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer' }}>
        <div className="spread">
          <h3>{plan.description}</h3>
          <span className={`badge ${statusCls}`}>{simplificar(simples, statusLabel)}</span>
        </div>
        <p className="small muted" style={{ margin: '4px 0 0' }}>
          {fmtBRL(plan.totalAmount)} em {plan.installmentCount}x de {fmtBRL(pp.currentAmount)}
        </p>
        <p className="tiny" style={{ margin: '2px 0 0' }}>
          {pp.paidCount} de {plan.installmentCount} parcelas pagas
          {pp.remainingCount > 0 ? ` · faltam ${pp.remainingCount}` : ''}
          {pp.card ? ` · ${pp.card.name}` : ' · sem cartão'}
          {cat ? ` · ${cat.name}` : ''}
        </p>

        {/* parcela atual E saldo total lado a lado — nunca só a parcela (8.1) */}
        <div className="grid-2" style={{ margin: '12px 0 10px' }}>
          <div className="mini-card">
            <div className="mini-value">{fmtBRL(pp.currentAmount)}</div>
            <div className="mini-label">Parcela atual</div>
          </div>
          <div className="mini-card">
            <div className="mini-value amount-neg">{fmtBRL(pp.remainingAmount)}</div>
            <div className="mini-label">Ainda falta pagar</div>
          </div>
        </div>

        <Progress pct={pp.pct} tone={pp.overdueCount > 0 ? 'danger' : undefined} />
        <div className="spread" style={{ marginTop: 6 }}>
          <span className="tiny">{pp.pct}% pago</span>
          <span className="tiny">{pp.nextDueDate ? `Próximo vencimento: ${fmtDateShort(pp.nextDueDate)}`
            : pp.remainingCount > 0 ? 'Vencimento a conferir' : 'Sem parcelas pendentes'}</span>
        </div>
      </button>

      {open && (
        <>
          <div className="divider" />
          {plan.operationType === 'financed-cash-inflow' && (
            <div className="card" style={{ padding: '10px 14px', background: 'var(--accent-soft)', borderColor: 'transparent', marginBottom: 10 }}>
              <p className="tiny" style={{ margin: 0 }}>
                Entrada financiada: você recebeu {fmtBRL(plan.netReceived || 0)} e assumiu dívida de {fmtBRL(plan.totalAmount)}
                {plan.feeAmount ? ` — custo de ${fmtBRL(plan.feeAmount)}` : ''}. Isso não é receita nem lucro.
              </p>
            </div>
          )}
          {plan.source && <p className="tiny" style={{ marginBottom: 4 }}>Origem: {plan.source}</p>}
          {plan.note && <p className="tiny" style={{ marginBottom: 4 }}>Obs.: {plan.note}</p>}
          {/* Planos antigos não têm principalAmount: neles totalAmount já é o valor
              final e não existe decomposição a mostrar. */}
          {!!plan.interestAmount && (
            <div className="stack tiny" style={{ gap: 2, marginBottom: 6 }}>
              {!!plan.principalAmount && (
                <div className="spread"><span>Valor da compra</span><span className="mono-num">{fmtBRL(plan.principalAmount)}</span></div>
              )}
              <div className="spread"><span>+ Juros ou acréscimo</span><span className="mono-num">{fmtBRL(plan.interestAmount)}</span></div>
              <div className="spread" style={{ fontWeight: 700 }}><span>= Total financiado</span><span className="mono-num">{fmtBRL(plan.totalAmount)}</span></div>
            </div>
          )}

          <p className="tiny" style={{ fontWeight: 650, margin: '10px 0 2px' }}>Todas as parcelas</p>
          {pp.installments.map(i => {
            const futureDate = futureInstallmentPaymentDate(state, i, t)
            const left = installmentRemaining(state, i, t)
            const due = isCalendarDate(i.dueDate) ? i.dueDate : undefined
            const overdue = left > 0 && due && due < t
            const invoicePayment = installmentLinkedToCardPayment(state, i)
            const incompleteLegacy = i.status === 'paid' && left > 0
            const canPay = payable.includes(i)
            const paidAt = i.paidAt && validPaymentDate(i.paidAt, t) ? i.paidAt : undefined
            const early = paidAt && due && paidAt < due
            const invalidPaymentDate = i.paidAt && !isCalendarDate(i.paidAt)
              || i.directPayments?.some(p => !isCalendarDate(p.date))
            const color = i.status === 'cancelled' ? 'var(--text-3)' : futureDate ? 'var(--text-3)'
              : overdue ? 'var(--danger)' : left === 0 ? 'var(--positive)' : undefined
            return (
              <div key={i.id} className="row list-item">
                <div className="grow">
                  <div className="small" style={{ fontWeight: 650, textDecoration: i.status === 'cancelled' ? 'line-through' : undefined }}>
                    Parcela {i.number} de {i.total}
                  </div>
                  <div className="tiny" style={{ color }}>
                    {i.status === 'cancelled' ? 'cancelada'
                      : futureDate ? `pagamento com data futura (${fmtDateShort(futureDate)}); ainda não quitada hoje`
                      : invalidPaymentDate ? 'data de pagamento a conferir'
                      : incompleteLegacy ? `pagamento parcial ${fmtBRL(i.amount - left)} — falta completar`
                      : left === 0 ? (paidAt ? `paga em ${fmtDateShort(paidAt)}${early ? ' (antecipada)' : ''}`
                        : 'paga · data de pagamento não informada')
                      : !due ? 'vencimento a conferir'
                      : overdue ? `venceu em ${fmtDateShort(due)}` : `vence em ${fmtDateShort(due)}`}
                    {left > 0 && left < i.amount && i.status === 'pending' ? ` · pago parcial ${fmtBRL(i.amount - left)}` : ''}
                  </div>
                </div>
                <span className="mono-num small" style={{ color }}>{fmtBRL(i.amount)}</span>
                {canPay && (
                  <>
                    <button className="link tiny" onClick={() => markPaid(i)}>{incompleteLegacy ? 'Completar' : 'Pagar'}</button>
                    <button className="link tiny" onClick={() => setPartialId(i.id)}>{simples ? 'Paguei parte' : 'Parcial'}</button>
                  </>
                )}
                {i.status === 'paid' && (invoicePayment
                  ? <span className="tiny muted" title="O pagamento da fatura precisa ser reconciliado antes de reabrir esta parcela.">
                      {futureDate ? 'Vinculada ao pagamento da fatura' : 'Vinculada à fatura paga'}
                    </span>
                  : i.paidVia !== 'invoice' && plan.status !== 'cancelled' && <button className="link tiny" onClick={() => {
                    dispatch({ type: 'unpayInstallment', id: i.id })
                    toast({ text: 'Parcela reaberta.' })
                  }}>Desfazer</button>)}
              </div>
            )
          })}

          {partial && <PartialPaymentBox installment={partial} left={installmentRemaining(state, partial, t)} onDone={() => setPartialId(undefined)} />}

          <div className="suggestion-row" style={{ marginTop: 12 }}>
            {pp.remainingCount > 1 && advanceable.length > 0 && !futurePaid && <button className="btn btn-soft btn-sm" onClick={() => anticipate(1)}>{simples ? 'Adiantar 1 parcela' : 'Antecipar 1'}</button>}
            {pp.remainingCount > 2 && advanceable.length > 1 && !futurePaid && <button className="btn btn-soft btn-sm" onClick={() => anticipate(2)}>{simples ? 'Adiantar 2 parcelas' : 'Antecipar 2'}</button>}
            {remaining.length > 0 && remaining.length === payable.length && !futurePaid && <button className="btn btn-soft btn-sm" onClick={() => setConfirmAction('settle')}>Quitar tudo</button>}
            {futurePaid && <span className="tiny muted">Confira o pagamento com data futura antes de quitar o parcelamento.</span>}
            {cancellable > 0 && (
              <button className="btn btn-soft btn-sm" onClick={() => setConfirmAction('cancel-future')}>{simples ? 'Cancelar as que faltam' : 'Cancelar futuras'}</button>
            )}
            <button className="btn btn-soft btn-sm" onClick={() => setEditingPlan(true)}>Editar</button>
            <button className="btn btn-danger-soft btn-sm" onClick={() => { setLegacyReceiptId(''); setConfirmDelete(true) }}>{simples ? 'Apagar' : 'Excluir'}</button>
          </div>
          <Sheet open={editingPlan} onClose={() => setEditingPlan(false)} title="Editar parcelamento">
            {editingPlan && <PlanEditForm plan={plan} onDone={() => setEditingPlan(false)} />}
          </Sheet>

          {confirmDelete && (
            <div className="card" style={{ borderColor: 'var(--danger)', borderWidth: 1.5, marginTop: 10 }}>
              <h3>Excluir "{plan.description}"?</h3>
              {identifiableReceipts?.length ? (
                <div className="field" style={{ margin: '6px 0 10px' }}>
                  <label>Qual entrada do extrato pertence a este financiamento?</label>
                  <Picker label="Lançamento" value={legacyReceiptId} onChange={v=>setLegacyReceiptId(v)} options={[...identifiableReceipts.map(option=>({value:option.id,label:option.label})),{value:'',label:'Selecione o lançamento'}]}/>
                  <span className="tiny">Se a entrada já estava incluída no saldo informado, confira o saldo depois da exclusão.</span>
                </div>
              ) : null}
              <p className="tiny" style={{ margin: '6px 0 10px' }}>
                {removal?.allowed === true ? (
                  <>Isso exclui o parcelamento e todas as {plan.installmentCount} parcelas
                    {removal.receipt ? ` junto da entrada de ${fmtBRL(removal.receipt.amount)} no extrato` : ''}.
                    A exclusão é permanente.</>
                ) : receipts?.length && !identifiableReceipts?.length
                  ? 'Os lançamentos do extrato têm os mesmos dados e não podem ser distinguidos aqui.'
                  : removal?.allowed === false && removal.message}
              </p>
              <div className="suggestion-row">
                <button className="btn btn-danger-soft btn-sm" disabled={removal?.allowed !== true} onClick={()=>setFinalDelete(true)}>Excluir tudo</button>
                {cancellable > 0 && <button className="btn btn-soft btn-sm" onClick={cancelFuture}>Só cancelar futuras</button>}
                <button className="chip" onClick={() => setConfirmDelete(false)}>Voltar</button>
              </div>
            </div>
          )}
        </>
      )}
      <ConfirmDialog open={finalDelete} title="Excluir o parcelamento e seus lançamentos vinculados?" onClose={()=>setFinalDelete(false)} actions={[{label:'Excluir definitivamente',tone:'danger',onClick:()=>{
        setFinalDelete(false)

                  if (checkPlanRemoval(stateRef.current, plan, legacyReceiptId).allowed === false) return
                  dispatch({ type: 'removePlan', id: plan.id, legacyReceiptId: legacyReceiptId || undefined })
                  toast({ text: 'Parcelamento excluído.' })
                }}]}/>
      <ConfirmDialog
        open={confirmAction === 'settle'}
        onClose={() => setConfirmAction(null)}
        title={`Quitar "${plan.description}"?`}
        text={`Isso registrará hoje ${fmtBRL(pp.remainingAmount)} em ${pp.remainingCount} parcela(s).`}
        actions={[{ label: 'Quitar parcelamento', tone: 'primary', onClick: settleAll }]}
      />
      <ConfirmDialog
        open={confirmAction === 'cancel-future'}
        onClose={() => setConfirmAction(null)}
        title="Cancelar as parcelas futuras?"
        text={`Serão canceladas ${cancellable} parcela(s) com vencimento após hoje e sem pagamento registrado. As demais permanecem no parcelamento.`}
        actions={[{ label: 'Cancelar parcelas futuras', tone: 'danger', onClick: cancelFuture }]}
      />
    </div>
  )
}

/** Corrigir um parcelamento sem apagar e lançar de novo. */
function PlanEditForm({ plan, onDone }: { plan: InstallmentPlan; onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const estrutura = planStructureEditable(state, plan)
  const [description, setDescription] = useState(plan.description)
  const [category, setCategory] = useState(plan.categoryId || '')
  const [note, setNote] = useState(plan.note || '')
  const [modo, setModo] = useState<'total' | 'parcela'>('total')
  const [valor, setValor] = useState(formatMoneyInput(String(plan.totalAmount).replace('.', ',')))
  const [count, setCount] = useState(String(plan.installmentCount))
  const [firstDue, setFirstDue] = useState(plan.firstDueDate)
  const [cardId, setCardId] = useState(plan.cardId || '')
  const n = Math.round(Number(count))
  const nOk = Number.isInteger(n) && n >= 1 && n <= 120
  const total = modo === 'parcela' ? Math.round((parseMoney(valor) || 0) * (nOk ? n : 0) * 100) / 100 : parseMoney(valor) || 0
  const cats = profileCategories(state.categories, state.settings, 'expense')
  const valid = !!description.trim() && (!estrutura || (total > 0 && nOk && isCalendarDate(firstDue)))
  const save = () => {
    if (!valid) return
    dispatch({ type: 'editPlan', id: plan.id, patch: {
      description: sentenceCase(description.trim()), categoryId: category || undefined, note: note.trim() || undefined,
      ...(estrutura ? { totalAmount: total, installmentCount: n, firstDueDate: firstDue, cardId } : {}),
    } })
    toast({ text: 'Parcelamento corrigido.' })
    onDone()
  }
  return (
    <div className="stack">
      <div className="field"><label>O que é</label><input className="input" maxLength={80} value={description} onChange={e => setDescription(e.target.value)} /></div>
      {plan.operationType !== 'financed-cash-inflow' && (
        <div className="field"><label>Categoria</label>
          <ChipRow label="Categoria" wrap>{cats.map(c => <Chip key={c.id} selected={category === c.id} onClick={() => setCategory(c.id)}>{c.name}</Chip>)}</ChipRow>
        </div>
      )}
      {estrutura ? <>
        <ChipRow label="Como você sabe o valor">
          <Chip selected={modo === 'total'} onClick={() => setModo('total')}>Valor total</Chip>
          <Chip selected={modo === 'parcela'} onClick={() => setModo('parcela')}>Valor de cada parcela</Chip>
        </ChipRow>
        <div className="field"><label>{modo === 'parcela' ? 'Valor de cada parcela (R$)' : 'Valor total (R$)'}</label><MoneyInput value={valor} onChange={setValor} />
          {modo === 'parcela' && total > 0 && <span className="tiny">Total: {fmtBRL(total)}.</span>}</div>
        <div className="field"><label>Quantas parcelas</label><input className="input" inputMode="numeric" value={count} onChange={e => setCount(e.target.value.replace(/\D/g, '').slice(0, 3))} /></div>
        <div className="field"><label>Vencimento da primeira parcela</label><DateField label="Primeiro vencimento" value={firstDue} onChange={setFirstDue} /></div>
        {(state.cards || []).filter(c => !c.archived).length > 0 && (
          <div className="field"><label>Cartão</label>
            <ChipRow label="Cartão" wrap>
              {(state.cards || []).filter(c => !c.archived).map(c => <Chip key={c.id} selected={cardId === c.id} onClick={() => setCardId(c.id)}>{c.name}</Chip>)}
              <Chip selected={!cardId} onClick={() => setCardId('')}>Sem cartão</Chip>
            </ChipRow>
          </div>
        )}
      </> : <p className="tiny">Valor, parcelas e vencimento não mudam aqui porque já há parcela paga ou vencida: mudar agora reescreveria faturas já fechadas. Se o valor estiver errado, cancele as parcelas que faltam e lance de novo.</p>}
      <div className="field"><label>Observação</label><input className="input" maxLength={200} value={note} onChange={e => setNote(e.target.value)} /></div>
      <button type="button" className="btn btn-primary btn-block" disabled={!valid} onClick={save}>Salvar correção</button>
    </div>
  )
}

function PartialPaymentBox({ installment, left, onDone }: { installment: Installment; left: number; onDone: () => void }) {
  const { dispatch } = useStore()
  const toast = useToast()
  const [value, setValue] = useState('')
  const v = parseMoney(value) || 0

  return (
    <div className="card" style={{ padding: '12px 14px', marginTop: 10, borderColor: 'var(--warning)', borderWidth: 1.5 }}>
      <p className="tiny" style={{ marginBottom: 8 }}>
        Pagamento parcial da parcela {installment.number} — restam {fmtBRL(left)}.
      </p>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" inputMode="decimal" autoFocus placeholder="0,00" value={value} onChange={e => setValue(e.target.value)} />
        <button className="btn btn-primary btn-sm" disabled={!(v > 0 && v <= left + 0.009)} onClick={() => {
          if (left - v < 0.009) {
            dispatch({ type: 'payInstallment', id: installment.id, paidAt: todayISO(), paidTime: nowPaymentTime() })
            toast({ text: 'Parcela quitada.' })
          } else {
            dispatch({ type: 'partialPayInstallment', id: installment.id, amount: v, paidAt: todayISO(), paidTime: nowPaymentTime() })
            toast({ text: `Pagamento parcial registrado. Restam ${fmtBRL(left - v)}.` })
          }
          onDone()
        }}>Registrar</button>
        <button className="chip" onClick={onDone}>Cancelar</button>
      </div>
    </div>
  )
}

// ---------------- PROJEÇÕES ----------------

function ProjectionsTab() {
  const { state } = useStore()
  const simples = !isDriver(state.settings)
  const [months, setMonths] = useState(12)
  const [view, setView] = useState<'months' | 'timeline'>('months')
  const proj = useMemo(() => monthlyProjections(state, months), [state, months])
  const hasData = hasProjectionData(state)

  const timeline = useMemo(() => {
    const t = todayISO()
    const end = new Date(fromISO(t).getFullYear(), fromISO(t).getMonth() + 3, 0)
    return commitmentTimeline(state, t, toISO(end))
  }, [state])

  if (!hasData) {
    return (
      <div className="card">
        <EmptyState scene="planejamento" text="Adicione entradas, contas ou parcelas para visualizar uma projeção futura." />
      </div>
    )
  }

  return (
    <>
      <div className="chips" style={{ marginBottom: 12 }}>
        <button className={`chip ${view === 'months' ? 'active' : ''}`} onClick={() => setView('months')}>Mês a mês</button>
        <button className={`chip ${view === 'timeline' ? 'active' : ''}`} onClick={() => setView('timeline')}>{simples ? 'Por data' : 'Linha do tempo'}</button>
      </div>

      {view === 'months' && (
        <>
          <p className="tiny" style={{ marginBottom: 10 }}>
            Projeção com base nas entradas, contas e parcelas que você cadastrou. Pode mudar com novos lançamentos.
          </p>
          <div className="stack">
            {proj.map(m => (
              <div key={m.monthKey} className="card" style={m.tight ? { borderColor: 'var(--warning)', borderWidth: 1.5 } : undefined}>
                <div className="spread">
                  <h3 style={{ textTransform: 'capitalize' }}>{m.label}{m.isCurrent ? ' (mês atual)' : ''}</h3>
                  <span className={`badge ${m.runningBalance >= 0 ? 'pos' : 'neg'}`}>{fmtBRL(m.runningBalance)}</span>
                </div>
                <div className="stack small" style={{ marginTop: 10, gap: 4 }}>
                  <div className="spread"><span className="muted">{simples ? 'Vai entrar' : 'Entradas previstas'}</span><span className="mono-num amount-pos">+ {fmtBRL(m.incomes)}</span></div>
                  <div className="spread"><span className="muted">{simples ? 'Contas de todo mês' : 'Contas previstas'}</span><span className="mono-num amount-neg">− {fmtBRL(m.bills)}</span></div>
                  <div className="spread"><span className="muted">{simples ? 'Parcelas e faturas' : 'Parcelas e faturas previstas'}</span><span className="mono-num amount-neg">− {fmtBRL(m.installments)}</span></div>
                  <div className="divider" style={{ margin: '6px 0' }} />
                  <div className="spread" style={{ fontWeight: 700 }}>
                    <span>{simples ? (m.net >= 0 ? 'Deve sobrar no mês' : 'Deve faltar no mês') : 'Resultado previsto do mês'}</span>
                    <span className={m.net >= 0 ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{fmtBRL(simples ? Math.abs(m.net) : m.net)}</span>
                  </div>
                  <div className="spread"><span className="muted">{simples ? 'Deve ficar na conta' : 'Saldo estimado acumulado'}</span><span className="mono-num">{fmtBRL(m.runningBalance)}</span></div>
                  <div className="spread"><span className="muted">{simples ? 'Daria para guardar' : 'Estimado disponível para guardar'}</span><span className="mono-num">{fmtBRL(m.savable)}</span></div>
                  {m.incomes > 0 && (
                    <div className="spread"><span className="muted">{simples ? 'Já comprometido' : 'Comprometimento da renda'}</span><span className="mono-num">{m.commitmentPct}%</span></div>
                  )}
                </div>
                {(m.installments > 0 || m.bills > 0) && (
                  <p className="tiny" style={{ marginTop: 8 }}>
                    Em {m.label}, estão previstos {fmtBRL(m.installments + m.bills)} em parcelas e contas.
                    {m.incomes > 0 ? ` Considerando suas entradas cadastradas, o saldo estimado é ${fmtBRL(m.runningBalance)}.` : ''}
                  </p>
                )}
                {m.tight && (m.net < 0 ? (
                  <p className="tiny" style={{ marginTop: 6, color: 'var(--warning)' }}>
                    Mês mais apertado: as obrigações previstas passam das entradas previstas.
                  </p>
                ) : (
                  // Mês sem saída nenhuma não está "apertado": o negativo vem dos
                  // meses anteriores e só se repete. Sem entrada cadastrada, o app
                  // não tem como saber o que vai entrar.
                  <p className="tiny" style={{ marginTop: 6, color: 'var(--warning)' }}>
                    Neste mês não sai nada; a conta segue em {fmtBRL(m.runningBalance)} por causa das parcelas dos meses anteriores.
                    {m.incomes === 0 && <> Cadastre o que entra todo mês para a previsão fechar. <Link to="/planejamento" className="link">Abrir contas e entradas</Link></>}
                  </p>
                ))}
              </div>
            ))}
          </div>
          <button className="btn btn-soft btn-block" style={{ marginTop: 14 }} onClick={() => setMonths(m => m + 12)}>
            Ver mais 12 meses
          </button>
          <p className="tiny" style={{ textAlign: 'center', marginTop: 10 }}>
            Essa é uma projeção e pode mudar com novos lançamentos.
          </p>
        </>
      )}

      {view === 'timeline' && (
        <>
          <p className="tiny" style={{ marginBottom: 10 }}>
            Vencimentos dos próximos 3 meses. A fatura do cartão aparece uma única vez, já somando
            suas parcelas — elas não são contadas duas vezes.
          </p>
          {timeline.length === 0 ? (
            <div className="card"><p className="small muted" style={{ margin: 0 }}>Nenhum vencimento nos próximos 3 meses.</p></div>
          ) : (
            <div className="card" style={{ padding: '4px 16px' }}>
              {timeline.map((e, i) => (
                <div key={i} className="row list-item">
                  <div className="tiny mono-num" style={{ width: 46, flex: '0 0 auto' }}>{fmtDateShort(e.date)}</div>
                  <div className="grow">
                    <div className="small" style={{ fontWeight: 650 }}>{e.label}</div>
                    <div className="tiny">{e.detail}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="mono-num small amount-neg">− {fmtBRL(e.amount)}</div>
                    <div className="tiny" style={{ color: e.status === 'vencido' ? 'var(--danger)' : e.status === 'pago' ? 'var(--positive)' : undefined }}>
                      {e.status}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </>
  )
}
