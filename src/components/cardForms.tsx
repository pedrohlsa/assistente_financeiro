import { suggestedClosingDay } from '../services/cards'
import { CategoryIcon } from '../components/CategoryIcon'
import { Chip, ChipRow, Picker } from '../components/design'
import { DateField } from '../components/DateField'
// Formulários de cartões, compras parceladas, faturas e assinaturas.
// Nenhum deles cria despesa em `transactions`: compras viram InstallmentPlan e
// só as parcelas entram no fluxo mensal (ver services/cards.ts).
import React, { useMemo, useState } from 'react'
import { applyAssistantBatch, useStore } from '../store/store'
import { isActionFailure } from '../assistant/contracts'
import { ConfirmDialog, MoneyInput, useToast } from './ui'
import {
  CreditCard, InstallmentPlan, RecurringCardCharge,
} from '../models/types'
import { fmtBRL, fmtDateShort, nowPaymentTime, parseMoney, todayISO, uid } from '../utils/format'
import {
  activeCards, buildInstallments, cardInvoice, cardById, cardLimits, findCardByExactName, planInstallments,
  futureInvoicePaymentDate, round2, settleableInstallmentIds, simulatePurchase, splitInstallmentAmounts,
  suggestedDueDay, suggestedFirstDueDate, validPaymentDate,
} from '../services/cards'
import { monthKey } from '../utils/format'
import { currentBalance } from '../services/calc'
import { isBusiness, isDriver } from '../services/profile'
import { sentenceCase } from '../utils/text'

import { initialCategory, profileCategories } from '../data/categories'

const CARD_COLORS = ['#6C5CE7', '#0984E3', '#00B894', '#E17055', '#D63031', '#2D3436']

/**
 * Número de parcelas válido, ou null. Nunca "corrige" um valor absurdo em
 * silêncio — o formulário mostra o erro e não deixa salvar.
 */
/** Rótulo do formulário: fora do motorista, a palavra do dia a dia (regra 2: motorista igual). */
const ROTULO_SIMPLES: Record<string, string> = {"Instituição (opcional)": "Banco (opcional)", "Fatura atual em aberto (opcional)": "Quanto já tem na fatura de agora (opcional)", "Dia do fechamento": "Dia em que a fatura fecha", "Dia do vencimento": "Dia em que a fatura vence", "Cor de identificação": "Cor do cartão", "Juros ou acréscimo total (opcional)": "Juros ou acréscimo (opcional)", "1º vencimento": "Primeira parcela vence em", "Estabelecimento (opcional)": "Onde comprou (opcional)", "Cartão utilizado": "Qual cartão", "Valor cobrado no cartão (R$)": "Quanto vai ser cobrado no cartão (R$)", "Valor líquido recebido (R$)": "Quanto caiu na sua mão (R$)", "Pessoa ou estabelecimento (opcional)": "De quem ou de onde (opcional)", "Credor / origem (opcional)": "Para quem você paga (opcional)"}
const rotulo = (simples: boolean, texto: string) => (simples && ROTULO_SIMPLES[texto]) || texto

function clampCount(v: string): number | null {
  const n = parseInt(String(v).trim(), 10)
  if (!Number.isFinite(n) || n < 1 || n > 120) return null
  return n
}

