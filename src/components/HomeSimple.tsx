// Tela inicial dos perfis que não são motorista (rascunho aprovado em 01/12):
// o saldo da conta primeiro, botões grandes para o que entrou e saiu, o que
// pede confirmação, o mês em três números e o resto em "Ver mais". O
// motorista continua com a tela dele (regra 2).
import { remainingAfterDeposit, unpaidAppointments } from '../services/businessCalendar'
import { cancelAppointment, receiveAppointment } from '../store/agendaOps'
import type { BusinessAppointment } from '../models/types'
import React, { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, CalendarDays, Mic, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/store'
import { balanceInformed, balanceOutlook, businessMonthStats, currentBalance, monthStats } from '../services/calc'
import { resultByOrigin, salonServicesThisMonth, weekSentence } from '../services/homeSummary'
import { isBusiness } from '../services/profile'
import { fmtBRL, greeting, nowStamp, nowTime, parseMoney, todayISO, uid } from '../utils/format'
import { sentenceCase } from '../utils/text'
import { ConfirmDialog, MoneyInput, Sheet, useToast } from './ui'
import { TransactionForm } from './forms'
import PendingRecurrings from './PendingRecurrings'
import { BackupReminder } from './BackupReminder'

type Folha = null | 'entrou' | 'saiu' | 'atendimento'

export function HomeSimple({ detalhes }: { detalhes: React.ReactNode }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const today = todayISO()
  const business = isBusiness(state.settings)
  const [folha, setFolha] = useState<Folha>(null)
  const [verMais, setVerMais] = useState(false)
  const [editando, setEditando] = useState(false)
  const [saldoDigitado, setSaldoDigitado] = useState('')

  const saldo = useMemo(() => currentBalance(state), [state])
  const informado = balanceInformed(state)
  const semana = useMemo(() => weekSentence(state, today), [state, today])
  const cobertura = useMemo(() => balanceOutlook(state, 7), [state])
  const mes = useMemo(() => monthStats(state), [state])
  const salao = useMemo(() => businessMonthStats(state, today), [state, today])
  const atendimentos = useMemo(() => salonServicesThisMonth(state, today), [state, today])
  const porCasa = useMemo(() => business ? [] : resultByOrigin(state, today), [state, business, today])
  const clientes = new Map((state.businessClients || []).map(c => [c.id, c]))
  const agendaHoje = business ? (state.businessAppointments || [])
    .filter(a => a.date === today && a.status !== 'cancelled')
    .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99')) : []

  const abrirSaldo = () => { setSaldoDigitado(informado ? String(saldo) : ''); setEditando(true) }
  const salvarSaldo = () => {
    const v = parseMoney(saldoDigitado)
    if (Number.isFinite(v)) dispatch({ type: 'settings', patch: { balance: v, balanceAsOf: nowStamp() } })
    setEditando(false)
  }

  // Recebi: conclui e lança o restante, com desfazer. Não recebi: fica em
  // "Quem ainda não pagou". Desmarcou: pergunta o que fazer com o sinal.
  const receber = (id: string) => {
    const a = (state.businessAppointments || []).find(x => x.id === id)
    if (!a?.price) return
    const { actions, amount, txId } = receiveAppointment(state, a, today)
    actions.forEach(dispatch)
    if (!txId) { toast({ text: 'Atendimento concluído. O valor todo já tinha entrado no sinal.' }); return }
    toast({ text: `${fmtBRL(amount)} de ${sentenceCase(a.service).toLowerCase()} somados ao saldo.`, undo: () => {
      dispatch({ type: 'removeTx', id: txId })
      dispatch({ type: 'saveBusinessAppointment', appointment: a })
    } })
  }
  const naoRecebeu = (a: BusinessAppointment) => {
    dispatch({ type: 'saveBusinessAppointment', appointment: { ...a, status: 'completed', payLater: true } })
    toast({ text: `Fica em "Quem ainda não pagou" até ${sentenceCase(clientes.get(a.clientId)?.name) || 'ela'} pagar.` })
  }
  const [desmarcando, setDesmarcando] = useState<BusinessAppointment>()
  const desmarcar = (a: BusinessAppointment, devolver: boolean) => {
    const { actions, message } = cancelAppointment(state, a, devolver, today)
    actions.forEach(dispatch)
    toast({ text: message })
    setDesmarcando(undefined)
  }
  const aReceber = business ? unpaidAppointments(state, today) : []

  return (
    <div className="fade-slide home-page home-simple">
      <div className="home-date"><CalendarDays size={15}/>{new Date(today + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <div className="spread" style={{ marginBottom: 4 }}>
        <h1>{greeting()}{state.settings.name ? `, ${state.settings.name}` : ''}</h1>
        {state.settings.demo && <span className="badge warn">demo</span>}
      </div>

      <section className="home-balance" aria-label="Saldo da conta">
        <span className="home-balance-label">Na sua conta agora</span>
        {editando ? (
          <MoneyInput autoFocus aria-label="Saldo da conta" className="input home-balance-input" value={saldoDigitado} onChange={setSaldoDigitado}
            onKeyDown={e => e.key === 'Enter' && salvarSaldo()} onBlur={salvarSaldo} />
        ) : (
          <strong className="home-balance-value mono-num">{informado ? fmtBRL(saldo) : 'Ainda não informado'}</strong>
        )}
        <p>{informado ? semana : 'Diga quanto você tem na conta hoje, e eu acompanho o seu saldo a partir daí.'}</p>
        {informado && cobertura.ok === false && <p className="home-balance-alert">Faltam {fmtBRL(cobertura.shortfall)} para pagar o que vence nos próximos 7 dias.</p>}
        <button type="button" className="home-balance-edit" onClick={editando ? salvarSaldo : abrirSaldo}>
          {editando ? 'Salvar saldo' : informado ? 'Corrigir o saldo' : 'Informar o saldo'}
        </button>
      </section>

      {business && (
        <button type="button" className="home-action home-action-main" onClick={() => setFolha('atendimento')}>
          <Plus size={22} aria-hidden="true"/>Fiz um atendimento
        </button>
      )}
      <div className="home-actions">
        <button type="button" className={`home-action ${business ? 'home-action-soft in' : 'in'}`} onClick={() => setFolha('entrou')}>
          <ArrowDown size={22} aria-hidden="true"/>Entrou dinheiro
        </button>
        <button type="button" className={`home-action ${business ? 'home-action-soft out' : 'out'}`} onClick={() => setFolha('saiu')}>
          <ArrowUp size={22} aria-hidden="true"/>Saiu dinheiro
        </button>
      </div>

      <BackupReminder />
      <PendingRecurrings />

      {aReceber.length > 0 && (
        <section className="card home-block" aria-label="Quem ainda não pagou">
          <h2>Quem ainda não pagou</h2>
          {aReceber.map(a => (
            <div key={a.id} className="home-agenda-item">
              <div className="spread">
                <strong>{sentenceCase(clientes.get(a.clientId)?.name) || 'Cliente'} pagou?</strong>
                <span className="mono-num">{fmtBRL(remainingAfterDeposit(a))}</span>
              </div>
              <span className="small muted">{sentenceCase(a.service)} · {new Date(a.date + 'T12:00:00').toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}</span>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => receber(a.id)}>Pagou</button>
                <button type="button" className="btn btn-soft btn-sm" onClick={() => toast({ text: 'Tudo bem, continua aqui até ela pagar.' })}>Ainda não</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {business && (
        <section className="card home-block" aria-label="Hoje na agenda">
          <div className="spread"><h2>Hoje na agenda</h2><Link to="/agenda" className="link">Abrir agenda</Link></div>
          {!agendaHoje.length && <p className="small muted">Nenhum horário marcado para hoje.</p>}
          {agendaHoje.map(a => {
            const recebido = state.transactions.some(t => t.businessAppointmentId === a.id)
            return (
              <div key={a.id} className="home-agenda-item">
                <div className="spread">
                  <strong>{a.time || 'Sem horário'} · {sentenceCase(clientes.get(a.clientId)?.name) || 'Cliente'}</strong>
                  <span className="mono-num">{a.price ? fmtBRL(a.price) : 'Sem valor'}</span>
                </div>
                <span className="small muted">{sentenceCase(a.service)}</span>
                {recebido ? <span className="small amount-pos" style={{ fontWeight: 700 }}>Recebido e somado ao saldo</span>
                  : a.status === 'completed' && a.payLater ? <span className="small" style={{ fontWeight: 700 }}>Ficou de pagar</span>
                    : a.status === 'completed' ? <span className="small" style={{ fontWeight: 700 }}>Feito</span>
                      : a.price ? (
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <button type="button" className="btn btn-primary btn-sm" onClick={() => receber(a.id)}>Recebi</button>
                          <button type="button" className="btn btn-soft btn-sm" onClick={() => naoRecebeu(a)}>Não recebi</button>
                          <button type="button" className="btn btn-soft btn-sm" onClick={() => setDesmarcando(a)}>Desmarcou</button>
                        </div>
                      ) : <Link to="/agenda" className="btn btn-soft btn-sm">Informar o valor na agenda</Link>}
              </div>
            )
          })}
        </section>
      )}

      <section className="card home-block" aria-label={business ? 'Este mês no salão' : 'Este mês'}>
        <h2>{business ? 'Este mês no salão' : 'Este mês'}</h2>
        {business ? (
          <>
            <div className="spread"><span>Entrou ({atendimentos} {atendimentos === 1 ? 'atendimento' : 'atendimentos'})</span><strong className="mono-num amount-pos">{fmtBRL(salao.income)}</strong></div>
            <div className="spread"><span>Gastei com material e salão</span><strong className="mono-num amount-neg">{fmtBRL(salao.materials + salao.expenses)}</strong></div>
            <div className="divider"/>
            <div className="spread"><strong>{salao.profit >= 0 ? 'Lucro' : 'Prejuízo'}</strong><strong className={`mono-num home-month-total ${salao.profit < 0 ? 'amount-neg' : ''}`}>{fmtBRL(Math.abs(salao.profit))}</strong></div>
          </>
        ) : (
          <>
            <div className="spread"><span>Entrou</span><strong className="mono-num amount-pos">{fmtBRL(mes.income)}</strong></div>
            <div className="spread"><span>Saiu</span><strong className="mono-num amount-neg">{fmtBRL(mes.expense)}</strong></div>
            <div className="divider"/>
            <div className="spread"><strong>{mes.income - mes.expense >= 0 ? 'Sobrou' : 'Faltou'}</strong><strong className={`mono-num home-month-total ${mes.income - mes.expense < 0 ? 'amount-neg' : ''}`}>{fmtBRL(Math.abs(mes.income - mes.expense))}</strong></div>
          </>
        )}
      </section>

      <button type="button" className="btn btn-ghost btn-block" aria-expanded={verMais} onClick={() => setVerMais(v => !v)}>{verMais ? 'Ver menos' : 'Ver mais'}</button>

      {verMais && (
        <>
          {porCasa.length >= 2 && (
            <section className="card home-block" aria-label="Quanto cada fonte rendeu">
              <h2>Quanto cada um rendeu</h2>
              <span className="small muted">Últimos 3 meses, já tirando os gastos registrados com o nome de cada um</span>
              {porCasa.slice(0, 6).map(o => (
                <div key={o.key} className="spread"><span>{sentenceCase(o.label)}</span><strong className="mono-num">{fmtBRL(o.net)}</strong></div>
              ))}
            </section>
          )}
          <section className="card home-block" aria-label="Cadastrar">
            <h2>Cadastrar</h2>
            <span className="small muted">O que se repete todo mês fica previsto e só muda o saldo quando você confirmar.</span>
            <Link to="/planejamento" className="btn btn-soft btn-block">Dinheiro que entra todo mês (salário, aluguel)</Link>
            <Link to="/planejamento" className="btn btn-soft btn-block">Conta que vence todo mês</Link>
            <Link to="/metas" className="btn btn-soft btn-block">Uma meta para juntar dinheiro</Link>
          </section>
          {detalhes}
        </>
      )}

      <Link className="assistant-shortcut" to="/assistente"><Mic size={18} aria-hidden="true"/><span><strong>Falar com o assistente</strong><small>Fale como no WhatsApp: {business ? '“fiz uma manicure de 45”' : '“recebi 1800 da casa 1”'}</small></span></Link>

      <Sheet open={folha === 'atendimento'} onClose={() => setFolha(null)} title="Fiz um atendimento"><TransactionForm type="income" service onDone={() => setFolha(null)} /></Sheet>
      <Sheet open={folha === 'entrou'} onClose={() => setFolha(null)} title="Entrou dinheiro"><TransactionForm type="income" onDone={() => setFolha(null)} /></Sheet>
      <Sheet open={folha === 'saiu'} onClose={() => setFolha(null)} title="Saiu dinheiro"><TransactionForm type="expense" onDone={() => setFolha(null)} /></Sheet>
      <ConfirmDialog open={!!desmarcando} title="Ela desmarcou?" onClose={() => setDesmarcando(undefined)}
        text={desmarcando?.deposit ? `${sentenceCase(clientes.get(desmarcando.clientId)?.name) || 'Ela'} deixou ${fmtBRL(desmarcando.deposit)} de sinal. O sinal fica com você ou você devolveu?` : desmarcando?.service}
        actions={desmarcando?.deposit ? [
          { label: 'Desmarcar e ficar com o sinal', tone: 'primary', onClick: () => desmarcar(desmarcando, false) },
          { label: 'Desmarcar e devolver o sinal', tone: 'danger', onClick: () => desmarcar(desmarcando, true) },
        ] : [{ label: 'Desmarcar', tone: 'danger', onClick: () => { if (desmarcando) desmarcar(desmarcando, false) } }]} />
    </div>
  )
}
