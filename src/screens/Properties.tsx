// Imóveis: cada imóvel com as unidades dentro, e o painel do que entra
// (aluguel de cada unidade) e do que sai (água, obra, IPTU) de cada um.
// Os números vêm das movimentações — ver services/properties.ts.
import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowDownLeft, ArrowUpRight, Building2 } from 'lucide-react'
import type { Property } from '../models/types'
import { useStore } from '../store/store'
import { Chip, ChipRow, ListRow } from '../components/design'
import { ConfirmDialog, EmptyState, Sheet, useToast } from '../components/ui'
import { RecurringForm, TransactionForm } from '../components/forms'
import { propertyOrigin, propertyReport } from '../services/properties'
import { catById } from '../data/categories'
import { addDays, dueLabel, fmtBRL, fromISO, todayISO, uid } from '../utils/format'
import { sameName, sentenceCase } from '../utils/text'

const dataCurta = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })

function PropertyForm({ property, onDone, onRemove }: { property?: Property; onDone: () => void; onRemove?: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [name, setName] = useState(property?.name || '')
  const [units, setUnits] = useState<string[]>(property?.units || [])
  const [unit, setUnit] = useState('')
  const [notes, setNotes] = useState(property?.notes || '')
  const repetido = (state.properties || []).some(p => p.id !== property?.id && sameName(p.name, name))
  const addUnit = () => {
    const u = unit.trim().slice(0, 40)
    if (!u) return
    if (units.some(x => sameName(x, u))) { toast({ text: `${u} já está na lista.` }); return }
    setUnits([...units, u])
    setUnit('')
  }
  const save = () => {
    const nome = name.trim()
    if (!nome || repetido) return
    // A unidade digitada e não adicionada também entra.
    const pendente = unit.trim() && !units.some(x => sameName(x, unit)) ? [unit.trim().slice(0, 40)] : []
    const todas = [...units, ...pendente]
    dispatch({ type: 'saveProperty', property: {
      id: property?.id || uid(), name: nome.slice(0, 60), createdAt: property?.createdAt || todayISO(),
      ...(todas.length ? { units: todas } : {}), ...(notes.trim() ? { notes: notes.trim().slice(0, 300) } : {}),
    } })
    toast({ text: property ? 'Imóvel atualizado.' : 'Imóvel cadastrado.' })
    onDone()
  }
  return (
    <div className="stack">
      <div className="field"><label>Nome do imóvel</label>
        <input className="input" maxLength={60} placeholder="ex.: Cardoso Quintão" value={name} onChange={e => setName(e.target.value)} autoFocus={!property} />
        {repetido && <span className="tiny" role="alert">Já existe um imóvel com esse nome.</span>}
      </div>
      <div className="field">
        <label>Unidades (opcional)</label>
        <span className="tiny">Apartamentos, casas ou salas dentro dele. Sem unidade, o imóvel conta como um só.</span>
        {units.length > 0 && (
          <ChipRow label="Unidades" wrap>
            {units.map(u => <Chip key={u} selected onClick={() => setUnits(units.filter(x => x !== u))} aria-label={`Tirar ${u}`}>{u} ×</Chip>)}
          </ChipRow>
        )}
        <div className="row" style={{ gap: 8 }}>
          <input className="input grow" maxLength={40} placeholder="ex.: Apt 202" value={unit} onChange={e => setUnit(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addUnit() } }} />
          <button type="button" className="btn btn-soft btn-sm" onClick={addUnit} disabled={!unit.trim()}>Adicionar</button>
        </div>
      </div>
      <div className="field"><label>Observação (opcional)</label>
        <input className="input" maxLength={300} value={notes} onChange={e => setNotes(e.target.value)} /></div>
      <button type="button" className="btn btn-primary btn-block" disabled={!name.trim() || repetido} onClick={save}>{property ? 'Salvar alteração' : 'Cadastrar imóvel'}</button>
      {property && onRemove && <button type="button" className="btn btn-ghost btn-block" onClick={onRemove}>Apagar imóvel</button>}
    </div>
  )
}

type Periodo = 'mes' | 'ano'

