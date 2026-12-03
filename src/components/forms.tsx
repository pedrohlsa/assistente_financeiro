import { CategoryIcon } from '../components/CategoryIcon'
import { Chip, ChipRow, Picker } from '../components/design'
import { DateField } from './DateField'
// Formulários de registro — curtos, mobile-first (seções 11, 21, 22, 17, 24, 31, 32)
import React, { useMemo, useState } from 'react'
import { findGoalByExactName, useStore } from '../store/store'
import { ConfirmDialog, MoneyInput, useToast } from './ui'
import { Budget, CategoryType, FinancialGoal, FuelRecord, InstallmentPlan, IntervalUnit, MaintenanceItem, ParsedAction, RecurringExpense, Transaction } from '../models/types'
import { addDays, formatMoneyInput, fromISO, nowPaymentTime, parseMoney, todayISO, uid, fmtBRL } from '../utils/format'
import { carryResolvedOccurrences, describeRecurrence, occurrencesBetween, recurrenceAnchor, recurrenceStep } from '../services/calc'
import { activeCards, buildInstallments, suggestedFirstDueDate, validPaymentDate } from '../services/cards'
import { sameName, sentenceCase } from '../utils/text'
import { guessCategory, initialCategory, profileCategories, simpleExpenseCategory } from '../data/categories'
import { defaultIncomeCategory, findPossibleDuplicate, isBusiness, isDriver } from '../services/profile'
import { goalFeasibility } from '../services/goalFeasibility'
import { GoalPaceNotice } from './GoalPaceNotice'
import { PropertyPicker } from './PropertyPicker'

const PAYMENTS = ['Dinheiro', 'Pix', 'Débito', 'Crédito', 'Outro']

