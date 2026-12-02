// Histórico com timeline, filtros e busca global (seções 13 e 30)
import React, { useMemo, useState } from 'react'
import { useStore } from '../store/store'
import { PROFILE_LABEL, isDriver } from '../services/profile'
import { transactionOccurrence } from '../services/calc'
import { linkedFuelRecord } from '../assistant/execute'
import { financingForTransaction } from '../services/cards'
import { catById, isProfileChoice } from '../data/categories'
import { addDays, fmtBRL, fmtDateLong, fromISO, isCalendarDate, todayISO, fmtNum } from '../utils/format'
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
/** Fora do motorista: o mês primeiro, como no extrato do banco, e nomes do dia a dia. */
const PERIODS_SIMPLES = [
  { id: 'month', label: 'Este mês' },
  { id: 'prev', label: 'Mês passado' },
  { id: '7d', label: '7 dias' },
  { id: 'today', label: 'Hoje' },
  { id: 'custom', label: 'Escolher datas' },
]

const SOURCE_LABEL: Record<string, string> = {
  manual: 'Formulário', ai: 'Assistente', voice: 'Voz', quick: 'Registro rápido',
  demo: 'Demonstração', recurring: 'Conta recorrente',
}

const TYPE_LABEL: Record<string, string> = {
  income: 'Receita', expense: 'Despesa', saving: 'Guardado na reserva',
  'financed-cash-inflow': 'Entrada financiada (não é receita)',
}
const TYPE_LABEL_SIMPLES: Record<string, string> = {
  income: 'Entrou', expense: 'Saiu', saving: 'Guardado na reserva',
  'financed-cash-inflow': 'Dinheiro do cartão (não é renda)',
}
const SOURCE_LABEL_SIMPLES: Record<string, string> = {
  manual: 'Botão do app', ai: 'Assistente', voice: 'Voz', quick: 'Atalho rápido',
  demo: 'Demonstração', recurring: 'Conta ou entrada de todo mês',
}