function PropertyDetail({ property, onEdit }: { property: Property; onEdit: () => void }) {
  const { state } = useStore()
  const hoje = todayISO()
  const [periodo, setPeriodo] = useState<Periodo>('mes')
  const [novo, setNovo] = useState<'gasto' | 'aluguel' | null>(null)
  const [unidade, setUnidade] = useState<string>()
  const de = periodo === 'mes' ? `${hoje.slice(0, 8)}01` : addDays(hoje, -364)
  const r = useMemo(() => propertyReport(state, property, de, hoje, hoje), [state, property, de, hoje])
  return (
    <div className="stack">
      <ChipRow label="Período">
        <Chip selected={periodo === 'mes'} onClick={() => setPeriodo('mes')}>Este mês</Chip>
        <Chip selected={periodo === 'ano'} onClick={() => setPeriodo('ano')}>Últimos 12 meses</Chip>
      </ChipRow>
      <section className="card stack small">
        <div className="spread"><span className="muted">Entrou</span><span className="amount-pos mono-num">+ {fmtBRL(r.income)}</span></div>
        <div className="spread"><span className="muted">Saiu</span><span className="amount-neg mono-num">− {fmtBRL(r.expense)}</span></div>
        <div className="divider" />
        <div className="spread" style={{ fontWeight: 750 }}><span>{r.net >= 0 ? 'Sobrou' : 'Faltou'}</span><span className={r.net >= 0 ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{fmtBRL(Math.abs(r.net))}</span></div>
      </section>

      {r.byUnit.length > 0 && <>
        <h3>Por unidade</h3>
        <section className="card">
          {r.byUnit.map(u => (
            <ListRow key={u.unit} title={u.unit}
              subtitle={u.expense > 0 ? `Gasto: ${fmtBRL(u.expense)}` : u.income > 0 ? 'Sem gasto' : 'Nada registrado no período'}
              value={<span className={u.income > 0 ? 'amount-pos mono-num' : 'mono-num muted'}>{u.income > 0 ? `+ ${fmtBRL(u.income)}` : '—'}</span>} />
          ))}
          {(r.common.expense > 0 || r.common.income > 0) && (
            <ListRow title="O imóvel todo" subtitle="Água, obra e o que não é de uma unidade só"
              value={<span className="mono-num">{r.common.income > 0 ? `+ ${fmtBRL(r.common.income)} · ` : ''}− {fmtBRL(r.common.expense)}</span>} />
          )}
        </section>
      </>}

      {r.byCategory.length > 0 && <>
        <h3>Para onde foi o gasto</h3>
        <section className="card">
          {r.byCategory.map(c => (
            <ListRow key={c.category} title={catById(state.categories, c.category).name}
              value={<span className="amount-neg mono-num">− {fmtBRL(c.amount)}</span>} />
          ))}
        </section>
      </>}

      {r.expected.length > 0 && <>
        <h3>Previsto nos próximos 30 dias</h3>
        <section className="card">
          {r.expected.map((x, i) => {
            const dias = Math.round((fromISO(x.date).getTime() - fromISO(hoje).getTime()) / 86400000)
            return <ListRow key={x.name + x.date + i} icon={x.kind === 'income' ? <ArrowDownLeft /> : <ArrowUpRight />} title={sentenceCase(x.name)}
              subtitle={`${dueLabel(dias, x.kind)} · ${dataCurta(x.date)}`}
              value={<span className={x.kind === 'income' ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{x.kind === 'income' ? '+ ' : '− '}{fmtBRL(x.amount)}</span>} />
          })}
        </section>
      </>}

      <h3>Movimentações {periodo === 'mes' ? 'deste mês' : 'dos últimos 12 meses'}</h3>
      {r.transactions.length ? (
        <section className="card">
          {r.transactions.slice(0, 30).map(t => (
            <ListRow key={t.id} icon={t.type === 'income' ? <ArrowDownLeft /> : <ArrowUpRight />}
              title={sentenceCase(t.description || catById(state.categories, t.category).name)}
              subtitle={`${dataCurta(t.date)} · ${catById(state.categories, t.category).name}${t.origin ? ` · ${t.origin}` : ''}`}
              value={<span className={t.type === 'income' ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{t.type === 'income' ? '+ ' : '− '}{fmtBRL(t.amount)}</span>} />
          ))}
        </section>
      ) : <p className="small muted">Nada registrado para este imóvel no período. Ao registrar um gasto ou aluguel, escolha o imóvel ou diga o nome dele.</p>}

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-soft btn-sm" onClick={() => setNovo('gasto')}>Gasto deste imóvel</button>
        <button type="button" className="btn btn-soft btn-sm" onClick={() => setNovo('aluguel')}>Aluguel que entra todo mês</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onEdit}>Editar imóvel</button>
      </div>
      {novo === 'aluguel' && (property.units || []).length > 0 && (
        <ChipRow label="Unidade do aluguel" wrap>
          {(property.units || []).map(u => <Chip key={u} selected={unidade === u} onClick={() => setUnidade(u)}>{u}</Chip>)}
        </ChipRow>
      )}

      <Sheet open={novo === 'gasto'} onClose={() => setNovo(null)} title={`Gasto · ${property.name}`}>
        {novo === 'gasto' && <TransactionForm type="expense" presetOrigin={propertyOrigin(property)} onDone={() => setNovo(null)} />}
      </Sheet>
      <Sheet open={novo === 'aluguel' && (!(property.units || []).length || !!unidade)} onClose={() => { setNovo(null); setUnidade(undefined) }}
        title={`Aluguel · ${unidade ? `${property.name} · ${unidade}` : property.name}`}>
        {novo === 'aluguel' && <RecurringForm key={unidade || 'todo'} defaultKind="income" lockKind presetOrigin={propertyOrigin(property, unidade)}
          onDone={() => { setNovo(null); setUnidade(undefined) }} />}
      </Sheet>
    </div>
  )
}

export default function PropertiesScreen() {
  const { state, dispatch } = useStore()
  const navigate = useNavigate()
  const toast = useToast()
  const hoje = todayISO()
  const imoveis = state.properties || []
  const [form, setForm] = useState<Property | 'new' | null>(null)
  const [aberto, setAberto] = useState<string | null>(null)
  const [apagar, setApagar] = useState<Property | null>(null)
  const inicioMes = `${hoje.slice(0, 8)}01`
  const resumo = useMemo(() => imoveis.map(p => ({ p, r: propertyReport(state, p, inicioMes, hoje, hoje) })), [state, imoveis, inicioMes, hoje])
  const atual = imoveis.find(p => p.id === aberto)

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>Imóveis</h1>
      </div>
      <p className="small muted" style={{ marginBottom: 12 }}>Cadastre cada imóvel e as unidades dentro dele. O que você registrar com o nome do imóvel aparece aqui: aluguel de cada unidade, água, obra.</p>
      {!imoveis.length ? (
        <div className="card"><EmptyState scene="planejamento" text="Nenhum imóvel cadastrado." cta="Cadastrar imóvel" onCta={() => setForm('new')} /></div>
      ) : (
        <div className="stack">
          {resumo.map(({ p, r }) => (
            <ListRow key={p.id} icon={<Building2 size={18} aria-hidden="true" />} title={p.name}
              subtitle={`${(p.units || []).length ? `${p.units!.length} ${p.units!.length === 1 ? 'unidade' : 'unidades'} · ` : ''}Este mês: entrou ${fmtBRL(r.income)}, saiu ${fmtBRL(r.expense)}`}
              value={<span className={r.net >= 0 ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{r.net >= 0 ? '+ ' : '− '}{fmtBRL(Math.abs(r.net))}</span>}
              onClick={() => setAberto(p.id)} />
          ))}
          <button type="button" className="btn btn-soft btn-block" onClick={() => setForm('new')}>+ Novo imóvel</button>
        </div>
      )}

      <Sheet open={!!atual} onClose={() => setAberto(null)} title={atual?.name || ''}>
        {atual && <PropertyDetail property={atual} onEdit={() => { setForm(atual); setAberto(null) }} />}
      </Sheet>
      <Sheet open={!!form} onClose={() => setForm(null)} title={form === 'new' ? 'Novo imóvel' : 'Editar imóvel'}>
        {form && <PropertyForm key={form === 'new' ? 'novo' : form.id} property={form === 'new' ? undefined : form} onDone={() => setForm(null)}
          onRemove={form !== 'new' ? () => { setApagar(form); setForm(null) } : undefined} />}
      </Sheet>
      <ConfirmDialog open={!!apagar} onClose={() => setApagar(null)} title={`Apagar “${apagar?.name}”?`}
        text="Só o cadastro do imóvel sai. As movimentações e as contas de todo mês continuam como estão."
        actions={[{ label: 'Apagar imóvel', tone: 'danger', onClick: () => {
          const p = apagar!
          dispatch({ type: 'removeProperty', id: p.id })
          setApagar(null)
          toast({ text: 'Imóvel apagado.', undo: () => dispatch({ type: 'saveProperty', property: p }) })
        } }]} />
    </div>
  )
}
