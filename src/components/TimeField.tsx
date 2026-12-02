// Horário sempre no padrão de 24 horas ("14:00"). O campo nativo segue o
// idioma do NAVEGADOR, não o do app, e num celular em inglês mostrava
// "02:00 PM". Aqui a pessoa digita "14", "1430" ou "9:5" e, ao sair do campo,
// vira "14:00", "14:30" e "09:05". Texto que não é hora não é aceito em silêncio.
import React, { useEffect, useState } from 'react'

/** "14" → "14:00", "1430" → "14:30", "9:5" → "09:05". Inválido → null; vazio → ''. */
export function normalizeTime(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/\s*h\s*$/, '').replace(/h/, ':').replace(/[.,]/, ':')
  if (!t) return ''
  let h: number, m: number
  const comSeparador = t.match(/^(\d{1,2}):(\d{1,2})$/)
  if (comSeparador) { h = Number(comSeparador[1]); m = Number(comSeparador[2]) }
  else if (/^\d{1,2}$/.test(t)) { h = Number(t); m = 0 }
  else if (/^\d{3,4}$/.test(t)) { h = Number(t.slice(0, t.length - 2)); m = Number(t.slice(-2)) }
  else return null
  if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) return null
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function TimeField({ id, label, value, onChange }: {
  id?: string; label: string; value: string; onChange: (value: string) => void
}) {
  const [text, setText] = useState(value)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => { setText(value); setInvalid(false) }, [value])
  return (
    <>
      <input id={id} className="input" inputMode="numeric" autoComplete="off" placeholder="14:00" aria-label={label}
        maxLength={6} value={text} aria-invalid={invalid || undefined}
        onChange={event => { setText(event.target.value.replace(/[^\d:hH.,]/g, '')); setInvalid(false) }}
        onBlur={() => {
          const norm = normalizeTime(text)
          if (norm === null) { setInvalid(true); onChange(''); return }
          setText(norm)
          onChange(norm)
        }} />
      {invalid && <span className="tiny" role="alert">Escreva a hora assim: 14:00.</span>}
    </>
  )
}
