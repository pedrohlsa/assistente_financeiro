// Histórico com timeline, filtros e busca global (seções 13 e 30)
import React, { useMemo, useState } from 'react'
import { useStore } from '../store/store'
import { BUSINESS_CATEGORIES, isBusiness, isDriver, PROFILE_LABEL } from '../services/profile'
import { transactionOccurrence } from '../services/calc'
import { financingForTransaction } from '../services/cards'
import { catById, isEntryCategoryVisible } from '../data/categories'
import { addDays, fmtBRL, fmtDateLong, fromISO, isCalendarDate, todayISO } from '../utils/format'
import { sentenceCase } from '../utils/text'
import { ConfirmDialog, EmptyState, Money, Sheet, useToast } from '../components/ui'
import { Chip, ChipRow, ListRow } from '../components/design'
import { CategoryIcon } from '../components/CategoryIcon'
import { DateField } from '../components/DateField'
import { Search } from 'lucide-react'
import { Transaction } from '../models/types'
import { useNavigate } from 'react-router-dom'

const PERIODS = [
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'month', label: 'Este mês' },
  { id: 'prev', label: 'Mês anterior' },
  { id: 'custom', label: 'Personalizado' },
]

/**
 * Categorias muito específicas do motorista. Elas NUNCA são removidas — o
 * histórico continua intacto e um autônomo pode ter feito uma corrida. Elas só
 * saem dos filtros principais dos outros perfis, aparecendo em "Mais categorias"
 * ou automaticamente quando existe movimentação delas no período.
 */
const DRIVER_CATEGORIES = ['corridas', 'combustivel', 'manutencao', 'estacionamento', 'pedagio', 'aluguel-veiculo']

const SOURCE_LABEL: Record<string, string> = {
  manual: 'Formulário', ai: 'Assistente', voice: 'Voz', quick: 'Registro rápido',
  demo: 'Demonstração', recurring: 'Conta recorrente',
}

const TYPE_LABEL: Record<string, string> = {
  income: 'Receita', expense: 'Despesa', saving: 'Guardado na reserva',
  'financed-cash-inflow': 'Entrada financiada (não é receita)',
}

export default function Transactions() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const driverMode = isDriver(state.settings)
  const [period, setPeriod] = useState('7d')
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState(addDays(todayISO(), -7))
  const [to, setTo] = useState(todayISO())
  const [detail, setDetail] = useState<Transaction | null>(null)

  const range = useMemo((): [string, string] => {
    const t = todayISO()
    switch (period) {
      case 'today': return [t, t]
      case '7d': return [addDays(t, -6), t]
      case '30d': return [addDays(t, -29), t]
      case 'month': return [t.slice(0, 8) + '01', t]
      case 'prev': {
        const d = new Date(); const f = new Date(d.getFullYear(), d.getMonth() - 1, 1); const l = new Date(d.getFullYear(), d.getMonth(), 0)
        const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
        return [iso(f), iso(l)]
      }
      default: return isCalendarDate(from)&&isCalendarDate(to)&&from<=to ? [from,to] : ['9999','0000']
    }
  }, [period, from, to])

  const inPeriod = useMemo(
    () => state.transactions.filter(t => t.date >= range[0] && t.date <= range[1]),
    [state.transactions, range])

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim()
    const minMatch = q.match(/mais de (?:r\$)?\s*(\d+)/)
    return inPeriod
      .filter(t => !category || t.category === category)
      .filter(t => {
        if (!q) return true
        if (minMatch) return t.amount > parseFloat(minMatch[1])
        const cat = catById(state.categories, t.category)
        return (t.description || '').toLowerCase().includes(q) ||
          cat.name.toLowerCase().includes(q) ||
          t.amount.toFixed(2).includes(q.replace(',', '.')) ||
          (isCalendarDate(t.date) && fromISO(t.date).toLocaleDateString('pt-BR', { month: 'long' }).includes(q))
      })
      .sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')))
  }, [inPeriod, category, query, state.categories])

  const visibleCats = state.categories.filter(c => {
    if (c.archived) return false
    if (c.custom) return true
    if (isBusiness(state.settings)) return Object.values(BUSINESS_CATEGORIES).some(id => id === c.id)
    return isEntryCategoryVisible(c,state.settings) && (driverMode || !DRIVER_CATEGORIES.includes(c.id))
  })
  const groups = useMemo(() => {
    const map = new Map<string, typeof filtered>()
    filtered.forEach(t => {
      const g = map.get(t.date) || []
      g.push(t); map.set(t.date, g)
    })
    return [...map.entries()]
  }, [filtered])

  const today = todayISO()
  const realized = filtered.filter(t => t.date <= today && isCalendarDate(t.date))
  const totalIn = realized.filter(t => t.type === 'income').reduce((a, t) => a + t.amount, 0)
  const totalOut = realized.filter(t => t.type === 'expense').reduce((a, t) => a + t.amount, 0)

  return (
    <div className="fade-slide">
      <h1 style={{ marginBottom: 16 }}>Movimentações</h1>
      <label className="search-field"><Search size={18}/><input type="search" aria-label="Buscar movimentações" placeholder="Buscar descrição, categoria ou valor" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <ChipRow label="Período">{PERIODS.map(p=><Chip key={p.id} selected={period===p.id} onClick={()=>setPeriod(p.id)}>{p.label}</Chip>)}</ChipRow>
      {period==='custom' && <div className="form-grid"><DateField label="De" value={from} max={to || undefined} onChange={setFrom}/><DateField label="Até" value={to} min={from || undefined} onChange={setTo}/></div>}
      <ChipRow label="Categoria"><Chip selected={!category} onClick={()=>setCategory('')}>Todas</Chip>{visibleCats.map(c=><Chip key={c.id} selected={category===c.id} onClick={()=>setCategory(c.id)}><CategoryIcon id={c.id} name={c.name}/>{c.name}</Chip>)}</ChipRow>
      <div className="card" style={{ padding: '13px 16px', marginBottom: 14 }}>
        <div className="grid-3">
          <div><div className="tiny">Receitas</div><div className="amount-pos" style={{ fontWeight: 700 }}>{fmtBRL(totalIn)}</div></div>
          <div><div className="tiny">Despesas</div><div className="amount-neg" style={{ fontWeight: 700 }}>{fmtBRL(totalOut)}</div></div>
          <div><div className="tiny">Resultado</div><div style={{ fontWeight: 700 }}><Money v={totalIn - totalOut} /></div></div>
        </div>
      </div>

      {groups.length === 0 && (
        <div className="card">
          <EmptyState emoji="🍃" text="Nenhuma movimentação neste filtro." cta="Falar com o assistente" onCta={() => navigate('/assistente')} />
        </div>
      )}

      {groups.map(([date, txs]) => (
        <div key={date} style={{ marginBottom: 16 }}>
          <div className="spread day-total"><h3>{fmtDateLong(date)}</h3><small>{date>today?'Previsto':'Resultado do dia'} · {fmtBRL(txs.reduce((sum,t)=>sum+(t.type==='income'?t.amount:t.type==='expense'?-t.amount:0),0))}</small></div>
          <div className="card" style={{ padding: '4px 16px' }}>
            {txs.map(t => {
              const cat = catById(state.categories, t.category)
              return (
                <ListRow key={t.id} icon={<CategoryIcon id={cat.id} name={cat.name}/>} title={sentenceCase(t.description)||cat.name} onClick={()=>setDetail(t)}
                  subtitle={[t.type==='financed-cash-inflow'?'Entrada financiada (não é receita)':cat.name,t.date>today?'Data futura':'',t.time?.slice(0,5)].filter(Boolean).join(' · ')}
                  value={t.type==='financed-cash-inflow'?fmtBRL(t.amount):<Money v={t.type==='income'?t.amount:-t.amount} signed/>}/>
              )
            })}
          </div>
        </div>
      ))}

      <TransactionDetail
        tx={detail}
        onClose={() => setDetail(null)}
        onRemove={tx => {
          const occurrence = transactionOccurrence(state, tx)
          dispatch({ type: 'removeTx', id: tx.id })
          setDetail(null)
          toast({ text: 'Movimentação removida.', undo: () => dispatch({ type: 'restoreTx', tx, occurrence }) })
        }}
      />
    </div>
  )
}

