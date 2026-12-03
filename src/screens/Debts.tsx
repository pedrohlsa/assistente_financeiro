// Dívidas e empréstimos: o que o usuário deve e quem deve a ele.
import { isDriver } from '../services/profile'
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { CreditCard, HandCoins, Landmark } from 'lucide-react'
import type { Debt, DebtKind, Receivable } from '../models/types'
import { useStore } from '../store/store'
import { Chip, ChipRow, Field, ListRow } from '../components/design'
import { DateField } from '../components/DateField'
import { ConfirmDialog, MoneyInput, Sheet, useToast } from '../components/ui'
import { DEBT_KIND_LABEL, cardDebts, daysSince, debtSummary, monthDebtLoad, monthsToPayOff, openReceivables, parcelaDaDivida, parcelasQueFaltam, payoffOrder, receivableSummary, saldoPelasParcelas, totalDebtLoad } from '../services/debts'
import { fmtBRL, fmtNum, formatMoneyInput, fromISO, parseMoney, todayISO, uid } from '../utils/format'
import { normalizeName, sameName, sentenceCase } from '../utils/text'

const KINDS = Object.keys(DEBT_KIND_LABEL) as DebtKind[]

/** "Rose" casa com "Empréstimo com a Rose": a pessoa aparece no nome da dívida. */
const mesmaPessoa = (nomeDivida: string, pessoa: string) => {
  const palavras = normalizeName(nomeDivida).split(/\s+/)
  const dela = normalizeName(pessoa).split(/\s+/).filter(w => w.length >= 2)
  return sameName(nomeDivida, pessoa) || (dela.length > 0 && dela.every(w => palavras.includes(w)))
}