export function CardForm({ onDone, card: initialCard }: { onDone: () => void; card?: CreditCard }) {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const toast = useToast()
  // Ao escolher "Editar o existente" o formulário passa a editar o cartão duplicado.
  const [card, setCard] = useState<CreditCard | undefined>(initialCard)
  const [name, setName] = useState(card?.name || '')
  const [institution, setInstitution] = useState(card?.institution || '')
  const [last4, setLast4] = useState(card?.lastFourDigits || '')
  const [limit, setLimit] = useState(card ? String(card.limit) : '')
  // Cartão novo começa sem dia: o 25 pré-preenchido virava o fechamento de quem
  // só passava pelo campo.
  const [closingDay, setClosingDay] = useState(card?.closingDay ? String(card.closingDay) : '')
  const [dueDay, setDueDay] = useState(card ? String(card.dueDay) : '')
  const [initial, setInitial] = useState(card?.initialInvoiceBalance ? String(card.initialInvoiceBalance) : '')
  const [color, setColor] = useState(card?.color || CARD_COLORS[0])
  const [notes, setNotes] = useState(card?.notes || '')
  const [askDuplicate, setAskDuplicate] = useState(false)

  /** Dia do mês válido. Devolve null em vez de corrigir em silêncio. */
  const dayValue = (v: string): number | null => {
    const t = v.trim()
    if (!t) return null
    if (!/^\d{1,2}$/.test(t)) return null
    const n = parseInt(t, 10)
    return n >= 1 && n <= 31 ? n : null
  }

  const closingTyped = dayValue(closingDay)
  const dueTyped = dueDay.trim() ? dayValue(dueDay) : null
  // Quem cadastra sabe o VENCIMENTO; o fechamento costuma ser 7 dias antes
  // (vence dia 13, fecha dia 6). Dá para mudar escrevendo o dia.
  const closingSuggested = !closingDay.trim() && dueTyped ? suggestedClosingDay(dueTyped) : null
  const closing = closingTyped ?? closingSuggested
  const dueSuggested = closingTyped ? suggestedDueDay(closingTyped) : null
  const effectiveDue = dueTyped ?? dueSuggested

  const closingError = closingDay.trim() && closing === null
    ? 'Informe um dia entre 1 e 31.' : ''
  const dueError = dueDay.trim() && dueTyped === null
    ? 'Informe um dia entre 1 e 31 ou deixe em branco.' : ''

  const duplicate = findCardByExactName(state, name, card?.id)
  const sameLast4 = !!duplicate && !!last4.replace(/\D/g, '') &&
    duplicate.lastFourDigits === last4.replace(/\D/g, '').slice(-4)
  const valid = !!name.trim() && closing !== null && !dueError && effectiveDue !== null

  const commit = () => {
    if (!valid) return
    const patch = {
      name: name.trim(),
      institution: institution.trim() || undefined,
      lastFourDigits: last4.replace(/\D/g, '').slice(-4) || undefined,
      limit: parseMoney(limit) || 0,
      closingDay: closing!,
      dueDay: effectiveDue!,
      initialInvoiceBalance: parseMoney(initial) || undefined,
      color,
      notes: notes.trim() || undefined,
    }
    if (card) {
      dispatch({ type: 'updateCard', id: card.id, patch })
      toast({ text: 'Cartão atualizado.' })
    } else {
      dispatch({ type: 'addCard', card: { id: uid(), ...patch, createdAt: todayISO() } })
      toast({ text: 'Cartão cadastrado.' })
    }
    setAskDuplicate(false)
    onDone()
  }

  const save = () => {
    if (!valid) return
    // Duplicidade não bloqueia: dá para ter dois cartões com nome parecido.
    if (duplicate) { setAskDuplicate(true); return }
    commit()
  }

  /** Carrega o cartão duplicado no formulário em vez de criar um segundo. */
  const editExisting = () => {
    const c = duplicate!
    setCard(c)
    setName(c.name)
    setInstitution(c.institution || '')
    setLast4(c.lastFourDigits || '')
    setLimit(String(c.limit))
    setClosingDay(String(c.closingDay))
    setDueDay(String(c.dueDay))
    setInitial(c.initialInvoiceBalance ? String(c.initialInvoiceBalance) : '')
    setColor(c.color || CARD_COLORS[0])
    setNotes(c.notes || '')
    setAskDuplicate(false)
    toast({ text: `Editando o cartão “${c.name}”.` })
  }

  return (
    <div className="stack">
      <p className="tiny">
        Não pedimos o número completo do cartão, código de segurança nem senha — só o
        necessário para acompanhar faturas e limites.
      </p>
      <div className="form-grid">
        <div className="field full"><label>Nome do cartão</label>
          <input aria-label="Nome do cartão" className="input" autoFocus placeholder={isBusiness(state.settings) ? "Ex.: Riachuelo da Ana, Riachuelo da vó" : "ex.: Nubank, Cartão do banco X"} value={name} onChange={e => setName(e.target.value)} />
        </div>
        <div className="field"><label>{rotulo(simples, "Instituição (opcional)")}</label>
          <input aria-label={rotulo(simples, "Instituição (opcional)")} className="input" placeholder="ex.: Nu, Inter" value={institution} onChange={e => setInstitution(e.target.value)} />
        </div>
        <div className="field"><label>Final (4 dígitos, opcional)</label>
          <input aria-label="Final (4 dígitos, opcional)" className="input" inputMode="numeric" maxLength={4} placeholder="1234" value={last4} onChange={e => setLast4(e.target.value)} />
        </div>
        <div className="field"><label>Limite total (R$)</label>
          <MoneyInput aria-label="Limite total (R$)" value={limit} onChange={setLimit} />
        </div>
        <div className="field"><label>{rotulo(simples, "Fatura atual em aberto (opcional)")}</label>
          <MoneyInput aria-label={rotulo(simples, "Fatura atual em aberto (opcional)")} value={initial} onChange={setInitial} />
        </div>
        <div className="field"><label>{rotulo(simples, "Dia do vencimento")}</label>
          <input aria-label={rotulo(simples, "Dia do vencimento")} className="input" inputMode="numeric" maxLength={2} placeholder={dueSuggested ? String(dueSuggested) : ''} value={dueDay} onChange={e => setDueDay(e.target.value)} />
          {dueError
            ? <span className="tiny" style={{ color: 'var(--danger)' }}>{dueError}</span>
            : <span className="tiny">
                {dueDay.trim()
                  ? 'Dia em que a fatura vence.'
                  : dueSuggested
                    ? `Se ficar em branco, usaremos 7 dias após o fechamento — dia ${dueSuggested}. Você pode editar antes de salvar.`
                    : 'Se ficar em branco, usaremos 7 dias após o fechamento.'}
              </span>}
        </div>
        <div className="field"><label>{rotulo(simples, "Dia do fechamento")}</label>
          <input aria-label={rotulo(simples, "Dia do fechamento")} className="input" inputMode="numeric" maxLength={2}
            placeholder={closingSuggested ? String(closingSuggested) : ''} value={closingDay} onChange={e => setClosingDay(e.target.value)} />
          {closingError ? <span className="tiny" style={{ color: 'var(--danger)' }}>{closingError}</span>
            : closingSuggested ? <span className="tiny">Fecha dia {closingSuggested}, 7 dias antes do vencimento. Se for outro dia, escreva aqui.</span> : null}
        </div>
        <div className="field full"><label>{rotulo(simples, "Cor de identificação")}</label>
          <div className="chips">
            {CARD_COLORS.map(c => (
              <button key={c} onClick={() => setColor(c)} aria-label={`Cor ${c}`}
                style={{
                  width: 34, height: 34, borderRadius: 10, background: c, flex: '0 0 auto', cursor: 'pointer',
                  border: color === c ? '3px solid var(--text)' : '1px solid var(--border)',
                }} />
            ))}
          </div>
        </div>
        <div className="field full"><label>Observações (opcional)</label>
          <input aria-label="Observações (opcional)" className="input" value={notes} onChange={e => setNotes(e.target.value)} />
        </div>
      </div>
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>
        {card ? 'Salvar alterações' : 'Cadastrar cartão'}
      </button>

      <ConfirmDialog
        open={askDuplicate}
        onClose={() => setAskDuplicate(false)}
        title={sameLast4
          ? 'Este cartão parece já estar cadastrado com o mesmo nome e final.'
          : `Já existe um cartão chamado “${duplicate?.name || name}”.`}
        text={sameLast4
          ? `“${duplicate?.name}” já existe com o final ····${duplicate?.lastFourDigits}. Cadastrar de novo cria um segundo cartão e o limite passa a ser contado em dobro.`
          : 'Deseja cadastrar outro mesmo assim?'}
        actions={[
          { label: 'Cadastrar mesmo assim', onClick: commit, tone: sameLast4 ? 'soft' : 'primary' },
          { label: 'Editar o existente', onClick: editExisting },
        ]}
      />
    </div>
  )
}

/** Atalhos de parcelamento mais usados; "Mais" abre o campo numérico livre. */
const COUNT_SHORTCUTS = [1, 2, 3, 4]
const MAX_INSTALLMENTS = 120

/**
 * Explicação do ajuste de centavos. A divisão exata quase nunca fecha: a última
 * parcela absorve a diferença. O texto não pode parecer cobrança extra.
 */
