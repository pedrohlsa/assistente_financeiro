import React, { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { Sheet, useToast } from '../components/ui'
import type { BusinessAppointment, BusinessAppointmentStatus, BusinessClient } from '../models/types'
import { adjacentCalendarMonth, businessAppointmentError, businessClientError, calendarMonth } from '../services/businessCalendar'
import { useStore } from '../store/store'
import { fromISO, isCalendarDate, todayISO, uid } from '../utils/format'
import { sentenceCase, WEEKDAY_SHORT } from '../utils/text'

const statusLabel: Record<BusinessAppointmentStatus, string> = {
  scheduled: 'Agendado', completed: 'Concluído', cancelled: 'Cancelado',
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

function AppointmentForm({ day, appointment, onDone, onClient }: {
  day: string; appointment?: BusinessAppointment; onDone: (date: string) => void; onClient: () => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const id = useId()
  const clients = state.businessClients || []
  const [clientId, selectClient] = useState(appointment?.clientId || '')
  const [service, setService] = useState(appointment?.service || 'Manutenção de cílios')
  const [date, setDate] = useState(appointment?.date || day)
  const [time, setTime] = useState(appointment?.time || '')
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
      const saved: BusinessAppointment = { id: appointment?.id || uid(), clientId, service: service.trim(), date,
        time: time || undefined, notes: notes.trim() || undefined, status: appointment?.status || 'scheduled' }
      const issue = businessAppointmentError(state, saved)
      if (issue) { setError(issue); return }
      dispatch({ type: 'saveBusinessAppointment', appointment: saved })
      toast({ text: appointment ? 'Atendimento atualizado.' : 'Atendimento agendado.' })
      onDone(saved.date)
    }}>
      <div className="field">
        <label htmlFor={id + '-client'}>Cliente</label>
        <select id={id + '-client'} className="input" required value={clientId} onChange={event => selectClient(event.target.value)}>
          <option value="">Selecione</option>
          {clients.map(client => (
            <option key={client.id} value={client.id}>{sentenceCase(client.name)}{client.phone ? ` · ${client.phone}` : ''}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={id + '-service'}>Serviço</label>
        <input id={id + '-service'} className="input" required maxLength={100} value={service} onChange={event => setService(event.target.value)} />
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor={id + '-date'}>Data</label>
          <input id={id + '-date'} className="input" type="date" min="1900-01-01" max="9999-12-31" required value={date} onChange={event => setDate(event.target.value)} />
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

type Editor = { type: 'client'; client?: BusinessClient } | { type: 'appointment'; appointment?: BusinessAppointment }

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
  const clientsById = new Map(clients.map(client => [client.id, client]))
  const marked = new Set(appointments.filter(a => a.status !== 'cancelled').map(a => a.date))
  const appointmentsForDay = appointments.filter(item => item.date === day).sort((a, b) =>
    (a.time || '99:99').localeCompare(b.time || '99:99'))
  const close = () => setEditor(undefined)
  const navigateMonth = (delta: number) => {
    const next = adjacentCalendarMonth(day, delta)
    if (next >= '1900-01-01' && isCalendarDate(next)) selectDay(next)
  }

  function updateStatus(appointment: BusinessAppointment, status: BusinessAppointmentStatus) {
    const next = { ...appointment, status }
    const issue = businessAppointmentError(state, next)
    if (issue) { toast({ text: issue }); return }
    dispatch({ type: 'saveBusinessAppointment', appointment: next })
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
            <div className="spread">
              <button className="btn btn-soft btn-sm" aria-label="Mês anterior" onClick={() => navigateMonth(-1)}>‹</button>
              <h2 className="small" aria-live="polite">{sentenceCase(fromISO(day).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }))}</h2>
              <button className="btn btn-soft btn-sm" aria-label="Próximo mês" onClick={() => navigateMonth(1)}>›</button>
            </div>
            <div className="agenda-grid">
              {WEEKDAY_SHORT.map(label => <span key={label} className="tiny" aria-hidden="true">{label}</span>)}
              {calendarMonth(day).map(cell => (
                cell.inMonth ? (
                  <button key={cell.date} className={`agenda-day ${day === cell.date ? 'selected' : ''}`}
                    aria-label={`${dateText(cell.date)}${marked.has(cell.date) ? ', com atendimento' : ''}`}
                    aria-current={cell.date === today ? 'date' : undefined} aria-pressed={day === cell.date} onClick={() => selectDay(cell.date)}>
                    <span>{cell.day}</span>{marked.has(cell.date) && <span className="agenda-dot" aria-hidden="true" />}
                  </button>
                ) : <span key={cell.date} className="tiny agenda-adjacent" aria-hidden="true">{cell.day}</span>
              ))}
            </div>
            <button className="link small" onClick={() => selectDay(today)}>Voltar para hoje</button>
          </div>

          <div className="card stack">
            <h2 className="small">{dateText(day)}</h2>
            <button className="btn btn-primary btn-block" onClick={() => setEditor({ type: 'appointment' })}>Novo atendimento</button>
            {appointmentsForDay.length === 0 && <p className="small muted">Sem atendimentos neste dia.</p>}
            {appointmentsForDay.map(item => (
              <article key={item.id} className="stack agenda-appointment">
                <div className="spread">
                  <strong>{sentenceCase(clientsById.get(item.clientId)?.name) || 'Cliente indisponível'}</strong>
                  <span className="badge neutral">{statusLabel[item.status || 'scheduled']}</span>
                </div>
                <p className="small">{item.time || 'Sem horário'} · {sentenceCase(item.service)}</p>
                {item.notes && <p className="small muted">{sentenceCase(item.notes)}</p>}
                <div className="chips">
                  <button className="chip" onClick={() => setEditor({ type: 'appointment', appointment: item })}>Editar atendimento</button>
                  {(!item.status || item.status === 'scheduled') ? (
                    <>
                      <button className="chip" onClick={() => updateStatus(item, 'completed')}>Concluir</button>
                      <button className="chip" onClick={() => updateStatus(item, 'cancelled')}>Cancelar horário</button>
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
          {!clients.length && <p className="small muted">Nenhum cliente cadastrado.</p>}
          {clients.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map(client => (
            <article className="spread agenda-appointment" key={client.id}>
              <div><strong>{sentenceCase(client.name)}</strong>{client.phone && <p className="small muted">{client.phone}</p>}</div>
              <button className="chip" aria-label={`Editar cliente ${client.name}`} onClick={() => setEditor({ type: 'client', client })}>Editar</button>
            </article>
          ))}
        </div>
      )}

      <Sheet open={!!editor} onClose={close}
        title={editor?.type === 'client' ? (editor.client ? 'Editar cliente' : 'Cadastrar cliente')
          : editor?.appointment ? 'Editar atendimento' : 'Novo atendimento'}>
        {editor?.type === 'client' && <ClientForm client={editor.client} onDone={() => { close(); setTab('clients') }} />}
        {editor?.type === 'appointment' && (
          <AppointmentForm appointment={editor.appointment} day={day} onDone={date => { selectDay(date); close() }}
            onClient={() => setEditor({ type: 'client' })} />
        )}
      </Sheet>
    </div>
  )
}