/** Abater: o que eu devo a alguém contra o que essa pessoa me deve. Nada sai do saldo. */
function OffsetBox({ debt, receivable, onDone }: { debt?: Debt; receivable?: Receivable; onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [par, setPar] = useState<{ debt: Debt; rec: Receivable } | null>(null)
  const pares: { debt: Debt; rec: Receivable }[] = debt
    ? openReceivables(state).map(rec => ({ debt, rec }))
    : receivable ? (state.debts || []).filter(d => !d.closedAt && d.balance > 0.009).map(d => ({ debt: d, rec: receivable })) : []
  if (!pares.length || debt?.closedAt || receivable?.receivedAt) return null
  const ordenados = pares.slice().sort((a, b) => Number(mesmaPessoa(b.debt.name, b.rec.person)) - Number(mesmaPessoa(a.debt.name, a.rec.person)))
  const valor = par ? Math.round(Math.min(par.debt.balance, par.rec.amount) * 100) / 100 : 0
  return (
    <div className="field">
      <span>Abater com {debt ? 'quem te deve' : 'o que você deve'}</span>
      <ChipRow label="Abater" wrap>
        {ordenados.slice(0, 8).map(p => (
          <Chip key={p.debt.id + p.rec.id} onClick={() => setPar(p)}>
            {debt ? `${sentenceCase(p.rec.person)} te deve ${fmtBRL(p.rec.amount)}` : `${sentenceCase(p.debt.name)}: ${fmtBRL(p.debt.balance)}`}
          </Chip>
        ))}
      </ChipRow>
      <span className="tiny">Ex.: você deve 160 à Rose e ela te deve 1.100: abater zera os 160 e ela passa a dever 940. Nada sai do saldo.</span>
      <ConfirmDialog open={!!par} onClose={() => setPar(null)} title={`Abater ${fmtBRL(valor)}?`}
        text={par ? `${par.debt.balance - valor <= 0.009 ? `${sentenceCase(par.debt.name)} fica quitada` : `${sentenceCase(par.debt.name)} cai de ${fmtBRL(par.debt.balance)} para ${fmtBRL(par.debt.balance - valor)}`}, e ${par.rec.amount - valor <= 0.009 ? `o que ${sentenceCase(par.rec.person)} te devia fica quitado` : `${sentenceCase(par.rec.person)} passa a te dever ${fmtBRL(par.rec.amount - valor)}`}. O saldo da conta não muda.` : ''}
        actions={[{ label: 'Abater', tone: 'primary', onClick: () => {
          if (!par) return
          dispatch({ type: 'offsetDebt', debtId: par.debt.id, receivableId: par.rec.id, amount: valor, date: todayISO() })
          toast({ text: `${fmtBRL(valor)} abatidos dos dois lados.` })
          setPar(null)
          onDone()
        } }]} />
    </div>
  )
}
const dateBR = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR')
const moneyText = (v?: number) => (v ? formatMoneyInput(String(v).replace('.', ',')) : '')
const pctText = (v?: number) => (v === undefined ? '' : String(v).replace('.', ','))

export default function DebtsScreen() {
  const { state } = useStore()
  const navigate = useNavigate()
  const location = useLocation()
  const [tab, setTab] = useState<'owe' | 'owed'>((location.state as { tab?: 'owed' } | null)?.tab === 'owed' ? 'owed' : 'owe')
  const [debt, setDebt] = useState<Debt | 'new'>()
  const [receivable, setReceivable] = useState<Receivable | 'new'>()
  const sum = debtSummary(state)
  const order = payoffOrder(state)
  const closed = (state.debts || []).filter(d => d.closedAt || d.balance <= 0.009)
  const rec = receivableSummary(state)
  const open = openReceivables(state).slice().sort((a, b) => a.date.localeCompare(b.date))
  const received = (state.receivables || []).filter(r => r.receivedAt)
  // O cartão também é o que se deve: aparecia só em Cartões, e a lista "Eu
  // devo" parecia esquecer a fatura que a pessoa acabou de cadastrar.
  const cartoes = cardDebts(state)
  const [visao, setVisao] = useState<'mes' | 'total'>('mes')
  const [busca, setBusca] = useState('')
  const [tipo, setTipo] = useState<DebtKind | 'cartao-fatura' | ''>('')
  const [ordem, setOrdem] = useState<'valor' | 'juro' | 'nome'>('valor')
  const doMes = monthDebtLoad(state)
  const tudo = totalDebtLoad(state)
  const casa = (nome: string) => !busca.trim() || normalizeName(nome).includes(normalizeName(busca))
  const tiposUsados = [...new Set<DebtKind | 'cartao-fatura'>([...(cartoes.length ? ['cartao-fatura' as const] : []), ...order.map(d => d.kind)])]
  const lista = (tipo === 'cartao-fatura' ? [] : order.filter(d => (!tipo || d.kind === tipo) && casa(`${d.name} ${DEBT_KIND_LABEL[d.kind]}`)))
    .slice().sort(ordem === 'juro' ? () => 0 : ordem === 'nome' ? (a, b) => a.name.localeCompare(b.name, 'pt-BR') : (a, b) => b.balance - a.balance)

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>{isDriver(state.settings) ? 'Dívidas e empréstimos' : 'Quem eu devo e quem me deve'}</h1>
      </div>
      <div className="chips" style={{ marginBottom: 12 }}>
        <button className={`chip ${tab === 'owe' ? 'active' : ''}`} onClick={() => setTab('owe')}>Eu devo</button>
        <button className={`chip ${tab === 'owed' ? 'active' : ''}`} onClick={() => setTab('owed')}>Me devem</button>
      </div>

      {tab === 'owe' ? (
        <div className="stack">
          <section className="card stack">
            <ChipRow label="Ver">
              <Chip selected={visao === 'mes'} onClick={() => setVisao('mes')}>Este mês</Chip>
              <Chip selected={visao === 'total'} onClick={() => setVisao('total')}>Total</Chip>
            </ChipRow>
            {visao === 'mes' ? <>
              <div className="spread"><span className="muted">Para pagar este mês</span><strong className="amount-neg mono-num">{fmtBRL(doMes.total)}</strong></div>
              {doMes.items.map(i => (
                <div key={i.name + (i.dueDate || '')} className="spread small">
                  <span>{sentenceCase(i.name)}{i.dueDate ? ` · vence ${dateBR(i.dueDate).slice(0, 5)}` : ''}{i.noInstallment ? ' · sem parcela anotada' : ''}</span>
                  <span className="amount-neg mono-num">{fmtBRL(i.amount)}</span>
                </div>
              ))}
              {!doMes.items.length && <p className="small muted">Nada vence este mês.</p>}
              <p className="tiny muted">Parcela de cada dívida (menos o que já pagou dela no mês) e as faturas de cartão que vencem até o fim do mês.</p>
            </> : <>
              <div className="spread"><span className="muted">Total que falta pagar</span><strong className="amount-neg mono-num">{fmtBRL(tudo.total)}</strong></div>
              {tudo.cards > 0 && tudo.debts > 0 && <div className="spread small"><span className="muted">Nos cartões · em outras dívidas</span><span className="mono-num">{fmtBRL(tudo.cards)} · {fmtBRL(tudo.debts)}</span></div>}
            </>}
            {sum.first
              ? <p className="small">Quite primeiro <strong>{sum.first.name}</strong>: é a de juro mais alto ({fmtNum(sum.first.interestMonthlyPct!, 2)}% ao mês), a que mais cresce se ficar parada.</p>
              : sum.count > 1 && <p className="tiny muted">Informe o juro ao mês de cada dívida que eu digo qual quitar primeiro.</p>}
            <button className="btn btn-primary btn-sm" onClick={() => setDebt('new')}>Nova dívida</button>
          </section>
          {(order.length + cartoes.length) > 3 && (
            <section className="stack" style={{ gap: 8 }}>
              <input className="input" placeholder="Buscar pelo nome" value={busca} onChange={e => setBusca(e.target.value)} aria-label="Buscar dívida" />
              <ChipRow label="Tipo" wrap>
                <Chip selected={!tipo} onClick={() => setTipo('')}>Todas</Chip>
                {tiposUsados.map(k => <Chip key={k} selected={tipo === k} onClick={() => setTipo(tipo === k ? '' : k)}>{k === 'cartao-fatura' ? 'Cartões' : DEBT_KIND_LABEL[k as DebtKind]}</Chip>)}
              </ChipRow>
              <ChipRow label="Ordem">
                <Chip selected={ordem === 'valor'} onClick={() => setOrdem('valor')}>Maior valor</Chip>
                <Chip selected={ordem === 'juro'} onClick={() => setOrdem('juro')}>Quitar primeiro</Chip>
                <Chip selected={ordem === 'nome'} onClick={() => setOrdem('nome')}>Nome</Chip>
              </ChipRow>
            </section>
          )}
          {(!tipo || tipo === 'cartao-fatura') && cartoes.filter(c => casa(c.name)).map(c => (
            <ListRow key={c.id} icon={<CreditCard size={18} aria-hidden="true" />} title={sentenceCase(c.name)}
              subtitle={`Cartão · ${c.invoice > 0 ? `fatura de ${fmtBRL(c.invoice)} vence em ${dateBR(c.dueDate)}` : 'nenhuma fatura para pagar agora'}`}
              value={<span className="amount-neg mono-num">{fmtBRL(c.owed)}</span>} onClick={() => navigate('/cartoes')} />
          ))}
          {order.length === 0 && closed.length === 0 && cartoes.length === 0 && <p className="small muted" style={{ textAlign: 'center' }}>Nenhuma dívida anotada.</p>}
          {lista.map((d, i) => {
            const meses = monthsToPayOff(d)
            return (
              <ListRow key={d.id} icon={<Landmark size={18} aria-hidden="true" />} title={`${ordem === 'juro' ? `${i + 1}. ` : ''}${sentenceCase(d.name)}`}
                subtitle={`${DEBT_KIND_LABEL[d.kind]}${d.dueDay ? ` · vence dia ${d.dueDay}` : ''}${d.interestMonthlyPct !== undefined ? ` · ${fmtNum(d.interestMonthlyPct, 2)}% ao mês` : ''}${d.monthlyPayment ? ` · parcela ${fmtBRL(d.monthlyPayment)}` : ''}${meses ? ` · quita em ${meses} ${meses === 1 ? 'mês' : 'meses'}` : d.monthlyPayment ? ' · a parcela não cobre o juro' : ''}`}
                value={<span className="amount-neg mono-num">{fmtBRL(d.balance)}</span>} onClick={() => setDebt(d)} />
            )
          })}
          {closed.length > 0 && <>
            <h3 className="muted">Quitadas</h3>
            {closed.map(d => <ListRow key={d.id} title={sentenceCase(d.name)} subtitle={d.closedAt ? `Quitada em ${dateBR(d.closedAt)}` : 'Quitada'} onClick={() => setDebt(d)} />)}
          </>}
        </div>
      ) : (
        <div className="stack">
          <section className="card stack">
            <div className="spread"><span className="muted">Te devem</span><strong className="amount-pos mono-num">{fmtBRL(rec.total)}</strong></div>
            {rec.overdue > 0 && <p className="small" style={{ color: 'var(--warning)' }}>{rec.overdue === 1 ? '1 pessoa passou' : `${rec.overdue} pessoas passaram`} do dia combinado.</p>}
            <p className="tiny muted">Emprestar e receber de volta não é ganho nem gasto: a lista só lembra quem deve. O saldo da conta continua sendo o que você informa.</p>
            <button className="btn btn-primary btn-sm" onClick={() => setReceivable('new')}>Anotar quem me deve</button>
          </section>
          {open.length === 0 && received.length === 0 && <p className="small muted" style={{ textAlign: 'center' }}>Ninguém te deve por aqui.</p>}
          {open.map(r => (
            <ListRow key={r.id} icon={<HandCoins size={18} aria-hidden="true" />} title={sentenceCase(r.person)}
              subtitle={`${r.description ? sentenceCase(r.description) + ' · ' : ''}desde ${dateBR(r.date)} (${daysSince(r.date)} dias)${r.dueDate ? ` · combinado para ${dateBR(r.dueDate)}` : ''}`}
              value={<span className="amount-pos mono-num">{fmtBRL(r.amount)}</span>} onClick={() => setReceivable(r)} />
          ))}
          {received.length > 0 && <>
            <h3 className="muted">Já recebido</h3>
            {received.map(r => <ListRow key={r.id} title={sentenceCase(r.person)} subtitle={`${fmtBRL(r.amount)} · recebido em ${dateBR(r.receivedAt!)}`} onClick={() => setReceivable(r)} />)}
          </>}
        </div>
      )}

      <Sheet open={!!debt} onClose={() => setDebt(undefined)} title={debt === 'new' ? 'Nova dívida' : 'Dívida'}>
        {debt && <DebtForm key={debt === 'new' ? 'new' : debt.id} debt={debt === 'new' ? undefined : debt} onDone={() => setDebt(undefined)} />}
      </Sheet>
      <Sheet open={!!receivable} onClose={() => setReceivable(undefined)} title={receivable === 'new' ? 'Quem me deve' : 'Empréstimo'}>
        {receivable && <ReceivableForm key={receivable === 'new' ? 'new' : receivable.id} receivable={receivable === 'new' ? undefined : receivable} onDone={() => setReceivable(undefined)} />}
      </Sheet>
    </div>
  )
}

