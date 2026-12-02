// Confirmação de entradas/contas recorrentes (14.2).
// Nada é lançado automaticamente: o app pergunta e só registra após confirmação.
import React, { useMemo, useState } from 'react'
import { confirmRecurringPayment, useStore } from '../store/store'
import { pendingRecurrings, possibleRecurringTransactions, recurringLinkAction } from '../services/calc'
import { addDays, dueLabel, fmtBRL, fmtDateShort, fromISO, parseMoney, todayISO } from '../utils/format'
import type { ParsedAction } from '../models/types'
import { sentenceCase } from '../utils/text'
import { isDriver } from '../services/profile'
import { MoneyInput, useToast } from './ui'

const longDate = (iso: string) =>
  fromISO(iso).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' })

export default function PendingRecurrings() {
  const { state, dispatch } = useStore()
  // Fora do motorista, palavras do dia a dia ("Já caiu na conta?", "Ainda não"); motorista igual (regra 2).
  const simples = !isDriver(state.settings)
  const toast = useToast()
  const [expanded, setExpanded] = useState<{ key: string; field: 'amount' | 'links' } | null>(null)
  const [valueInput, setValueInput] = useState('')
  // Com muitas pendências, a Home virava uma pilha de cartões iguais: mostra as
  // duas primeiras e guarda o resto atrás de um toque.
  const [showAll, setShowAll] = useState(false)

  const today = todayISO()
  const pendings = useMemo(() => pendingRecurrings(state, today).map(p => ({
    ...p, matches: possibleRecurringTransactions(state, p.rec, p.dueDate, today),
  })), [state, today])
  if (!pendings.length) return null

  const confirmar = (action: Extract<ParsedAction, { kind: 'recurring-confirm' }>, kind: 'income' | 'expense') => {
    const result = confirmRecurringPayment(dispatch, state, action)
    if (result.ok === false) { toast({ text: result.message }); return }
    setExpanded(null)
    const confirmation = kind === 'income' ? 'Recebimento confirmado.' : 'Pagamento confirmado.'
    toast({ text: action.transactionId ? 'Lançamento vinculado à conta fixa.'
      : action.amount === undefined ? confirmation : `${fmtBRL(action.amount)} ${kind === 'income' ? 'recebidos' : 'pagos'}.` })
  }

  const adiar = (recId: string) => {
    dispatch({ type: 'updateRecurring', id: recId, patch: { snoozeUntil: addDays(todayISO(), 1) } })
    toast({ text: 'Ok, pergunto de novo amanhã.' })
  }

  const naoRecebi = (recId: string, occurrenceDate: string, kind: 'income' | 'expense') => {
    dispatch({ type: 'resolveOccurrence', recurringId: recId, occurrence: { date: occurrenceDate, status: 'skipped' } })
    toast({ text: kind === 'income' ? 'Marcado como não recebido nesta ocorrência.' : 'Marcado como não pago nesta ocorrência.' })
  }

  const visible = showAll ? pendings : pendings.slice(0, 2)
  const hidden = pendings.length - visible.length

  return (
    <>
      {pendings.length > 1 && <div className="section-title"><h2>Para confirmar</h2><span className="badge warn">{pendings.length}</span></div>}
      {visible.map(p => {
        const isIncome = p.kind === 'income'
        const key = p.rec.id + p.dueDate
        const open = expanded?.key === key ? expanded.field : undefined
        const alreadyEntered = p.matches.length > 0
        const restante = Math.round((p.rec.amount - (p.received || 0)) * 100) / 100
        // Luz e água: o cadastrado é só a média. Confirmar sem dizer o valor
        // gravaria um número que nunca foi pago.
        const variavel = p.rec.variableAmount === true && !p.received
        const informar = () => { setExpanded({ key, field: 'amount' }); setValueInput(variavel ? '' : String(restante)) }
        const salvarValor = () => {
          const v = parseMoney(valueInput)
          if (variavel && !(v > 0)) { toast({ text: 'Informe quanto veio a conta.' }); return }
          registrar(v || restante)
        }
        const registrar = (amount: number) => confirmar({ kind: 'recurring-confirm', recurringId: p.rec.id,
          occurrenceDate: p.dueDate, amount, ...(alreadyEntered ? { newPaymentConfirmed: true } : {}) }, p.kind)
        return (
          <div key={key} className="card" style={{ borderColor: 'var(--warning)', borderWidth: 1.5 }}>
            <h3>
              {simples ? 'Para confirmar' : <>{isIncome ? 'Entrada prevista' : 'Conta prevista'}: {p.rec.name}{p.rec.origin ? ` — ${p.rec.origin}` : ''}</>}
            </h3>
            <p className="small muted" style={{ margin: '6px 0 12px' }}>
              {/* Nunca escrever "vence hoje" para uma data passada: o texto sai
                  da data REAL da ocorrência (item 32). */}
              {variavel && !alreadyEntered
                ? isIncome
                  ? `${sentenceCase(p.rec.name)} ${p.inDays === 0 ? 'era para hoje' : `era para ${longDate(p.dueDate)}`}. Já caiu? Quanto?`
                  : `A conta ${sentenceCase(p.rec.name)} ${p.inDays === 0 ? 'vence hoje' : `venceu em ${longDate(p.dueDate)}`}. Já pagou? Quanto veio?`
                : simples && !p.received && !alreadyEntered
                ? isIncome
                  ? `${sentenceCase(p.rec.name)} (${fmtBRL(p.rec.amount)}) ${p.inDays === 0 ? 'era para hoje' : `era para ${longDate(p.dueDate)}`}. Já caiu na conta?`
                  : `A conta ${sentenceCase(p.rec.name)} (${fmtBRL(p.rec.amount)}) ${p.inDays === 0 ? 'vence hoje' : `venceu em ${longDate(p.dueDate)}`}. Já pagou?`
                : isIncome && p.received
                // Parte já recebida: a pergunta é pelo RESTO. Sugerir o valor
                // cheio lançava o aluguel inteiro de novo.
                ? `${sentenceCase(p.rec.name)}: ${fmtBRL(p.received)} de ${fmtBRL(p.rec.amount)} já entraram. O restante, ${fmtBRL(restante)}, ${p.inDays === 0 ? 'previsto para hoje' : `previsto para ${longDate(p.dueDate)}`}, foi recebido?`
                : isIncome
                ? p.inDays === 0
                  ? `${sentenceCase(p.rec.name)} de ${fmtBRL(p.rec.amount)}, previsto para hoje, foi recebido?`
                  : `${sentenceCase(p.rec.name)} de ${fmtBRL(p.rec.amount)} era previsto para ${longDate(p.dueDate)}. Já foi recebido?`
                : p.inDays === 0
                  ? `A conta ${sentenceCase(p.rec.name)}, de ${fmtBRL(p.rec.amount)}, vence hoje. Ela foi paga?`
                  : `A conta ${sentenceCase(p.rec.name)}, de ${fmtBRL(p.rec.amount)}, venceu em ${longDate(p.dueDate)}. Ela foi paga?`}
            </p>
            <p className="tiny" style={{ margin: '-6px 0 12px' }}>{dueLabel(p.inDays, p.kind)}{variavel ? ` · o valor muda todo mês; ${fmtBRL(p.rec.amount)} é a média` : ''}</p>

            {p.futurePaymentDate ? (
              <p className="small">O lançamento vinculado tem data futura ({fmtDateShort(p.futurePaymentDate)}). Confira a data em Movimentações.</p>
            ) : open === 'links' ? (
              <div className="stack">
                <p className="small">Qual lançamento já registrado corresponde a este vencimento?</p>
                {p.matches.map(t => (
                  <div key={t.id} className="row" style={{ gap: 8, justifyContent: 'space-between' }}>
                    <span className="small">
                      {sentenceCase(t.description)}{t.origin ? ` · ${t.origin}` : ''} · {fmtDateShort(t.date)}
                      {t.time ? ` às ${t.time.slice(0, 5)}` : ''} · {fmtBRL(t.amount)}
                    </span>
                    <button className="btn btn-primary btn-sm" onClick={() => confirmar(recurringLinkAction(p.rec, p.dueDate, t), p.kind)}>Vincular</button>
                  </div>
                ))}
                <button className="btn btn-ghost btn-sm" onClick={() => setExpanded(null)}>Voltar</button>
              </div>
            ) : open === 'amount' ? (
              <div className="stack">
                <div className="field">
                  <label>{alreadyEntered ? 'Valor do novo lançamento (R$)' : variavel ? (isIncome ? 'Quanto caiu (R$)' : 'Quanto veio a conta (R$)') : 'Valor real (R$)'}</label>
                  <MoneyInput
                    autoFocus value={valueInput} onChange={setValueInput}
                    onKeyDown={e => e.key === 'Enter' && salvarValor()}
                  />
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn btn-primary btn-sm" onClick={salvarValor}>Salvar</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setExpanded(null)}>Cancelar</button>
                </div>
              </div>
            ) : (
              <div className="suggestion-row">
                {alreadyEntered && <button className="chip active" onClick={() => setExpanded({ key, field: 'links' })}>Vincular lançamento existente</button>}
                {variavel && !alreadyEntered ? (
                  <button className="chip active" onClick={informar}>{isIncome ? 'Caiu, informar valor' : 'Paguei, informar valor'}</button>
                ) : <>
                <button className={alreadyEntered ? 'chip' : 'chip active'} onClick={() => registrar(restante)}>
                  {alreadyEntered ? (isIncome ? 'Registrar outro recebimento' : 'Registrar outro pagamento')
                    : simples && !p.received ? (isIncome ? 'Sim, caiu' : 'Sim, paguei')
                    : (isIncome ? (p.received ? 'Confirmar o restante' : 'Confirmar recebimento') : 'Confirmar pagamento')}
                </button>
                <button className="chip" onClick={informar}>{simples ? (isIncome ? 'Caiu outro valor' : 'Paguei outro valor') : 'Alterar valor'}</button>
                </>}
                <button className="chip" onClick={() => adiar(p.rec.id)}>{simples ? 'Ainda não' : 'Adiar'}</button>
                <button className="chip" onClick={() => naoRecebi(p.rec.id, p.dueDate, p.kind)}>{isIncome ? (p.received ? 'Não recebi o resto' : simples ? 'Não vai cair este mês' : 'Não recebi') : simples ? 'Não vou pagar este mês' : 'Não paguei'}</button>
              </div>
            )}
          </div>
        )
      })}
      {hidden > 0 && <button className="btn btn-soft btn-block" onClick={() => setShowAll(true)}>Ver mais {hidden} {hidden === 1 ? 'pendência' : 'pendências'}</button>}
      {showAll && pendings.length > 2 && <button className="btn btn-ghost btn-block" onClick={() => setShowAll(false)}>Mostrar menos</button>}
    </>
  )
}