/** `service`: o "Fiz um atendimento" da tela inicial do salão — entrada em Atendimentos, com serviço e cliente. */
export function TransactionForm({ type: initialType, onDone, service, presetOrigin }: {
  type?: CategoryType; onDone: () => void; service?: boolean
  /** Aberto de dentro de um imóvel: a origem já vem preenchida. */
  presetOrigin?: string
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const driverMode = isDriver(state.settings)
  const businessMode = isBusiness(state.settings)
  const [type, setType] = useState<CategoryType>(initialType || 'expense')
  const [amount, setAmount] = useState('')
  const [category, setCategory] = useState('')
  const [description, setDescription] = useState('')
  const [origin, setOrigin] = useState(presetOrigin || '')
  const [date, setDate] = useState(todayISO())
  const [payment, setPayment] = useState('Pix')
  const [note, setNote] = useState('')
  const [showMore, setShowMore] = useState(false)
  // Negócio: dinheiro que entrou pode ser o SINAL de um horário marcado.
  // Ligado ao horário, ao terminar entra só o restante.
  const horariosSemSinal = businessMode ? (state.businessAppointments || [])
    .filter(a => a && a.status === 'scheduled' && !a.deposit && a.date >= todayISO())
    .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''))).slice(0, 6) : []
  const [sinalDe, setSinalDe] = useState<string>()
  // Crédito com cartão cadastrado: pergunta qual, e a compra vai para a fatura.
  const cartoes = activeCards(state)
  const [cartaoId, setCartaoId] = useState(cartoes.length === 1 ? cartoes[0].id : '')
  const [parcelas, setParcelas] = useState('1')
  const cartao = cartoes.find(c => c.id === cartaoId)
  const noCartao = type === 'expense' && payment === 'Crédito' && !!cartao
  const clienteDe = (clientId: string) => (state.businessClients || []).find(c => c.id === clientId)?.name

  const cats = profileCategories(state.categories, state.settings, type)
  // "Fiz um atendimento": Atendimentos e as categorias que ela criou como atendimento (Cílios, Progressiva).
  const servicoCats = state.categories.filter(c => c.type === 'income' && !c.archived && (c.id === 'atendimentos' || c.salon === 'service'))
  const palpite = description ? guessCategory(description, type) : undefined
  const guess = palpite && type === 'expense' && !driverMode
    ? simpleExpenseCategory(palpite, description, id => cats.some(c => c.id === id)) : palpite
  const suggested = cats.some(c => c.id === guess) ? guess : undefined
  const today = todayISO()
  const dateValid = validPaymentDate(date, today)
  const origemRotulo = driverMode ? 'Origem / fonte (opcional)'
    : service || (businessMode && type === 'income') ? 'Cliente (opcional)'
      : type === 'income' ? 'De onde veio (opcional)' : 'Para quem ou para onde (opcional)'

  // Mesmo dinheiro registrado duas vezes: "Recebi" na agenda e depois
  // "Entrou dinheiro" com o mesmo valor. Pergunta antes de somar de novo.
  const [repetido, setRepetido] = useState<Transaction | null>(null)
  const procurarRepetido = (v: number): Transaction | undefined => {
    if (type !== 'income' && type !== 'expense') return undefined
    const parecido = findPossibleDuplicate(state, { kind: type, amount: v, description: description || undefined, origin: origin || undefined } as ParsedAction, date)
    return parecido || state.transactions.find(t => t.type === type && t.date === date && Math.abs(t.amount - v) < 0.009
      && (!!t.businessAppointmentId || !!t.businessDepositFor))
  }
  const save = (mesmoRepetido = false) => {
    const v = parseMoney(amount)
    if (!(v > 0) || !validPaymentDate(date)) return
    if (!mesmoRepetido) {
      const ja = procurarRepetido(v)
      if (ja) { setRepetido(ja); return }
    }
    // No crédito com cartão escolhido, a compra vai para a FATURA (regra 10):
    // vira parcelamento do cartão, nunca despesa avulsa contada duas vezes.
    if (noCartao && cartao) {
      const n = Math.min(Math.max(parseInt(parcelas, 10) || 1, 1), 48)
      const plan: InstallmentPlan = {
        id: uid(), description: sentenceCase(description) || 'Compra no cartão', cardId: cartao.id,
        categoryId: category || suggested || initialCategory(state.categories, state.settings, 'expense', 'compras'),
        totalAmount: v, installmentCount: n, firstDueDate: suggestedFirstDueDate(cartao, date), purchaseDate: date,
        source: origin.trim() || undefined, status: 'active', operationType: 'card-purchase', note: note.trim() || undefined,
        profileAtCreation: state.settings.profile, createdAt: todayISO(),
      }
      dispatch({ type: 'addPlan', plan, installments: buildInstallments(plan, uid) })
      const venc = fromISO(plan.firstDueDate).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
      toast({ text: `${fmtBRL(v)} no ${cartao.name}${n > 1 ? ` em ${n}x` : ''}. Entra na fatura que vence em ${venc}.` })
      onDone()
      return
    }
    const tx: Transaction = {
      id: uid(), type, amount: v,
      category: service ? (category && servicoCats.some(c => c.id === category) ? category : 'atendimentos') : category || suggested || initialCategory(state.categories,state.settings,type,type==='income'?defaultIncomeCategory(state.settings):'outros-out'),
      description: description || undefined, origin: origin || undefined,
      date, time: date === todayISO() ? nowPaymentTime() : undefined, paymentMethod: payment, note: note || undefined, source: 'manual',
      profileAtCreation: state.settings.profile,
    }
    const horario = sinalDe ? horariosSemSinal.find(h => h.id === sinalDe) : undefined
    if (horario && type === 'income') {
      if (horario.price && v > horario.price + 0.009) { toast({ text: `O sinal passa do valor do atendimento (${fmtBRL(horario.price)}). Confira.` }); return }
      tx.businessClientId = horario.clientId
      tx.businessDepositFor = horario.id
      dispatch({ type: 'saveBusinessAppointment', appointment: { ...horario, deposit: v } })
    }
    dispatch({ type: 'addTx', tx })
    toast({ text: driverMode ? `${fmtBRL(v)} ${type === 'income' ? 'adicionados' : 'registrados'}.` : `${fmtBRL(v)} ${type === 'income' ? 'somados ao' : 'tirados do'} saldo.`, undo: () => dispatch({ type: 'removeTx', id: tx.id }) })
    onDone()
  }

  return (
    <div className="stack">
      {/* Fora do motorista, "Entrou/Saiu" no lugar de "Receita/Despesa": quem
          não é do ramo não fala assim (motorista segue igual, regra 2). */}
      {!service && <div className="chips">
        <button className={`chip ${type === 'income' ? 'active' : ''}`} onClick={() => { setType('income'); setCategory('') }}>{driverMode ? 'Receita' : 'Entrou'}</button>
        <button className={`chip ${type === 'expense' ? 'active' : ''}`} onClick={() => { setType('expense'); setCategory('') }}>{driverMode ? 'Despesa' : 'Saiu'}</button>
      </div>}
      <div className="field">
        <label>Valor (R$)</label>
        <MoneyInput aria-label="Valor (R$)" autoFocus value={amount} onChange={setAmount} style={{ fontSize: '1.4rem', fontWeight: 700 }} />
      </div>
      <div className="field">
        <label>{service ? 'Qual serviço?' : driverMode ? 'Descrição' : 'O que foi?'} {!service && suggested && !category && <span className="tiny">→ sugestão: {state.categories.find(c => c.id === suggested)?.name}</span>}</label>
        <input className="input" placeholder={type === 'income'
          ? (businessMode?'Ex.: extensão de cílios':driverMode ? 'Ex.: corridas da tarde' : 'Ex.: aluguel ou salário')
          : (businessMode?'Ex.: cola para cílios':driverMode ? 'Ex.: gasolina no posto' : 'Ex.: mercado ou farmácia')} value={description} onChange={e => setDescription(e.target.value)} />
        {/* Os serviços que ela cadastrou: um toque preenche o nome e o valor. */}
        {(service || (businessMode && type === 'income')) && (state.settings.businessServices || []).length > 0 && (
          <ChipRow label="Serviços cadastrados" wrap>
            {(state.settings.businessServices || []).map(sv => (
              <Chip key={sv.name} selected={sameName(description, sv.name)} onClick={() => {
                setDescription(sv.name)
                if (sv.price) setAmount(formatMoneyInput(String(sv.price).replace('.', ',')))
              }}>{sentenceCase(sv.name)}{sv.price ? ` · ${fmtBRL(sv.price)}` : ''}</Chip>
            ))}
          </ChipRow>
        )}
      </div>
      {service && servicoCats.length > 1 && (
        <div className="field">
          <label>Categoria</label>
          <ChipRow label="Categoria do atendimento" wrap>
            {servicoCats.map(c => <Chip key={c.id} selected={(category || 'atendimentos') === c.id} onClick={() => setCategory(c.id)}>{c.name}</Chip>)}
          </ChipRow>
        </div>
      )}
      {!service && <div className="field">
        <label>Categoria</label>
        {/* Em fila que rola para o lado, só duas categorias apareciam e o resto
            ficava escondido de quem não sabe arrastar. Motorista segue igual. */}
        <div className={driverMode ? 'chips' : 'chips chips-wrap'}>
          {cats.map(c => (
            <button key={c.id} className={`chip ${(category || suggested) === c.id ? 'active' : ''}`} onClick={() => setCategory(c.id)}>
              <CategoryIcon id={c.id} name={c.name}/> {c.name}
            </button>
          ))}
        </div>
      </div>}
      {type === 'income' && horariosSemSinal.length > 0 && (
        <div className="field">
          <label>É sinal de algum horário?</label>
          <div className="chips chips-wrap">
            <button type="button" className={`chip ${!sinalDe ? 'active' : ''}`} onClick={() => setSinalDe(undefined)}>Não</button>
            {horariosSemSinal.map(h => (
              <button type="button" key={h.id} className={`chip ${sinalDe === h.id ? 'active' : ''}`} onClick={() => {
                setSinalDe(h.id)
                setDescription(`Sinal de ${h.service}`)
                setOrigin(clienteDe(h.clientId) || '')
                if (!amount.trim() && h.price) setAmount(String(Math.round(h.price * 50) / 100).replace('.', ','))
              }}>{clienteDe(h.clientId) || 'Cliente'} · {h.date.slice(8, 10)}/{h.date.slice(5, 7)}{h.time ? ` ${h.time}` : ''}</button>
            ))}
          </div>
        </div>
      )}
      {!service && !businessMode && <PropertyPicker origin={origin} onChange={setOrigin} />}
      <div className="field">
        <label>{origemRotulo}</label>
        <input aria-label={origemRotulo} className="input" placeholder={service || (businessMode && type === 'income') ? 'ex.: Joana' : type === 'income' ? 'ex.: Casa 1, Cliente João, Empresa X' : 'ex.: Casa 1'} value={origin} onChange={e => setOrigin(e.target.value)} />
      </div>
      {!showMore && <button className="link" onClick={() => setShowMore(true)}>+ data, pagamento e observação</button>}
      {showMore && (
        <div className="form-grid">
          <div className="field">
            <label htmlFor="transaction-date">Data</label>
            <DateField label="Data" id="transaction-date" max={today} value={date}
              onChange={setDate} />
            {!dateValid && <p className="tiny muted">Informe uma data válida até hoje.</p>}
          </div>
          <div className="field"><label>Pagamento</label>
            <Picker label="Pagamento" value={payment} onChange={v=>setPayment(v)} options={[...PAYMENTS.map(p=>({value:p,label:p}))]}/>
          </div>
          {type === 'expense' && payment === 'Crédito' && cartoes.length > 0 && (
            <div className="field full">
              <label>Em qual cartão?</label>
              <ChipRow label="Cartão" wrap>
                {cartoes.map(c => <Chip key={c.id} selected={cartaoId === c.id} onClick={() => setCartaoId(cartaoId === c.id ? '' : c.id)}>{c.name}</Chip>)}
              </ChipRow>
              {cartao ? <>
                <label htmlFor="tx-parcelas" style={{ marginTop: 8 }}>Em quantas vezes?</label>
                <input id="tx-parcelas" className="input" inputMode="numeric" value={parcelas} onChange={e => setParcelas(e.target.value.replace(/\D/g, '').slice(0, 2))} />
                <span className="tiny">Vai para a fatura do {cartao.name}: não sai do saldo agora, só quando a fatura for paga.</span>
              </> : <span className="tiny">Sem escolher o cartão, fica só anotado como crédito e sai do saldo agora.</span>}
            </div>
          )}
          <div className="field full"><label>Observação</label><input aria-label="Observação" className="input" value={note} onChange={e => setNote(e.target.value)} /></div>
        </div>
      )}
      <button className="btn btn-primary btn-block" disabled={!(parseMoney(amount) > 0) || !dateValid} onClick={() => save()}>Salvar</button>
      <ConfirmDialog
        open={!!repetido}
        onClose={() => setRepetido(null)}
        title="Isso já não foi registrado?"
        text={repetido ? `Já existe ${repetido.type === 'income' ? 'uma entrada' : 'um gasto'} de ${fmtBRL(repetido.amount)} nesse dia: ${sentenceCase(repetido.description) || 'sem descrição'}${repetido.businessAppointmentId ? ' (marcado como Recebi na agenda)' : ''}. Se for o mesmo dinheiro, registrar de novo conta duas vezes no saldo.` : ''}
        actions={[
          { label: 'É o mesmo, não registrar', tone: 'primary', onClick: () => { setRepetido(null); toast({ text: 'Nada foi registrado de novo.' }); onDone() } },
          { label: 'É outro, registrar', onClick: () => { setRepetido(null); save(true) } },
        ]}
      />
    </div>
  )
}

