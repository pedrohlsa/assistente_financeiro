import { Avatar, Chip, ChipRow, ListRow, Picker } from '../components/design'
import { DateField } from '../components/DateField'
import { TimeField } from '../components/TimeField'
import { prepareBusinessQuickEntry } from '../services/businessQuickEntry'
import React, { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog, EmptyState, MoneyInput, Sheet, useToast } from '../components/ui'
import type { AppState, BusinessAppointment, BusinessClient } from '../models/types'
import {
  appointmentPaid, businessAppointmentError, businessClientError, clientInsights, depositRequired,
  halfDeposit, nextMaintenance, remainingAfterDeposit, saveBusinessService, unpaidAppointments,
} from '../services/businessCalendar'
import { useStore } from '../store/store'
import { cancelAppointment, reopenAppointment } from '../store/agendaOps'
import { addDays, fmtBRL, fromISO, isCalendarDate, nowTime, parseMoney, todayISO, uid } from '../utils/format'
import { sameName, sentenceCase, WEEKDAY_SHORT } from '../utils/text'

/** O que aparece no selo do horário. "A receber" é o que terminou e ficou para depois. */
function statusText(state: AppState, a: BusinessAppointment): { label: string; cls: string } {
  if (a.status === 'cancelled') return { label: 'Desmarcou', cls: 'neg' }
  if (a.status === 'completed') {
    if (a.payLater && !appointmentPaid(state, a) && remainingAfterDeposit(a) > 0) return { label: 'A receber', cls: 'warn' }
    return { label: 'Feito', cls: 'pos' }
  }
  return { label: 'Agendado', cls: 'neutral' }
}

const WEEKDAY_LONG = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado']
const NOVA = '__nova'

