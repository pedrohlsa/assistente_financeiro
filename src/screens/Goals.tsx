import { stateForGoalDisplay } from '../services/displayTarget'
// Metas: meta diária inteligente, metas de compra, déficits (seções 16, 17, 18)
import React, { useMemo, useState } from 'react'
import { useStore } from '../store/store'
import { avgDailyProfit, dailyGoal, monthlySavingGoal } from '../services/calc'
import {
  GOAL_CADENCE_DAYS, GOAL_CADENCE_LABEL, GOAL_CADENCE_SUFFIX, GoalCadence, goalCadenceOf, isDriver,
} from '../services/profile'
import { addDays, fmtBRL, fromISO, parseMoney, todayISO } from '../utils/format'
import { ConfirmDialog, EmptyState, MoneyInput, Progress, Sheet, useToast } from '../components/ui'
import { BusinessProfitGoal } from '../components/BusinessHome'
import { GoalForm } from '../components/forms'
import { Link } from 'react-router-dom'
import { isBusiness } from '../services/profile'
import { FinancialGoal } from '../models/types'

function GoalCard({ g }: { g: FinancialGoal }) {
  const { state: savedState, dispatch } = useStore()
  const state=useMemo(()=>stateForGoalDisplay(savedState),[savedState])
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [removing,setRemoving]=useState(false)
  const [depositing, setDepositing] = useState(false)
  const [deposit, setDeposit] = useState('')

  const pct = g.target > 0 ? Math.round((g.saved / g.target) * 100) : 0
  const remaining = Math.max(g.target - g.saved, 0)
  const avg = avgDailyProfit(state)

  // Ritmo exibido: um só, o escolhido pelo usuário (item 37). As equivalências
  // completas ficam em "Ver detalhes" para não poluir o card.
  const cadence = goalCadenceOf(state.settings)
  const [showRates, setShowRates] = useState(false)

  // previsão e viabilidade (seção 17)
  const forecast = useMemo(() => {
    if (remaining <= 0) return { text: 'Concluída!', ok: true }
    if (!g.deadline) {
      if (avg > 0) {
        const days = Math.ceil(remaining / (avg * 0.3))
        return { text: `Previsão: ${fromISO(addDays(todayISO(), days)).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' })} (guardando 30% do lucro médio)`, ok: true }
      }
      return { text: 'Defina um prazo ou registre ganhos para eu projetar.', ok: true }
    }
    const days = Math.max(Math.round((fromISO(g.deadline).getTime() - fromISO(todayISO()).getTime()) / 86400000), 1)
    const perDay = remaining / days
    const pctOfAvg = avg > 0 ? Math.round((perDay / avg) * 100) : 0
    if (avg > 0 && perDay > avg * 0.45) {
      const comfortableDays = Math.ceil(remaining / (avg * 0.3))
      return {
        text: `Para o prazo atual, você precisaria separar ${fmtBRL(perDay)} por dia — ${pctOfAvg}% da sua média de lucro diário. Talvez ${comfortableDays} dias seja mais confortável.`,
        ok: false,
        suggestion: addDays(todayISO(), comfortableDays),
      }
    }
    const when = fromISO(g.deadline).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' })
    const rate = perDay * GOAL_CADENCE_DAYS[cadence]
    return {
      text: `Guardando ${fmtBRL(rate)} ${GOAL_CADENCE_SUFFIX[cadence]}, você chega lá em ${when}.${pctOfAvg > 0 ? ` Isso é ${pctOfAvg}% do seu lucro médio.` : ''}`,
      ok: true,
      rates: { day: perDay, week: perDay * 7, month: perDay * 30 },
    }
  }, [g, remaining, avg, cadence])

  const doDeposit = () => {
    const v = parseMoney(deposit)
    if (!v) return
    const saved = g.saved + v
    dispatch({ type: 'updateGoal', id: g.id, patch: { saved, done: saved >= g.target } })
    toast({ text: saved >= g.target ? `Meta "${g.name}" concluída!` : `${fmtBRL(v)} guardados para ${g.name}.` })
    setDeposit(''); setDepositing(false)
  }

  return (
    <div className={`card ${g.done ? 'celebrate' : ''}`}>
      <div className="spread">
        <h3>{g.name}</h3>
        <span className="badge neutral">{pct}%</span>
      </div>
      <div style={{ margin: '10px 0 6px' }}>
        <span style={{ fontWeight: 750, fontSize: '1.25rem' }} className="mono-num">{fmtBRL(g.saved)}</span>
        <span className="muted small"> de {fmtBRL(g.target)}</span>
      </div>
      <Progress pct={pct} />
      <p className="small muted" style={{ marginTop: 10 }}>{forecast.text}</p>
      {(forecast as any).rates && (
        <>
          <button className="link tiny" onClick={() => setShowRates(v => !v)}>
            {showRates ? 'Ocultar detalhes' : 'Ver detalhes'}
          </button>
          {showRates && (
            <div className="stack tiny" style={{ marginTop: 6, gap: 3 }}>
              <div className="spread"><span>Por dia</span><span className="mono-num">{fmtBRL((forecast as any).rates.day)}</span></div>
              <div className="spread"><span>Por semana</span><span className="mono-num">{fmtBRL((forecast as any).rates.week)}</span></div>
              <div className="spread"><span>Por mês</span><span className="mono-num">{fmtBRL((forecast as any).rates.month)}</span></div>
              <p style={{ marginTop: 4 }}>Você escolhe qual desses aparece no card em Mais → Configurações → Ritmo exibido nas metas.</p>
            </div>
          )}
        </>
      )}
      {!forecast.ok && (forecast as any).suggestion && (
        <button className="btn btn-soft btn-sm" style={{ marginTop: 8 }}
          onClick={() => { dispatch({ type: 'updateGoal', id: g.id, patch: { deadline: (forecast as any).suggestion } }); toast({ text: 'Prazo ajustado.' }) }}>
          Aceitar sugestão
        </button>
      )}
      <div className="row" style={{ marginTop: 12, gap: 8 }}>
        {!g.done && <button className="btn btn-primary btn-sm" onClick={() => setDepositing(true)}>Guardar dinheiro</button>}
        <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>Editar</button>
        <button className="btn btn-ghost btn-sm" style={{ color: 'var(--negative)' }} onClick={()=>setRemoving(true)}>Excluir</button>
      </div>

      <ConfirmDialog open={removing} title={'Excluir '+g.name+'?'} onClose={()=>setRemoving(false)} actions={[{label:'Excluir objetivo',tone:'danger',onClick:()=>dispatch({type:'removeGoal',id:g.id})}]}/>
      <Sheet open={depositing} onClose={() => setDepositing(false)} title={`Guardar para ${g.name}`}>
        <div className="stack">
          <MoneyInput autoFocus value={deposit} onChange={setDeposit} style={{ fontSize: '1.4rem', fontWeight: 700, textAlign: 'center' }} onKeyDown={e => e.key === 'Enter' && doDeposit()} />
          <button className="btn btn-primary btn-block" disabled={!parseMoney(deposit)} onClick={doDeposit}>Guardar</button>
        </div>
      </Sheet>
      <Sheet open={editing} onClose={() => setEditing(false)} title="Editar meta">
        <GoalForm goal={g} onDone={() => setEditing(false)} />
      </Sheet>
    </div>
  )
}