export function WorkForm({ onDone }: { onDone: () => void }) {
  const { dispatch } = useStore()
  const toast = useToast()
  const [km, setKm] = useState('')
  const [trips, setTrips] = useState('')
  const [hours, setHours] = useState('')
  const [earned, setEarned] = useState('')

  const save = () => {
    dispatch({ type: 'addWork', w: { date: todayISO(), km: parseMoney(km) || 0, trips: parseMoney(trips) || 0, hours: parseMoney(hours) || 0 } })
    const v = parseMoney(earned)
    if (v > 0) dispatch({ type: 'addTx', tx: { id: uid(), type: 'income', amount: v, category: 'corridas', description: 'Corridas do dia', date: todayISO(), time: nowPaymentTime(), source: 'manual' } })
    toast({ text: 'Trabalho registrado.' })
    onDone()
  }

  return (
    <div className="stack">
      <div className="form-grid">
        <div className="field"><label>KM rodados</label><input aria-label="KM rodados" className="input" inputMode="decimal" value={km} onChange={e => setKm(e.target.value)} placeholder="0" /></div>
        <div className="field"><label>Viagens</label><input aria-label="Viagens" className="input" inputMode="numeric" value={trips} onChange={e => setTrips(e.target.value)} placeholder="0" /></div>
        <div className="field"><label>Horas trabalhadas</label><input aria-label="Horas trabalhadas" className="input" inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} placeholder="0" /></div>
        <div className="field"><label>Faturamento (opcional)</label><MoneyInput aria-label="Faturamento (opcional)" value={earned} onChange={setEarned} /></div>
      </div>
      <button className="btn btn-primary btn-block" onClick={save}>Salvar</button>
    </div>
  )
}

