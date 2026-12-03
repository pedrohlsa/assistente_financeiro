import React from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/store'
import type { MonthlySavingGoal } from '../services/calc'
import { monthlyTargetLabel } from '../services/profile'
import { fmtBRL } from '../utils/format'
import { Progress } from './ui'

export function BusinessProfitGoal({ goal }: { goal: NonNullable<MonthlySavingGoal['profitGoal']> }) {
  const { state } = useStore()
  return (
    <div className={`card ${goal.reached ? 'celebrate' : ''}`}>
      <h3>{monthlyTargetLabel(state.settings)}</h3>
      {goal.target > 0 ? (
        <>
          <p className="small" style={{ margin: '8px 0' }}>{fmtBRL(goal.realized)} de {fmtBRL(goal.target)}</p>
          <Progress pct={goal.pct} />
          <p className="small" style={{ marginTop: 8 }}>{goal.reached ? 'Meta de lucro alcançada!' : `Faltam ${fmtBRL(goal.missing)}`}</p>
        </>
      ) : <Link to="/config" className="link small">Definir meta em Configurações</Link>}
    </div>
  )
}

export function BusinessHome({ goal }: { goal: NonNullable<MonthlySavingGoal['profitGoal']> }) {
  // A tela inicial do salão já tem "Fiz um atendimento", "Entrou dinheiro",
  // "Saiu dinheiro", a agenda e "Este mês no salão". Os atalhos repetidos e o
  // segundo resumo do mês saíram (02/12/2026): para quem usa, era a mesma coisa
  // duas vezes na mesma tela. Fica só a meta de lucro.
  return <BusinessProfitGoal goal={goal} />
}
