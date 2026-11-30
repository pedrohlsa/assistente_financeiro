import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fmtBRL, formatMoneyInput } from '../utils/format'

import { House, List, Sparkles, Target, Ellipsis, CreditCard, Plus, Mic, Send, X } from 'lucide-react'
import { Illustration } from './design'
import type { Scene } from '../assets/illustrations'

export const Icon = {
  home: <House />,
  list: <List />,
  spark: <Sparkles />,
  target: <Target />,
  more: <Ellipsis />,
  card: <CreditCard />,
  plus: <Plus />,
  mic: <Mic />,
  send: <Send />,
}

// ---------- Toast (com Desfazer — seção 32) ----------
interface ToastData {
  text: string
  undo?: () => void
}
const ToastCtx = createContext<(t: ToastData) => void>(() => {})
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<ToastData | null>(null)
  const timer = useRef<any>(null)
  const show = useCallback((t: ToastData) => {
    setToast(t)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(null), 4500)
  }, [])
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && (
        <div className="toast" role="status">
          {/registrad|salv[oa]|concluíd|guardad|quitad/i.test(toast.text) && <span className="success-mark" aria-hidden="true"><Illustration scene="sucesso"/></span>}<span>{toast.text}</span>
          {toast.undo && (
            <button
              onClick={() => {
                toast.undo!()
                setToast(null)
              }}
            >
              Desfazer
            </button>
          )}
        </div>
      )}
    </ToastCtx.Provider>
  )
}

// ---------- Bottom Sheet ----------
export function Sheet({
  open,
  onClose,
  children,
  title,
  footer,
  loading = false,
  role = 'dialog',
  calendar = false,
}: {
  open: boolean
  onClose: () => void
  children: React.ReactNode
  title?: string
  footer?: React.ReactNode
  loading?: boolean
  calendar?: boolean
  role?: 'dialog' | 'alertdialog'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const id = useId()
  useEffect(() => {
    if (!open || !ref.current) return
    const node = ref.current
    const previous = document.activeElement as HTMLElement | null
    const previewTheme=previous?.closest<HTMLElement>('.preview[data-theme]')?.dataset.theme
    if(previewTheme && node.parentElement)node.parentElement.dataset.theme=previewTheme
    node.focus()
    const onKey = (e: KeyboardEvent) => {
      const layers = document.querySelectorAll('.sheet-layer')
      if (layers[layers.length - 1] !== node.parentElement) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close.current()
        return
      }
      if (e.key !== 'Tab') return
      const controls = Array.from(
        node.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]',
        ),
      ).filter((el) => el.offsetHeight > 0)
      const first = controls[0],
        last = controls[controls.length - 1]
      if (e.shiftKey && (document.activeElement === node || document.activeElement === first)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (previous?.isConnected) previous.focus()
    }
  }, [open])
  if (!open) return null
  return createPortal(
    <div className="sheet-layer">
      <div className="sheet-backdrop" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className={calendar?'sheet calendar-sheet':'sheet'}
        role={role}
        aria-modal="true"
        aria-busy={loading}
        aria-labelledby={title ? id : undefined}
        aria-label={title ? undefined : 'Opções'}
      >
        <div className="sheet-handle" />
        <div className="sheet-heading">
          {title && <h2 id={id}>{title}</h2>}
          <button type="button" className="icon-button" aria-label="Fechar" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className="sheet-content">{children}</div>
        {footer && <footer className="sheet-footer">{footer}</footer>}
      </div>
    </div>,
    document.body,
  )
}

// ---------- Campo monetário ----------
/**
 * Único campo de dinheiro do app. Aceita qualquer formato tolerado por
 * `parseMoney` e só normaliza a exibição no BLUR — formatar durante a digitação
 * moveria o cursor. Valor inválido volta intacto para o usuário corrigir.
 */
export function MoneyInput({
  value,
  onChange,
  className,
  onBlur,
  ...rest
}: {
  value: string
  onChange: (v: string) => void
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <input
      {...rest}
      className={className || 'input'}
      inputMode="decimal"
      placeholder={rest.placeholder ?? '0,00'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => {
        onChange(formatMoneyInput(e.target.value))
        onBlur?.(e)
      }}
    />
  )
}

// ---------- Confirmação destrutiva / ambígua ----------
/**
 * Diálogo próprio da interface — não usar `window.confirm` em ação destrutiva:
 * no WebView do Android ele é bloqueado ou ignorado em parte dos aparelhos.
 */
export function ConfirmDialog({
  open,
  title,
  text,
  actions,
  onClose,
}: {
  open: boolean
  title: string
  text?: React.ReactNode
  actions: { label: string; onClick: () => void; tone?: 'primary' | 'danger' | 'soft' }[]
  onClose: () => void
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      role="alertdialog"
      footer={
        <div className="stack">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={'btn btn-block btn-' + (a.tone === 'danger' ? 'danger-soft' : a.tone || 'soft')}
              onClick={a.onClick}
            >
              {a.label}
            </button>
          ))}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
        </div>
      }
    >
      {text && <p className="muted">{text}</p>}
    </Sheet>
  )
}

// ---------- Progresso ----------
export function Progress({ pct, tone }: { pct: number; tone?: 'warn' | 'danger' }) {
  return (
    <div className="progress-track">
      <div
        className={`progress-fill ${tone || ''}`}
        style={{ width: `${Math.max(Math.min(pct, 100), 0)}%` }}
      />
    </div>
  )
}

// ---------- Empty state (seção 43) ----------
export function EmptyState({
  scene = 'movimentos',
  text,
  cta,
  onCta,
}: {
  scene?: Scene
  text: string
  cta?: string
  onCta?: () => void
}) {
  return (
    <div className="empty-state">
      <Illustration scene={scene} />
      <p className="muted" style={{ marginBottom: 16 }}>
        {text}
      </p>
      {cta && (
        <button className="btn btn-primary" onClick={onCta}>
          {cta}
        </button>
      )}
    </div>
  )
}

// ---------- Valor com cor ----------
export const Money = ({ v, signed = false }: { v: number; signed?: boolean }) => (
  <span className={v >= 0 ? 'amount-pos' : 'amount-neg'}>
    {signed && v > 0 ? '+' : ''}
    {fmtBRL(v)}
  </span>
)
