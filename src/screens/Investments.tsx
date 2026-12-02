// Investimentos: quanto está aplicado, a estimativa do rendimento e o
// vencimento — com aviso para o dinheiro não ficar parado depois dele.
// Tudo é ESTIMATIVA com o CDI que a pessoa informa (services/investments.ts).
import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { TrendingUp } from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import type { Investment } from '../models/types'
import { useStore } from '../store/store'
import { Chip, ChipRow } from '../components/design'
import { DateField } from '../components/DateField'
import { ConfirmDialog, EmptyState, MoneyInput, Sheet, useToast } from '../components/ui'
import { activeInvestments, investmentEstimate } from '../services/investments'
import { addDays, fmtBRL, fmtNum, formatMoneyInput, fromISO, parseMoney, todayISO, uid } from '../utils/format'
import { sentenceCase } from '../utils/text'

const dataBR = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR')
const num = (v?: number) => v === undefined ? '' : String(v).replace('.', ',')
const lerPct = (t: string) => { const v = Number(t.replace(/\s|%/g, '').replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : NaN }
const taxa = (i: Investment) => i.rateKind === 'cdi' ? `${fmtNum(i.ratePct, 2)}% do CDI` : `${fmtNum(i.ratePct, 2)}% ao ano`

function InvestmentForm({ investment, renewFrom, onDone, onRemove }: {
  investment?: Investment
  /** Reaplicar: a nova aplicação começa no vencimento da anterior, com o valor estimado. */
  renewFrom?: { from: Investment; amount: number; start: string }
  onDone: () => void
  onRemove?: () => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const base = investment || renewFrom?.from
  const [name, setName] = useState(base?.name || '')
  const [amount, setAmount] = useState(investment ? formatMoneyInput(num(investment.amount)) : renewFrom ? formatMoneyInput(num(renewFrom.amount)) : '')
  const [kind, setKind] = useState<Investment['rateKind']>(base?.rateKind || 'cdi')
  const [rate, setRate] = useState(num(base?.ratePct))
  const [start, setStart] = useState(investment?.startDate || renewFrom?.start || todayISO())
  const [maturity, setMaturity] = useState(investment?.maturityDate || '')
  const [taxFree, setTaxFree] = useState(base?.taxFree === true)
  const valor = parseMoney(amount)
  const pct = lerPct(rate)
  const valid = !!name.trim() && valor > 0 && pct > 0 && pct <= 1000 && !!start && (!maturity || maturity > start)
  const save = () => {
    if (!valid) return
    const novo: Investment = {
      id: investment?.id || uid(), name: name.trim().slice(0, 60), amount: valor, startDate: start,
      ...(maturity ? { maturityDate: maturity } : {}), rateKind: kind, ratePct: pct,
      ...(taxFree ? { taxFree: true } : {}), ...(investment?.notes ? { notes: investment.notes } : {}),
      ...(renewFrom ? { renewedFrom: renewFrom.from.id } : investment?.renewedFrom ? { renewedFrom: investment.renewedFrom } : {}),
      createdAt: investment?.createdAt || todayISO(),
    }
    dispatch({ type: 'saveInvestment', investment: novo })
    if (renewFrom) dispatch({ type: 'saveInvestment', investment: { ...renewFrom.from, redeemedAt: start } })
    toast({ text: renewFrom ? 'Reaplicado. O anterior foi para o histórico.' : investment ? 'Alteração salva.' : 'Investimento cadastrado.' })
    onDone()
  }
  return (
    <div className="stack">
      <div className="field"><label>Nome</label>
        <input className="input" maxLength={60} placeholder="ex.: CDB Neon" value={name} onChange={e => setName(e.target.value)} /></div>
      <div className="field"><label>Valor aplicado (R$)</label><MoneyInput value={amount} onChange={setAmount} /></div>
      <div className="field">
        <label>Como rende</label>
        <ChipRow label="Como rende">
          <Chip selected={kind === 'cdi'} onClick={() => setKind('cdi')}>% do CDI</Chip>
          <Chip selected={kind === 'prefixado'} onClick={() => setKind('prefixado')}>Prefixado (% ao ano)</Chip>
        </ChipRow>
        <input className="input" inputMode="decimal" placeholder={kind === 'cdi' ? 'ex.: 160' : 'ex.: 13,5'} value={rate}
          onChange={e => setRate(e.target.value.replace(/[^\d,.]/g, ''))} aria-label={kind === 'cdi' ? 'Percentual do CDI' : 'Taxa ao ano'} />
        <span className="tiny">{kind === 'cdi' ? 'Quanto do CDI ela paga: 100, 110, 160…' : 'A taxa fixa ao ano.'}</span>
      </div>
      <div className="field"><label>Aplicado em</label><DateField label="Data da aplicação" value={start} onChange={setStart} /></div>
      <div className="field"><label>Vence em (opcional)</label><DateField label="Data do vencimento" min={addDays(start, 1)} value={maturity} onChange={setMaturity} />
        <span className="tiny">{Capacitor.isNativePlatform()
          ? 'Com a data, eu aviso no celular 3 dias antes e no dia, para colocar para render de novo.'
          // Pela web (iPhone) não existe aviso com o app fechado: o destaque aparece ao abrir.
          : 'Com a data, o investimento fica em destaque aqui e em Mais quando estiver perto de vencer.'}</span></div>
      <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={taxFree} onChange={e => setTaxFree(e.target.checked)} />
        <span className="tiny">Sem imposto de renda (LCI, LCA)</span>
      </label>
      <button type="button" className="btn btn-primary btn-block" disabled={!valid} onClick={save}>{renewFrom ? 'Reaplicar' : investment ? 'Salvar alteração' : 'Cadastrar investimento'}</button>
      {investment && onRemove && <button type="button" className="btn btn-ghost btn-block" onClick={onRemove}>Apagar</button>}
      {state.settings.cdiAnnualPct === undefined && kind === 'cdi' && <p className="tiny muted">Para estimar o rendimento, informe o CDI ao ano na tela de investimentos.</p>}
    </div>
  )
}

export default function InvestmentsScreen() {
  const { state, dispatch } = useStore()
  const navigate = useNavigate()
  const toast = useToast()
  const hoje = todayISO()
  const cdi = state.settings.cdiAnnualPct
  const [cdiText, setCdiText] = useState(num(cdi))
  const [form, setForm] = useState<Investment | 'new' | null>(null)
  const [renew, setRenew] = useState<{ from: Investment; amount: number; start: string } | null>(null)
  const [resgatar, setResgatar] = useState<Investment | null>(null)
  const [apagar, setApagar] = useState<Investment | null>(null)
  const ativos = activeInvestments(state.investments)
  const resgatados = (state.investments || []).filter(i => i.redeemedAt).sort((a, b) => (b.redeemedAt || '').localeCompare(a.redeemedAt || ''))
  const total = Math.round(ativos.reduce((n, i) => n + i.amount, 0) * 100) / 100
  const hojeEstimado = Math.round(ativos.reduce((n, i) => n + investmentEstimate(i, cdi, hoje).valueToday, 0) * 100) / 100

  const salvarCdi = () => {
    const v = lerPct(cdiText)
    if (!cdiText.trim()) { dispatch({ type: 'settings', patch: { cdiAnnualPct: undefined } }); return }
    if (!(v > 0 && v <= 100)) { toast({ text: 'Escreva o CDI assim: 14,9' }); return }
    dispatch({ type: 'settings', patch: { cdiAnnualPct: v } })
    setCdiText(num(v))
  }

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>Investimentos</h1>
      </div>

      <section className="card stack" style={{ marginBottom: 12 }}>
        <div className="spread"><span className="muted">Aplicado</span><strong className="mono-num">{fmtBRL(total)}</strong></div>
        {ativos.length > 0 && hojeEstimado > total && <div className="spread small"><span className="muted">Valendo hoje (estimativa, antes do imposto)</span><span className="mono-num">{fmtBRL(hojeEstimado)}</span></div>}
        <div className="field">
          <label htmlFor="cdi">CDI ao ano hoje (%)</label>
          <input id="cdi" className="input" inputMode="decimal" placeholder="ex.: 14,9" value={cdiText}
            onChange={e => setCdiText(e.target.value.replace(/[^\d,.]/g, ''))} onBlur={salvarCdi} />
          <span className="tiny">O app não tem internet para buscar o CDI. Veja no app do seu banco e atualize aqui de vez em quando: as contas abaixo usam esse número.</span>
        </div>
        <p className="tiny muted">Investimento não entra no saldo em conta e não é dinheiro que entrou no mês.</p>
      </section>

      {!ativos.length ? (
        <div className="card"><EmptyState scene="metas" text="Nenhum investimento cadastrado." cta="Cadastrar investimento" onCta={() => setForm('new')} /></div>
      ) : (
        <div className="stack">
          {ativos.map(i => {
            const e = investmentEstimate(i, cdi, hoje)
            const perto = e.daysToMaturity !== undefined && e.daysToMaturity <= 3
            return (
              <div key={i.id} className="card stack" style={e.matured ? { borderColor: 'var(--danger)', borderWidth: 1.5 } : perto ? { borderColor: 'var(--warning)', borderWidth: 1.5 } : undefined}>
                <div className="spread">
                  <h3 className="row" style={{ gap: 8 }}><TrendingUp size={18} aria-hidden="true" />{sentenceCase(i.name)}</h3>
                  <strong className="mono-num">{fmtBRL(i.amount)}</strong>
                </div>
                <p className="small muted" style={{ margin: 0 }}>
                  {taxa(i)} · aplicado em {dataBR(i.startDate)}
                  {i.maturityDate ? ` · ${e.matured ? `venceu em ${dataBR(i.maturityDate)}` : `vence em ${dataBR(i.maturityDate)} (${e.daysToMaturity === 0 ? 'hoje' : e.daysToMaturity === 1 ? 'amanhã' : `em ${e.daysToMaturity} dias`})`}` : ''}
                </p>
                {e.matured && <p className="small" role="alert" style={{ margin: 0 }}>Venceu. Se o dinheiro ainda está parado, coloque para render de novo.</p>}
                {e.needsCdi ? <p className="tiny muted" style={{ margin: 0 }}>Informe o CDI acima para ver a estimativa.</p>
                  : e.netAtMaturity !== undefined ? (
                    <div className="small stack" style={{ gap: 4 }}>
                      <div className="spread"><span className="muted">No vencimento (estimativa)</span><span className="mono-num">{fmtBRL(e.grossAtMaturity!)}</span></div>
                      <div className="spread"><span className="muted">Rendimento</span><span className="amount-pos mono-num">+ {fmtBRL(e.earnings!)}</span></div>
                      {e.tax! > 0 && <div className="spread"><span className="muted">Imposto de renda{(i.maturityDate && Math.round((fromISO(i.maturityDate).getTime() - fromISO(i.startDate).getTime()) / 86400000) < 30) ? ' e IOF' : ''}</span><span className="amount-neg mono-num">− {fmtBRL(e.tax!)}</span></div>}
                      <div className="spread" style={{ fontWeight: 700 }}><span>Líquido</span><span className="mono-num">{fmtBRL(e.netAtMaturity)}</span></div>
                    </div>
                  ) : <p className="tiny muted" style={{ margin: 0 }}>Valendo hoje, antes do imposto: {fmtBRL(e.valueToday)}. Com a data de vencimento, eu estimo o líquido.</p>}
                <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                  {(e.matured || perto) && <button type="button" className="btn btn-primary btn-sm" onClick={() => setRenew({ from: i, amount: e.netAtMaturity ?? e.valueToday, start: i.maturityDate && i.maturityDate <= hoje ? i.maturityDate : hoje })}>Reaplicar</button>}
                  <button type="button" className="link small" onClick={() => setForm(i)}>Editar</button>
                  <button type="button" className="link small" onClick={() => setResgatar(i)}>Resgatei</button>
                </div>
              </div>
            )
          })}
          <button type="button" className="btn btn-soft btn-block" onClick={() => setForm('new')}>+ Novo investimento</button>
        </div>
      )}

      {resgatados.length > 0 && <>
        <div className="section-title"><h2>Já resgatados</h2></div>
        <section className="card">
          {resgatados.slice(0, 20).map(i => (
            <div key={i.id} className="spread list-item small">
              <span>{sentenceCase(i.name)} · {taxa(i)}</span>
              <span className="muted">{fmtBRL(i.amount)} · {dataBR(i.redeemedAt!)}</span>
            </div>
          ))}
        </section>
      </>}

      <Sheet open={!!form} onClose={() => setForm(null)} title={form === 'new' ? 'Novo investimento' : 'Editar investimento'}>
        {form && <InvestmentForm key={form === 'new' ? 'novo' : form.id} investment={form === 'new' ? undefined : form} onDone={() => setForm(null)}
          onRemove={form !== 'new' ? () => { setApagar(form); setForm(null) } : undefined} />}
      </Sheet>
      <Sheet open={!!renew} onClose={() => setRenew(null)} title="Reaplicar">
        {renew && <InvestmentForm key={'r' + renew.from.id} renewFrom={renew} onDone={() => setRenew(null)} />}
      </Sheet>
      <ConfirmDialog open={!!resgatar} onClose={() => setResgatar(null)} title={`Resgatou “${resgatar ? sentenceCase(resgatar.name) : ''}”?`}
        text="Ele vai para o histórico. Se o dinheiro foi para a sua conta, atualize o saldo na tela inicial: resgate não é dinheiro que entrou no mês."
        actions={[{ label: 'Sim, resgatei', tone: 'primary', onClick: () => {
          const i = resgatar!
          dispatch({ type: 'saveInvestment', investment: { ...i, redeemedAt: hoje } })
          setResgatar(null)
          toast({ text: 'Resgate anotado.', undo: () => dispatch({ type: 'saveInvestment', investment: i }) })
        } }]} />
      <ConfirmDialog open={!!apagar} onClose={() => setApagar(null)} title={`Apagar “${apagar ? sentenceCase(apagar.name) : ''}”?`}
        text="O cadastro sai do app. Nada muda no saldo."
        actions={[{ label: 'Apagar', tone: 'danger', onClick: () => {
          const i = apagar!
          dispatch({ type: 'removeInvestment', id: i.id })
          setApagar(null)
          toast({ text: 'Apagado.', undo: () => dispatch({ type: 'saveInvestment', investment: i }) })
        } }]} />
    </div>
  )
}
