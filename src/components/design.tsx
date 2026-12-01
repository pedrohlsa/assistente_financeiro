import { fmtBRL } from '../utils/format'
// Controles de composição compartilhados pelas telas e pela prévia de desenvolvimento.
import React, { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react'
import { ProfileId, PROFILE_LABEL } from '../services/profile'
import { artwork, Scene } from '../assets/illustrations'
import { Sheet } from './ui'

export function Illustration({ scene }: { scene: Scene }) {
  return (
    <svg className="illustration" viewBox="0 0 80 64" aria-hidden="true">
      <path fill="var(--accent-soft)" d="M9 35Q6 12 32 10q30-7 39 12t-9 28Q12 65 9 35Z" />
      <path
        d={artwork[scene]}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
export function Field({
  label,
  help,
  error,
  children,
}: {
  label: string
  help?: string
  error?: string
  children: React.ReactElement
}) {
  const uid = useId()
  const id = children.props.id || uid
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {React.cloneElement(children, {
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error || help ? uid + '-hint' : undefined,
      })}
      {(error || help) && (
        <small className={error ? 'amount-neg' : 'muted'} id={uid + '-hint'}>
          {error || help}
        </small>
      )}
    </div>
  )
}
export function Button({
  variant = 'primary',
  size,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'soft' | 'ghost' | 'danger'
  size?: 'small'
}) {
  return (
    <button
      type="button"
      {...props}
      className={[
        'btn',
        'btn-' + (variant === 'danger' ? 'danger-soft' : variant),
        size && 'btn-sm',
        props.className,
      ]
        .filter(Boolean)
        .join(' ')}
    />
  )
}
export function Chip({
  selected,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={'chip' + (selected ? ' active' : '')}
      aria-pressed={!!selected}
    />
  )
}
/** `wrap` quebra a linha em vez de rolar: os dias da semana não podem esconder sexta e sábado. */
export function ChipRow({ label, wrap, children }: { label: string; wrap?: boolean; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className={wrap ? 'chips chips-wrap' : 'chips'}>
      {children}
    </div>
  )
}
/** Anima a primeira apresentação. Leitores de tela recebem apenas o valor definitivo. */
export function CountedMoney({ amount }: { amount: number }) {
  const node = useRef<HTMLSpanElement>(null)
  const initial = useRef(amount)
  useEffect(() => {
    const el = node.current
    if (
      !el ||
      amount !== initial.current ||
      !Number.isFinite(initial.current) ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    const start = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const ratio = Math.min(1, (now - start) / 360)
      el.textContent = fmtBRL(initial.current * (1 - (1 - ratio) ** 3))
      if (ratio < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [amount])
  return (
    <>
      <span className="visually-hidden">{fmtBRL(amount)}</span>
      <span ref={node} className="counted-value" aria-hidden="true">
        {fmtBRL(amount)}
      </span>
    </>
  )
}
export function StatTile({
  label,
  value,
  change,
}: {
  label: string
  value: React.ReactNode
  change?: React.ReactNode
}) {
  return (
    <div className="stat-tile">
      <span>{label}</span>
      <strong>{value}</strong>
      {change && <small>{change}</small>}
    </div>
  )
}
export function Avatar({ name }: { name: string }) {
  const words = name.trim().split(/\s+/)
  const initials = (words[0]?.[0] || '') + (words.length > 1 ? words[words.length - 1][0] : '')
  const tone = Array.from(name).reduce((sum, c) => sum + c.charCodeAt(0), 0) % 3
  return (
    <span aria-hidden="true" className={'avatar tone-' + tone}>
      {initials.toLocaleUpperCase('pt-BR') || '·'}
    </span>
  )
}
export function ListRow({
  icon,
  title,
  subtitle,
  value,
  onClick,
}: {
  icon?: React.ReactNode
  title: string
  subtitle?: React.ReactNode
  value?: React.ReactNode
  onClick?: () => void
}) {
  const contents = (
    <>
      {icon}
      <span className="list-copy">
        <strong>{title}</strong>
        {subtitle && <small>{subtitle}</small>}
      </span>
      {value}
      {onClick && <ChevronRight size={16} aria-hidden="true" />}
    </>
  )
  return onClick ? (
    <button type="button" className="design-row" onClick={onClick}>
      {contents}
    </button>
  ) : (
    <div className="design-row">{contents}</div>
  )
}
const profileHints: Record<ProfileId, string> = {
  driver: 'Corridas, custos e jornada.',
  autonomo: 'Serviços, aluguéis e outras rendas.',
  clt: 'Salário, contas e reserva.',
  negocio: 'Agenda, clientes e caixa do negócio.',
  other: 'Entradas, despesas e objetivos pessoais.',
}
export function ProfileCard({
  profile,
  selected,
  onClick,
}: {
  profile: ProfileId
  selected: boolean
  onClick: () => void
}) {
  return (
    <button type="button" className="profile-card" aria-pressed={selected} onClick={onClick}>
      <Illustration scene={profile} />
      <span>
        <strong>{PROFILE_LABEL[profile]}</strong>
        <small>{profileHints[profile]}</small>
      </span>
      {selected ? <Check size={18} /> : <ChevronRight size={18} />}
    </button>
  )
}
export interface Choice {
  value: string
  label: string
  description?: string
  icon?: React.ReactNode
  disabled?: boolean
}
export function Picker({
  label,
  options,
  value,
  onChange,
  disabled,
  id,
}: {
  label: string
  options: Choice[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  id?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const current = options.find((o) => o.value === value)
  const fold = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
  if (options.length <= 4)
    return (
      <div id={id} role="group" aria-label={label} className="segments">
        {options.map((o) => (
          <button
            type="button"
            key={o.value}
            disabled={disabled || o.disabled}
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
          >
            {o.icon}
            {o.label}
          </button>
        ))}
      </div>
    )
  return (
    <>
      <button
        id={id}
        type="button"
        disabled={disabled}
        className="picker-trigger"
        aria-label={label + ' · ' + (current?.label || 'Escolher')}
        aria-haspopup="dialog"
        onClick={() => {
          setQuery('')
          setOpen(true)
        }}
      >
        {current?.label || 'Escolher'}
        <ChevronDown size={18} />
      </button>
      <Sheet title={label} open={open} onClose={() => setOpen(false)}>
        <label className="search-field">
          <Search size={18} />
          <input
            aria-label="Buscar opção"
            placeholder="Buscar opção"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {options
          .filter((o) => fold(o.label + ' ' + (o.description || '')).includes(fold(query)))
          .map((o) => (
            <button
              className="design-row"
              type="button"
              key={o.value}
              disabled={o.disabled}
              aria-pressed={value === o.value}
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
            >
              {o.icon}
              <span className="list-copy">
                <strong>{o.label}</strong>
                {o.description && <small>{o.description}</small>}
              </span>
              {o.value === value && <Check size={18} />}
            </button>
          ))}
        {!options.some((o) => fold(o.label + ' ' + (o.description || '')).includes(fold(query))) && (
          <p className="muted">Nenhuma opção encontrada.</p>
        )}
      </Sheet>
    </>
  )
}
