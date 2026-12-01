import { DateField } from '../components/DateField'
import React, { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { isValidationFailure } from '../assistant/contracts'
import { useStore } from '../store/store'
import { businessMonthStats, type MonthlySavingGoal } from '../services/calc'
import { prepareBusinessQuickEntry, type BusinessQuickKind } from '../services/businessQuickEntry'
import { monthlyTargetLabel } from '../services/profile'
import { fmtBRL, fmtNum, nowTime, todayISO, uid } from '../utils/format'
import { MoneyInput, Progress, Sheet, useToast } from './ui'

const entries: { kind: BusinessQuickKind; label: string }[] = [
  { kind: 'income', label: 'Entrou' },
  { kind: 'materials', label: 'Produto' },
  { kind: 'expenses', label: 'Gasto do salão' },
]

export function BusinessProfitGoal({ goal }: { goal: NonNullable<MonthlySavingGoal['profitGoal']> }) {
  const { state } = useStore()
  return (
    <div className={`card ${goal.reached ? 'celebrate' : ''}`}>
      <h3>{monthlyTargetLabel(state.settings)}</h3>
      {goal.target > 0 ? (
        <>
          <p className="small" style={{ margin: '8px 0' }}>{fmtBRL(goal.realized)} de {fmtBRL(goal.target)}</p>
          <Progress pct={goal.pct} />
          <p className="small" style={{ marginTop: 8 }}>{goal.reached ? 'Meta de lucro alcançada!' : `Faltam ${fmtBRL(goal.missing)}`}</p>
        </>
      ) : <Link to="/config" className="link small">Definir meta em Configurações</Link>}
    </div>
  )
}

function QuickEntryForm({ kind, onDone }: { kind: BusinessQuickKind; onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const today = todayISO()
  const [value, setValue] = useState('')
  const [date, setDate] = useState(today)
  const [description, setDescription] = useState('')
  const prepared = prepareBusinessQuickEntry(state, kind, value, date, description, today)
  const action = prepared.ok ? prepared.action : undefined

  return (
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      if (!action || (action.kind !== 'income' && action.kind !== 'expense') || !action.category || !action.date) return
      dispatch({ type: 'addTx', tx: {
        id: uid(), type: action.kind, amount: action.amount, category: action.category,
        date: action.date, time: nowTime(), description: action.description, source: 'quick',
        profileAtCreation: state.settings.profile,
      } })
      toast({ text: 'Lançamento salvo.' })
      onDone()
    }}>
      <div className="field">
        <label htmlFor={id + '-amount'}>Valor (R$)</label>
        <MoneyInput id={id + '-amount'} autoFocus required value={value} onChange={setValue} />
      </div>
      <div className="field">
        <label htmlFor={id + '-date'}>Data</label>
        <DateField label="Data" id={id + '-date'} required max={today} value={date} onChange={setDate} />
      </div>
      <div className="field">
        <label htmlFor={id + '-description'}>Descrição (opcional)</label>
        <input className="input" id={id + '-description'} value={description} onChange={e => setDescription(e.target.value)} />
      </div>
      {isValidationFailure(prepared) && ['category-not-found', 'category-wrong-type', 'text-too-long'].includes(prepared.code) && (
        <p className="small" role="alert">{prepared.code === 'text-too-long'
          ? 'Encurte a descrição para salvar.' : 'A categoria deste atalho está indisponível. Confira suas categorias em Configurações.'}</p>
      )}
      <button className="btn btn-primary btn-block" disabled={!action}>Salvar</button>
    </form>
  )
}

export function BusinessHome({ goal }: { goal: NonNullable<MonthlySavingGoal['profitGoal']> }) {
  const { state } = useStore()
  const [entry, setEntry] = useState<typeof entries[number]>()
  const close = () => setEntry(undefined)
  const summary = businessMonthStats(state)
  return (
    <>
      <div className="card stack">
        <div className="grid-3">
          {entries.map(item => (
            <button key={item.kind} className="btn btn-primary btn-block" style={{ paddingInline: 6, minHeight: 52, whiteSpace: 'normal' }}
              onClick={() => setEntry(item)}>{item.label}</button>
          ))}
        </div>
        <Link to="/agenda" className="btn btn-soft btn-block">Agenda e clientes</Link>
      </div>
      <div className="card stack">
        {/* O lucro já é o destaque do topo da Home: aqui ele fecha a conta, sem repetir o número grande. */}
        <h3>Entrou e saiu no mês</h3>
        <div className="stack small">
          <div className="spread"><span>Entrou</span><strong className="amount-pos">{fmtBRL(summary.income)}</strong></div>
          <div className="spread"><span>Saiu em produto</span><strong>− {fmtBRL(summary.materials)}</strong></div>
          <div className="spread"><span>Saiu em gastos do salão</span><strong>− {fmtBRL(summary.expenses)}</strong></div>
          <div className="divider" />
          <div className="spread"><span><strong>Lucro do salão</strong></span><strong className={summary.profit >= 0 ? 'amount-pos' : 'amount-neg'}>{fmtBRL(summary.profit)}</strong></div>
        </div>
        <p className="small muted">{summary.materialPct === undefined
          ? 'O percentual de produto aparece quando houver entradas.'
          : `Produto: ${fmtNum(summary.materialPct, 1)}% do que entrou`}</p>
      </div>
      <BusinessProfitGoal goal={goal} />
      <Sheet open={!!entry} title={entry?.label} onClose={close}>
        {entry && <QuickEntryForm kind={entry.kind} onDone={close} />}
      </Sheet>
    </>
  )
}