function RoundingNote({ amounts, total }: { amounts: number[]; total: number }) {
  if (amounts.length < 2) return null
  const last = amounts[amounts.length - 1]
  if (Math.abs(last - amounts[0]) < 0.005) return null
  const diff = Math.round((last - amounts[0]) * 100) / 100
  return (
    <p className="tiny" style={{ margin: '4px 0 0' }}>
      {amounts.length - 1} parcelas de {fmtBRL(amounts[0])} · última parcela de {fmtBRL(last)}.
      A última parcela recebeu um ajuste de {fmtBRL(Math.abs(diff))} para que a soma seja
      exatamente {fmtBRL(total)}.
    </p>
  )
}

/** Seletor de parcelas com atalhos (item 16). */
/**
 * Valor da compra parcelada: o TOTAL ou o valor de CADA PARCELA. Quem lê o
 * carnê vê "10x de 120", não "1.200". Por parcela, o total é parcela × vezes.
 */
function ValueModeField({ modo, setModo, value, setValue, label }: {
  modo: 'total' | 'parcela'; setModo: (m: 'total' | 'parcela') => void; value: string; setValue: (v: string) => void; label: string
}) {
  return (
    <div className="field full">
      <ChipRow label="Como você sabe o valor">
        <Chip selected={modo === 'total'} onClick={() => setModo('total')}>Valor total</Chip>
        <Chip selected={modo === 'parcela'} onClick={() => setModo('parcela')}>Valor de cada parcela</Chip>
      </ChipRow>
      <label>{modo === 'parcela' ? 'Valor de cada parcela (R$)' : label}</label>
      <MoneyInput aria-label={modo === 'parcela' ? 'Valor de cada parcela (R$)' : label} value={value} onChange={setValue} />
    </div>
  )
}

/** Total a partir do que foi digitado: por parcela, multiplica pelas vezes. */
const totalDigitado = (modo: 'total' | 'parcela', valor: string, n: number | null) =>
  modo === 'parcela' ? (n ? round2((parseMoney(valor) || 0) * n) : 0) : parseMoney(valor) || 0

function InstallmentCount({ count, setCount }: { count: string; setCount: (v: string) => void }) {
  const n = parseInt(count, 10)
  const isShortcut = COUNT_SHORTCUTS.includes(n)
  const [free, setFree] = useState(!isShortcut)
  const invalid = count.trim() !== '' && (!Number.isFinite(n) || n < 1 || n > MAX_INSTALLMENTS)
  return (
    <div className="field full">
      <label>Parcelas</label>
      <div className="chips">
        {COUNT_SHORTCUTS.map(c => (
          <button key={c} className={`chip ${!free && n === c ? 'active' : ''}`}
            onClick={() => { setFree(false); setCount(String(c)) }}>{c}x</button>
        ))}
        <button className={`chip ${free ? 'active' : ''}`} onClick={() => setFree(true)}>Mais</button>
      </div>
      {free && (
        <input className="input" inputMode="numeric" autoFocus style={{ marginTop: 8 }}
          placeholder={`Quantas parcelas? (até ${MAX_INSTALLMENTS})`}
          value={count} onChange={e => setCount(e.target.value.replace(/\D/g, ''))} />
      )}
      {invalid && (
        <span className="tiny" style={{ color: 'var(--danger)' }}>
          Informe um número de parcelas entre 1 e {MAX_INSTALLMENTS}.
        </span>
      )}
    </div>
  )
}