/** Detalhes completos da movimentação — inclusive a remoção, com confirmação. */
function TransactionDetail({ tx, onClose, onRemove }: {
  tx: Transaction | null
  onClose: () => void
  onRemove: (tx: Transaction) => void
}) {
  const { state } = useStore()
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  if (!tx) return null
  const cat = catById(state.categories, tx.category)
  const financing = financingForTransaction(state, tx)
  const occurrence = transactionOccurrence(state, tx)
  const conta = occurrence && state.recurring.find(r => r.id === occurrence.recurringId)
  const aviso = conta && occurrence ? ` O vencimento de ${fmtDateLong(occurrence.date)} da conta ${conta.name} pode voltar para as pendências.` : ''
  const rows: [string, string | undefined][] = [
    ['Valor', fmtBRL(tx.amount)],
    ['Tipo', TYPE_LABEL[tx.type] || tx.type],
    ['Categoria', cat.name],
    ['Data', isCalendarDate(tx.date)
      ? fromISO(tx.date).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : 'Data a conferir'],
    ['Horário', tx.time?.slice(0, 8)],
    ['Origem / fonte', sentenceCase(tx.origin) || undefined],
    ['Forma de pagamento', tx.paymentMethod],
    ['Observação', tx.note],
    ['Registrado por', tx.source ? SOURCE_LABEL[tx.source] || tx.source : undefined],
    ['Perfil na criação', tx.profileAtCreation ? PROFILE_LABEL[tx.profileAtCreation] : undefined],
  ]
  return (
    <>
      <Sheet open onClose={onClose} title={sentenceCase(tx.description) || cat.name}>
        <div className="stack small" style={{ gap: 6 }}>
          {rows.filter(([, v]) => !!v).map(([label, value]) => (
            <div key={label} className="spread">
              <span className="muted">{label}</span>
              <span style={{ textAlign: 'right' }}>{value}</span>
            </div>
          ))}
        </div>
        {financing ? (
          <div style={{ marginTop: 18 }}>
            <p className="tiny">Esta entrada faz parte de um financiamento. A exclusão é feita junto do parcelamento.</p>
            <button className="btn btn-soft btn-block" onClick={() => navigate('/cartoes')}>Abrir Cartões e parcelamentos</button>
          </div>
        ) : (
          <button className="btn btn-danger-soft btn-block" style={{ marginTop: 18 }} onClick={() => setConfirming(true)}>
            Remover movimentação
          </button>
        )}
      </Sheet>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Remover esta movimentação?"
        text={`${TYPE_LABEL[tx.type] || tx.type} de ${fmtBRL(tx.amount)} em ${cat.name}.${aviso} Você poderá desfazer pelo aviso que aparece em seguida.`}
        actions={[{ label: 'Remover', onClick: () => { setConfirming(false); onRemove(tx) }, tone: 'danger' }]}
      />
    </>
  )
}