export default function Goals() {
  const { state: savedState, dispatch } = useStore()
  const state=useMemo(()=>stateForGoalDisplay(savedState),[savedState])
  const [creating, setCreating] = useState(false)
  const goal = useMemo(() => dailyGoal(state), [state])
  const msg = useMemo(() => monthlySavingGoal(state), [state])
  const driverMode = isDriver(state.settings)
  const activeDeficits = state.deficits.filter(d => !d.ignored && d.remaining > 0.01)
  const cadence = goalCadenceOf(state.settings)
  const monthlyWorkDays = useMemo(() => {
    const now = new Date()
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
    let count = 0
    for (let day = 1; day <= last; day++) {
      if (state.settings.workDays.includes(new Date(now.getFullYear(), now.getMonth(), day).getDay())) count++
    }
    return Math.max(count, 1)
  }, [state.settings.workDays])
  const goalFactor = cadence === 'daily' ? 1 : cadence === 'weekly' ? Math.max(state.settings.workDays.length, 1) : monthlyWorkDays
  const cadenceTitle = cadence === 'daily' ? 'diária' : cadence === 'weekly' ? 'semanal' : 'mensal'

  return (
    <div className="fade-slide">
      <div className="spread" style={{ marginBottom: 14 }}>
        <h1>Metas</h1>
        <button className="btn btn-soft btn-sm" onClick={() => setCreating(true)}>+ Nova meta</button>
      </div>

      {(state.settings.monthlyProfitTarget<=0 || (driverMode&&!state.settings.workDays.length)) && <Link className="btn btn-soft btn-block" to="/config">{state.settings.monthlyProfitTarget>0?'Defina seus dias de trabalho':'Defina seu objetivo'}</Link>}
      {/* META DIÁRIA (seção 16) — só motorista */}
      {driverMode && state.settings.workDays.length>0 && state.settings.monthlyProfitTarget > 0 && (
        <div className="card">
          <h3 className="muted">Sua meta {cadenceTitle}</h3>
          <div className="big-number" style={{ margin: '4px 0 10px' }}>{fmtBRL(goal.total * goalFactor)}</div>
          <div className="stack" style={{ fontSize: '0.9rem' }}>
            <div className="spread"><span className="muted">Meta base (contas + objetivo)</span><span className="mono-num">{fmtBRL(goal.base * goalFactor)}</span></div>
            <div className="spread"><span className="muted">Metas pessoais</span><span className="mono-num">+ {fmtBRL(goal.personal * goalFactor)}</span></div>
            <div className="spread"><span className="muted">Déficits</span><span className="mono-num">+ {fmtBRL(goal.deficit * goalFactor)}</span></div>
            {goal.installments > 0 && (
              <div className="spread"><span className="muted">Parcelas e faturas do período</span><span className="mono-num">+ {fmtBRL(goal.installments * goalFactor)}</span></div>
            )}
            <div className="spread"><span className="muted">Margem de segurança ({state.settings.safetyMarginPct}%)</span><span className="mono-num">+ {fmtBRL(goal.margin * goalFactor)}</span></div>
            <div className="divider" />
            <div className="spread" style={{ fontWeight: 750 }}><span>Meta final</span><span className="mono-num">{fmtBRL(goal.total * goalFactor)}</span></div>
          </div>
          <p className="tiny" style={{ marginTop: 10 }}>A mesma meta está sendo exibida {GOAL_CADENCE_SUFFIX[cadence]}. A opção escolhida em Mais → Configurações vale também para a tela inicial. Restam {goal.workDaysLeft} dias de trabalho no mês.</p>
        </div>
      )}

      {msg.profitGoal && <BusinessProfitGoal goal={msg.profitGoal} />}

      {/* META MENSAL PARA GUARDAR — perfis não motoristas */}
      {!driverMode && !msg.profitGoal && (
        <div className={`card ${msg.reached ? 'celebrate' : ''}`}>
          <h3 className="muted">Meta mensal para guardar</h3>
          <div className="big-number" style={{ margin: '4px 0 10px' }}>{fmtBRL(msg.target)}</div>
          <div className="stack" style={{ fontSize: '0.9rem' }}>
            <div className="spread"><span className="muted">Entradas recebidas</span><span className="mono-num amount-pos">{fmtBRL(msg.income)}</span></div>
            <div className="spread"><span className="muted">Despesas realizadas</span><span className="mono-num amount-neg">− {fmtBRL(msg.expense)}</span></div>
            <div className="divider" />
            <div className="spread" style={{ fontWeight: 750 }}>
              <span>{msg.net >= 0 ? 'Sobra do mês' : 'Déficit do mês'}</span>
              <span className={`mono-num ${msg.net >= 0 ? 'amount-pos' : 'amount-neg'}`}>{fmtBRL(Math.abs(msg.net))}</span>
            </div>
          </div>
          {msg.target > 0 && (
            <div style={{ marginTop: 12 }}>
              {/* O progresso é o que foi REALMENTE guardado, não a sobra. */}
              <Progress pct={Math.min(msg.pct, 100)} tone={msg.negative ? 'danger' : msg.pct < 40 ? 'warn' : undefined} />
              <div className="spread" style={{ marginTop: 8 }}>
                <span className="small muted">Guardado: {fmtBRL(msg.saved)} de {fmtBRL(msg.target)}</span>
                <span className="small" style={{ fontWeight: 650 }}>{msg.reached ? 'Meta mensal alcançada!' : `Faltam ${fmtBRL(msg.missing)}`}</span>
              </div>
            </div>
          )}
          <p className="tiny" style={{ marginTop: 10 }}>
            {msg.target <= 0
              ? 'Defina em Mais → Configurações quanto pretende guardar por mês.'
              : msg.negative
                ? `Neste mês, suas despesas confirmadas estão ${fmtBRL(-msg.net)} acima das entradas recebidas. Antes de guardar, será necessário equilibrar esse valor.`
                : msg.reached
                  ? 'Meta mensal alcançada! Você transferiu para a reserva o valor que pretendia guardar.'
                  : msg.canReach
                    ? `Você já tem valor disponível para cumprir sua meta de ${fmtBRL(msg.target)} — ${msg.availablePct}% do valor necessário está disponível. Faltam ${fmtBRL(msg.missing)} para guardar de verdade.`
                    : `Faltam ${fmtBRL(msg.missing)} para alcançar sua meta mensal. Ajuste em Mais → Configurações.`}
          </p>
        </div>
      )}

      {/* DÉFICITS ATIVOS — conceito diário, só motorista */}
      {driverMode && activeDeficits.length > 0 && (
        <>
          <div className="section-title"><h2>Déficits em diluição</h2></div>
          {activeDeficits.map(d => (
            <div key={d.id} className="card" style={{ padding: '13px 16px' }}>
              <div className="spread">
                <div>
                  <div style={{ fontWeight: 650, fontSize: '0.9rem' }}>Déficit de {fromISO(d.date).toLocaleDateString('pt-BR')}</div>
                  <div className="tiny">Restam {fmtBRL(d.remaining)} · {fmtBRL(d.perDay)}/dia somados à sua meta</div>
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => dispatch({ type: 'dismissDeficit', date: d.date })}>Ignorar</button>
              </div>
            </div>
          ))}
        </>
      )}

      {/* METAS DE COMPRA */}
      <div className="section-title"><h2>Objetivos de compra</h2></div>
      {state.goals.length > 0 && (
        <div className="field" style={{ marginBottom: 12 }}>
          <label>Ritmo exibido</label>
          <div className="chips">
            {(['daily', 'weekly', 'monthly'] as GoalCadence[]).map(c => (
              <button key={c} className={`chip ${goalCadenceOf(state.settings) === c ? 'active' : ''}`}
                onClick={() => dispatch({ type: 'settings', patch: { goalCadence: c } })}>
                {GOAL_CADENCE_LABEL[c]}
              </button>
            ))}
          </div>
        </div>
      )}
      {state.goals.length === 0 ? (
        <div className="card">
          <EmptyState scene="metas" text={driverMode?'Quanto quer guardar para a próxima troca de pneus?':isBusiness(state.settings)?'Quer guardar para uma cadeira nova no salão?':'O que você gostaria de comprar com a sua reserva?'} cta="Planejar um objetivo" onCta={() => setCreating(true)} />
        </div>
      ) : (
        <div className="stack">
          {state.goals.map(g => <GoalCard key={g.id} g={g} />)}
        </div>
      )}

      <Sheet open={creating} onClose={() => setCreating(false)} title="Nova meta">
        <GoalForm onDone={() => setCreating(false)} />
      </Sheet>
    </div>
  )
}