/** Compra no crédito — à vista (1x) ou parcelada. */
export function PurchaseForm({ onDone, defaultCardId }: { onDone: () => void; defaultCardId?: string }) {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const toast = useToast()
  const cards = activeCards(state)
  const [cardId, setCardId] = useState(defaultCardId || cards[0]?.id || '')
  const [description, setDescription] = useState('')
  const [total, setTotal] = useState('')
  const [count, setCount] = useState('1')
  const [purchaseDate, setPurchaseDate] = useState(todayISO())
  const [category, setCategory] = useState(()=>initialCategory(state.categories,state.settings,'expense','compras'))
  const [origin, setOrigin] = useState('')
  const [interest, setInterest] = useState('')
  const [note, setNote] = useState('')
  const [customFirstDue, setCustomFirstDue] = useState<string>()

  const card = cardById(state, cardId)
  const today = todayISO()
  const dateValid = validPaymentDate(purchaseDate, today)
  // Valor da compra + juros = TOTAL FINANCIADO. É o total financiado que vira
  // parcelas, fatura e projeção — os juros não podem ficar só decorando a tela.
  const [modoValor, setModoValor] = useState<'total' | 'parcela'>('total')
  const n = clampCount(count)
  const principalV = totalDigitado(modoValor, total, n)
  const interestV = parseMoney(interest) || 0
  const financedV = round2(principalV + interestV)
  const [invalidDue,setInvalidDue]=useState(false)
  const firstDue = customFirstDue ?? (dateValid ? suggestedFirstDueDate(card, purchaseDate) : '')
  const preview = dateValid && financedV > 0 && n ? simulatePurchase(financedV, n, firstDue) : null
  const amounts = financedV > 0 && n ? splitInstallmentAmounts(financedV, n) : []

  const cats = profileCategories(state.categories, state.settings, 'expense')
  // Passou do limite? O banco teria recusado ou o valor está errado: pergunta
  // antes de comer o limite em silêncio.
  const limites = card && card.limit > 0 ? cardLimits(state, card) : undefined
  const passaLimite = !!limites && financedV > limites.available + 0.009
  const [confirmaLimite, setConfirmaLimite] = useState(false)
  const valid = principalV > 0 && n !== null && dateValid && !!firstDue && !invalidDue && (!passaLimite || confirmaLimite)

  const save = () => {
    if (!valid || !validPaymentDate(purchaseDate)) return
    const plan: InstallmentPlan = {
      id: uid(),
      description: sentenceCase(description) || 'Compra no cartão',
      cardId: cardId || undefined,
      categoryId: category,
      totalAmount: financedV,
      principalAmount: interestV > 0 ? principalV : undefined,
      installmentCount: n!,
      firstDueDate: firstDue,
      purchaseDate,
      interestAmount: interestV > 0 ? interestV : undefined,
      source: origin.trim() || undefined,
      status: 'active',
      operationType: cardId ? 'card-purchase' : 'standalone',
      note: note.trim() || undefined,
      profileAtCreation: state.settings.profile,
      createdAt: todayISO(),
    }
    dispatch({ type: 'addPlan', plan, installments: buildInstallments(plan, uid) })
    toast({ text: n! > 1 ? `Compra em ${n}x registrada.` : 'Compra registrada.' })
    onDone()
  }

  return (
    <div className="stack">
      {cards.length === 0 && (
        <p className="tiny">Nenhum cartão cadastrado — a compra será registrada como parcelamento sem cartão.</p>
      )}
      <div className="form-grid">
        <div className="field full"><label>O que você comprou?</label>
          <input aria-label="O que você comprou?" className="input" autoFocus placeholder="ex.: computador, geladeira" value={description} onChange={e => setDescription(e.target.value)} />
        </div>
        <ValueModeField modo={modoValor} setModo={setModoValor} value={total} setValue={setTotal} label="Valor da compra (R$)" />
        {modoValor === 'parcela' && principalV > 0 && <p className="tiny" style={{ margin: 0 }}>Total da compra: {fmtBRL(principalV)}.</p>}
        <div className="field"><label>{rotulo(simples, "Juros ou acréscimo total (opcional)")}</label>
          <MoneyInput aria-label={rotulo(simples, "Juros ou acréscimo total (opcional)")} value={interest} onChange={setInterest} />
          <span className="tiny">Valor adicional cobrado além do preço da compra.</span>
        </div>
        <InstallmentCount count={count} setCount={setCount} />
        {cards.length > 0 && (
          <div className="field full"><label>Cartão</label>
            <Picker label="Cartão" value={cardId} onChange={v=>setCardId(v)} options={[...cards.map(c=>({value:c.id,label:c.name,description:c.lastFourDigits?'Final '+c.lastFourDigits:undefined})),{value:'',label:'Sem cartão (boleto, carnê, acordo)'}]}/>
          </div>
        )}
        <div className="field"><label htmlFor="purchase-date">Data da compra</label>
          <DateField label="Data da compra" id="purchase-date" max={today} value={purchaseDate}
            onChange={setPurchaseDate} />
          {!dateValid && <p className="tiny muted">Informe uma data válida até hoje.</p>}
        </div>
        <div className="field"><label>{rotulo(simples, "1º vencimento")}</label>
          <DateField label="Primeiro vencimento" value={firstDue} onChange={setCustomFirstDue} onInvalidChange={setInvalidDue} />
        </div>
        <div className="field full"><label>Categoria</label>
          <Picker label="Categoria" value={category} onChange={v=>setCategory(v)} options={[...cats.map(c=>({value:c.id,label:c.name,icon:<CategoryIcon id={c.id} name={c.name}/>}))]}/>
        </div>
        <div className="field full"><label>{rotulo(simples, "Estabelecimento (opcional)")}</label>
          <input aria-label={rotulo(simples, "Estabelecimento (opcional)")} className="input" value={origin} onChange={e => setOrigin(e.target.value)} />
        </div>
        <div className="field full"><label>Observação (opcional)</label>
          <input aria-label="Observação (opcional)" className="input" value={note} onChange={e => setNote(e.target.value)} />
        </div>
      </div>

      {preview && (
        <div className="card" style={{ padding: '12px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
          {interestV > 0 && (
            <div className="stack tiny" style={{ gap: 3, marginBottom: 8 }}>
              <div className="spread"><span>Valor da compra</span><span className="mono-num">{fmtBRL(principalV)}</span></div>
              <div className="spread"><span>+ Juros ou acréscimo</span><span className="mono-num">{fmtBRL(interestV)}</span></div>
              <div className="spread" style={{ fontWeight: 700 }}><span>= Total financiado</span><span className="mono-num">{fmtBRL(financedV)}</span></div>
            </div>
          )}
          <p className="small" style={{ margin: 0, fontWeight: 650 }}>
            {n! > 1 ? `${n}x de ${fmtBRL(preview.installmentAmount)}` : `1x de ${fmtBRL(preview.installmentAmount)}`} · total {fmtBRL(preview.totalAmount)}
          </p>
          <p className="tiny" style={{ margin: '4px 0 0' }}>
            1ª parcela em {fmtDateShort(preview.firstDueDate)}
            {n! > 1 ? ` · última em ${fmtDateShort(preview.lastDueDate)}` : ''}
          </p>
          <RoundingNote amounts={amounts} total={financedV} />
          <p className="tiny" style={{ margin: '4px 0 0' }}>
            Sua projeção mensal será reduzida em {fmtBRL(preview.installmentAmount)} pelos próximos {n} mês(es).
          </p>
        </div>
      )}
      {passaLimite && (
        <div className="card" role="alert" style={{ padding: '10px 14px', borderColor: 'var(--warning)', borderWidth: 1.5 }}>
          <p className="tiny" style={{ margin: 0 }}>
            Limite do {card!.name} excedido: disponível {fmtBRL(limites!.available)}, e esta compra é de {fmtBRL(financedV)}. Tem certeza de que foi esse valor?
          </p>
          <label className="row" style={{ gap: 8, marginTop: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={confirmaLimite} onChange={e => setConfirmaLimite(e.target.checked)} />
            <span className="tiny">Sim, foi esse valor.</span>
          </label>
        </div>
      )}
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>Registrar compra</button>
    </div>
  )
}

/** Recebeu dinheiro agora e ficou com dívida parcelada no cartão (seção 7). */
export function FinancedInflowForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const toast = useToast()
  const cards = activeCards(state)
  const [cardId, setCardId] = useState(cards[0]?.id || '')
  const [charged, setCharged] = useState('')
  const [received, setReceived] = useState('')
  const [count, setCount] = useState('1')
  const [date, setDate] = useState(todayISO())
  const [source, setSource] = useState('')
  const [note, setNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [customFirstDue, setCustomFirstDue] = useState<string>()

  const card = cardById(state, cardId)
  const today = todayISO()
  const dateValid = validPaymentDate(date, today)
  const chargedV = parseMoney(charged) || 0
  const receivedV = parseMoney(received) || 0
  const cost = Math.max(chargedV - receivedV, 0)
  const n = clampCount(count) ?? 1
  const [invalidDue,setInvalidDue]=useState(false)
  const firstDue = customFirstDue ?? (dateValid ? suggestedFirstDueDate(card, date) : '')
  const amounts = chargedV > 0 ? splitInstallmentAmounts(chargedV, n) : []
  const valid = chargedV > 0 && receivedV > 0 && receivedV <= chargedV && confirmed && clampCount(count) !== null && dateValid && !!firstDue && !invalidDue

  const save = () => {
    const at = todayISO()
    if (!valid || !validPaymentDate(date, at)) return
    const plan: InstallmentPlan = {
      id: uid(),
      description: 'Entrada financiada pelo cartão',
      cardId: cardId || undefined,
      categoryId: 'outros-out',
      totalAmount: chargedV,
      installmentCount: n,
      firstDueDate: firstDue,
      purchaseDate: date,
      feeAmount: cost,
      source: source.trim() || undefined,
      status: 'active',
      operationType: 'financed-cash-inflow',
      netReceived: receivedV,
      note: note.trim() || undefined,
      profileAtCreation: state.settings.profile,
      createdAt: todayISO(),
    }
    dispatch({
      type: 'addPlan', plan, installments: buildInstallments(plan, uid),
      cashInflow: {
        id: uid(), type: 'financed-cash-inflow', amount: receivedV, category: 'outros-in',
        description: 'Entrada financiada pelo cartão', date, source: 'manual',
        time: date === at ? nowPaymentTime() : undefined,
        profileAtCreation: state.settings.profile,
      },
    })
    toast({ text: 'Operação registrada.' })
    onDone()
  }

  return (
    <div className="stack">
      <p className="small muted">
        Use isto quando você recebeu dinheiro agora e ficou com uma dívida parcelada no cartão.
        O valor recebido <strong>não</strong> é contado como renda, salário ou lucro — seu
        patrimônio não aumentou, você apenas antecipou dinheiro assumindo uma dívida.
      </p>
      <div className="form-grid">
        {cards.length > 0 && (
          <div className="field full"><label>{rotulo(simples, "Cartão utilizado")}</label>
            <Picker label="Cartão" value={cardId} onChange={v=>setCardId(v)} options={[...cards.map(c=>({value:c.id,label:c.name})),{value:'',label:'Sem cartão cadastrado'}]}/>
          </div>
        )}
        <div className="field"><label>{rotulo(simples, "Valor cobrado no cartão (R$)")}</label>
          <MoneyInput aria-label={rotulo(simples, "Valor cobrado no cartão (R$)")} autoFocus value={charged} onChange={setCharged} />
        </div>
        <div className="field"><label>{rotulo(simples, "Valor líquido recebido (R$)")}</label>
          <MoneyInput aria-label={rotulo(simples, "Valor líquido recebido (R$)")} value={received} onChange={setReceived} />
        </div>
        <InstallmentCount count={count} setCount={setCount} />
        <div className="field full"><label htmlFor="financed-inflow-date">Data da operação</label>
          <DateField label="Data" id="financed-inflow-date" max={today} value={date}
            onChange={setDate} />
          {!dateValid && <p className="tiny muted">Informe uma data válida até hoje.</p>}
        </div>
        <div className="field full"><label>{rotulo(simples, "1º vencimento")}</label>
          <DateField label="Primeiro vencimento" value={firstDue} onChange={setCustomFirstDue} onInvalidChange={setInvalidDue} />
        </div>
        <div className="field full"><label>{rotulo(simples, "Pessoa ou estabelecimento (opcional)")}</label>
          <input aria-label={rotulo(simples, "Pessoa ou estabelecimento (opcional)")} className="input" value={source} onChange={e => setSource(e.target.value)} />
        </div>
        <div className="field full"><label>Observação (opcional)</label>
          <input aria-label="Observação (opcional)" className="input" value={note} onChange={e => setNote(e.target.value)} />
        </div>
      </div>

      {chargedV > 0 && receivedV > 0 && (
        <div className="card" style={{ padding: '12px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
          <div className="stack tiny" style={{ gap: 3 }}>
            <div className="spread"><span>Entrou no caixa agora</span><span className="mono-num">{fmtBRL(receivedV)}</span></div>
            <div className="spread"><span>Dívida assumida no cartão</span><span className="mono-num amount-neg">{fmtBRL(chargedV)}</span></div>
            <div className="spread" style={{ fontWeight: 700 }}><span>Custo da operação</span><span className="mono-num amount-neg">{fmtBRL(cost)}</span></div>
            {amounts.length > 0 && (
              <div className="spread"><span>Parcelas</span><span className="mono-num">{n}x de {fmtBRL(amounts[0])}</span></div>
            )}
            <div className="divider" style={{ margin: '6px 0' }} />
            <p style={{ margin: 0 }}>
              Seu patrimônio líquido <strong>não</strong> aumentou {fmtBRL(receivedV)}: você recebeu
              esse valor e passou a dever {fmtBRL(chargedV)}, um custo de {fmtBRL(cost)}.
            </p>
          </div>
        </div>
      )}
      {receivedV > chargedV && chargedV > 0 && (
        <p className="tiny" style={{ color: 'var(--danger)' }}>O valor recebido não pode ser maior que o valor cobrado no cartão.</p>
      )}

      <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
        <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} style={{ marginTop: 3 }} />
        <span className="tiny">Confirmo que desejo registrar esta operação já realizada.</span>
      </label>
      <p className="tiny">
        Esta função apenas registra e projeta uma operação financeira já realizada. Verifique as
        regras contratuais da operadora, da instituição e a legislação aplicável.
      </p>
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>Registrar operação</button>
    </div>
  )
}

/** Parcelamento sem cartão: empréstimo, boleto, acordo, crediário, imposto. */
export function StandalonePlanForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const simples = !isDriver(state.settings)
  const toast = useToast()
  const [description, setDescription] = useState('')
  const [total, setTotal] = useState('')
  const [count, setCount] = useState('12')
  const [alreadyPaid, setAlreadyPaid] = useState('0')
  const [firstDue, setFirstDue] = useState(todayISO())
  const [category, setCategory] = useState(()=>initialCategory(state.categories,state.settings,'expense','outros-out'))
  const [source, setSource] = useState('')
  const [interest, setInterest] = useState('')
  const [note, setNote] = useState('')

  // Mesma regra da compra no crédito: os juros entram no total financiado, que
  // é o que vira parcela, fatura e projeção.
  const [modoValor, setModoValor] = useState<'total' | 'parcela'>('total')
  const countOk = clampCount(count)
  const n = countOk ?? 1
  const principalV = totalDigitado(modoValor, total, countOk)
  const interestV = parseMoney(interest) || 0
  const financedV = round2(principalV + interestV)
  const paidCount = Math.min(Math.max(parseInt(alreadyPaid, 10) || 0, 0), n)
  const amounts = financedV > 0 && countOk ? splitInstallmentAmounts(financedV, n) : []
  const cats = profileCategories(state.categories, state.settings, 'expense')
  const valid = principalV > 0 && !!description.trim() && countOk !== null && validPaymentDate(firstDue, firstDue)

  const save = () => {
    if (!valid) return
    const plan: InstallmentPlan = {
      id: uid(),
      description: sentenceCase(description),
      categoryId: category,
      totalAmount: financedV,
      principalAmount: interestV > 0 ? principalV : undefined,
      installmentCount: n,
      firstDueDate: firstDue,
      purchaseDate: todayISO(),
      interestAmount: interestV > 0 ? interestV : undefined,
      source: source.trim() || undefined,
      status: paidCount >= n ? 'settled' : 'active',
      operationType: 'standalone',
      note: note.trim() || undefined,
      profileAtCreation: state.settings.profile,
      createdAt: todayISO(),
    }
    const installments = buildInstallments(plan, uid, paidCount)
    dispatch({ type: 'addPlan', plan, installments })
    toast({ text: 'Parcelamento registrado.' })
    onDone()
  }

  return (
    <div className="stack">
      <p className="tiny">Empréstimo, carnê, acordo de dívida, crediário, imposto parcelado ou compra dividida com alguém.</p>
      <div className="form-grid">
        <div className="field full"><label>{simples ? 'O que é' : 'Descrição'}</label>
          <input aria-label={simples ? 'O que é' : 'Descrição'} className="input" autoFocus placeholder="ex.: empréstimo, acordo, carnê da loja" value={description} onChange={e => setDescription(e.target.value)} />
        </div>
        <ValueModeField modo={modoValor} setModo={setModoValor} value={total} setValue={setTotal} label="Valor total (R$)" />
        {modoValor === 'parcela' && principalV > 0 && <p className="tiny" style={{ margin: 0 }}>Total: {fmtBRL(principalV)}.</p>}
        <div className="field"><label>{rotulo(simples, "Juros ou acréscimo total (opcional)")}</label>
          <MoneyInput aria-label={rotulo(simples, "Juros ou acréscimo total (opcional)")} value={interest} onChange={setInterest} />
          <span className="tiny">Valor adicional cobrado além do valor original.</span>
        </div>
        <InstallmentCount count={count} setCount={setCount} />
        <div className="field"><label>Parcelas já pagas</label>
          <input aria-label="Parcelas já pagas" className="input" inputMode="numeric" value={alreadyPaid} onChange={e => setAlreadyPaid(e.target.value.replace(/\D/g, ''))} />
          <span className="tiny">O histórico será marcado como pago com data em branco.</span>
        </div>
        <div className="field"><label>{rotulo(simples, "1º vencimento")}</label>
          <DateField label="Primeiro vencimento" value={firstDue} onChange={setFirstDue} />
        </div>
        <div className="field full"><label>Categoria</label>
          <Picker label="Categoria" value={category} onChange={v=>setCategory(v)} options={[...cats.map(c=>({value:c.id,label:c.name,icon:<CategoryIcon id={c.id} name={c.name}/>}))]}/>
        </div>
        <div className="field full"><label>{rotulo(simples, "Credor / origem (opcional)")}</label>
          <input aria-label={rotulo(simples, "Credor / origem (opcional)")} className="input" value={source} onChange={e => setSource(e.target.value)} />
        </div>
        <div className="field full"><label>Observação (opcional)</label>
          <input aria-label="Observação (opcional)" className="input" value={note} onChange={e => setNote(e.target.value)} />
        </div>
      </div>
      {amounts.length > 0 && (
        <div className="card" style={{ padding: '12px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
          {interestV > 0 && (
            <div className="stack tiny" style={{ gap: 3, marginBottom: 8 }}>
              <div className="spread"><span>Valor original</span><span className="mono-num">{fmtBRL(principalV)}</span></div>
              <div className="spread"><span>+ Juros ou acréscimo</span><span className="mono-num">{fmtBRL(interestV)}</span></div>
              <div className="spread" style={{ fontWeight: 700 }}><span>= Total financiado</span><span className="mono-num">{fmtBRL(financedV)}</span></div>
            </div>
          )}
          <p className="small" style={{ margin: 0, fontWeight: 650 }}>{n}x de {fmtBRL(amounts[0])} · total {fmtBRL(financedV)}</p>
          <RoundingNote amounts={amounts} total={financedV} />
          {paidCount > 0 && <p className="tiny" style={{ margin: '4px 0 0' }}>{paidCount} parcela(s) já paga(s) — faltam {n - paidCount}.</p>}
        </div>
      )}
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>Registrar parcelamento</button>
    </div>
  )
}

/** Pagamento de fatura — total ou parcial. Não gera despesa nova. */
/**
 * Três coisas diferentes, cada uma com o seu botão na tela de Cartões:
 * - 'pagar': a fatura que já fechou (ou venceu). O valor cheio é o padrão.
 * - 'adiantar': parte da fatura ainda ABERTA, antes de fechar. Abate do que
 *   vai fechar; depois do fechamento não existe mais adiantamento.
 * - 'outro-cartao': passou outro cartão na maquininha e o dinheiro pagou esta
 *   fatura. A dívida muda de cartão, e a taxa da maquininha é o custo.
 */
export type CardPaymentMode = 'pagar' | 'adiantar' | 'outro-cartao'

export function CardPaymentForm({ onDone, card, referenceMonth, modo = 'pagar' }: { onDone: () => void; card: CreditCard; referenceMonth?: string; modo?: CardPaymentMode }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const mk = referenceMonth || monthKey(todayISO())
  const invoice = useMemo(() => cardInvoice(state, card, mk), [state, card, mk])
  const futurePayment = futureInvoicePaymentDate(state, card, mk)
  const adiantar = modo === 'adiantar'
  const [amount, setAmount] = useState(!adiantar && invoice.pending > 0 ? String(invoice.pending.toFixed(2)).replace('.', ',') : '')
  const [date, setDate] = useState(todayISO())
  const [fromBalance, setFromBalance] = useState(true)
  const [note, setNote] = useState('')
  const [confirmOver, setConfirmOver] = useState(false)
  // "Adiantar a fatura" passando OUTRO cartão na maquininha: o dinheiro que
  // caiu paga esta fatura e a dívida vai para o outro cartão. São duas coisas
  // que já existem — entrada financiada no outro cartão (nunca receita, regra
  // 11) e o pagamento desta fatura descontando do saldo — gravadas num lote
  // só, para o saldo em conta terminar igual e a taxa aparecer como custo.
  const outros = activeCards(state).filter(c => c.id !== card.id)
  const [outroId, setOutroId] = useState(outros[0]?.id || '')
  const [cobrado, setCobrado] = useState('')
  const [vezes, setVezes] = useState('1')
  const outro = outros.find(c => c.id === outroId)
  const viaCartao = modo === 'outro-cartao' && !!outro
  const fechou = todayISO() > invoice.closingDate

  const v = parseMoney(amount) || 0
  const x = cobrado.trim() ? parseMoney(cobrado) : v
  const nVezes = clampCount(vezes)
  const over = v > invoice.pending + 0.009
  const dateValid = validPaymentDate(date)
  const cartaoValido = !viaCartao || (Number.isFinite(x) && x >= v - 0.009 && nVezes !== null)
  // Adiantar é só antes do fechamento e nunca passa do que está na fatura.
  const valid = v > 0 && (!over || (confirmOver && !adiantar)) && (viaCartao || dateValid) && !futurePayment && cartaoValido
    && (!adiantar || !fechou) && (modo !== 'outro-cartao' || !!outro)

  const saveViaCartao = () => {
    if (!outro || nVezes === null) return
    const out = applyAssistantBatch(dispatch, state, [
      { id: uid(), action: { kind: 'financed-cash-inflow', total: round2(x), netReceived: round2(v), installments: nVezes,
        cardName: outro.name, source: `Fatura do ${card.name}` } },
      { id: uid(), action: { kind: 'card-payment', cardId: card.id, cardName: card.name, amount: round2(v), referenceMonth: mk } },
    ], 'manual')
    if (!out.applied) {
      const falha = out.results.find(isActionFailure)
      toast({ text: falha ? falha.message : 'Não consegui registrar.' })
      return
    }
    const taxa = round2(x - v)
    toast({ text: `Fatura do ${card.name} paga com o ${outro.name}${taxa > 0 ? ` (taxa de ${fmtBRL(taxa)})` : ''}.` })
    onDone()
  }

  const save = () => {
    if (!valid) return
    if (viaCartao) return saveViaCartao()
    const fullyPaid = v >= invoice.pending - 0.009
    const settleIds = fullyPaid ? settleableInstallmentIds(state, invoice) : []
    dispatch({
      type: 'addCardPayment',
      payment: { id: uid(), cardId: card.id, amount: v, paymentDate: date,
        paymentTime: date === todayISO() ? nowPaymentTime() : undefined,
        referenceMonth: mk, note: note.trim() || undefined, fromBalance,
        settledInstallmentIds: settleIds },
      settleInstallmentIds: settleIds,
    })
    toast({ text: fullyPaid ? 'Fatura quitada.' : adiantar ? `Adiantamento de ${fmtBRL(v)} registrado. Ficam ${fmtBRL(invoice.pending - v)} para fechar.` : `Pagamento parcial de ${fmtBRL(v)} registrado.` })
    onDone()
  }

  return (
    <div className="stack">
      <div className="card" style={{ padding: '12px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
        <div className="stack tiny" style={{ gap: 3 }}>
          <div className="spread"><span>Total da fatura</span><span className="mono-num">{fmtBRL(invoice.total)}</span></div>
          <div className="spread"><span>Já pago</span><span className="mono-num amount-pos">{fmtBRL(invoice.paid)}</span></div>
          <div className="spread" style={{ fontWeight: 700 }}><span>Pendente</span><span className="mono-num">{fmtBRL(invoice.pending)}</span></div>
          <div className="spread"><span>Vencimento</span><span>{fmtDateShort(invoice.dueDate)}</span></div>
        </div>
      </div>
      <p className="tiny">
        Pagar a fatura não cria uma despesa nova — as compras já foram contadas como parcelas.
        Este registro apenas quita a dívida do cartão.
      </p>
      {futurePayment && <p className="tiny" role="alert">
        Há um pagamento com data futura ({fmtDateShort(futurePayment)}) neste cartão.
        Confira ou remova esse registro antes de pagar a fatura novamente.
      </p>}
      {adiantar && (
        <p className="tiny">
          {fechou
            ? `Esta fatura já fechou no dia ${Number(invoice.closingDate.slice(8, 10))}. Depois do fechamento não dá para adiantar: pague a fatura.`
            : `A fatura fecha no dia ${Number(invoice.closingDate.slice(8, 10))}. O que você adiantar agora sai do que vai fechar${v > 0 && v <= invoice.pending + 0.009 ? `: ficam ${fmtBRL(invoice.pending - v)} para fechar` : ''}.`}
        </p>
      )}
      {modo === 'pagar' && fechou && v > 0 && v < invoice.pending - 0.009 && (
        <p className="tiny" role="note">A fatura já fechou: o normal é pagar o valor cheio. Se pagar só uma parte, o banco costuma cobrar juros sobre o resto.</p>
      )}
      {modo === 'outro-cartao' && !outro && <p className="tiny" role="alert">Cadastre o outro cartão primeiro para registrar o pagamento por ele.</p>}
      <div className="form-grid">
        <div className="field"><label>{viaCartao ? `Quanto foi para a fatura do ${card.name} (R$)` : adiantar ? 'Quanto você adiantou (R$)' : 'Valor pago (R$)'}</label>
          <MoneyInput aria-label="Valor pago (R$)" autoFocus value={amount} onChange={setAmount} />
          {modo === 'pagar' && <span className="tiny">Pagou só uma parte? Digite quanto pagou: o resto continua na fatura.</span>}
        </div>
        {viaCartao ? (
          <>
            <div className="field"><Picker label="Cartão que você passou" value={outroId} onChange={v => setOutroId(v)}
              options={outros.map(c => ({ value: c.id, label: c.name, description: c.lastFourDigits ? 'Final ' + c.lastFourDigits : undefined }))} /></div>
            <div className="field"><label>{`Quanto foi cobrado no ${outro!.name} (R$)`}</label>
              <MoneyInput aria-label="Quanto foi cobrado no outro cartão (R$)" value={cobrado} onChange={setCobrado} placeholder={amount || undefined} />
              <span className="tiny">{Number.isFinite(x) && x > v + 0.009 ? `A maquininha ficou com ${fmtBRL(x - v)}. Esse é o custo de pagar passando o outro cartão.` : 'Em branco = o mesmo valor, sem taxa.'}</span>
              {Number.isFinite(x) && x < v - 0.009 && <span className="tiny" role="alert">O valor cobrado não pode ser menor do que o que foi para a fatura.</span>}
            </div>
            <div className="field"><label>{`Em quantas vezes no ${outro!.name}`}</label>
              <input className="input" inputMode="numeric" aria-label="Em quantas vezes" value={vezes} onChange={e => setVezes(e.target.value)} />
            </div>
            <p className="tiny full">Fica registrado com a data de hoje. Seu saldo em conta não muda: o dinheiro entrou e saiu na mesma hora. A dívida passa para o {outro!.name}.</p>
          </>
        ) : (
          <div className="field"><label>Data do pagamento</label>
            <DateField label="Data" max={todayISO()} value={date} onChange={setDate} />
            {!dateValid && <span className="tiny">Informe a data em que o pagamento já aconteceu, até hoje.</span>}
          </div>
        )}
        <div className="field full"><label>Observação (opcional)</label>
          <input aria-label="Observação (opcional)" className="input" value={note} onChange={e => setNote(e.target.value)} />
        </div>
      </div>
      {!viaCartao && <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={fromBalance} onChange={e => setFromBalance(e.target.checked)} />
        <span className="tiny">Descontar do meu saldo em conta ({fmtBRL(currentBalance(state))})</span>
      </label>}
      {over && (
        <div className="card" style={{ padding: '10px 14px', borderColor: 'var(--warning)', borderWidth: 1.5 }}>
          <p className="tiny" style={{ margin: 0 }}>
            Você está pagando {fmtBRL(v - invoice.pending)} a mais do que o valor pendente ({fmtBRL(invoice.pending)}).
          </p>
          <label className="row" style={{ gap: 8, marginTop: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={confirmOver} onChange={e => setConfirmOver(e.target.checked)} />
            <span className="tiny">Confirmo o valor acima do pendente.</span>
          </label>
        </div>
      )}
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>{adiantar ? 'Registrar adiantamento' : 'Registrar pagamento'}</button>
    </div>
  )
}

/** Assinatura recorrente no cartão — não tem número de parcelas. */
export function CardChargeForm({ onDone, charge, defaultCardId }: {
  onDone: () => void; charge?: RecurringCardCharge; defaultCardId?: string
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const cards = activeCards(state)
  const [cardId, setCardId] = useState(charge?.cardId || defaultCardId || cards[0]?.id || '')
  const [description, setDescription] = useState(charge?.description || '')
  const [amount, setAmount] = useState(charge ? String(charge.amount) : '')
  const [category, setCategory] = useState(()=>charge?.categoryId || initialCategory(state.categories,state.settings,'expense','assinaturas'))
  const [frequency, setFrequency] = useState<RecurringCardCharge['frequency']>(charge?.frequency || 'monthly')
  const [nextDate, setNextDate] = useState(charge?.nextDate || todayISO())
  const [endDate, setEndDate] = useState(charge?.endDate || '')

  const [invalidEnd,setInvalidEnd]=useState(false)
  const datesValid=!!nextDate && !invalidEnd && (!endDate || endDate>=nextDate)
  const v = parseMoney(amount) || 0
  const cats = profileCategories(state.categories, state.settings, 'expense')

  const save = () => {
    if (!datesValid || !(v > 0) || !description.trim() || !cardId) return
    const patch = {
      cardId, description: sentenceCase(description), amount: v, categoryId: category,
      frequency, nextDate, endDate: endDate || undefined,
    }
    if (charge) {
      dispatch({ type: 'updateCardCharge', id: charge.id, patch })
      toast({ text: 'Assinatura atualizada.' })
    } else {
      dispatch({ type: 'addCardCharge', charge: { id: uid(), ...patch, active: true, createdAt: todayISO() } })
      toast({ text: 'Assinatura cadastrada.' })
    }
    onDone()
  }

  return (
    <div className="stack">
      <p className="tiny">
        Cobrança que se repete até você cancelar — streaming, internet, academia, seguro.
        Não é parcelamento: não tem número de parcelas definido.
      </p>
      <div className="form-grid">
        <div className="field full"><label>Descrição</label>
          <input aria-label="Descrição" className="input" autoFocus placeholder="ex.: Netflix, academia" value={description} onChange={e => setDescription(e.target.value)} />
        </div>
        <div className="field"><label>Valor (R$)</label>
          <MoneyInput aria-label="Valor (R$)" value={amount} onChange={setAmount} />
        </div>
        <div className="field"><label>Cartão</label>
          <Picker label="Cartão" value={cardId} onChange={v=>setCardId(v)} options={[...cards.map(c=>({value:c.id,label:c.name}))]}/>
        </div>
        <div className="field"><label>Frequência</label>
          <Picker label="Frequência" value={frequency} onChange={v=>setFrequency(v as any)} options={[{value:'monthly',label:'Mensal'},{value:'yearly',label:'Anual'}]}/>
        </div>
        <div className="field"><label>Categoria</label>
          <Picker label="Categoria" value={category} onChange={v=>setCategory(v)} options={[...cats.map(c=>({value:c.id,label:c.name,icon:<CategoryIcon id={c.id} name={c.name}/>}))]}/>
        </div>
        <div className="field"><label>Próxima cobrança</label>
          <DateField label="Próxima cobrança" value={nextDate} onChange={setNextDate} />
        </div>
        <div className="field"><label>Data final (opcional)</label>
          <DateField label="Data final" min={nextDate} onInvalidChange={setInvalidEnd} value={endDate} onChange={setEndDate} />
        </div>
      </div>
      <button className="btn btn-primary btn-block" disabled={!datesValid || !(v > 0) || !description.trim() || !cardId} onClick={save}>
        {charge ? 'Salvar' : 'Cadastrar assinatura'}
      </button>
    </div>
  )
}