function DebtForm({ debt, onDone }: { debt?: Debt; onDone: () => void }) {
  const { dispatch } = useStore()
  const toast = useToast()
  const [name, setName] = useState(debt?.name || '')
  const [kind, setKind] = useState<DebtKind>(debt?.kind || 'emprestimo')
  const [balance, setBalance] = useState(moneyText(debt?.balance))
  const [monthly, setMonthly] = useState(moneyText(debt?.monthlyPayment))
  const [rate, setRate] = useState(pctText(debt?.interestMonthlyPct))
  const [parcelas, setParcelas] = useState(debt ? String(parcelasQueFaltam(debt) || '') : '')
  const [dueDay, setDueDay] = useState(debt?.dueDay ? String(debt.dueDay) : '')
  const [payAmount, setPayAmount] = useState(moneyText(debt?.monthlyPayment && debt.monthlyPayment <= debt.balance ? debt.monthlyPayment : debt?.balance))
  const [paying, setPaying] = useState(false)
  const [removing, setRemoving] = useState(false)

  const monthlyValue = parseMoney(monthly)
  const parcelasValue = parseInt(parcelas, 10)
  // Sem o total, "faltam 3 parcelas de 150" basta: o total é a conta.
  const balanceValue = saldoPelasParcelas(parseMoney(balance), parcelasValue, monthlyValue)
  // Total e número de parcelas, sem a parcela: a parcela é a conta.
  const parcelaValue = parcelaDaDivida(balanceValue, parcelasValue, monthlyValue)
  const dueDayValue = parseInt(dueDay, 10)
  const dueDayOk = !dueDay.trim() || (dueDayValue >= 1 && dueDayValue <= 31)
  const rateValue = rate.trim() ? parseMoney(rate) : undefined
  const valid = !!name.trim() && Number.isFinite(balanceValue) && balanceValue >= 0 && dueDayOk &&
    (!monthly.trim() || monthlyValue > 0) && (rateValue === undefined || (rateValue >= 0 && rateValue <= 50))

  const save = () => {
    if (!valid) return
    const next: Debt = {
      ...(debt || { id: uid(), createdAt: todayISO() }),
      name: name.trim().slice(0, 80), kind, balance: Math.round(balanceValue * 100) / 100,
      monthlyPayment: parcelaValue,
      interestMonthlyPct: rateValue,
      dueDay: dueDay.trim() ? dueDayValue : undefined,
      closedAt: balanceValue <= 0.009 ? (debt?.closedAt || todayISO()) : undefined,
    }
    dispatch({ type: 'saveDebt', debt: next })
    toast({ text: debt ? 'Dívida salva.' : `${next.name} anotada.` })
    onDone()
  }

  const payValue = parseMoney(payAmount)
  const canPay = !!debt && !debt.closedAt && payValue > 0 && payValue <= debt.balance + 0.009
  const pay = () => {
    if (!debt || !canPay) return
    dispatch({ type: 'payDebt', id: debt.id, amount: Math.round(payValue * 100) / 100, date: todayISO(), txId: uid() })
    toast({ text: `Pagamento de ${fmtBRL(payValue)} registrado.` })
    setPaying(false)
    onDone()
  }

  return (
    <div className="stack">
      <Field label="Nome"><input className="input" maxLength={80} placeholder="Ex.: empréstimo do banco" value={name} onChange={e => setName(e.target.value)} /></Field>
      <div className="field"><span>Tipo</span>
        <ChipRow label="Tipo de dívida" wrap>{KINDS.map(k => <Chip key={k} selected={kind === k} onClick={() => setKind(k)}>{DEBT_KIND_LABEL[k]}</Chip>)}</ChipRow>
      </div>
      <div className="form-grid">
        <div className="field"><label>Parcela por mês (R$)</label><MoneyInput aria-label="Parcela por mês (R$)" value={monthly} onChange={setMonthly} /></div>
        <div className="field"><label>Quantas parcelas faltam</label>
          <input className="input" aria-label="Quantas parcelas faltam" inputMode="numeric" placeholder="Ex.: 3" value={parcelas} onChange={e => setParcelas(e.target.value.replace(/\D/g, '').slice(0, 3))} />
          {!monthly.trim() && parcelaValue !== undefined && <span className="tiny">Parcela de {fmtBRL(parcelaValue)} por mês.</span>}</div>
        <div className="field"><label>Falta pagar no total (R$) (opcional)</label><MoneyInput aria-label="Falta pagar no total (R$)" value={balance} onChange={setBalance} />
          {!balance.trim() && Number.isFinite(balanceValue) && <span className="tiny">Pela conta das parcelas: {fmtBRL(balanceValue)}</span>}</div>
        <div className="field"><label>Vence todo dia (opcional)</label>
          <input className="input" aria-label="Vence todo dia" inputMode="numeric" placeholder="Ex.: 10" value={dueDay} onChange={e => setDueDay(e.target.value.replace(/\D/g, '').slice(0, 2))} />
          {!dueDayOk && <span className="tiny">Use um dia de 1 a 31.</span>}</div>
        <div className="field full"><label>Juro ao mês (%) (opcional)</label>
          <input className="input" aria-label="Juro ao mês (%)" inputMode="decimal" placeholder="Ex.: 3,5" value={rate} onChange={e => setRate(e.target.value)} />
        </div>
      </div>
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>Salvar</button>
      {debt && !debt.closedAt && <>
        <div className="divider" />
        <div className="field"><label>Quanto você pagou (R$)</label><MoneyInput aria-label="Quanto você pagou (R$)" value={payAmount} onChange={setPayAmount} />
          <span className="tiny">Pode ser a parcela, uma parte ou um valor adiantado.</span></div>
        <button className="btn btn-soft btn-block" disabled={!canPay} onClick={() => setPaying(true)}>Registrar pagamento</button>
      </>}
      {debt && <OffsetBox debt={debt} onDone={onDone} />}
      {debt?.payments?.length ? (
        <div className="stack" style={{ gap: 6 }}>
          <h3 className="muted">Pagamentos</h3>
          {debt.payments.slice().reverse().map(p => (
            <div key={p.id} className="spread small">
              <span>{dateBR(p.date)} · {fmtBRL(p.amount)}{p.offsetReceivableId ? ' · abatido' : ''}</span>
              <button className="link tiny" onClick={() => { dispatch({ type: 'undoDebtPayment', id: debt.id, paymentId: p.id }); toast({ text: 'Pagamento desfeito.' }); onDone() }}>Desfazer</button>
            </div>
          ))}
        </div>
      ) : null}
      {debt && <button className="btn btn-ghost btn-block" onClick={() => setRemoving(true)}>Apagar</button>}
      <ConfirmDialog open={paying} onClose={() => setPaying(false)} title={`Registrar ${fmtBRL(payValue || 0)} pagos hoje?`}
        text={`A dívida cai para ${fmtBRL(Math.max((debt?.balance || 0) - (payValue || 0), 0))} e ${fmtBRL(payValue || 0)} saem do seu saldo.`}
        actions={[{ label: 'Registrar pagamento', tone: 'primary', onClick: pay }]} />
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title="Apagar esta dívida?"
        text="Ela sai da lista. Os pagamentos já registrados continuam no extrato."
        actions={[{ label: 'Apagar', tone: 'danger', onClick: () => { if (debt) dispatch({ type: 'removeDebt', id: debt.id }); setRemoving(false); onDone() } }]} />
    </div>
  )
}