export default function Transactions() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const simples = !isDriver(state.settings)
  const [period, setPeriod] = useState(simples ? 'month' : '7d')
  const [filtrando, setFiltrando] = useState(false)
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

  const visibleCats = state.categories.filter(c=>isProfileChoice(c,state.settings))
  // "Outros" existe como entrada e como saída: dois filtros iguais não dizem qual é qual.
  const repeated = new Set(visibleCats.filter((c, i) => visibleCats.findIndex(o => o.name === c.name) !== i).map(c => c.name))
  const chipName = (c: { name: string; type: string }) => repeated.has(c.name) ? `${c.name} (${c.type === 'income' ? 'entradas' : 'saídas'})` : c.name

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
      <h1 style={{ marginBottom: 16 }}>{simples ? 'Extrato' : 'Movimentações'}</h1>
      <label className="search-field"><Search size={18}/><input type="search" aria-label={simples ? 'Buscar no extrato' : 'Buscar movimentações'} placeholder={simples ? 'Buscar: mercado, Casa 1, 150…' : 'Buscar descrição, categoria ou valor'} value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <ChipRow label="Período">{(simples ? PERIODS_SIMPLES : PERIODS).map(p=><Chip key={p.id} selected={period===p.id} onClick={()=>setPeriod(p.id)}>{p.label}</Chip>)}</ChipRow>
      {period==='custom' && <div className="form-grid"><DateField label="De" value={from} max={to || undefined} onChange={setFrom}/><DateField label="Até" value={to} min={from || undefined} onChange={setTo}/></div>}
      {/* A fileira de categorias é ferramenta, não leitura: fora do motorista ela
          só aparece quando a pessoa pede, e aí quebra em linhas. */}
      {simples && !filtrando && !category && <button className="link small" style={{ margin: '2px 0 10px' }} onClick={() => setFiltrando(true)}>Filtrar por categoria</button>}
      {(!simples || filtrando || category) && <ChipRow label="Categoria" wrap={simples}><Chip selected={!category} onClick={()=>setCategory('')}>Todas</Chip>{visibleCats.map(c=><Chip key={c.id} selected={category===c.id} onClick={()=>setCategory(c.id)}><CategoryIcon id={c.id} name={c.name}/>{chipName(c)}</Chip>)}</ChipRow>}
      <div className="card" style={{ padding: '13px 16px', marginBottom: 14 }}>
        <div className="grid-3">
          <div><div className="tiny">{simples ? 'Entrou' : 'Receitas'}</div><div className="amount-pos" style={{ fontWeight: 700 }}>{fmtBRL(totalIn)}</div></div>
          <div><div className="tiny">{simples ? 'Saiu' : 'Despesas'}</div><div className="amount-neg" style={{ fontWeight: 700 }}>{fmtBRL(totalOut)}</div></div>
          <div><div className="tiny">{simples ? (totalIn - totalOut >= 0 ? 'Sobrou' : 'Faltou') : 'Resultado'}</div><div style={{ fontWeight: 700 }}>{simples ? fmtBRL(Math.abs(totalIn - totalOut)) : <Money v={totalIn - totalOut} />}</div></div>
        </div>
      </div>

      {groups.length === 0 && (
        <div className="card">
          <EmptyState scene="movimentos" text={simples ? 'Nada registrado neste período.' : 'Nenhuma movimentação neste filtro.'} cta="Falar com o assistente" onCta={() => navigate('/assistente')} />
        </div>
      )}

      {groups.map(([date, txs]) => (
        <div key={date} style={{ marginBottom: 16 }}>
          <div className="spread day-total"><h3>{fmtDateLong(date)}</h3><small>{date>today?'Previsto':simples?'No dia':'Resultado do dia'} · {fmtBRL(txs.reduce((sum,t)=>sum+(t.type==='income'?t.amount:t.type==='expense'?-t.amount:0),0))}</small></div>
          <div className="card" style={{ padding: '4px 16px' }}>
            {txs.map(t => {
              const cat = catById(state.categories, t.category)
              return (
                <ListRow key={t.id} icon={<CategoryIcon id={cat.id} name={cat.name}/>} title={sentenceCase(t.description)||cat.name} onClick={()=>setDetail(t)}
                  subtitle={[t.type==='financed-cash-inflow'?(simples?TYPE_LABEL_SIMPLES[t.type]:'Entrada financiada (não é receita)'):cat.name,t.date>today?'Data futura':'',t.time?.slice(0,5)].filter(Boolean).join(' · ')}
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
          const fuel = linkedFuelRecord(state, tx)
          dispatch({ type: 'removeTx', id: tx.id })
          setDetail(null)
          toast({ text: fuel ? 'Movimentação e abastecimento removidos.' : simples ? 'Lançamento apagado.' : 'Movimentação removida.', undo: () => dispatch({ type: 'restoreTx', tx, occurrence, fuel }) })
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
  const simples = !isDriver(state.settings)
  const tipos = simples ? TYPE_LABEL_SIMPLES : TYPE_LABEL
  const fontes = simples ? SOURCE_LABEL_SIMPLES : SOURCE_LABEL
  const cat = catById(state.categories, tx.category)
  const financing = financingForTransaction(state, tx)
  const occurrence = transactionOccurrence(state, tx)
  const conta = occurrence && state.recurring.find(r => r.id === occurrence.recurringId)
  const abastecimento = linkedFuelRecord(state, tx)
  const aviso = (conta && occurrence ? ` O vencimento de ${fmtDateLong(occurrence.date)} da conta ${conta.name} pode voltar para as pendências.` : '')
    + (abastecimento ? ` O abastecimento desse dia (${fmtNum(abastecimento.liters, 2)} L) sai junto, para não ficar no consumo sem a despesa.` : '')
  const rows: [string, string | undefined][] = [
    ['Valor', fmtBRL(tx.amount)],
    ['Tipo', tipos[tx.type] || tx.type],
    ['Categoria', cat.name],
    ['Data', isCalendarDate(tx.date)
      ? fromISO(tx.date).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : 'Data a conferir'],
    ['Horário', tx.time?.slice(0, 8)],
    [simples ? (tx.type === 'income' ? 'De onde veio' : 'Para quem ou para onde') : 'Origem / fonte', sentenceCase(tx.origin) || undefined],
    ['Forma de pagamento', tx.paymentMethod],
    ['Observação', tx.note],
    [simples ? 'Registrado pelo' : 'Registrado por', tx.source ? fontes[tx.source] || tx.source : undefined],
    [simples ? 'Perfil quando foi registrado' : 'Perfil na criação', tx.profileAtCreation ? PROFILE_LABEL[tx.profileAtCreation] : undefined],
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
            <p className="tiny">{simples ? 'Este dinheiro veio do cartão e é pago em parcelas. Para apagar, apague a compra parcelada.' : 'Esta entrada faz parte de um financiamento. A exclusão é feita junto do parcelamento.'}</p>
            <button className="btn btn-soft btn-block" onClick={() => navigate('/cartoes')}>{simples ? 'Abrir Cartões' : 'Abrir Cartões e parcelamentos'}</button>
          </div>
        ) : (
          <button className="btn btn-danger-soft btn-block" style={{ marginTop: 18 }} onClick={() => setConfirming(true)}>
            {simples ? 'Apagar este lançamento' : 'Remover movimentação'}
          </button>
        )}
      </Sheet>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={simples ? 'Apagar este lançamento?' : 'Remover esta movimentação?'}
        text={`${tipos[tx.type] || tx.type} de ${fmtBRL(tx.amount)} em ${cat.name}.${aviso} Você poderá desfazer pelo aviso que aparece em seguida.`}
        actions={[{ label: simples ? 'Apagar' : 'Remover', onClick: () => { setConfirming(false); onRemove(tx) }, tone: 'danger' }]}
      />
    </>
  )
}
