import { useState } from 'react'
import { FileClock, Phone, Plus } from 'lucide-react'
import type { VehicleDoc, VehicleDocKind } from '../models/types'
import { useStore } from '../store/store'
import { Chip, ChipRow, Field } from './design'
import { DateField } from './DateField'
import { ConfirmDialog, MoneyInput, Sheet, useToast } from './ui'
import { DOC_KIND_LABEL, PAYABLE_KINDS, docStatus, validVehicleDoc, vehicleDocsStatus } from '../services/vehicleDocs'
import { fmtBRL, formatMoneyInput, fromISO, nowPaymentTime, parseMoney, todayISO, uid } from '../utils/format'

const KINDS = Object.keys(DOC_KIND_LABEL) as VehicleDocKind[]
const dateBR = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR')
const moneyText = (v?: number) => (v ? formatMoneyInput(String(v).replace('.', ',')) : '')

/**
 * Documentos e seguros do Meu veículo. Lembrete, não lançamento: a despesa só
 * nasce no "Paguei", depois de o usuário confirmar valor e dia (regras 8 e 18).
 */
export function VehicleDocsSection() {
  const { state } = useStore()
  const [editing, setEditing] = useState<VehicleDoc | 'new'>()
  const list = vehicleDocsStatus(state)
  return (
    <section className="card stack" aria-labelledby="docs-title">
      <div className="spread">
        <h3 id="docs-title"><FileClock size={18} aria-hidden="true" /> Documentos e seguros</h3>
        <button className="link" onClick={() => setEditing('new')}><Plus size={15} aria-hidden="true" /> Adicionar</button>
      </div>
      {list.length === 0 ? (
        <p className="small muted">Guarde aqui o vencimento do seguro, do IPVA, do licenciamento e da CNH, e as multas com o prazo de recurso. O app avisa antes de vencer.</p>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {list.map(({ doc, state: st, label, appealDays }) => (
            <button key={doc.id} className="doc-row" onClick={() => setEditing(doc)}>
              <span className="grow" style={{ textAlign: 'left' }}>
                <span className="doc-title">{doc.title}</span>
                <span className="tiny muted">
                  {DOC_KIND_LABEL[doc.kind]} · {doc.kind === 'cnh' || doc.kind === 'vistoria' ? 'validade' : 'vencimento'} {dateBR(doc.dueDate)}
                  {doc.amount ? ` · ${fmtBRL(doc.amount)}` : ''}
                  {appealDays !== undefined ? ` · recurso até ${dateBR(doc.appealUntil!)}` : ''}
                </span>
              </span>
              <span className={`badge ${st === 'done' ? 'neutral' : st === 'expired' ? 'neg' : st === 'soon' ? 'warn' : 'pos'}`}>{label}</span>
            </button>
          ))}
        </div>
      )}
      <Sheet open={!!editing} onClose={() => setEditing(undefined)} title={editing === 'new' ? 'Novo documento' : 'Documento'}>
        {editing && <VehicleDocForm key={editing === 'new' ? 'new' : editing.id} doc={editing === 'new' ? undefined : editing} onDone={() => setEditing(undefined)} />}
      </Sheet>
    </section>
  )
}

