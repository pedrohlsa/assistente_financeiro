import { Avatar, Chip, ChipRow, ListRow, Picker } from '../components/design'
import { DateField } from '../components/DateField'
import { prepareBusinessQuickEntry } from '../services/businessQuickEntry'
import React, { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDialog, EmptyState, MoneyInput, Sheet, useToast } from '../components/ui'
import type { BusinessAppointment, BusinessAppointmentStatus, BusinessClient } from '../models/types'
import { adjacentCalendarMonth, businessAppointmentError, businessClientError, calendarMonth, nextMaintenance } from '../services/businessCalendar'
import { useStore } from '../store/store'
import { addDays, fmtBRL, fromISO, isCalendarDate, nowTime, parseMoney, todayISO, uid } from '../utils/format'
import { sameName, sentenceCase, WEEKDAY_SHORT } from '../utils/text'

const statusLabel: Record<BusinessAppointmentStatus, string> = {
  scheduled: 'Agendado', completed: 'Feito', cancelled: 'Cancelado',
}

function ClientForm({ client, onDone }: { client?: BusinessClient; onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const [name, setName] = useState(client?.name || '')
  const [phone, setPhone] = useState(client?.phone || '')
  const [error, setError] = useState('')

  return (
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      const saved = { id: client?.id || uid(), name: name.trim(), phone: phone.trim() || undefined }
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
      {error && <p role="alert" className="small">{error}</p>}
      <button className="btn btn-primary btn-block">Salvar cliente</button>
    </form>
  )
}

type AppointmentPreset = Partial<Pick<BusinessAppointment, 'clientId' | 'service' | 'price' | 'date'>> & { lastVisit?: string }

function AppointmentForm({ day, appointment, preset, onDone, onClient }: {
  day: string; appointment?: BusinessAppointment; preset?: AppointmentPreset; onDone: (date: string) => void; onClient: () => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const clients = state.businessClients || []
  const [clientId, selectClient] = useState(appointment?.clientId || preset?.clientId || '')
  const [service, setService] = useState(appointment?.service || preset?.service || 'Manutenção de cílios')
  const [date, setDate] = useState(appointment?.date || preset?.date || day)
  const [time, setTime] = useState(appointment?.time || '')
  const valorInicial = appointment?.price ?? preset?.price
  const [price,setPrice]=useState(valorInicial?String(valorInicial):'')
  const [notes, setNotes] = useState(appointment?.notes || '')
  const [error, setError] = useState('')

  if (!clients.length) return (
    <div className="stack">
      <p className="small">Cadastre a cliente para vincular o atendimento.</p>
      <button className="btn btn-primary btn-block" onClick={onClient}>Cadastrar cliente</button>
    </div>
  )

  return (
    <form className="stack" onSubmit={event => {
      event.preventDefault()
      // O valor é o que vira entrada quando o atendimento é concluído: sem
      // ele, "Concluir" abria a entrada vazia e o histórico da cliente ficava em R$ 0.
      const valor = parseMoney(price)
      if (!(valor > 0)) { setError('Informe o valor do atendimento.'); return }
      const saved: BusinessAppointment = { id: appointment?.id || uid(), clientId, service: service.trim(), date,
        price: valor, time: time || undefined, notes: notes.trim() || undefined, status: appointment?.status || 'scheduled' }
      const issue = businessAppointmentError(state, saved)
      if (issue) { setError(issue); return }
      dispatch({ type: 'saveBusinessAppointment', appointment: saved })
      toast({ text: appointment ? 'Atendimento atualizado.' : 'Atendimento agendado.' })
      onDone(saved.date)
    }}>
      <div className="field">
        <label htmlFor={id + '-client'}>Cliente</label>
        <Picker id={id+'-client'} label="Cliente" value={clientId} onChange={selectClient} options={clients.map(client=>({value:client.id,label:client.name,description:client.phone,icon:<Avatar name={client.name}/>}))}/>
      </div>
      <div className="field">
        <label htmlFor={id + '-service'}>Serviço</label>
        <input id={id + '-service'} className="input" required maxLength={100} value={service} onChange={event => setService(event.target.value)} />
      </div>
      <div className="field"><label htmlFor={id+'-price'}>Valor (R$)</label><MoneyInput id={id+'-price'} value={price} onChange={setPrice}/></div>
      {/* A manutenção volta em duas ou três semanas: a escolha é dela, a conta é do app. */}
      {preset?.lastVisit && (
        <div className="field">
          <span>Volta daqui a quanto tempo?</span>
          <ChipRow label="Volta da manutenção" wrap>
            {[14, 21].map(dias => {
              const alvo = addDays(preset.lastVisit!, dias)
              const data = alvo < todayISO() ? todayISO() : alvo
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
          <input id={id + '-time'} className="input" type="time" value={time} onChange={event => setTime(event.target.value)} />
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

type Editor = { type: 'client'; client?: BusinessClient } | { type: 'appointment'; appointment?: BusinessAppointment; preset?: AppointmentPreset }

const dateText = (date: string) => sentenceCase(fromISO(date).toLocaleDateString('pt-BR', {
  weekday: 'long', day: 'numeric', month: 'long',
}))

export default function BusinessAgenda() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const today = todayISO()
  const [day, selectDay] = useState(today)
  const [tab, setTab] = useState<'agenda' | 'clients'>('agenda')
  const [editor, setEditor] = useState<Editor>()
  const clients = state.businessClients || []
  const appointments = state.businessAppointments || []
  const [search,setSearch]=useState('')
  const [selectedClient,setSelectedClient]=useState<BusinessClient>()
  function visits(client:BusinessClient) {
    return appointments.filter(a=>a.clientId===client.id).sort((a,b)=>(b.date+(b.time||'')).localeCompare(a.date+(a.time||'')))
  }
  function received(client:BusinessClient) {
    const uniqueName=clients.filter(c=>sameName(c.name,client.name)).length===1
    return state.transactions.filter(t=>t.type==='income' && t.date<=today && (t.businessClientId?t.businessClientId===client.id:uniqueName && t.category==='atendimentos' && t.origin && sameName(t.origin,client.name))).reduce((total,t)=>total+t.amount,0)
  }
  const [cancelItem,setCancelItem]=useState<BusinessAppointment>()
  const [receipt,setReceipt]=useState<BusinessAppointment>()
  const [amount,setAmount]=useState('')
  const prepared=receipt && prepareBusinessQuickEntry(state,'income',amount,receipt.date,receipt.service,today)
  const offer=(item:BusinessAppointment)=>{setReceipt(item);setAmount(item.price?String(item.price):'')}
  const weekStart=addDays(day,-fromISO(day).getDay())
  const clientsById = new Map(clients.map(client => [client.id, client]))
  const marked = new Set(appointments.filter(a => a.status !== 'cancelled').map(a => a.date))
  const appointmentsForDay = appointments.filter(item => item.date === day).sort((a, b) =>
    (a.time || '99:99').localeCompare(b.time || '99:99'))
  const close = () => setEditor(undefined)
  function updateStatus(appointment: BusinessAppointment, status: BusinessAppointmentStatus) {
    const next = { ...appointment, status }
    const issue = businessAppointmentError(state, next)
    if (issue) { toast({ text: issue }); return }
    dispatch({ type: 'saveBusinessAppointment', appointment: next })
    if(status==='completed' && appointment.date<=today && !state.transactions.some(t=>t.businessAppointmentId===appointment.id)) offer(next)
    toast({ text: `Atendimento ${statusLabel[status].toLowerCase()}.` })
  }

  return (
    <div className="fade-slide">
      <div className="page-header">
        <Link to="/" className="back-btn" aria-label="Voltar para início">‹</Link>
        <h1>Agenda</h1>
      </div>

      <div className="chips" style={{ marginBottom: 14 }}>
        <button className={`chip ${tab === 'agenda' ? 'active' : ''}`} aria-pressed={tab === 'agenda'} onClick={() => setTab('agenda')}>Calendário</button>
        <button className={`chip ${tab === 'clients' ? 'active' : ''}`} aria-pressed={tab === 'clients'} onClick={() => setTab('clients')}>Clientes</button>
      </div>

      {tab === 'agenda' ? (
        <>
          <div className="card stack">
            <DateField label="Escolher data da agenda" value={day} min="1900-01-01" onChange={iso=>{if(isCalendarDate(iso))selectDay(iso)}}/>
            <div className="spread"><button className="chip" aria-label="Semana anterior" onClick={()=>selectDay(addDays(day,-7))}>‹</button><strong>Semana de {fromISO(weekStart).toLocaleDateString('pt-BR',{day:'numeric',month:'short'})}</strong><button className="chip" aria-label="Próxima semana" onClick={()=>selectDay(addDays(day,7))}>›</button></div>
            <ChipRow label="Dias da semana">{WEEKDAY_SHORT.map((label,i)=>{const date=addDays(weekStart,i);return <Chip key={date} selected={date===day} aria-label={dateText(date)+(marked.has(date)?', com atendimento':'')} onClick={()=>selectDay(date)}>{label} {Number(date.slice(8))}</Chip>})}</ChipRow>
            <button className="link small" onClick={() => selectDay(today)}>Voltar para hoje</button>
          </div>

          <div className="card stack">
            <h2 className="small">{dateText(day)}</h2>
            <button className="btn btn-primary btn-block" onClick={() => setEditor({ type: 'appointment' })}>Novo atendimento</button>
            {appointmentsForDay.length === 0 && <EmptyState scene="agenda" text="Sem atendimentos neste dia."/>}
            {appointmentsForDay.map(item => (
              <article key={item.id} className="stack agenda-appointment">
                <div className="spread">
                  <Avatar name={clientsById.get(item.clientId)?.name || ''}/><strong>{sentenceCase(clientsById.get(item.clientId)?.name) || 'Cliente indisponível'}</strong>
                  <span className={'badge '+(item.status==='completed'?'pos':item.status==='cancelled'?'neg':'neutral')}>{statusLabel[item.status || 'scheduled']}</span>
                </div>
                <p className="small">{item.time || 'Sem horário'} · {sentenceCase(item.service)} · {item.price?fmtBRL(item.price):'Valor a combinar'}</p>
                {item.status==='completed' && item.date<=today && !state.transactions.some(t=>t.businessAppointmentId===item.id) && <button className="link" onClick={()=>offer(item)}>Registrar entrada</button>}
                {item.notes && <p className="small muted">{sentenceCase(item.notes)}</p>}
                <div className="chips">
                  <button className="chip" onClick={() => setEditor({ type: 'appointment', appointment: item })}>Editar atendimento</button>
                  {(!item.status || item.status === 'scheduled') ? (
                    <>
                      <button className="chip" onClick={() => updateStatus(item, 'completed')}>Terminei</button>
                      <button className="chip" onClick={() => setCancelItem(item)}>Cancelar horário</button>
                    </>
                  ) : <button className="chip" onClick={() => updateStatus(item, 'scheduled')}>Reabrir</button>}
                </div>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className="card stack">
          <button className="btn btn-primary btn-block" onClick={() => setEditor({ type: 'client' })}>Cadastrar cliente</button>
          <input type="search" className="input" aria-label="Buscar cliente" placeholder="Buscar por nome ou telefone" value={search} onChange={e=>setSearch(e.target.value)}/>
          {!clients.length && <EmptyState scene="clientes" text="Cadastre uma cliente para acompanhar seus atendimentos."/>}
          {clients.filter(c=>(c.name+' '+(c.phone||'')).toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR'))).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')).map(c=>{
            const done=visits(c).filter(a=>a.status==='completed' && a.date<=today)
            return <ListRow key={c.id} title={c.name} icon={<Avatar name={c.name}/>} subtitle={done.length?done.length+' atendimento(s) · última visita '+fromISO(done[0].date).toLocaleDateString('pt-BR'):'Sem visita concluída'} value={fmtBRL(received(c))} onClick={()=>setSelectedClient(c)}/>
          })}
        </div>
      )}

      <Sheet open={!!selectedClient} title={selectedClient?.name} onClose={()=>setSelectedClient(undefined)}>{selectedClient && (()=>{
        const digits=(selectedClient.phone||'').replace(/\D/g,'')
        const whatsapp=/^55\d{10,11}$/.test(digits)?digits:/^\d{10,11}$/.test(digits)?'55'+digits:''
        const abrir=(preset:AppointmentPreset)=>{setEditor({type:'appointment',preset:{clientId:selectedClient.id,...preset}});setSelectedClient(undefined)}
        return <div className="stack">
          <div className="row">
            <Avatar name={selectedClient.name}/>
            <div><p className="small muted" style={{margin:0}}>Total recebido</p><strong className="mono-num">{fmtBRL(received(selectedClient))}</strong></div>
          </div>
          {selectedClient.phone && (whatsapp
            ? <a className="btn btn-soft btn-block" href={'https://wa.me/'+whatsapp} target="_blank" rel="noreferrer">WhatsApp · {selectedClient.phone}</a>
            : <p className="small">Telefone: {selectedClient.phone}</p>)}
          <button className="btn btn-primary btn-block" onClick={()=>abrir(nextMaintenance(state,selectedClient.id,today))}>Marcar manutenção de novo</button>
          <div className="grid-2">
            <button className="btn btn-soft" onClick={()=>abrir({date:today})}>Novo atendimento</button>
            <button className="btn btn-soft" onClick={()=>{setEditor({type:'client',client:selectedClient});setSelectedClient(undefined)}}>Editar cliente</button>
          </div>
          <h3>Histórico de atendimentos</h3>
          {visits(selectedClient).map(a=><ListRow key={a.id} title={sentenceCase(a.service)} subtitle={dateText(a.date)+(a.price?' · '+fmtBRL(a.price):'')} value={statusLabel[a.status||'scheduled']}/>)}
          {!visits(selectedClient).length && <p className="small">Nenhum atendimento cadastrado.</p>}
        </div>
      })()}</Sheet>
      <ConfirmDialog open={!!cancelItem} title="Cancelar este horário?" text={cancelItem?.service} onClose={()=>setCancelItem(undefined)} actions={[{label:'Cancelar horário',tone:'danger',onClick:()=>{if(cancelItem)updateStatus(cancelItem,'cancelled');setCancelItem(undefined)}}]}/>
      <Sheet open={!!receipt} onClose={()=>setReceipt(undefined)} title="Registrar entrada do atendimento" footer={<div className="stack"><button className="btn btn-primary" disabled={!prepared?.ok} onClick={()=>{
        if(!receipt || !prepared?.ok || prepared.action.kind!=='income' || !prepared.action.category) return
        dispatch({type:'addTx',tx:{id:uid(),type:'income',amount:prepared.action.amount,category:prepared.action.category,date:receipt.date,time:nowTime(),description:receipt.service,origin:clientsById.get(receipt.clientId)?.name,businessAppointmentId:receipt.id,businessClientId:receipt.clientId,source:'quick',profileAtCreation:state.settings.profile}})
        toast({text:'Somado ao saldo.'});setReceipt(undefined)
      }}>Somar ao saldo</button><button className="btn btn-ghost" onClick={()=>setReceipt(undefined)}>Agora não</button></div>}>
      {receipt && <div className="stack"><strong>{receipt.service}</strong><p>{clientsById.get(receipt.clientId)?.name} · {dateText(receipt.date)}</p><label className="field">Valor recebido (R$)<MoneyInput value={amount} onChange={setAmount}/></label></div>}</Sheet>
      <Sheet open={!!editor} onClose={close}
        title={editor?.type === 'client' ? (editor.client ? 'Editar cliente' : 'Cadastrar cliente')
          : editor?.appointment ? 'Editar atendimento' : 'Novo atendimento'}>
        {editor?.type === 'client' && <ClientForm client={editor.client} onDone={() => { close(); setTab('clients') }} />}
        {editor?.type === 'appointment' && (
          <AppointmentForm appointment={editor.appointment} preset={editor.preset} day={day} onDone={date => { selectDay(date); setTab('agenda'); close() }}
            onClient={() => setEditor({ type: 'client' })} />
        )}
      </Sheet>
    </div>
  )
}