function ReceivableForm({ receivable, onDone }: { receivable?: Receivable; onDone: () => void }) {
  const { dispatch } = useStore()
  const toast = useToast()
  const [person, setPerson] = useState(receivable?.person || '')
  const [amount, setAmount] = useState(moneyText(receivable?.amount))
  const [description, setDescription] = useState(receivable?.description || '')
  const [date, setDate] = useState(receivable?.date || todayISO())
  const [dueDate, setDueDate] = useState(receivable?.dueDate || '')
  const [invalid, setInvalid] = useState(false)
  const [removing, setRemoving] = useState(false)
  const value = parseMoney(amount)
  const valid = !!person.trim() && value > 0 && !!date && !invalid && date <= todayISO()

  const save = (patch: Partial<Receivable> = {}) => {
    if (!valid) return
    const next: Receivable = {
      ...(receivable || { id: uid(), createdAt: todayISO() }),
      person: person.trim().slice(0, 80), amount: Math.round(value * 100) / 100,
      description: description.trim() ? description.trim().slice(0, 120) : undefined,
      date, dueDate: dueDate || undefined, ...patch,
    }
    dispatch({ type: 'saveReceivable', receivable: next })
    toast({ text: patch.receivedAt ? `${next.person}: marcado como recebido.` : receivable ? 'Salvo.' : `${next.person} anotado.` })
    onDone()
  }

  return (
    <div className="stack">
      <Field label="Quem"><input className="input" maxLength={80} placeholder="Ex.: Carlos" value={person} onChange={e => setPerson(e.target.value)} /></Field>
      <div className="form-grid">
        <div className="field"><label>Valor (R$)</label><MoneyInput aria-label="Valor (R$)" value={amount} onChange={setAmount} /></div>
        <div className="field"><label>Desde</label><DateField label="Desde" value={date} max={todayISO()} onChange={setDate} onInvalidChange={setInvalid} /></div>
        <div className="field full"><label>Combinado para (opcional)</label><DateField label="Combinado para" value={dueDate} onChange={setDueDate} onInvalidChange={setInvalid} /></div>
      </div>
      <Field label="Do quê (opcional)"><input className="input" maxLength={120} placeholder="Ex.: emprestei para o pneu" value={description} onChange={e => setDescription(e.target.value)} /></Field>
      <button className="btn btn-primary btn-block" disabled={!valid} onClick={() => save()}>Salvar</button>
      {receivable && !receivable.receivedAt && <button className="btn btn-soft btn-block" disabled={!valid} onClick={() => save({ receivedAt: todayISO() })}>Recebi de volta</button>}
      {receivable?.receivedAt && <button className="btn btn-soft btn-block" onClick={() => save({ receivedAt: undefined })}>Ainda não recebi</button>}
      {receivable && <OffsetBox receivable={receivable} onDone={onDone} />}
      {receivable && <button className="btn btn-ghost btn-block" onClick={() => setRemoving(true)}>Remover</button>}
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title="Remover esta anotação?" text="Ela sai da lista de quem te deve."
        actions={[{ label: 'Remover', tone: 'danger', onClick: () => { if (receivable) dispatch({ type: 'removeReceivable', id: receivable.id }); setRemoving(false); onDone() } }]} />
    </div>
  )
}