export function FuelForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [price, setPrice] = useState('')
  const [amount, setAmount] = useState('')
  const [liters, setLiters] = useState('')
  const [odometer, setOdometer] = useState(state.vehicle ? String(state.vehicle.odometer) : '')
  const [station, setStation] = useState('')
  const [fuelType, setFuelType] = useState('Gasolina')

  // Interderivação: com dois dos três (preço/L, valor, litros) o app calcula o terceiro.
  const p = parseMoney(price) || 0
  const aIn = parseMoney(amount) || 0
  const lIn = parseMoney(liters) || 0
  let a = aIn, l = lIn, ppl = p
  if (aIn && p && !lIn) l = aIn / p
  else if (aIn && lIn && !p) ppl = aIn / lIn
  else if (lIn && p && !aIn) a = lIn * p
  else if (aIn && lIn) ppl = aIn / lIn // ambos → recomputa preço

  // KM rodados e consumo desde o último abastecimento com hodômetro
  const odo = parseMoney(odometer) || 0
  const lastWithOdo = [...state.fuelRecords].filter(f => f.odometer).sort((x, y) => y.odometer! - x.odometer!)[0]
  const kmSince = lastWithOdo && odo > lastWithOdo.odometer! ? odo - lastWithOdo.odometer! : 0
  const consumo = kmSince > 0 && l > 0 ? kmSince / l : 0

  const save = () => {
    if ((!a || a <= 0) && (!l || l <= 0)) return
    const f: FuelRecord = { id: uid(), date: todayISO(), amount: a, liters: l || 0, pricePerLiter: ppl || state.settings.fuelPricePerLiter, odometer: odo || undefined, station: station || undefined, fuelType }
    dispatch({ type: 'addFuel', f })
    dispatch({ type: 'addTx', tx: { id: uid(), type: 'expense', amount: a, category: 'combustivel', description: `Abastecimento${station ? ' ' + station : ''}`, date: todayISO(), time: nowPaymentTime(), source: 'manual' } })
    // guarda o preço/L como referência para o próximo
    if (ppl > 0) dispatch({ type: 'settings', patch: { fuelPricePerLiter: Math.round(ppl * 100) / 100 } })
    toast({ text: kmSince > 0 ? `Abastecido. Você rodou ${Math.round(kmSince)} km (${consumo.toFixed(1)} km/L).` : `Abastecimento de ${fmtBRL(a)} registrado.` })
    onDone()
  }

  return (
    <div className="stack">
      <div className="form-grid">
        <div className="field"><label>Preço por litro (R$)</label><MoneyInput aria-label="Preço por litro (R$)" autoFocus value={price} onChange={setPrice} placeholder="4,99" /></div>
        <div className="field"><label>Valor pago (R$)</label><MoneyInput aria-label="Valor pago (R$)" value={amount} onChange={setAmount} placeholder="200,00" /></div>
        <div className="field"><label>Litros</label><input aria-label="Litros" className="input" inputMode="decimal" value={liters} onChange={e => setLiters(e.target.value)} placeholder="41" /></div>
        <div className="field"><label>KM atual (hodômetro)</label><input aria-label="KM atual (hodômetro)" className="input" inputMode="numeric" value={odometer} onChange={e => setOdometer(e.target.value)} placeholder="222000" /></div>
        <div className="field"><label>Combustível</label>
          <Picker label="Combustível" value={fuelType} onChange={v=>setFuelType(v)} options={[{value:'Gasolina',label:'Gasolina'},{value:'Etanol',label:'Etanol'},{value:'Diesel',label:'Diesel'},{value:'GNV',label:'GNV'}]}/>
        </div>
        <div className="field full"><label>Posto</label><input aria-label="Posto" className="input" value={station} onChange={e => setStation(e.target.value)} placeholder="ex.: BR (opcional)" /></div>
      </div>
      {(a > 0 || l > 0 || ppl > 0) && (
        <div className="card" style={{ padding: '10px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
          <p className="small" style={{ margin: 0 }}>
            {ppl > 0 && `${fmtBRL(ppl)}/L · `}{a > 0 && `${fmtBRL(a)} · `}{l > 0 && `${l.toFixed(1)} L`}
          </p>
          {kmSince > 0 && (
            <p className="tiny" style={{ margin: '4px 0 0' }}>
              Desde o último abastecimento: {Math.round(kmSince)} km{consumo > 0 ? ` → ${consumo.toFixed(1)} km/L` : ''}
            </p>
          )}
        </div>
      )}
      <p className="tiny">
        Com valor e litros, o preço por litro é calculado sozinho. A partir do segundo
        abastecimento com hodômetro, o consumo em km/L aparece como estimativa.
      </p>
      <button className="btn btn-primary btn-block" disabled={(!a || a <= 0) && (!l || l <= 0)} onClick={save}>Salvar</button>
    </div>
  )
}

const MAINT_OPTIONS = ['Óleo', 'Pneus', 'Pastilhas', 'Freios', 'Correia', 'Filtros', 'Velas', 'Amortecedores', 'Outros']

export function MaintenanceForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [name, setName] = useState('Óleo')
  const [cost, setCost] = useState('')
  const [km, setKm] = useState(state.vehicle ? String(state.vehicle.odometer) : '')
  const [life, setLife] = useState('')

  const save = () => {
    const c = parseMoney(cost)
    if (!c) return
    const m: MaintenanceItem = { id: uid(), name, cost: c, kmInstalled: parseMoney(km) || 0, lifeKm: parseMoney(life) || 0, date: todayISO() }
    dispatch({ type: 'addMaintenance', m })
    dispatch({ type: 'addTx', tx: { id: uid(), type: 'expense', amount: c, category: 'manutencao', description: `Troca: ${name}`, date: todayISO(), time: nowPaymentTime(), source: 'manual' } })
    toast({ text: `${name} registrado.` })
    onDone()
  }

  return (
    <div className="stack">
      <div className="field"><label>Item</label>
        <div className="chips">{MAINT_OPTIONS.map(o => (
          <button key={o} className={`chip ${name === o ? 'active' : ''}`} onClick={() => setName(o)}>{o}</button>
        ))}</div>
      </div>
      <div className="form-grid">
        <div className="field"><label>Custo (R$)</label><MoneyInput aria-label="Custo (R$)" autoFocus value={cost} onChange={setCost} /></div>
        <div className="field"><label>KM da instalação</label><input aria-label="KM da instalação" className="input" inputMode="numeric" value={km} onChange={e => setKm(e.target.value)} /></div>
        <div className="field full"><label>Vida útil (km, opcional)</label><input aria-label="Vida útil (km, opcional)" className="input" inputMode="numeric" value={life} onChange={e => setLife(e.target.value)} placeholder="Consulte o fabricante ou seu mecânico" /></div>
      </div>
      <p className="tiny">Se deixar a vida útil em branco, a manutenção será salva no histórico, mas o app não projetará a próxima troca nem quanto reservar.</p>
      <button className="btn btn-primary btn-block" disabled={!parseMoney(cost)} onClick={save}>Salvar</button>
    </div>
  )
}

