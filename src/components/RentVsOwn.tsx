import { useMemo, useState } from 'react'
import { Scale } from 'lucide-react'
import { useStore } from '../store/store'
import { Chip, ChipRow } from './design'
import { MoneyInput } from './ui'
import { compareRentVsOwn, rentVsOwnDefaults } from '../services/rentVsOwn'
import { fmtBRL, fmtNum, formatMoneyInput, parseMoney } from '../utils/format'

const m = (v: number) => (v > 0 ? formatMoneyInput(String(v).replace('.', ',')) : '')

/** Alugar ou ter carro próprio: simulação com os números do usuário (regra 54). */
export function RentVsOwnCard() {
  const { state } = useStore()
  const d = useMemo(() => rentVsOwnDefaults(state), [state])
  const [open, setOpen] = useState(false)
  const [rent, setRent] = useState(m(d.rentWeekly))
  const [includes, setIncludes] = useState(d.rentIncludesUpkeep)
  const [installment, setInstallment] = useState('')
  const [insurance, setInsurance] = useState(m(d.ownInsuranceYear))
  const [ipva, setIpva] = useState(m(d.ownIpvaYear))
  const [maint, setMaint] = useState(d.ownMaintenancePerKm > 0 ? String(d.ownMaintenancePerKm).replace('.', ',') : '')
  const [value, setValue] = useState('')
  const [dep, setDep] = useState('')
  const [km, setKm] = useState(d.kmPerMonth > 0 ? String(d.kmPerMonth) : '')
  const p = (s: string) => { const v = parseMoney(s); return Number.isFinite(v) ? v : 0 }
  const r = compareRentVsOwn({
    rentWeekly: p(rent), rentIncludesUpkeep: includes, ownInstallment: p(installment), ownInsuranceYear: p(insurance),
    ownIpvaYear: p(ipva), ownMaintenancePerKm: p(maint), ownCarValue: p(value), ownDepreciationPct: p(dep), kmPerMonth: p(km),
  })
  const ready = r.rentMonthly > 0 && r.ownMonthly > 0

  if (!open) {
    return (
      <section className="card stack" aria-labelledby="rvo-title">
        <h3 id="rvo-title"><Scale size={18} aria-hidden="true" /> Alugar ou ter carro próprio?</h3>
        <p className="small muted">Compare o aluguel com o custo de ter o carro (parcela, seguro, IPVA, manutenção e perda de valor), com os seus números.</p>
        <button className="btn btn-soft btn-sm" onClick={() => setOpen(true)}>Comparar</button>
      </section>
    )
  }

  return (
    <section className="card stack" aria-labelledby="rvo-title">
      <h3 id="rvo-title"><Scale size={18} aria-hidden="true" /> Alugar ou ter carro próprio?</h3>
      <div className="form-grid">
        <div className="field"><label>Aluguel por semana (R$)</label><MoneyInput aria-label="Aluguel por semana (R$)" value={rent} onChange={setRent} /></div>
        <div className="field"><label>Km por mês</label><input className="input" aria-label="Km por mês" inputMode="numeric" value={km} onChange={e => setKm(e.target.value)} /></div>
      </div>
      <div className="field"><span>O aluguel já inclui seguro e manutenção?</span>
        <ChipRow label="Aluguel inclui seguro e manutenção">
          <Chip selected={includes} onClick={() => setIncludes(true)}>Sim</Chip>
          <Chip selected={!includes} onClick={() => setIncludes(false)}>Não</Chip>
        </ChipRow>
      </div>
      <h3 className="muted" style={{ marginTop: 4 }}>Carro próprio</h3>
      <div className="form-grid">
        <div className="field"><label>Parcela por mês (R$)</label><MoneyInput aria-label="Parcela por mês (R$)" value={installment} onChange={setInstallment} /></div>
        <div className="field"><label>Seguro por ano (R$)</label><MoneyInput aria-label="Seguro por ano (R$)" value={insurance} onChange={setInsurance} /></div>
        <div className="field"><label>IPVA por ano (R$)</label><MoneyInput aria-label="IPVA por ano (R$)" value={ipva} onChange={setIpva} /></div>
        <div className="field"><label>Manutenção por km (R$)</label><input className="input" aria-label="Manutenção por km (R$)" inputMode="decimal" value={maint} onChange={e => setMaint(e.target.value)} /></div>
        <div className="field"><label>Valor do carro (R$)</label><MoneyInput aria-label="Valor do carro (R$)" value={value} onChange={setValue} /></div>
        <div className="field"><label>Perda de valor por ano (%)</label><input className="input" aria-label="Perda de valor por ano (%)" inputMode="decimal" placeholder="Ex.: 10" value={dep} onChange={e => setDep(e.target.value)} /></div>
      </div>
      <div className="divider" />
      <div className="spread"><span className="muted">Alugado, por mês</span><strong className="mono-num">{r.rentMonthly > 0 ? fmtBRL(r.rentMonthly) : '—'}</strong></div>
      <div className="spread"><span className="muted">Próprio, por mês</span><strong className="mono-num">{r.ownMonthly > 0 ? fmtBRL(r.ownMonthly) : '—'}</strong></div>
      {r.rentPerKm !== null && ready && <div className="spread tiny muted"><span>Por km</span><span className="mono-num">{fmtBRL(r.rentPerKm)} alugado · {fmtBRL(r.ownPerKm!)} próprio</span></div>}
      {ready && <p className="small"><strong>
        {r.cheaper === 'tie' ? `Praticamente empate: diferença de ${fmtBRL(Math.abs(r.difference))} por mês.`
          : r.cheaper === 'own' ? `Ter o próprio sai ${fmtBRL(r.difference)} mais barato por mês.`
            : `Alugar sai ${fmtBRL(-r.difference)} mais barato por mês.`}
      </strong> O combustível é igual nos dois e ficou fora da conta.</p>}
      {r.missing.length > 0 && <p className="tiny muted">Faltam {r.missing.length === 1 ? r.missing[0] : `${r.missing.slice(0, -1).join(', ')} e ${r.missing[r.missing.length - 1]}`}: sem eles, essa parte conta como zero.</p>}
      <p className="tiny muted">Simulação, nada foi registrado. Perda de valor é estimativa: confira o preço do seu carro numa tabela de referência. {d.kmPerMonth > 0 ? `Km por mês sugerido pelos seus registros: ${fmtNum(d.kmPerMonth, 0)}.` : ''}</p>
      <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Fechar</button>
    </section>
  )
}
