import React from 'react'
import { Link } from 'react-router-dom'
import { goalExtensionOptions, goalPaceMessage, monthYearLabel, type GoalFeasibility } from '../services/goalFeasibility'
import { fmtBRL } from '../utils/format'

/**
 * O aviso de meta que não cabe no mês, igual no card e no formulário. Só
 * informa: "Estender" troca o prazo, "Manter assim" registra a escolha e o
 * alerta vira uma nota calma. Salvar nunca depende disso (regra 38).
 *
 * Os prazos vêm lado a lado — "apertado" (até 30% da renda) e "seguro" (até
 * 20%) —, cada um com o ritmo por mês que ele pede: escolher só pela data
 * escondia quanto cada um custa.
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
  const opcoes = onExtend ? goalExtensionOptions(feasibility) : []
  return (
    <div className={`goal-pace ${msg.tone}`} role={msg.tone === 'alert' ? 'status' : undefined}>
      <p>{msg.text}</p>
      {opcoes.length > 0 && (
        <div className="grid-2 goal-pace-options">
          {opcoes.map(o => (
            <button key={o.kind} type="button" className="btn btn-soft btn-sm goal-pace-option" onClick={() => onExtend!(o.deadline)}>
              <span>Até {monthYearLabel(o.deadline)}</span>
              <span className="tiny">{fmtBRL(o.monthlyPace, 0)} por mês · {o.kind}</span>
            </button>
          ))}
        </div>
      )}
      {onKeep && msg.canKeep && (msg.tone === 'alert' || opcoes.length > 0) && (
        <div className="row"><button type="button" className="btn btn-ghost btn-sm" onClick={onKeep}>Manter assim</button></div>
      )}
      {msg.tone === 'invite' && (
        <div className="row"><Link className="btn btn-ghost btn-sm" to="/config?secao=renda">Informar quanto entra</Link></div>
      )}
    </div>
  )
}