function VehicleDocForm({ doc, onDone }: { doc?: VehicleDoc; onDone: () => void }) {
  const { dispatch } = useStore()
  const toast = useToast()
  const [kind, setKind] = useState<VehicleDocKind>(doc?.kind || 'seguro')
  const [title, setTitle] = useState(doc?.title || '')
  const [dueDate, setDueDate] = useState(doc?.dueDate || '')
  const [amount, setAmount] = useState(moneyText(doc?.amount))
  const [appealUntil, setAppealUntil] = useState(doc?.appealUntil || '')
  const [insurer, setInsurer] = useState(doc?.insurer || '')
  const [policy, setPolicy] = useState(doc?.policy || '')
  const [franchise, setFranchise] = useState(moneyText(doc?.franchise))
  const [phone, setPhone] = useState(doc?.assistancePhone || '')
  const [ear, setEar] = useState<boolean | undefined>(doc?.ear)
  const [notes, setNotes] = useState(doc?.notes || '')
  const [invalid, setInvalid] = useState(false)
  const [paying, setPaying] = useState(false)
  const [removing, setRemoving] = useState(false)

  const validity = kind === 'cnh' || kind === 'vistoria'
  const payable = PAYABLE_KINDS.includes(kind)
  const amountValue = parseMoney(amount)
  const franchiseValue = parseMoney(franchise)

  const build = (): VehicleDoc => ({
    id: doc?.id || uid(),
    kind,
    title: (title.trim() || DOC_KIND_LABEL[kind]).slice(0, 80),
    dueDate,
    amount: payable && amountValue > 0 ? amountValue : undefined,
    appealUntil: kind === 'multa' && appealUntil ? appealUntil : undefined,
    insurer: kind === 'seguro' && insurer.trim() ? insurer.trim().slice(0, 80) : undefined,
    policy: kind === 'seguro' && policy.trim() ? policy.trim().slice(0, 60) : undefined,
    franchise: kind === 'seguro' && franchiseValue > 0 ? franchiseValue : undefined,
    assistancePhone: kind === 'seguro' && phone.trim() ? phone.trim().slice(0, 30) : undefined,
    ear: kind === 'cnh' ? ear : undefined,
    paidAt: doc?.paidAt,
    notes: notes.trim() ? notes.trim().slice(0, 300) : undefined,
    createdAt: doc?.createdAt || todayISO(),
  })
  const candidate = dueDate ? build() : undefined
  const canSave = !!candidate && !invalid && validVehicleDoc(candidate) &&
    (!amount.trim() || amountValue > 0) && (!franchise.trim() || franchiseValue > 0)

  const save = () => {
    if (!candidate || !canSave) return
    dispatch({ type: 'saveVehicleDoc', doc: candidate })
    toast({ text: doc ? 'Documento salvo.' : `${candidate.title} adicionado.` })
    onDone()
  }

  const pay = () => {
    if (!candidate || !candidate.amount) return
    const today = todayISO()
    dispatch({ type: 'addTx', tx: { id: uid(), type: 'expense', amount: candidate.amount, category: 'outros-out',
      description: candidate.title, date: today, time: nowPaymentTime(), source: 'manual' } })
    dispatch({ type: 'saveVehicleDoc', doc: { ...candidate, paidAt: today } })
    toast({ text: `${candidate.title}: pagamento de ${fmtBRL(candidate.amount)} registrado.` })
    setPaying(false)
    onDone()
  }

  const status = doc ? docStatus(doc) : undefined

  return (
    <div className="stack">
      {status && <p className="small"><strong>{status.label}.</strong>{status.appealDays !== undefined ? ` O prazo para recorrer termina em ${status.appealDays === 0 ? 'hoje' : status.appealDays === 1 ? '1 dia' : `${status.appealDays} dias`}.` : ''}</p>}
      <div className="field"><span>Tipo</span>
        <ChipRow label="Tipo de documento" wrap>
          {KINDS.map(k => <Chip key={k} selected={kind === k} onClick={() => setKind(k)}>{DOC_KIND_LABEL[k]}</Chip>)}
        </ChipRow>
      </div>
      <Field label="Nome">
        <input className="input" maxLength={80} value={title} placeholder={kind === 'multa' ? 'Ex.: avanço de sinal' : kind === 'seguro' ? 'Ex.: Seguro do Argo' : DOC_KIND_LABEL[kind]} onChange={e => setTitle(e.target.value)} />
      </Field>
      <div className="form-grid">
        <div className="field full"><label>{validity ? 'Validade' : 'Vencimento'}</label>
          <DateField label={validity ? 'Validade' : 'Vencimento'} value={dueDate} onChange={setDueDate} onInvalidChange={setInvalid} />
        </div>
        {payable && <div className="field"><label>Valor (R$)</label><MoneyInput aria-label="Valor (R$)" value={amount} onChange={setAmount} /></div>}
        {kind === 'multa' && <div className="field full"><label>Recorrer até (opcional)</label>
          <DateField label="Recorrer até" value={appealUntil} onChange={setAppealUntil} onInvalidChange={setInvalid} />
        </div>}
        {kind === 'seguro' && <>
          <div className="field"><label>Franquia (R$)</label><MoneyInput aria-label="Franquia (R$)" value={franchise} onChange={setFranchise} /></div>
          <div className="field"><label>Seguradora</label><input className="input" aria-label="Seguradora" maxLength={80} value={insurer} onChange={e => setInsurer(e.target.value)} /></div>
          <div className="field"><label>Apólice</label><input className="input" aria-label="Apólice" maxLength={60} value={policy} onChange={e => setPolicy(e.target.value)} /></div>
          <div className="field full"><label>Guincho e assistência 24h</label><input className="input" aria-label="Guincho e assistência 24h" inputMode="tel" maxLength={30} value={phone} placeholder="0800…" onChange={e => setPhone(e.target.value)} /></div>
        </>}
      </div>
      {kind === 'cnh' && <div className="field"><span>Tem a observação EAR (exerce atividade remunerada)?</span>
        <ChipRow label="EAR na CNH">
          <Chip selected={ear === true} onClick={() => setEar(true)}>Sim</Chip>
          <Chip selected={ear === false} onClick={() => setEar(false)}>Não</Chip>
        </ChipRow>
        {ear === false && <small className="muted">As plataformas de transporte exigem a EAR na CNH.</small>}
      </div>}
      <Field label="Observação (opcional)">
        <input className="input" maxLength={300} value={notes} onChange={e => setNotes(e.target.value)} />
      </Field>
      {doc?.assistancePhone && <a className="btn btn-soft btn-block" href={`tel:${doc.assistancePhone.replace(/[^\d+]/g, '')}`}><Phone size={16} aria-hidden="true" /> Ligar para a assistência</a>}
      <button className="btn btn-primary btn-block" disabled={!canSave} onClick={save}>Salvar</button>
      {doc && payable && !doc.paidAt && (
        <button className="btn btn-soft btn-block" disabled={!candidate?.amount || !canSave} onClick={() => setPaying(true)}>
          {candidate?.amount ? `Paguei ${fmtBRL(candidate.amount)}` : 'Informe o valor para marcar como pago'}
        </button>
      )}
      {doc && <button className="btn btn-ghost btn-block" onClick={() => setRemoving(true)}>Remover</button>}
      <ConfirmDialog open={paying} onClose={() => setPaying(false)} title={`Registrar o pagamento de ${candidate?.title || ''}?`}
        text={`Vou lançar uma despesa de ${fmtBRL(candidate?.amount || 0)} hoje, em Outros, e o lembrete sai da lista.`}
        actions={[{ label: 'Registrar pagamento', tone: 'primary', onClick: pay }]} />
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} title="Remover este documento?"
        text="O lembrete sai da lista. Uma despesa já registrada continua nas movimentações."
        actions={[{ label: 'Remover', tone: 'danger', onClick: () => { if (doc) dispatch({ type: 'removeVehicleDoc', id: doc.id }); setRemoving(false); onDone() } }]} />
    </div>
  )
}