/** `preset` preenche uma meta nova sugerida pelo app; o usuário revisa antes de salvar. */
export function GoalForm({ onDone, goal, preset }: { onDone: () => void; goal?: FinancialGoal; preset?: { name: string; target?: number; deadline?: string } }) {
  const [invalidDeadline, setInvalidDeadline]=useState(false)
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [name, setName] = useState(goal?.name || preset?.name || '')
  const [target, setTarget] = useState(goal ? String(goal.target) : preset?.target ? formatMoneyInput(String(preset.target).replace('.', ',')) : '')
  const [saved, setSaved] = useState(goal ? String(goal.saved) : '')
  const [deadline, setDeadline] = useState(goal?.deadline || preset?.deadline || '')
  const [askDuplicate, setAskDuplicate] = useState(false)
  // "Manter assim" no aviso de ritmo. Editar valor ou prazo volta a avaliar.
  const [keptFor, setKeptFor] = useState('')

  // Nome equivalente ignorando acento, caixa e espaços — "Casa" e "  cása" são a mesma coisa.
  const duplicate = findGoalByExactName(state, name, goal?.id)

  const targetValue = parseMoney(target)
  const paceKey = `${targetValue}|${deadline}`
  const keptHere = keptFor === paceKey
  const unchangedPace = !!goal && goal.target === targetValue && (goal.deadline || '') === deadline
  const paceKeptAt = keptHere ? todayISO() : unchangedPace ? goal?.paceKeptAt : undefined
  const feasibility = useMemo(() => targetValue > 0 && deadline && !invalidDeadline
    ? goalFeasibility(state, { target: targetValue, saved: parseMoney(saved) || 0, deadline, paceKeptAt })
    : null, [state, targetValue, saved, deadline, invalidDeadline, paceKeptAt])

  const commit = (mode: 'new' | 'existing') => {
    const t = parseMoney(target)
    const patch = { target: t, saved: parseMoney(saved) || 0, deadline: deadline || undefined, paceKeptAt }
    if (mode === 'existing' && duplicate) {
      dispatch({ type: 'updateGoal', id: duplicate.id, patch })
      toast({ text: `Meta "${duplicate.name}" atualizada.` })
    } else if (goal) {
      dispatch({ type: 'updateGoal', id: goal.id, patch: { ...patch, name: name.trim() } })
      toast({ text: 'Meta salva.' })
    } else {
      dispatch({ type: 'addGoal', g: { id: uid(), name: name.trim(), ...patch, createdAt: todayISO() } })
      toast({ text: 'Meta salva.' })
    }
    setAskDuplicate(false)
    onDone()
  }

  const save = () => {
    if (!name.trim() || !parseMoney(target)) return
    // Duplicidade não bloqueia: o usuário pode querer duas metas com o mesmo nome.
    if (duplicate) { setAskDuplicate(true); return }
    commit('new')
  }

  return (
    <div className="stack">
      <div className="field"><label>O que você quer?</label><input aria-label="O que você quer?" className="input" autoFocus autoComplete="off" placeholder="ex.: iPhone, viagem, reserva" value={name} onChange={e => setName(e.target.value)} /></div>
      <div className="form-grid">
        <div className="field"><label>Valor total (R$)</label><MoneyInput aria-label="Valor total (R$)" value={target} onChange={setTarget} /></div>
        <div className="field"><label>Já guardado (R$)</label><MoneyInput aria-label="Já guardado (R$)" value={saved} onChange={setSaved} /></div>
        <div className="field full"><label>Prazo desejado (opcional)</label><DateField label="Prazo desejado" value={deadline} onChange={setDeadline} onInvalidChange={setInvalidDeadline}/></div>
      </div>
      <GoalPaceNotice feasibility={feasibility} hideInvite
        onExtend={setDeadline}
        onKeep={() => setKeptFor(paceKey)} />
      {duplicate && !askDuplicate && (
        <p className="tiny" style={{ color: 'var(--warning)' }}>
          Já existe uma meta chamada “{duplicate.name}”. Vou confirmar com você antes de salvar.
        </p>
      )}
      <button className="btn btn-primary btn-block" disabled={invalidDeadline || !name.trim() || !(parseMoney(target)>0)} onClick={save}>Salvar meta</button>

      <ConfirmDialog
        open={askDuplicate}
        onClose={() => setAskDuplicate(false)}
        title={`Já existe uma meta chamada “${duplicate?.name || name}”.`}
        text="Deseja criar outra meta com o mesmo nome?"
        actions={[
          { label: 'Criar mesmo assim', onClick: () => commit('new'), tone: 'primary' },
          { label: 'Editar a existente', onClick: () => commit('existing') },
        ]}
      />
    </div>
  )
}

/**
 * Frequências rápidas. Cada uma é só um par intervalo+unidade — não existe
 * aproximação do tipo "quinzenal = 2x por mês": 15 dias são 15 dias corridos
 * contados a partir da data inicial.
 */
const QUICK_FREQUENCIES: { id: string; label: string; interval: number; unit: IntervalUnit }[] = [
  { id: 'daily', label: 'Diário', interval: 1, unit: 'day' },
  { id: 'weekly', label: 'Semanal', interval: 1, unit: 'week' },
  { id: 'monthly', label: 'Mensal', interval: 1, unit: 'month' },
  { id: 'yearly', label: 'Anual', interval: 1, unit: 'year' },
]

const UNIT_LABEL: Record<IntervalUnit, string> = { day: 'dias', week: 'semanas', month: 'meses', year: 'anos' }

/** `frequency` legado equivalente, para não quebrar dados/telas antigas. */
const legacyFrequency = (unit: IntervalUnit): RecurringExpense['frequency'] =>
  unit === 'week' || unit === 'day' ? 'weekly' : unit === 'year' ? 'yearly' : 'monthly'