function ClientForm({ client, onDone }: { client?: BusinessClient; onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const [name, setName] = useState(client?.name || '')
  const [phone, setPhone] = useState(client?.phone || '')
  const [price, setPrice] = useState(client?.price ? String(client.price).replace('.', ',') : '')
  const [maintenance, setMaintenance] = useState<boolean | undefined>(client?.maintenance)
  const [recurring, setRecurring] = useState<boolean | undefined>(client?.recurring)
  const [error, setError] = useState('')

  return (
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      const valor = price.trim() ? parseMoney(price) : undefined
      if (valor !== undefined && !(valor > 0)) { setError('Confira o valor que ela paga.'); return }
      const saved: BusinessClient = { id: client?.id || uid(), name: name.trim(), phone: phone.trim() || undefined,
        ...(valor ? { price: valor } : {}), ...(maintenance !== undefined ? { maintenance } : {}), ...(recurring !== undefined ? { recurring } : {}) }
      const issue = businessClientError(state, saved)
      if (issue) { setError(issue); return }
      dispatch({ type: 'saveBusinessClient', client: saved })
      toast({ text: 'Cliente salvo.' })
      onDone()
    }}>
      <div className="field">
        <label htmlFor={id + '-name'}>Nome</label>
        <input id={id + '-name'} className="input" autoFocus required maxLength={80} autoComplete="off" value={name}
          onChange={event => setName(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={id + '-phone'}>Telefone (opcional)</label>
        <input id={id + '-phone'} className="input" type="tel" maxLength={40} autoComplete="off" value={phone}
          onChange={event => setPhone(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={id + '-price'}>Quanto ela paga (R$) (opcional)</label>
        <MoneyInput id={id + '-price'} value={price} onChange={setPrice} />
        <span className="tiny">Já vem preenchido quando você marcar um horário para ela.</span>
      </div>
      <div className="field">
        <span>Faz manutenção?</span>
        <ChipRow label="Faz manutenção" wrap>
          <Chip selected={maintenance === true} onClick={() => setMaintenance(true)}>Sim</Chip>
          <Chip selected={maintenance === false} onClick={() => setMaintenance(false)}>Não</Chip>
        </ChipRow>
        {maintenance && <span className="tiny">Quando terminar um atendimento, o app oferece marcar a volta em 2 ou 3 semanas.</span>}
      </div>
      <div className="field">
        <span>É cliente fixa?</span>
        <ChipRow label="Cliente fixa" wrap>
          <Chip selected={recurring === true} onClick={() => setRecurring(true)}>Sim, sempre volta</Chip>
          <Chip selected={recurring === false} onClick={() => setRecurring(false)}>Não, é nova</Chip>
        </ChipRow>
        <span className="tiny">{recurring ? 'Cliente fixa não precisa de sinal (dá para marcar, se ela deixar).' : 'Para cliente nova, o app pergunta se ela fez o sinal de 50% quando você marcar o horário.'}</span>
      </div>
      {error && <p role="alert" className="small">{error}</p>}
      <button className="btn btn-primary btn-block">Salvar cliente</button>
    </form>
  )
}

/** Os serviços que ela cadastrou: nome e valor, para escolher com um toque. */
function ServicesForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [list, setList] = useState(state.settings.businessServices || [])
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [visitas, setVisitas] = useState<number | undefined>(state.settings.depositFreeAfterVisits)
  // Nome original do serviço em edição; undefined = adicionando um novo.
  const [editando, setEditando] = useState<string | undefined>(undefined)
  const limpar = () => { setName(''); setPrice(''); setEditando(undefined) }
  /** Junta o que está nos campos à lista; null = valor inválido. */
  const comCampos = (): typeof list | null => {
    const nome = name.trim()
    if (!nome) return list
    const valor = price.trim() ? parseMoney(price) : undefined
    if (valor !== undefined && !(valor > 0)) { toast({ text: 'Confira o valor do serviço.' }); return null }
    return saveBusinessService(list, { name: nome, price: valor }, editando)
  }
  const add = () => {
    const nova = comCampos()
    if (!nova) return
    setList(nova)
    limpar()
  }
  const editar = (sv: { name: string; price?: number }) => {
    setEditando(sv.name)
    setName(sv.name)
    setPrice(sv.price ? String(sv.price).replace('.', ',') : '')
  }
  return (
    <div className="stack">
      <p className="small">Cadastre os serviços que você faz. Na hora de marcar, é só tocar no serviço: o nome e o valor já vêm.</p>
      {list.map(sv => (
        <div key={sv.name} className="spread">
          <span>{sentenceCase(sv.name)}{sv.price ? ` · ${fmtBRL(sv.price)}` : ''}{editando === sv.name && <span className="tiny"> (editando)</span>}</span>
          <span className="row" style={{ gap: 16 }}>
            <button type="button" className="link small" onClick={() => editar(sv)}>Editar</button>
            <button type="button" className="link small" onClick={() => {
              setList(l => l.filter(x => x !== sv))
              if (editando === sv.name) limpar()
            }}>Tirar</button>
          </span>
        </div>
      ))}
      {!list.length && <p className="tiny">Nenhum serviço cadastrado ainda.</p>}
      <div className="grid-2">
        <div className="field"><label>Serviço</label>
          <input className="input" maxLength={60} placeholder="Extensão de cílios" value={name} onChange={e => setName(e.target.value)} /></div>
        <div className="field"><label>Valor (R$) (opcional)</label><MoneyInput value={price} onChange={setPrice} /></div>
      </div>
      <button type="button" className="btn btn-soft btn-block" onClick={add} disabled={!name.trim()}>
        {editando ? 'Salvar alteração' : 'Adicionar serviço'}</button>
      {editando && <button type="button" className="link small" onClick={limpar}>Cancelar edição</button>}
      <div className="divider" />
      <div className="field">
        <span>Depois de quantas visitas a cliente não precisa mais deixar sinal?</span>
        <ChipRow label="Visitas sem sinal" wrap>
          {[undefined, 1, 2, 3, 5].map(n => (
            <Chip key={String(n)} selected={visitas === n} onClick={() => setVisitas(n)}>{n === undefined ? 'Só cliente fixa' : n === 1 ? '1 visita' : `${n} visitas`}</Chip>
          ))}
        </ChipRow>
        <span className="tiny">Mesmo sem precisar, você ainda pode marcar que ela deixou sinal.</span>
      </div>
      <button type="button" className="btn btn-primary btn-block" onClick={() => {
        // O que ficou digitado e não foi adicionado também entra.
        const final = comCampos()
        if (!final) return
        dispatch({ type: 'settings', patch: { businessServices: final.length ? final : undefined, depositFreeAfterVisits: visitas } })
        toast({ text: 'Serviços salvos.' })
        onDone()
      }}>Salvar</button>
    </div>
  )
}

type AppointmentPreset = Partial<Pick<BusinessAppointment, 'clientId' | 'service' | 'price' | 'date'>> & { lastVisit?: string }

function AppointmentForm({ day, appointment, preset, onDone }: {
  day: string; appointment?: BusinessAppointment; preset?: AppointmentPreset; onDone: (date: string) => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const today = todayISO()
  const clients = state.businessClients || []
  const servicos = state.settings.businessServices || []
  // Sem nenhuma cliente, o horário já começa com "cliente nova".
  const [clientId, selectClient] = useState(appointment?.clientId || preset?.clientId || (clients.length ? '' : NOVA))
  const [novaNome, setNovaNome] = useState('')
  const [service, setService] = useState(appointment?.service || preset?.service || servicos[0]?.name || 'Manutenção de cílios')
  const [date, setDate] = useState(appointment?.date || preset?.date || day)
  const [time, setTime] = useState(appointment?.time || '')
  const valorInicial = appointment?.price ?? preset?.price ?? (!appointment && !preset?.service ? servicos[0]?.price : undefined)
  const [price, setPrice] = useState(valorInicial ? String(valorInicial).replace('.', ',') : '')
  const [notes, setNotes] = useState(appointment?.notes || '')
  const [error, setError] = useState('')
  const nova = clientId === NOVA
  const cliente = clients.find(c => c.id === clientId)
  // Sinal: obrigatório responder para cliente nova (ou que ainda não passou do
  // número de visitas configurado); para as outras, é uma opção.
  const jaTemSinal = !!appointment?.deposit
  const exigeSinal = !jaTemSinal && (nova || depositRequired(state, cliente, today))
  const podeSinal = !jaTemSinal && !exigeSinal && !!cliente
  const [fezSinal, setFezSinal] = useState<boolean | undefined>(undefined)
  const escolherCliente = (cid: string) => {
    selectClient(cid)
    const preco = clients.find(c => c.id === cid)?.price
    if (preco && !price.trim()) setPrice(String(preco).replace('.', ','))
    setFezSinal(undefined)
  }
  const escolherServico = (nome: string, valor?: number) => {
    setService(nome)
    if (valor) setPrice(String(valor).replace('.', ','))
  }

  // Dia que ela marcou como folga: pergunta antes de agendar.
  const formRef = useRef<HTMLFormElement>(null)
  const folgaConfirmada = useRef(false)
  const [perguntaFolga, setPerguntaFolga] = useState(false)
  const diasDeTrabalho = state.settings.workDays || []
  const ehFolga = !!date && isCalendarDate(date) && diasDeTrabalho.length > 0 && !diasDeTrabalho.includes(fromISO(date).getDay())
    && (!appointment || appointment.date !== date)

  return (
    <form ref={formRef} className="stack" onSubmit={event => {
      event.preventDefault()
      if (ehFolga && !folgaConfirmada.current) { setPerguntaFolga(true); return }
      // O valor é o que vira entrada quando o atendimento é concluído: sem
      // ele, "Concluir" abria a entrada vazia e o histórico da cliente ficava em R$ 0.
      const valor = parseMoney(price)
      if (!(valor > 0)) { setError('Informe o valor do atendimento.'); return }
      if (nova && !novaNome.trim()) { setError('Escreva o nome da cliente nova.'); return }
      if (!nova && !cliente) { setError('Escolha a cliente.'); return }
      if (exigeSinal && fezSinal === undefined) { setError('Ela fez o sinal de 50%? Escolha sim ou ainda não.'); return }
      const novaCliente: BusinessClient | undefined = nova ? { id: uid(), name: novaNome.trim(), recurring: false } : undefined
      const donaId = novaCliente?.id || clientId
      const sinal = fezSinal ? halfDeposit(valor) : appointment?.deposit
      const saved: BusinessAppointment = { id: appointment?.id || uid(), clientId: donaId, service: service.trim(), date,
        price: valor, time: time || undefined, notes: notes.trim() || undefined, status: appointment?.status || 'scheduled',
        ...(sinal ? { deposit: sinal } : {}), ...(appointment?.payLater ? { payLater: true } : {}) }
      const estado = novaCliente ? { ...state, businessClients: [...clients, novaCliente] } : state
      const issue = (novaCliente && businessClientError(state, novaCliente)) || businessAppointmentError(estado, saved)
      if (issue) { setError(issue); return }
      if (novaCliente) dispatch({ type: 'saveBusinessClient', client: novaCliente })
      dispatch({ type: 'saveBusinessAppointment', appointment: saved })
      // O sinal é dinheiro que JÁ entrou: vira entrada hoje, ligada ao horário
      // (para devolver se ela desmarcar) — ao concluir, entra só o restante.
      if (fezSinal && sinal) {
        dispatch({ type: 'addTx', tx: { id: uid(), type: 'income', amount: sinal, category: 'atendimentos', date: today, time: nowTime(),
          description: `Sinal de ${service.trim()}`, origin: novaCliente?.name || cliente?.name, businessClientId: donaId, businessDepositFor: saved.id,
          source: 'quick', profileAtCreation: state.settings.profile } })
      }
      toast({ text: fezSinal && sinal ? `Atendimento agendado. Sinal de ${fmtBRL(sinal)} somado ao saldo.` : appointment ? 'Atendimento atualizado.' : 'Atendimento agendado.' })
      onDone(saved.date)
    }}>
      <ConfirmDialog open={perguntaFolga} onClose={() => setPerguntaFolga(false)}
        title={`${date && isCalendarDate(date) ? WEEKDAY_LONG[fromISO(date).getDay()] : 'Esse dia'} é dia de folga`}
        text="Você marcou que não trabalha nesse dia da semana. Quer agendar mesmo assim?"
        actions={[{ label: 'Agendar mesmo assim', tone: 'primary', onClick: () => {
          setPerguntaFolga(false); folgaConfirmada.current = true; formRef.current?.requestSubmit()
        } }]} />
      <div className="field">
        <label htmlFor={id + '-client'}>Cliente</label>
        <Picker id={id + '-client'} label="Cliente" value={clientId} onChange={escolherCliente}
          options={[{ value: NOVA, label: '+ Cliente nova' }, ...clients.map(client => ({ value: client.id, label: client.name, description: client.phone, icon: <Avatar name={client.name} /> }))]} />
        {nova && <input className="input" autoFocus maxLength={80} autoComplete="off" placeholder="Nome da cliente nova" aria-label="Nome da cliente nova"
          value={novaNome} onChange={e => setNovaNome(e.target.value)} style={{ marginTop: 8 }} />}
      </div>
      <div className="field">
        <label htmlFor={id + '-service'}>Serviço</label>
        {servicos.length > 0 && (
          <ChipRow label="Serviços cadastrados" wrap>
            {servicos.map(sv => <Chip key={sv.name} selected={sameName(sv.name, service)} onClick={() => escolherServico(sv.name, sv.price)}>{sentenceCase(sv.name)}</Chip>)}
          </ChipRow>
        )}
        <input id={id + '-service'} className="input" required maxLength={100} value={service} onChange={event => setService(event.target.value)} />
      </div>
      <div className="field"><label htmlFor={id + '-price'}>Valor (R$)</label><MoneyInput id={id + '-price'} value={price} onChange={setPrice} /></div>
      {jaTemSinal ? <p className="tiny">Sinal já recebido: {fmtBRL(appointment!.deposit!)}. Ao terminar, entra só o restante.</p> : null}
      {(exigeSinal || podeSinal) && (
        <div className="field">
          <span>Ela fez o sinal de 50%{parseMoney(price) > 0 ? ` (${fmtBRL(halfDeposit(parseMoney(price)))})` : ''}?{podeSinal ? ' (opcional)' : ''}</span>
          <ChipRow label="Sinal de 50%" wrap>
            <Chip selected={fezSinal === true} onClick={() => setFezSinal(fezSinal === true && podeSinal ? undefined : true)}>Sim, fez</Chip>
            <Chip selected={fezSinal === false} onClick={() => setFezSinal(false)}>{podeSinal ? 'Não' : 'Ainda não'}</Chip>
          </ChipRow>
          {fezSinal && <span className="tiny">O sinal entra no saldo hoje. Quando terminar o atendimento, entra só o restante.</span>}
        </div>
      )}
      {/* A manutenção volta em duas ou três semanas: a escolha é dela, a conta é do app. */}
      {preset?.lastVisit && (
        <div className="field">
          <span>Volta daqui a quanto tempo?</span>
          <ChipRow label="Volta da manutenção" wrap>
            {[14, 21].map(dias => {
              const alvo = addDays(preset.lastVisit!, dias)
              const data = alvo < today ? today : alvo
              return <Chip key={dias} selected={date === data} onClick={() => setDate(data)}>{dias === 14 ? '2 semanas' : '3 semanas'} · {fromISO(data).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })}</Chip>
            })}
          </ChipRow>
        </div>
      )}
      <div className="grid-2">
        <div className="field">
          <label htmlFor={id + '-date'}>Data</label>
          <DateField id={id + '-date'} label="Data do atendimento" min="1900-01-01" max="9999-12-31" required value={date} onChange={setDate} />
        </div>
        <div className="field">
          <label htmlFor={id + '-time'}>Horário (opcional)</label>
          <TimeField id={id + '-time'} label="Horário (opcional)" value={time} onChange={setTime} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={id + '-note'}>Observação (opcional)</label>
        <textarea id={id + '-note'} className="input" rows={2} maxLength={300} value={notes} onChange={event => setNotes(event.target.value)} />
      </div>
      {error && <p role="alert" className="small">{error}</p>}
      <button className="btn btn-primary btn-block">Salvar atendimento</button>
    </form>
  )
}

type Editor = { type: 'client'; client?: BusinessClient } | { type: 'appointment'; appointment?: BusinessAppointment; preset?: AppointmentPreset } | { type: 'services' }

const dateText = (date: string) => sentenceCase(fromISO(date).toLocaleDateString('pt-BR', {
  weekday: 'long', day: 'numeric', month: 'long',
}))
const shortDate = (date: string) => fromISO(date).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })

export default function BusinessAgenda() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const today = todayISO()
  const [day, selectDay] = useState(today)
  const [tab, setTab] = useState<'agenda' | 'clients'>('agenda')
  const [editor, setEditor] = useState<Editor>()
  const clients = state.businessClients || []
  const appointments = state.businessAppointments || []
  const [search, setSearch] = useState('')
  const [selectedClient, setSelectedClient] = useState<BusinessClient>()
  function visits(client: BusinessClient) {
    return appointments.filter(a => a.clientId === client.id).sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')))
  }
  const insights = clientInsights(state, today)
  const insightOf = (c: BusinessClient) => insights.find(i => i.client.id === c.id)
  const [cancelItem, setCancelItem] = useState<BusinessAppointment>()
  const [receipt, setReceipt] = useState<BusinessAppointment>()
  const [amount, setAmount] = useState('')
  const prepared = receipt && prepareBusinessQuickEntry(state, 'income', amount, receipt.date, receipt.service, today)
  const offer = (item: BusinessAppointment) => { const resto = remainingAfterDeposit(item); setReceipt(item); setAmount(resto > 0 ? String(resto) : '') }
  const weekStart = addDays(day, -fromISO(day).getDay())
  const clientsById = new Map(clients.map(client => [client.id, client]))
  const marked = new Set(appointments.filter(a => a.status !== 'cancelled').map(a => a.date))
  const appointmentsForDay = appointments.filter(item => item.date === day).sort((a, b) =>
    (a.time || '99:99').localeCompare(b.time || '99:99'))
  const aReceber = unpaidAppointments(state, today)
  const close = () => setEditor(undefined)
  const save = (next: BusinessAppointment) => {
    const issue = businessAppointmentError(state, next)
    if (issue) { toast({ text: issue }); return false }
    dispatch({ type: 'saveBusinessAppointment', appointment: next })
    return true
  }
  // Recebi: conclui e lança o que falta (o sinal já entrou no dia dele).
  const recebi = (item: BusinessAppointment) => {
    const next = { ...item, status: 'completed' as const, payLater: undefined }
    if (!save(next)) return
    if (item.date <= today && !appointmentPaid(state, item) && remainingAfterDeposit(item) > 0) offer(next)
    else toast({ text: 'Atendimento concluído.' })
  }
  // Não recebi: conclui e guarda como "a receber"; o app pergunta depois.
  const naoRecebi = (item: BusinessAppointment) => {
    if (save({ ...item, status: 'completed', payLater: true })) toast({ text: `Fica em "Quem ainda não pagou" até ${sentenceCase(clientsById.get(item.clientId)?.name) || 'ela'} pagar.` })
  }
  const desmarcar = (item: BusinessAppointment, devolverSinal: boolean) => {
    const issue = businessAppointmentError(state, { ...item, status: 'cancelled' })
    if (issue) { toast({ text: issue }); return }
    const { actions, message } = cancelAppointment(state, item, devolverSinal, today)
    actions.forEach(dispatch)
    toast({ text: message })
  }
  const [reabrindo, setReabrindo] = useState<BusinessAppointment | null>(null)
  const reabrirAgora = (item: BusinessAppointment) => {
    const issue = businessAppointmentError(state, { ...item, status: 'scheduled', payLater: undefined })
    if (issue) { toast({ text: issue }); return }
    const { actions, message } = reopenAppointment(state, item)
    actions.forEach(dispatch)
    toast({ text: message })
  }
  // Já recebido: pergunta antes, porque o dinheiro sai do saldo.
  const reabrir = (item: BusinessAppointment) => {
    if (state.transactions.some(t => t.businessAppointmentId === item.id && !t.businessDepositFor)) setReabrindo(item)
    else reabrirAgora(item)
  }

  const top = [...insights].filter(i => i.spent > 0).sort((a, b) => b.spent - a.spent).slice(0, 3)
  const desmarcam = insights.filter(i => i.cancelled >= 2).sort((a, b) => b.cancelled - a.cancelled).slice(0, 3)
  const demoram = insights.filter(i => i.daysToPay !== undefined && i.daysToPay > 0).sort((a, b) => b.daysToPay! - a.daysToPay!).slice(0, 3)

  return (
    <div className="fade-slide">
      <div className="page-header">
        <Link to="/" className="back-btn" aria-label="Voltar para início">‹</Link>
        <h1>Agenda</h1>
      </div>

      <div className="chips" style={{ marginBottom: 14 }}>
        <button className={`chip ${tab === 'agenda' ? 'active' : ''}`} aria-pressed={tab === 'agenda'} onClick={() => setTab('agenda')}>Calendário</button>
        <button className={`chip ${tab === 'clients' ? 'active' : ''}`} aria-pressed={tab === 'clients'} onClick={() => setTab('clients')}>Clientes</button>
        <button className="chip" onClick={() => setEditor({ type: 'services' })}>Serviços</button>
      </div>

      {aReceber.length > 0 && (
        <section className="card stack" aria-label="Quem ainda não pagou" style={{ marginBottom: 12 }}>
          <h2 className="small">Quem ainda não pagou</h2>
          {aReceber.map(a => (
            <div key={a.id} className="stack" style={{ gap: 6 }}>
              <div className="spread">
                <strong>{sentenceCase(clientsById.get(a.clientId)?.name) || 'Cliente'} pagou?</strong>
                <span className="mono-num">{fmtBRL(remainingAfterDeposit(a))}</span>
              </div>
              <span className="tiny">{sentenceCase(a.service)} · {shortDate(a.date)}</span>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary btn-sm" onClick={() => offer(a)}>Pagou</button>
                <button className="btn btn-soft btn-sm" onClick={() => toast({ text: 'Tudo bem, continua aqui até ela pagar.' })}>Ainda não</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {tab === 'agenda' ? (
        <>
          <div className="card stack">
            <DateField label="Escolher data da agenda" value={day} min="1900-01-01" onChange={iso => { if (isCalendarDate(iso)) selectDay(iso) }} />
            <div className="spread"><button className="chip" aria-label="Semana anterior" onClick={() => selectDay(addDays(day, -7))}>‹</button><strong>Semana de {shortDate(weekStart)}</strong><button className="chip" aria-label="Próxima semana" onClick={() => selectDay(addDays(day, 7))}>›</button></div>
            <ChipRow label="Dias da semana">{WEEKDAY_SHORT.map((label, i) => { const date = addDays(weekStart, i); return <Chip key={date} selected={date === day} aria-label={dateText(date) + (marked.has(date) ? ', com atendimento' : '')} onClick={() => selectDay(date)}>{label} {Number(date.slice(8))}</Chip> })}</ChipRow>
            <button className="link small" onClick={() => selectDay(today)}>Voltar para hoje</button>
          </div>

          <div className="card stack">
            <h2 className="small">{dateText(day)}</h2>
            <button className="btn btn-primary btn-block" onClick={() => setEditor({ type: 'appointment' })}>Novo atendimento</button>
            {appointmentsForDay.length === 0 && <EmptyState scene="agenda" text="Sem atendimentos neste dia." />}
            {appointmentsForDay.map(item => {
              const badge = statusText(state, item)
              const pago = appointmentPaid(state, item)
              const resto = remainingAfterDeposit(item)
              const marcarVolta = item.status === 'completed' && clientsById.get(item.clientId)?.maintenance
                && !appointments.some(x => x.clientId === item.clientId && x.id !== item.id && x.status !== 'cancelled' && x.date > item.date)
              const registrar = item.status === 'completed' && item.date <= today && !pago && resto > 0
              return (
                <article key={item.id} className="stack agenda-appointment">
                  <div className="spread">
                    <Avatar name={clientsById.get(item.clientId)?.name || ''} /><strong>{sentenceCase(clientsById.get(item.clientId)?.name) || 'Cliente indisponível'}</strong>
                    <span className={'badge ' + badge.cls}>{badge.label}</span>
                  </div>
                  <p className="small">{item.time || 'Sem horário'} · {sentenceCase(item.service)} · {item.price ? fmtBRL(item.price) : 'Valor a combinar'}{item.deposit ? ` · sinal de ${fmtBRL(item.deposit)} recebido` : ''}</p>
                  {(registrar || marcarVolta) && (
                    <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                      {registrar && <button className="link" onClick={() => offer(item)}>{item.payLater ? 'Ela pagou' : 'Registrar entrada'}</button>}
                      {marcarVolta && <button className="link" onClick={() => setEditor({ type: 'appointment', preset: { clientId: item.clientId, ...nextMaintenance(state, item.clientId, today) } })}>Marcar a manutenção (2 ou 3 semanas)</button>}
                    </div>
                  )}
                  {item.notes && <p className="small muted">{sentenceCase(item.notes)}</p>}
                  <div className="chips">
                    {(!item.status || item.status === 'scheduled') ? (
                      <>
                        <button className="chip" onClick={() => recebi(item)}>Recebi</button>
                        <button className="chip" onClick={() => naoRecebi(item)}>Não recebi</button>
                        <button className="chip" onClick={() => setCancelItem(item)}>Desmarcou</button>
                      </>
                    ) : <button className="chip" onClick={() => reabrir(item)}>Reabrir</button>}
                    <button className="chip" onClick={() => setEditor({ type: 'appointment', appointment: item })}>Editar</button>
                  </div>
                </article>
              )
            })}
          </div>
        </>
      ) : (
        <div className="stack">
          {(top.length > 0 || desmarcam.length > 0 || demoram.length > 0) && (
            <section className="card stack" aria-label="Resumo das clientes">
              {top.length > 0 && <>
                <h2 className="small">Quem mais gastou com você</h2>
                {top.map(i => <div key={i.client.id} className="spread"><span>{sentenceCase(i.client.name)}</span><strong className="mono-num">{fmtBRL(i.spent)}</strong></div>)}
              </>}
              {desmarcam.length > 0 && <>
                <h2 className="small" style={{ marginTop: 8 }}>Quem mais desmarca</h2>
                {desmarcam.map(i => <div key={i.client.id} className="spread"><span>{sentenceCase(i.client.name)}</span><span>{i.cancelled} vezes</span></div>)}
              </>}
              {demoram.length > 0 && <>
                <h2 className="small" style={{ marginTop: 8 }}>Quem costuma demorar para pagar</h2>
                {demoram.map(i => <div key={i.client.id} className="spread"><span>{sentenceCase(i.client.name)}</span><span>{i.daysToPay === 1 ? '1 dia' : `${i.daysToPay} dias`} em média</span></div>)}
              </>}
            </section>
          )}
          <div className="card stack">
            <button className="btn btn-primary btn-block" onClick={() => setEditor({ type: 'client' })}>Cadastrar cliente</button>
            <input type="search" className="input" aria-label="Buscar cliente" placeholder="Buscar por nome ou telefone" value={search} onChange={e => setSearch(e.target.value)} />
            {!clients.length && <EmptyState scene="clientes" text="Cadastre uma cliente para acompanhar seus atendimentos." />}
            {clients.filter(c => (c.name + ' ' + (c.phone || '')).toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR'))).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map(c => {
              const done = visits(c).filter(a => a.status === 'completed' && a.date <= today)
              const info = insightOf(c)
              const deve = info && info.owing > 0 ? ` · deve ${fmtBRL(info.owing)}` : ''
              return <ListRow key={c.id} title={c.name} icon={<Avatar name={c.name} />} subtitle={(done.length ? done.length + ' atendimento(s) · última visita ' + fromISO(done[0].date).toLocaleDateString('pt-BR') : 'Sem visita concluída') + deve} value={fmtBRL(info?.spent || 0)} onClick={() => setSelectedClient(c)} />
            })}
          </div>
        </div>
      )}

      <Sheet open={!!selectedClient} title={selectedClient?.name} onClose={() => setSelectedClient(undefined)}>{selectedClient && (() => {
        const digits = (selectedClient.phone || '').replace(/\D/g, '')
        const whatsapp = /^55\d{10,11}$/.test(digits) ? digits : /^\d{10,11}$/.test(digits) ? '55' + digits : ''
        const abrir = (preset: AppointmentPreset) => { setEditor({ type: 'appointment', preset: { clientId: selectedClient.id, ...preset } }); setSelectedClient(undefined) }
        const info = insightOf(selectedClient)
        return <div className="stack">
          <div className="row">
            <Avatar name={selectedClient.name} />
            <div><p className="small muted" style={{ margin: 0 }}>Total recebido</p><strong className="mono-num">{fmtBRL(info?.spent || 0)}</strong></div>
          </div>
          {info && (info.cancelled > 0 || info.owing > 0) && <p className="small">{[info.cancelled ? `Desmarcou ${info.cancelled === 1 ? '1 vez' : `${info.cancelled} vezes`}` : '', info.owing ? `deve ${fmtBRL(info.owing)}` : ''].filter(Boolean).join(' · ').replace(/^d/, 'D')}</p>}
          {selectedClient.phone && (whatsapp
            ? <a className="btn btn-soft btn-block" href={'https://wa.me/' + whatsapp} target="_blank" rel="noreferrer">WhatsApp · {selectedClient.phone}</a>
            : <p className="small">Telefone: {selectedClient.phone}</p>)}
          <button className="btn btn-primary btn-block" onClick={() => abrir(nextMaintenance(state, selectedClient.id, today))}>Marcar manutenção de novo</button>
          <div className="grid-2">
            <button className="btn btn-soft" onClick={() => abrir({ date: today })}>Novo atendimento</button>
            <button className="btn btn-soft" onClick={() => { setEditor({ type: 'client', client: selectedClient }); setSelectedClient(undefined) }}>Editar cliente</button>
          </div>
          <h3>Histórico de atendimentos</h3>
          {visits(selectedClient).map(a => <ListRow key={a.id} title={sentenceCase(a.service)} subtitle={dateText(a.date) + (a.price ? ' · ' + fmtBRL(a.price) : '')} value={statusText(state, a).label} />)}
          {!visits(selectedClient).length && <p className="small">Nenhum atendimento cadastrado.</p>}
        </div>
      })()}</Sheet>
      <ConfirmDialog open={!!reabrindo} title="Reabrir este horário?"
        text={reabrindo ? `O recebimento de ${sentenceCase(clientsById.get(reabrindo.clientId)?.name) || 'cliente'} sai do saldo e o horário volta para Agendado. O sinal, se houver, continua.` : ''}
        onClose={() => setReabrindo(null)}
        actions={[{ label: 'Reabrir e tirar do saldo', tone: 'primary', onClick: () => { if (reabrindo) reabrirAgora(reabrindo); setReabrindo(null) } }]} />
      <ConfirmDialog open={!!cancelItem} title="Ela desmarcou?"
        text={cancelItem?.deposit ? `${sentenceCase(clientsById.get(cancelItem.clientId)?.name) || 'Ela'} deixou ${fmtBRL(cancelItem.deposit)} de sinal. O sinal fica com você ou você devolveu?` : cancelItem?.service}
        onClose={() => setCancelItem(undefined)}
        actions={cancelItem?.deposit ? [
          { label: 'Desmarcar e ficar com o sinal', tone: 'primary', onClick: () => { desmarcar(cancelItem, false); setCancelItem(undefined) } },
          { label: 'Desmarcar e devolver o sinal', tone: 'danger', onClick: () => { desmarcar(cancelItem, true); setCancelItem(undefined) } },
        ] : [{ label: 'Desmarcar', tone: 'danger', onClick: () => { if (cancelItem) desmarcar(cancelItem, false); setCancelItem(undefined) } }]} />
      <Sheet open={!!receipt} onClose={() => setReceipt(undefined)} title="Registrar entrada do atendimento" footer={<div className="stack"><button className="btn btn-primary" disabled={!prepared?.ok} onClick={() => {
        if (!receipt || !prepared?.ok || prepared.action.kind !== 'income' || !prepared.action.category) return
        // Pagou depois: a entrada é do dia em que entrou, não do atendimento.
        const quando = receipt.payLater ? today : receipt.date
        dispatch({ type: 'addTx', tx: { id: uid(), type: 'income', amount: prepared.action.amount, category: prepared.action.category, date: quando, time: nowTime(), description: receipt.service, origin: clientsById.get(receipt.clientId)?.name, businessAppointmentId: receipt.id, businessClientId: receipt.clientId, source: 'quick', profileAtCreation: state.settings.profile } })
        toast({ text: 'Somado ao saldo.' }); setReceipt(undefined)
      }}>Somar ao saldo</button><button className="btn btn-ghost" onClick={() => setReceipt(undefined)}>Agora não</button></div>}>
        {receipt && <div className="stack"><strong>{receipt.service}</strong><p>{clientsById.get(receipt.clientId)?.name} · {dateText(receipt.date)}</p>{receipt.deposit ? <p className="tiny">Sinal de {fmtBRL(receipt.deposit)} já recebido: aqui vai só o restante.</p> : null}<label className="field">Valor recebido (R$)<MoneyInput value={amount} onChange={setAmount} /></label></div>}</Sheet>
      <Sheet open={!!editor} onClose={close}
        title={editor?.type === 'client' ? (editor.client ? 'Editar cliente' : 'Cadastrar cliente')
          : editor?.type === 'services' ? 'Seus serviços'
            : editor?.appointment ? 'Editar atendimento' : 'Novo atendimento'}>
        {editor?.type === 'client' && <ClientForm client={editor.client} onDone={() => { close(); setTab('clients') }} />}
        {editor?.type === 'services' && <ServicesForm onDone={close} />}
        {editor?.type === 'appointment' && (
          <AppointmentForm appointment={editor.appointment} preset={editor.preset} day={day} onDone={date => { selectDay(date); setTab('agenda'); close() }} />
        )}
      </Sheet>
    </div>
  )
}
