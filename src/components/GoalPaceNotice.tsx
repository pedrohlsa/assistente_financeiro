import React from 'react'
import { Link } from 'react-router-dom'
import { goalPaceMessage, monthYearLabel, type GoalFeasibility } from '../services/goalFeasibility'

/**
 * O aviso de meta que não cabe no mês, igual no card e no formulário. Só
 * informa: "Estender" troca o prazo, "Manter assim" registra a escolha e o
 * alerta vira uma nota calma. Salvar nunca depende disso (regra 38).
 */
export function GoalPaceNotice({ feasibility, onExtend, onKeep, hideInvite }: {
  feasibility: GoalFeasibility | null
  /** No formulário o link sairia da tela e perderia o que foi digitado. */
  hideInvite?: boolean
  onExtend?: (deadline: string) => void
  onKeep?: () => void
}) {
  const msg = goalPaceMessage(feasibility)
  if (!msg || !feasibility || (hideInvite && msg.tone === 'invite')) return null
  return (
    <div className={`goal-pace ${msg.tone}`} role={msg.tone === 'alert' ? 'status' : undefined}>
      <p>{msg.text}</p>
      {msg.tone === 'alert' && (
        <div className="row">
          {feasibility.suggestedDeadline && onExtend && (
            <button type="button" className="btn btn-soft btn-sm" onClick={() => onExtend(feasibility.suggestedDeadline!)}>
              Estender para {monthYearLabel(feasibility.suggestedDeadline)}
            </button>
          )}
          {onKeep && msg.canKeep && <button type="button" className="btn btn-ghost btn-sm" onClick={onKeep}>Manter assim</button>}
        </div>
      )}
      {msg.tone === 'invite' && (
        <div className="row"><Link className="btn btn-ghost btn-sm" to="/config?secao=renda">Informar quanto entra</Link></div>
      )}
    </div>
  )
}