export function RecurringForm({ onDone, defaultKind, lockKind = false, recurring, onRemove, presetOrigin }: {
  onDone: () => void; defaultKind?: 'income' | 'expense'; lockKind?: boolean
  presetOrigin?: string
  /** Editando uma conta já cadastrada: os campos vêm dela e salvar ATUALIZA. */
  recurring?: RecurringExpense
  onRemove?: () => void
}) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const editing = !!recurring
  const passoInicial = recurring ? recurrenceStep(recurring) : undefined
  const quickInicial = passoInicial && QUICK_FREQUENCIES.find(f => f.interval === passoInicial.interval && f.unit === passoInicial.unit)
  const [kind, setKind] = useState<'income' | 'expense'>(recurring?.kind || defaultKind || 'expense')
  const [name, setName] = useState(recurring?.name || '')
  const [amount, setAmount] = useState(recurring ? formatMoneyInput(String(recurring.amount).replace('.', ',')) : '')
  const [freqId, setFreqId] = useState(passoInicial ? quickInicial?.id || 'custom' : 'monthly')
  const [customInterval, setCustomInterval] = useState(passoInicial && !quickInicial ? String(passoInicial.interval) : '15')
  const [customUnit, setCustomUnit] = useState<IntervalUnit>(passoInicial && !quickInicial ? passoInicial.unit : 'day')
  const [startDate, setStartDate] = useState(recurring ? recurrenceAnchor(recurring) : todayISO())
  const [endDate, setEndDate] = useState(recurring?.endDate || '')
  const [noEnd, setNoEnd] = useState(!recurring?.endDate)
  const [category, setCategory] = useState(()=>recurring?.category || initialCategory(state.categories,state.settings,defaultKind || 'expense',defaultKind==='income'?'salario':'casa'))
  const [origin, setOrigin] = useState(recurring?.origin || presetOrigin || '')
  // Aluguel, boleto e conta de consumo vencidos no sábado são pagos na segunda.
  // Ligado por padrão fora do motorista; o motorista segue como era (regra 2).
  const [diaUtil, setDiaUtil] = useState(recurring ? recurring.businessDayShift === true : !isDriver(state.settings))
  const [variavel, setVariavel] = useState(recurring?.variableAmount === true)
  const [askReceived, setAskReceived] = useState(false)

  const catList = profileCategories(state.categories, state.settings, kind)
  const switchKind = (k: 'income' | 'expense') => {
    setKind(k)
    setCategory(initialCategory(state.categories,state.settings,k,k==='income'?'salario':'casa'))
  }

  const isCustom = freqId === 'custom'
  const quick = QUICK_FREQUENCIES.find(f => f.id === freqId)
  const interval = isCustom ? Math.max(parseInt(customInterval, 10) || 0, 0) : quick!.interval
  const unit: IntervalUnit = isCustom ? customUnit : quick!.unit
  const intervalOk = !isCustom || (interval >= 1 && interval <= 999)

  const today = todayISO()
  const anchor = fromISO(startDate)
  // Prévia real das próximas datas — calculada pelo mesmo motor que o app usa.
  const preview = useMemo(() => {
    if (!startDate || !intervalOk) return []
    const fake: RecurringExpense = {
      id: 'preview', name: 'preview', amount: 0, category, kind,
      frequency: legacyFrequency(unit), dueDay: anchor.getDate(),
      interval, intervalUnit: unit, startDate,
      endDate: !noEnd && endDate ? endDate : undefined,
      businessDayShift: diaUtil || undefined,
    }
    return occurrencesBetween(fake, startDate, addDays(startDate, 400)).slice(0, 4)
  }, [startDate, interval, unit, intervalOk, endDate, noEnd, category, kind, diaUtil])

  const description = useMemo(() => {
    if (!startDate || !intervalOk) return ''
    return describeRecurrence({
      id: 'p', name: 'p', amount: 0, category, kind,
      frequency: legacyFrequency(unit), dueDay: anchor.getDate(),
      interval, intervalUnit: unit, startDate,
    })
  }, [startDate, interval, unit, intervalOk, category, kind])

  const valid = !!name.trim() && parseMoney(amount)>0 && !!startDate && intervalOk && (noEnd || (!!endDate && endDate>=startDate))
  const porMes = unit === 'month' || unit === 'year'
  // A primeira ocorrência já chegou? Aí faz sentido perguntar se já foi recebida.
  const firstAlreadyDue = startDate <= today

  const build = (): RecurringExpense => ({
    ...(recurring || {}),
    id: recurring?.id || uid(), name: name.trim(), amount: parseMoney(amount), category, kind,
    frequency: legacyFrequency(unit),
    // `dueDay` é o campo LEGADO: em semanal/diário ele significa dia da SEMANA,
    // nos demais, dia do mês. Manter a semântica certa evita que um leitor
    // antigo interprete a data errada.
    dueDay: unit === 'week' || unit === 'day' ? anchor.getDay() : anchor.getDate(),
    dueMonth: unit === 'year' ? anchor.getMonth() + 1 : undefined,
    interval, intervalUnit: unit,
    startDate,
    endDate: !noEnd && endDate ? endDate : undefined,
    origin: origin.trim() || undefined,
    businessDayShift: porMes && diaUtil ? true : undefined,
    variableAmount: variavel ? true : undefined,
  })

  const saveEdit = () => {
    if (!valid || !recurring) return
    const r = build()
    // Mudou o dia ou a frequência: o que já foi pago continua pago (DU-).
    dispatch({ type: 'updateRecurring', id: recurring.id, patch: { ...r, occurrences: carryResolvedOccurrences(recurring, r) } })
    toast({ text: 'Alteração salva.' })
    onDone()
  }

  /** Só cadastra a previsão: nada de movimentação, nada de saldo. */
  const saveOnly = (rec?: RecurringExpense) => {
    const r = rec || build()
    dispatch({ type: 'addRecurring', r })
    setAskReceived(false)
    toast({ text: kind === 'income' ? 'Entrada recorrente adicionada como prevista.' : 'Conta a pagar adicionada.' })
    onDone()
  }

  /** Cadastra E registra a primeira ocorrência como realizada — uma só vez. */
  const saveAndRegister = () => {
    const r = build()
    const txId = uid()
    dispatch({ type: 'addRecurring', r })
    dispatch({
      type: 'addTx',
      tx: {
        id: txId, type: kind, amount: r.amount, category: r.category,
        description: r.name, origin: r.origin, date: startDate, time: nowPaymentTime(),
        source: 'recurring', recurringId: r.id, occurrenceDate: startDate,
        profileAtCreation: state.settings.profile,
      },
    })
    // Marca a ocorrência como resolvida: ela não volta a ser perguntada nem
    // aparece como entrada prevista. As próximas seguem previstas.
    dispatch({ type: 'resolveOccurrence', recurringId: r.id, occurrence: { date: startDate, status: 'confirmed', txId, amount: r.amount } })
    setAskReceived(false)
    toast({ text: kind === 'income' ? `${fmtBRL(r.amount)} registrados como recebidos.` : `${fmtBRL(r.amount)} registrados como pagos.` })
    onDone()
  }

  const save = () => {
    if (!valid) return
    if (editing) { saveEdit(); return }
    // Data futura não pergunta nada: é previsão, por definição.
    if (firstAlreadyDue) { setAskReceived(true); return }
    saveOnly()
  }

  return (
    <div className="stack">
      {!lockKind && (
        <div className="chips">
          <button className={`chip ${kind === 'expense' ? 'active' : ''}`} onClick={() => switchKind('expense')}>Conta a pagar</button>
          <button className={`chip ${kind === 'income' ? 'active' : ''}`} onClick={() => switchKind('income')}>Entrada recorrente</button>
        </div>
      )}
      <p className="tiny">
        {!isDriver(state.settings)
          ? kind === 'income'
            ? 'Salário, aluguel que você recebe ou outro dinheiro que cai todo mês. Cadastrar não muda o saldo: no dia, eu pergunto se caiu.'
            : 'Aluguel, luz, internet ou outra conta que vence todo mês. Cadastrar não tira do saldo: no dia, eu pergunto se você pagou.'
          : kind === 'income'
          ? 'Entrada recorrente é um dinheiro que costuma entrar de novo, como salário ou aluguel recebido. Aqui ele fica previsto; o saldo só muda quando você confirmar o recebimento.'
          : 'Conta a pagar é uma despesa que se repete, como aluguel, internet ou assinatura. Cadastrar não desconta o saldo até você confirmar o pagamento.'}
      </p>
      <div className="form-grid">
        <div className="field full"><label>Nome</label><input aria-label="Nome" className="input" autoFocus placeholder={kind === 'income' ? 'ex.: Salário, Aluguel casa 1' : 'ex.: Aluguel, Internet, Netflix'} value={name} onChange={e => setName(e.target.value)} /></div>
        <div className="field"><label>{variavel ? 'Valor médio (R$)' : 'Valor (R$)'}</label><MoneyInput aria-label="Valor (R$)" value={amount} onChange={setAmount} /></div>
        <div className="field"><label>Categoria</label>
          <Picker label="Categoria" value={category} onChange={v=>setCategory(v)} options={[...catList.map(c=>({value:c.id,label:c.name,icon:<CategoryIcon id={c.id} name={c.name}/>}))]}/>
        </div>
        <div className="field full">
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={variavel} onChange={e => setVariavel(e.target.checked)} />
            <span className="tiny">O valor muda todo mês (como luz e água). No dia, eu pergunto quanto veio.</span>
          </label>
        </div>
        <PropertyPicker origin={origin} onChange={setOrigin} />
        {!isDriver(state.settings) && (
          <div className="field full"><label>{kind === 'income' ? 'De quem ou de onde vem (opcional)' : 'De qual imóvel ou lugar (opcional)'}</label>
            <input aria-label="Origem" className="input" maxLength={60} placeholder={kind === 'income' ? 'ex.: Apt 202, Cliente João' : 'ex.: Casa 1, Cardoso Quintão'} value={origin} onChange={e => setOrigin(e.target.value)} />
          </div>
        )}
        <div className="field full"><label>Com que frequência se repete?</label>
          <Picker label="Frequência" value={freqId} onChange={v=>setFreqId(v)} options={[...QUICK_FREQUENCIES.map(f=>({value:f.id,label:f.label})),{value:'custom',label:'Personalizada…'}]}/>
        </div>
        {isCustom && (
          <div className="field full">
            <label>Repetir a cada</label>
            <div className="row" style={{ gap: 8 }}>
              <input className="input" inputMode="numeric" style={{ maxWidth: 90 }} value={customInterval}
                onChange={e => setCustomInterval(e.target.value.replace(/\D/g, ''))} />
              <Picker label="Unidade" value={customUnit} onChange={v=>setCustomUnit(v as IntervalUnit)} options={[{value:'day',label:'Dias'},{value:'week',label:'Semanas'},{value:'month',label:'Meses'},{value:'year',label:'Anos'}]}/>
            </div>
            {!intervalOk && <span className="tiny" style={{ color: 'var(--danger)' }}>Informe um número entre 1 e 999.</span>}
          </div>
        )}
        <div className="field full">
          <label>{kind === 'income' ? 'Data do primeiro recebimento' : 'Data do primeiro vencimento'}</label>
          <DateField label="Primeira ocorrência" value={startDate} onChange={setStartDate} />
          <span className="tiny">Todas as próximas datas são contadas a partir daqui.</span>
        </div>
        {porMes && (
          <div className="field full">
            <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={diaUtil} onChange={e => setDiaUtil(e.target.checked)} />
              <span className="tiny">Se cair em sábado, domingo ou feriado, vale o próximo dia útil.</span>
            </label>
          </div>
        )}
        <div className="field full">
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={noEnd} onChange={e => setNoEnd(e.target.checked)} />
            <span className="tiny">Sem data final (repete indefinidamente)</span>
          </label>
          {!noEnd && (
            <DateField label="Data final" min={startDate} value={endDate} onChange={setEndDate} />
          )}
        </div>
      </div>

      {preview.length > 0 && (
        <div className="card" style={{ padding: '10px 14px', background: 'var(--accent-soft)', borderColor: 'transparent' }}>
          <p className="tiny" style={{ margin: 0, fontWeight: 650 }}>{description}</p>
          <p className="tiny" style={{ margin: '4px 0 0' }}>
            Próximas: {preview.map(d => fromISO(d).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })).join(' · ')}
          </p>
          <p className="tiny" style={{ margin: '4px 0 0' }}>
            {kind === 'income'
              ? 'Cadastrar aqui é só uma previsão — o saldo só muda quando você confirmar o recebimento.'
              : 'Cadastrar aqui é só uma previsão — o saldo só muda quando você confirmar o pagamento.'}
          </p>
        </div>
      )}

      <button className="btn btn-primary btn-block" disabled={!valid} onClick={save}>{editing ? 'Salvar alteração' : 'Salvar'}</button>
      {editing && onRemove && <button type="button" className="btn btn-ghost btn-block" onClick={onRemove}>{kind === 'income' ? 'Apagar esta entrada' : 'Apagar esta conta'}</button>}

      <ConfirmDialog
        open={askReceived}
        onClose={() => setAskReceived(false)}
        title={kind === 'income' ? 'Você já recebeu esta entrada neste período?' : 'Esta conta já foi paga neste período?'}
        text={`${sentenceCase(name)} de ${fmtBRL(parseMoney(amount) || 0)} com ${kind === 'income' ? 'recebimento' : 'vencimento'} em ${fromISO(startDate).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' })}. Registrar agora cria uma única movimentação e atualiza o saldo; as próximas ocorrências continuam apenas previstas.`}
        actions={[
          { label: kind === 'income' ? 'Cadastrar e registrar recebimento' : 'Cadastrar e registrar pagamento', onClick: saveAndRegister, tone: 'primary' },
          { label: 'Cadastrar apenas como previsto', onClick: () => saveOnly() },
        ]}
      />
    </div>
  )
}

