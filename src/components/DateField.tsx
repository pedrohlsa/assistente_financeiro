// Edição local em dd/mm/aaaa com a mesma validação civil usada no calendário do app.
import React, { useEffect, useId, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { addDays, fromISO, isCalendarDate, todayISO, toISO } from '../utils/format'
import { Chip, ChipRow } from './design'
import { Sheet } from './ui'
const display = (iso: string) => (isCalendarDate(iso) ? iso.split('-').reverse().join('/') : '')
export function DateField({
  value,
  onChange,
  label = 'Data',
  min,
  max,
  id,
  disabled,
  required,
  onInvalidChange,
}: {
  value: string
  onChange: (iso: string) => void
  label?: string
  min?: string
  max?: string
  id?: string
  disabled?: boolean
  onInvalidChange?: (invalid: boolean) => void
  required?: boolean
}) {
  const [text, setText] = useState(display(value))
  const emitted = useRef(value)
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(todayISO().slice(0, 7))
  const [day, setDay] = useState('')
  const uid = useId()
  useEffect(() => {
    if (value !== emitted.current) {
      emitted.current = value
      setText(display(value))
    }
  }, [value])
  const valid = (iso: string) => isCalendarDate(iso) && (!min || iso >= min) && (!max || iso <= max)
  const selected = text.split('/').reverse().join('-')
  const invalid = !!text && !valid(selected)
  useEffect(() => {
    onInvalidChange?.(invalid)
  }, [invalid, onInvalidChange])
  function emit(iso: string) {
    emitted.current = iso
    onChange(iso)
  }
  function choose(iso: string) {
    if (valid(iso)) {
      setText(display(iso))
      emit(iso)
      setOpen(false)
    }
  }
  const first = fromISO(month + '-01')
  function shift(n: number) {
    const next = toISO(new Date(first.getFullYear(), first.getMonth() + n, 1))
    if (isCalendarDate(next)) setMonth(next.slice(0, 7))
  }
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const isoFor = (n: number) => month + '-' + String(n).padStart(2, '0')
  return (
    <div className="date-field">
      <div className="date-entry">
        <input
          id={id}
          aria-label={label}
          aria-invalid={invalid}
          aria-describedby={invalid ? uid : undefined}
          required={required}
          disabled={disabled}
          placeholder="dia/mês/ano"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, '').slice(0, 8)
            const next = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/')
            setText(next)
            const iso = next.split('/').reverse().join('-')
            emit(valid(iso) ? iso : '')
          }}
        />
        <button
          type="button"
          disabled={disabled}
          aria-label={'Abrir calendário · ' + label}
          onClick={() => {
            setMonth((valid(value) ? value : todayISO()).slice(0, 7))
            setDay('')
            setOpen(true)
          }}
        >
          <CalendarDays size={20} />
        </button>
      </div>
      {invalid && (
        <small className="amount-neg" id={uid}>
          Confira a data e o período permitido.
        </small>
      )}
      <Sheet calendar open={open} onClose={() => setOpen(false)} title={label}>
        <div className="calendar-heading">
          <button type="button" aria-label="Mês anterior" onClick={() => shift(-1)}>
            <ChevronLeft />
          </button>
          <strong>{first.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</strong>
          <button type="button" aria-label="Próximo mês" onClick={() => shift(1)}>
            <ChevronRight />
          </button>
        </div>
        <div className="calendar-grid">
          {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((s, i) => (
            <small key={i}>{s}</small>
          ))}
          {Array.from({ length: first.getDay() }, (_, i) => (
            <span key={'blank' + i} />
          ))}
          {Array.from({ length: days }, (_, i) => (
            <button
              type="button"
              key={i}
              disabled={!valid(isoFor(i + 1))}
              aria-pressed={isoFor(i + 1) === value}
              onClick={() => choose(isoFor(i + 1))}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <ChipRow label="Atalhos de data">
          {[
            ['Hoje', todayISO()],
            ['Ontem', addDays(todayISO(), -1)],
          ].map(([title, iso]) => (
            <Chip key={title} disabled={!valid(iso)} onClick={() => choose(iso)}>
              {title}
            </Chip>
          ))}
        </ChipRow>
        <div className="date-entry">
          <input
            placeholder="Dia do mês"
            aria-label="Dia do mês exibido"
            inputMode="numeric"
            maxLength={2}
            value={day}
            onChange={(e) => setDay(e.target.value.replace(/\D/g, ''))}
          />
          <button
            type="button"
            disabled={!day || !valid(isoFor(Number(day)))}
            onClick={() => choose(isoFor(Number(day)))}
          >
            Ir ao dia
          </button>
        </div>
      </Sheet>
    </div>
  )
}
