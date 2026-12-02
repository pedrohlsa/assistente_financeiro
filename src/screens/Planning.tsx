import { CategoryIcon } from '../components/CategoryIcon'
// Contas fixas, previsão 30 dias e orçamentos (seções 24, 25, 26)
import React, { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/store'
import { balanceInformed, budgetUsage, currentBalance, describeRecurrence, recurrenceStep, shiftsToBusinessDay, upcomingBills, upcomingIncomes } from '../services/calc'
import { dueLabel, fmtBRL, fromISO } from '../utils/format'

const diaDaSemana = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '')
import { sentenceCase } from '../utils/text'
import { ConfirmDialog, EmptyState, Progress, Sheet, useToast } from '../components/ui'
import { ListRow } from '../components/design'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { BudgetForm, RecurringForm } from '../components/forms'
import { RecurringExpense } from '../models/types'
import { catById } from '../data/categories'
import { isDriver } from '../services/profile'

export default function Planning() {
  const { state, dispatch } = useStore()
  const navigate = useNavigate()
  const toast = useToast()
  const [billOpen, setBillOpen] = useState(false)
  const [incomeOpen, setIncomeOpen] = useState(false)
  const [budgetOpen, setBudgetOpen] = useState(false)
  const [recurringTab, setRecurringTab] = useState<'expense' | 'income'>('expense')
  const [budgetRemoval,setBudgetRemoval]=useState<string>()
  const [removing, setRemoving] = useState<RecurringExpense | null>(null)
  const [editing, setEditing] = useState<RecurringExpense | null>(null)
  // Fora do motorista: palavras do dia a dia e o limite de gasto só a pedido (regra 2: motorista igual).
  const simples = !isDriver(state.settings)
  const [verLimites, setVerLimites] = useState(false)

  const bills = useMemo(() => upcomingBills(state, 30), [state])
  const incomes = useMemo(() => upcomingIncomes(state, 30), [state])
  // Realizado x previsto: nunca somados na mesma linha (item 11).
  const saldoAtual = useMemo(() => currentBalance(state), [state])
  const saldoInformado = balanceInformed(state)
  const entradasPrevistas = incomes.reduce((a, b) => a + b.amount, 0)
  const saidasPrevistas = bills.reduce((a, b) => a + b.amount, 0)
  const saldoEstimado = saldoAtual + entradasPrevistas - saidasPrevistas
  const [aba, setAba] = useState<'income' | 'expense'>(() => incomes.length || !bills.length ? 'income' : 'expense')
  const cadastradas = state.recurring.filter(r => (r.kind || 'expense') === aba)
  // Cadastradas antes da opção de dia útil existir: pergunta uma vez.
  const semDiaUtil = simples ? state.recurring.filter(r => r.businessDayShift === undefined && r.active !== false
    && ['month', 'year'].includes(recurrenceStep(r).unit)) : []

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>{simples ? 'Contas e entradas de todo mês' : 'Planejamento'}</h1>
      </div>
      {simples && (
        <div className="home-actions" style={{ marginBottom: 14 }}>
          <button type="button" className="home-action out" onClick={() => setBillOpen(true)}>+ Conta que vence todo mês</button>
          <button type="button" className="home-action in" onClick={() => setIncomeOpen(true)}>+ Dinheiro que entra todo mês</button>
        </div>
      )}

      {/* PREVISÃO 30 DIAS (seção 25 + item 11) — realizado e previsto sempre
          em linhas separadas. Uma entrada já confirmada sai de "previstas"
          automaticamente (upcomingIncomes ignora ocorrências resolvidas). */}
      <div className="card">
        <h3 className="muted">{simples ? 'Nos próximos 30 dias' : 'Próximos 30 dias (estimativa)'}</h3>
        <div className="stack small" style={{ marginTop: 10 }}>
          <div className="spread"><span className="muted">{simples ? 'Hoje na conta' : 'Saldo atual (já realizado)'}</span><span className="mono-num" style={{ fontWeight: 700 }}>{saldoInformado ? fmtBRL(saldoAtual) : 'Não informado'}</span></div>
          <div className="spread"><span className="muted">{simples ? 'Vai entrar' : 'Entradas previstas'}</span><span className="amount-pos mono-num">+ {fmtBRL(entradasPrevistas)}</span></div>
          <div className="spread"><span className="muted">{simples ? 'Vai sair' : 'Saídas previstas'}</span><span className="amount-neg mono-num">− {fmtBRL(saidasPrevistas)}</span></div>
          <div className="divider" />
          {/* "Estimado", não "projetado": o valor não é realizado (item 35). */}
          <div className="spread" style={{ fontWeight: 750, fontSize: '1.05rem' }}><span>{simples ? 'Deve ficar na conta' : 'Saldo estimado'}</span>{saldoInformado ? <span className={saldoEstimado >= 0 ? 'amount-pos' : 'amount-neg'}>{fmtBRL(saldoEstimado)}</span> : <span className="muted">—</span>}</div>
        </div>
        <p className="tiny" style={{ marginTop: 10 }}>
          {!saldoInformado && 'Informe o saldo da conta na tela inicial para o app estimar o saldo daqui a 30 dias. '}
          {simples ? 'É uma conta com o que está cadastrado. O saldo só muda quando você confirma que a conta foi paga ou que o dinheiro caiu.'
            : 'Saldo atual é só o que já entrou e saiu de verdade. As linhas previstas são contas e entradas cadastradas que ainda não foram confirmadas — é uma estimativa, não uma garantia.'}
        </p>
      </div>

      {simples ? <>
        {/* Fora do motorista: entra e sai em abas separadas, com a cor do
            resumo acima (verde entra, vermelho sai), e todo item abre a edição. */}
        {semDiaUtil.length > 0 && (
          <div className="card" style={{ marginTop: 14, background: 'var(--accent-soft)', borderColor: 'transparent' }}>
            <p className="small" style={{ margin: 0 }}>Conta ou aluguel que vence em sábado, domingo ou feriado pode ser pago no próximo dia útil. Quer usar isso {semDiaUtil.length === 1 ? 'na que já está cadastrada' : `nas ${semDiaUtil.length} que já estão cadastradas`}?</p>
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                for (const r of semDiaUtil) dispatch({ type: 'updateRecurring', id: r.id, patch: { businessDayShift: true } })
                toast({ text: 'Pronto: vencimento em fim de semana ou feriado passa para o próximo dia útil.' })
              }}>Sim, usar dia útil</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                for (const r of semDiaUtil) dispatch({ type: 'updateRecurring', id: r.id, patch: { businessDayShift: false } })
              }}>Não</button>
            </div>
          </div>
        )}
        <div className="chips" style={{ margin: '16px 0 12px' }}>
          <button className={`chip ${aba === 'income' ? 'active' : ''}`} onClick={() => setAba('income')}>Vai entrar ({incomes.length})</button>
          <button className={`chip ${aba === 'expense' ? 'active' : ''}`} onClick={() => setAba('expense')}>Vai sair ({bills.length})</button>
        </div>
        <div className="section-title"><h2>{aba === 'income' ? 'O que entra nos próximos 30 dias' : 'O que vence nos próximos 30 dias'}</h2></div>
        <section className="card">
          {(aba === 'income' ? incomes : bills).map((x, i) => {
            const rec = state.recurring.find(r => r.id === x.id)
            return <ListRow key={x.name + x.date + i} icon={aba === 'income' ? <ArrowDownLeft/> : <ArrowUpRight/>}
              title={sentenceCase(x.name)} subtitle={`${dueLabel(x.inDays, x.kind)} · ${diaDaSemana(x.date)}${x.variable ? ' · valor muda' : ''}`}
              value={<span className={aba === 'income' ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{aba === 'income' ? '+ ' : '− '}{x.variable ? '≈ ' : ''}{fmtBRL(x.amount)}</span>}
              onClick={rec ? () => setEditing(rec) : undefined} />
          })}
          {!(aba === 'income' ? incomes : bills).length && <EmptyState scene="planejamento"
            text={aba === 'income' ? 'Nenhum dinheiro previsto para os próximos 30 dias.' : 'Nenhuma conta vence nos próximos 30 dias.'}
            cta={aba === 'income' ? 'Cadastrar uma entrada' : 'Cadastrar uma conta'} onCta={() => aba === 'income' ? setIncomeOpen(true) : setBillOpen(true)} />}
        </section>
        {cadastradas.length > 0 && <>
          <div className="section-title"><h2>{aba === 'income' ? 'Entradas cadastradas' : 'Contas cadastradas'} ({cadastradas.length})</h2></div>
          <section className="card">
            {cadastradas.map(r => (
              <ListRow key={r.id} icon={aba === 'income' ? <ArrowDownLeft/> : <ArrowUpRight/>}
                title={sentenceCase(r.name)}
                subtitle={`${describeRecurrence(r)}${shiftsToBusinessDay(r) ? ', ou o próximo dia útil' : ''}${r.origin ? ` · ${r.origin}` : ''}`}
                value={<span className={aba === 'income' ? 'amount-pos mono-num' : 'amount-neg mono-num'}>{r.variableAmount ? '≈ ' : ''}{fmtBRL(r.amount)}</span>}
                onClick={() => setEditing(r)} />
            ))}
            <p className="tiny" style={{ margin: '8px 0 0' }}>Toque em um item para editar ou apagar.</p>
          </section>
        </>}
      </> : <>
      <div className="section-title"><h2>{simples ? 'O que vence e o que entra' : 'Linha do tempo'}</h2></div>
      <section className="card">{[...incomes.map(x=>({...x,incoming:true})),...bills.map(x=>({...x,incoming:false}))].sort((a,b)=>a.inDays-b.inDays).map((x,i)=><ListRow key={x.name+i} icon={x.incoming?<ArrowDownLeft/>:<ArrowUpRight/>} title={sentenceCase(x.name)} subtitle={dueLabel(x.inDays,x.incoming?'income':'expense')} value={fmtBRL(x.amount)}/>)}{!incomes.length&&!bills.length&&<EmptyState scene="planejamento" text="Nenhum vencimento nos próximos 30 dias." cta={simples ? 'Cadastrar uma conta' : 'Planejar uma conta'} onCta={()=>setBillOpen(true)}/>}</section>
      {/* CONTAS E ENTRADAS RECORRENTES — áreas separadas para não misturar conceitos. */}
      <div className="section-title">
        <h2>{simples ? 'Cadastradas' : 'Recorrências'}</h2>
      </div>
      <div className="chips" style={{ marginBottom: 12 }}>
        <button className={`chip ${recurringTab === 'expense' ? 'active' : ''}`} onClick={() => setRecurringTab('expense')}>{simples ? 'Contas' : 'Contas a pagar'}</button>
        <button className={`chip ${recurringTab === 'income' ? 'active' : ''}`} onClick={() => setRecurringTab('income')}>{simples ? 'Entradas' : 'Entradas recorrentes'}</button>
      </div>
      {!simples && <div className="card" style={{ marginBottom: 12, background: 'var(--accent-soft)', borderColor: 'transparent' }}>
        <div className="spread">
          <div className="grow">
            <h3>{recurringTab === 'expense' ? 'Contas a pagar' : 'Entradas recorrentes'}</h3>
            <p className="tiny" style={{ marginTop: 4 }}>
              {recurringTab === 'expense'
                ? 'Despesas que voltam a vencer, como aluguel, internet e assinaturas.'
                : 'Dinheiro previsto que costuma entrar novamente, como salário e aluguel recebido.'}
            </p>
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => recurringTab === 'expense' ? setBillOpen(true) : setIncomeOpen(true)}>
            {recurringTab === 'expense' ? '+ Nova conta' : '+ Nova entrada'}
          </button>
        </div>
      </div>}
      {(recurringTab === 'expense' ? bills : incomes).length === 0 ? (
        <div className="card">
          <EmptyState
            scene="planejamento"
            text={recurringTab === 'expense' ? (simples ? 'Nenhuma conta vence nos próximos 30 dias.' : 'Nenhuma conta a pagar cadastrada.') : (simples ? 'Nenhum dinheiro previsto para os próximos 30 dias.' : 'Nenhuma entrada recorrente cadastrada.')}
            cta={recurringTab === 'expense' ? 'Adicionar conta' : 'Adicionar entrada'}
            onCta={() => recurringTab === 'expense' ? setBillOpen(true) : setIncomeOpen(true)}
          />
        </div>
      ) : (
        <div className="card" style={{ padding: '4px 16px' }}>
          {(recurringTab === 'expense' ? bills : incomes).map((b, i) => (
            <div key={b.name + i} className="row list-item">
              <div className="tx-icon">{recurringTab === 'expense' ? <ArrowUpRight/> : <ArrowDownLeft/>}</div>
              <div className="grow">
                <div style={{ fontWeight: 650, fontSize: '0.92rem' }}>{sentenceCase(b.name)}</div>
                <div className="tiny">{dueLabel(b.inDays, b.kind)}</div>
              </div>
              <span className="mono-num" style={{ fontWeight: 700 }}>{fmtBRL(b.amount)}</span>
            </div>
          ))}
        </div>
      )}
      {state.recurring.some(r => (r.kind || 'expense') === recurringTab) && (
        <div className="card" style={{ marginTop: 12, padding: '4px 16px' }}>
          <p className="tiny" style={{ padding: '10px 0 2px' }}>
            {simples ? (recurringTab === 'expense' ? 'Suas contas' : 'Suas entradas') : 'Todas cadastradas'} ({state.recurring.filter(r => (r.kind || 'expense') === recurringTab).length}):
          </p>
          {state.recurring.filter(r => (r.kind || 'expense') === recurringTab).map(r => (
            <div key={r.id} className="row list-item">
              <div className="grow">
                <span className="small" style={{ fontWeight: 650 }}>{sentenceCase(r.name)}</span>
                {/* Descrição legível — nunca "dia 0", "dia 1" (item 2). */}
                <span className="tiny"> · {describeRecurrence(r)}</span>
              </div>
              <span className="small mono-num">{fmtBRL(r.amount)}</span>
              <button className="link tiny" onClick={() => setRemoving(r)}>{simples ? 'Apagar' : 'Remover'}</button>
            </div>
          ))}
        </div>
      )}

      </>}
      {/* ORÇAMENTOS (seção 26). Fora do motorista é ferramenta opcional: só
          aparece aberta para quem já criou um limite ou pediu para ver. */}
      {simples && !verLimites && state.budgets.length === 0 && (
        <button className="btn btn-ghost btn-block" style={{ marginTop: 14 }} onClick={() => setVerLimites(true)}>Limite de gasto por categoria (opcional)</button>
      )}
      {(!simples || verLimites || state.budgets.length > 0) && <>
      <div className="section-title">
        <h2>{simples ? 'Limite de gasto por categoria' : 'Orçamentos por categoria'}</h2>
        <button className="link" onClick={() => setBudgetOpen(true)}>{simples ? '+ Novo limite' : '+ Novo orçamento'}</button>
      </div>
      {state.budgets.length === 0 ? (
        <div className="card"><EmptyState scene="metas" text={simples ? 'Diga quanto quer gastar no máximo por mês em uma categoria, e eu aviso quando chegar perto.' : 'Crie limites mensais por categoria para controlar gastos.'} cta={simples ? 'Criar limite' : 'Criar orçamento'} onCta={() => setBudgetOpen(true)} /></div>
      ) : (
        <div className="stack">
          {state.budgets.map(b => {
            const used = budgetUsage(state, b.category)
            const pct = b.limit > 0 ? Math.round((used / b.limit) * 100) : 0
            const cat = catById(state.categories, b.category)
            return (
              <div key={b.id} className="card" style={{ padding: '14px 16px' }}>
                <div className="spread">
                  <h3><CategoryIcon id={cat.id} name={cat.name}/> {cat.name}</h3>
                  <span className={`badge ${pct >= 100 ? 'neg' : pct >= 70 ? 'warn' : 'pos'}`}>{pct}%</span>
                </div>
                <p className="tiny" style={{ margin: '4px 0 8px' }}>{fmtBRL(used)} de {fmtBRL(b.limit)} por mês</p>
                <Progress pct={pct} tone={pct >= 100 ? 'danger' : pct >= 70 ? 'warn' : undefined} />
                <button className="link tiny" style={{ marginTop: 8 }} onClick={()=>setBudgetRemoval(b.id)}>{simples ? 'Apagar' : 'Remover'}</button>
              </div>
            )
          })}
        </div>
      )}
      </>}

      <Sheet open={billOpen} onClose={() => setBillOpen(false)} title={simples ? 'Conta que vence todo mês' : 'Nova conta a pagar'}><RecurringForm onDone={() => setBillOpen(false)} defaultKind="expense" lockKind /></Sheet>
      <Sheet open={incomeOpen} onClose={() => setIncomeOpen(false)} title={simples ? 'Dinheiro que entra todo mês' : 'Nova entrada recorrente'}><RecurringForm onDone={() => setIncomeOpen(false)} defaultKind="income" lockKind /></Sheet>
      <Sheet open={!!editing} onClose={() => setEditing(null)} title={editing?.kind === 'income' ? 'Editar entrada' : 'Editar conta'}>
        {editing && <RecurringForm key={editing.id} recurring={editing} lockKind onDone={() => setEditing(null)}
          onRemove={() => { setRemoving(editing); setEditing(null) }} />}
      </Sheet>
      <Sheet open={budgetOpen} onClose={() => setBudgetOpen(false)} title={simples ? 'Novo limite de gasto' : 'Novo orçamento'}><BudgetForm onDone={() => setBudgetOpen(false)} /></Sheet>
      <ConfirmDialog open={!!budgetRemoval} title={simples ? 'Apagar este limite?' : 'Excluir orçamento?'} onClose={()=>setBudgetRemoval(undefined)} actions={[{label:simples ? 'Apagar limite' : 'Excluir orçamento',tone:'danger',onClick:()=>{if(budgetRemoval)dispatch({type:'removeBudget',id:budgetRemoval});setBudgetRemoval(undefined)}}]}/>
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`${simples ? 'Apagar' : 'Remover'} “${sentenceCase(removing?.name)}”?`}
        text={simples ? 'Ela deixa de aparecer nas previsões e nos lembretes. O que já foi registrado continua no extrato.' : 'A conta deixa de ser prevista e de gerar lembretes. As movimentações já registradas continuam no histórico.'}
        actions={[{
          label: simples ? 'Apagar' : 'Remover',
          tone: 'danger',
          onClick: () => {
            const r = removing!
            dispatch({ type: 'removeRecurring', id: r.id })
            setRemoving(null)
            toast({ text: simples ? 'Apagada.' : 'Conta removida.', undo: () => dispatch({ type: 'addRecurring', r }) })
          },
        }]}
      />
    </div>
  )
}