export function BudgetForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [category, setCategory] = useState(()=>initialCategory(state.categories,state.settings,'expense','alimentacao'))
  const [limit, setLimit] = useState('')
  const save = () => {
    const v = parseMoney(limit)
    if (!v) return
    dispatch({ type: 'addBudget', b: { id: uid(), category, limit: v } as Budget })
    toast({ text: 'Orçamento criado.' })
    onDone()
  }
  return (
    <div className="stack">
      <div className="field"><label>Categoria</label>
        <Picker label="Categoria" value={category} onChange={v=>setCategory(v)} options={[...profileCategories(state.categories, state.settings, 'expense').map(c=>({value:c.id,label:c.name,icon:<CategoryIcon id={c.id} name={c.name}/>}))]}/>
      </div>
      <div className="field"><label>Limite mensal (R$)</label><MoneyInput aria-label="Limite mensal (R$)" autoFocus value={limit} onChange={setLimit} /></div>
      <button className="btn btn-primary btn-block" disabled={!parseMoney(limit)} onClick={save}>Salvar</button>
    </div>
  )
}

/** Registrar transferência para reserva/investimento (14.3). Não é despesa. */
export function SavingForm({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')

  const save = () => {
    const v = parseMoney(amount)
    if (!v || v <= 0) return
    dispatch({
      type: 'addTx',
      tx: {
        id: uid(), type: 'saving', amount: v, category: 'reserva',
        description: description || 'Guardado', date: todayISO(), time: nowPaymentTime(),
        source: 'manual', profileAtCreation: state.settings.profile,
      },
    })
    toast({ text: `${fmtBRL(v)} guardados.` })
    onDone()
  }

  return (
    <div className="stack">
      <p className="small muted">
        Isso registra que você transferiu dinheiro para uma reserva ou investimento.
        Não conta como despesa — só mostra quanto do seu resultado você realmente guardou.
      </p>
      <div className="field">
        <label>Valor guardado (R$)</label>
        <MoneyInput aria-label="Valor guardado (R$)" autoFocus value={amount} onChange={setAmount} style={{ fontSize: '1.4rem', fontWeight: 700 }} />
      </div>
      <div className="field">
        <label>Onde guardou (opcional)</label>
        <input aria-label="Onde guardou (opcional)" className="input" placeholder="ex.: poupança, CDB, cofrinho" value={description} onChange={e => setDescription(e.target.value)} />
      </div>
      <button className="btn btn-primary btn-block" disabled={!parseMoney(amount)} onClick={save}>Registrar</button>
    </div>
  )
}

// Modo de registro rápido (seção 32)
export function QuickAdd({ onDone }: { onDone: () => void }) {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const driverMode = isDriver(state.settings)
  const [mode, setMode] = useState<'income' | 'expense' | 'km' | 'trips'>('income')
  const [value, setValue] = useState('')

  const save = () => {
    const v = parseMoney(value)
    if (!(v>0) || (mode==='trips'&&!Number.isInteger(v))) return
    if (mode === 'income' || mode === 'expense') {
      const tx: Transaction = { id: uid(), type: mode, amount: v, category: mode === 'income' ? defaultIncomeCategory(state.settings) : 'outros-out', date: todayISO(), time: nowPaymentTime(), source: 'quick' }
      dispatch({ type: 'addTx', tx })
      toast({ text: `${fmtBRL(v)} ${mode === 'income' ? 'adicionados' : 'registrados como despesa'}.`, undo: () => dispatch({ type: 'removeTx', id: tx.id }) })
    } else if (mode === 'km') {
      dispatch({ type: 'addWork', w: { date: todayISO(), km: v } })
      toast({ text: `${v} km adicionados.` })
    } else {
      dispatch({ type: 'addWork', w: { date: todayISO(), trips: v } })
      toast({ text: `${v} viagens adicionadas.` })
    }
    onDone()
  }

  return (
    <div className="stack">
      <div className="chips">
        <button className={`chip ${mode === 'income' ? 'active' : ''}`} onClick={() => setMode('income')}>+ R$</button>
        <button className={`chip ${mode === 'expense' ? 'active' : ''}`} onClick={() => setMode('expense')}>− R$</button>
        {driverMode && <button className={`chip ${mode === 'km' ? 'active' : ''}`} onClick={() => setMode('km')}>KM</button>}
        {driverMode && <button className={`chip ${mode === 'trips' ? 'active' : ''}`} onClick={() => setMode('trips')}>Viagens</button>}
      </div>
      {mode==='income'||mode==='expense'?<MoneyInput aria-label="Valor" autoFocus value={value} onChange={setValue} onKeyDown={e=>e.key==='Enter'&&save()}/>:<input className="input" aria-label={mode==='km'?'Quilômetros':'Viagens'} inputMode={mode==='km'?'decimal':'numeric'} value={value} onChange={e=>setValue(e.target.value)} onKeyDown={e=>e.key==='Enter'&&save()}/>}
      <button className="btn btn-primary btn-block" disabled={!(parseMoney(value)>0)||(mode==='trips'&&!Number.isInteger(parseMoney(value)))} onClick={save}>Registrar</button>
    </div>
  )
}
