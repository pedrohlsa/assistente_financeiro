// Onboarding em 4 telas (seção 33)
import React, { useState } from 'react'
import { useStore } from '../store/store'
import { nowStamp, parseMoney, todayISO, uid } from '../utils/format'
import { MoneyInput } from '../components/ui'
import { DEFAULT_WORK_DAYS, isBusiness, isDriver, PROFILE_OPTIONS, type ProfileId } from '../services/profile'
import { Button, Chip, ChipRow, Field, Illustration, Picker, ProfileCard } from '../components/design'
import { DateField } from '../components/DateField'

const PRIORITIES = [
  'Controlar gastos',
  'Ganhar mais',
  'Sair das dívidas',
  'Comprar algo',
  'Entender meu dinheiro',
]

export default function Onboarding() {
  const { dispatch } = useStore()
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [profile, setProfile] = useState<ProfileId>('driver')
  const [priority, setPriority] = useState('')
  const [goalName, setGoalName] = useState('')
  const [goalValue, setGoalValue] = useState('')
  const [goalDeadline, setGoalDeadline] = useState('')

  const [vehicle, setVehicle] = useState('')
  const [insurance, setInsurance] = useState('')
  const [platforms, setPlatforms] = useState<string[]>([])
  const [activity, setActivity] = useState('')
  const [target, setTarget] = useState('')
  // Quanto entra por mês (não motorista). Sem isso o app não sabe se uma meta
  // cabe no mês de quem ainda não tem histórico.
  const [income, setIncome] = useState('')
  // O saldo da conta é o ponto de partida de um gestor de dinheiro: sem ele, a
  // tela inicial dizia "Não informado" e nada do que vence podia ser comparado.
  const [balance, setBalance] = useState('')
  // Segunda a sábado já vêm MARCADOS na tela, à vista para ajustar. Começar
  // vazio deixava quem pulava a pergunta sem meta diária e com um aviso na Home.
  const [days, setDays] = useState<number[]>([...DEFAULT_WORK_DAYS])
  const [invalidDeadline, setInvalidDeadline] = useState(false)
  const driver = isDriver({ profile })
  const business = isBusiness({ profile })
  const choices = (values: string[]) => values.map((v) => ({ value: v, label: v }))
  const targetValid = !target.trim() || parseMoney(target) > 0
  const incomeValid = !income.trim() || parseMoney(income) > 0
  const balanceValid = !balance.trim() || Number.isFinite(parseMoney(balance))
  const hasName = !!goalName.trim()
  const hasValue = parseMoney(goalValue) > 0
  // Vazio dos dois lados = pular. Só um preenchido = incompleto, não conclui em silêncio.
  const goalState: 'empty' | 'complete' | 'partial' =
    !hasName && !goalValue.trim() && !goalDeadline ? 'empty' : hasName && hasValue ? 'complete' : 'partial'

  const finish = () => {
    if (goalState === 'partial' || invalidDeadline || !targetValid || !incomeValid || !balanceValid) return
    const driverMode = isDriver({ profile })
    dispatch({
      type: 'settings',
      patch: {
        name: name.trim(),
        profile,
        priority,
        onboarded: true,
        homeCards: driverMode ? ['km', 'trips', 'netkm', 'perhour'] : [],
        workDays: days,
        monthlyProfitTarget: parseMoney(target) || 0,
        workPreferences: driver ? { vehicle, insurance, platforms } : { activity: activity.trim() },
        ...(!driverMode && parseMoney(income) > 0 ? { monthlyIncomeEstimate: parseMoney(income) } : {}),
        // Motorista pensa por dia; os outros perfis, por mês (item 36).
        goalCadence: driverMode ? 'daily' : 'monthly',
        ...(balance.trim() && Number.isFinite(parseMoney(balance)) ? { balance: parseMoney(balance), balanceAsOf: nowStamp() } : {}),
      },
    })
    if (goalState === 'complete') {
      dispatch({
        type: 'addGoal',
        g: {
          id: uid(),
          name: goalName.trim(),
          target: parseMoney(goalValue),
          saved: 0,
          // Sem prazo informado = sem prazo. Nunca inventamos 90 dias.
          deadline: goalDeadline || undefined,
          createdAt: todayISO(),
        },
      })
    }
  }

  return (
    <main className="app-shell onboarding">
      <header className="onboarding-brand">
        <Illustration scene="movimentos" />
        <b>AssistFin</b>
        <small>Passo {step + 1} de 5</small>
      </header>
      <div className="onboarding-steps" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <i key={i} className={i <= step ? 'done' : ''} />
        ))}
      </div>
      <div className="card" style={{ padding: 26 }}>
        {step === 0 && (
          <div className="stack fade-slide">
            <Illustration scene="other" />
            <h1>Seu dinheiro, no seu ritmo.</h1>
            <p className="muted">
              Registre o que entrou e o que saiu. O AssistFin acompanha suas contas e o que você quer guardar.
            </p>
            <div className="field">
              <label htmlFor="first-name">Como posso te chamar?</label>
              <input
                id="first-name"
                className="input"
                placeholder="Seu nome"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <button className="btn btn-primary btn-block" onClick={() => setStep(1)}>
              Começar
            </button>
          </div>
        )}

        {step === 1 && (
          <div className="stack fade-slide">
            <h1>Como você ganha dinheiro?</h1>
            {PROFILE_OPTIONS.map((p) => (
              <ProfileCard
                key={p}
                profile={p}
                selected={profile === p}
                onClick={() => {
                  if (p !== profile) {
                    setActivity('')
                    setDays([...DEFAULT_WORK_DAYS])
                    setTarget('')
                    setIncome('')
                    setVehicle('')
                    setInsurance('')
                    setPlatforms([])
                  }
                  setProfile(p)
                  setStep(2)
                }}
              />
            ))}
          </div>
        )}

        {step === 2 && (
          <div className="stack fade-slide">
            <h1>{driver ? 'Como é sua jornada?' : business ? 'Como você atende?' : 'Como é sua rotina?'}</h1>
            <p className="muted small">Responda só o que quiser. Dá para mudar tudo depois.</p>
            {driver ? (
              <>
                <Field label="Seu veículo">
                  <Picker
                    label="Seu veículo"
                    value={vehicle}
                    onChange={setVehicle}
                    options={choices(['Próprio', 'Financiado', 'Alugado'])}
                  />
                </Field>
                <Field label="Tem seguro?">
                  <Picker
                    label="Seguro"
                    value={insurance}
                    onChange={setInsurance}
                    options={choices(['Sim', 'Não'])}
                  />
                </Field>
                <div className="field">
                  <span>Quais aplicativos usa?</span>
                  <ChipRow label="Aplicativos" wrap>
                    {['Uber', '99', 'inDrive', 'Outro'].map((app) => (
                      <Chip
                        key={app}
                        selected={platforms.includes(app)}
                        onClick={() =>
                          setPlatforms((old) =>
                            old.includes(app) ? old.filter((p) => p !== app) : [...old, app],
                          )
                        }
                      >
                        {app}
                      </Chip>
                    ))}
                  </ChipRow>
                </div>
              </>
            ) : (
              <Field label={business ? 'Seu principal serviço' : 'Sua principal fonte de renda'}>
                <input
                  className="input"
                  maxLength={80}
                  value={activity}
                  placeholder={business ? 'Ex.: extensão de cílios' : 'Ex.: salário, serviços ou aluguéis'}
                  onChange={(e) => setActivity(e.target.value)}
                />
              </Field>
            )}
            <Field
              label={
                driver ? 'Objetivo de lucro mensal (R$)' : business ? 'Quanto quer lucrar por mês (R$)?' : 'Quanto quer guardar por mês (R$)?'
              }
              error={targetValid ? undefined : 'Informe um valor positivo ou deixe em branco.'}
            >
              <MoneyInput value={target} onChange={setTarget} />
            </Field>
            {!driver && (
              <Field
                label="Quanto entra por mês, em média (R$)?"
                help="Pode ser aproximado. É só para eu avisar quando uma meta não cabe no seu mês."
                error={incomeValid ? undefined : 'Informe um valor positivo ou deixe em branco.'}
              >
                <MoneyInput value={income} onChange={setIncome} />
              </Field>
            )}
            <div className="field">
              <span>{business ? 'Dias de atendimento' : 'Dias de trabalho'}</span>
              <ChipRow label="Dias de trabalho" wrap>
                {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => (
                  <Chip
                    key={d}
                    selected={days.includes(i)}
                    onClick={() =>
                      setDays((old) => (old.includes(i) ? old.filter((n) => n !== i) : [...old, i]))
                    }
                  >
                    {d}
                  </Chip>
                ))}
              </ChipRow>
            </div>
            <Button disabled={!targetValid || !incomeValid} onClick={() => setStep(3)}>
              Continuar
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setVehicle('')
                setInsurance('')
                setPlatforms([])
                setActivity('')
                setTarget('')
                setIncome('')
                setDays([...DEFAULT_WORK_DAYS])
                setStep(3)
              }}
            >
              Pular perguntas
            </Button>
          </div>
        )}
        {step === 3 && (
          <div className="stack fade-slide">
            <Field
              label="Quanto você tem na conta hoje (R$)?"
              help="Pode ser aproximado e dá para mudar depois. É a partir dele que eu acompanho o seu saldo."
              error={balanceValid ? undefined : 'Informe um valor ou deixe em branco.'}
            >
              <MoneyInput aria-label="Quanto você tem na conta hoje" value={balance} onChange={setBalance} />
            </Field>
            <h2>Qual é sua principal prioridade?</h2>
            {PRIORITIES.map((p) => (
              <button
                key={p}
                className={`btn btn-block ${priority === p ? 'btn-primary' : 'btn-soft'}`}
                disabled={!balanceValid}
                onClick={() => {
                  setPriority(p)
                  setStep(4)
                }}
              >
                {p}
              </button>
            ))}
          </div>
        )}

        {step === 4 && (
          <div className="stack fade-slide">
            <h1>Tem alguma meta em mente?</h1>
            <p className="muted small">
              Opcional — dá para criar depois com um simples "quero comprar um celular de 5000 em 6 meses".
            </p>
            <div className="form-grid">
              <div className="field">
                <label>O que?</label>
                <input aria-label="O que?"
                  className="input"
                  placeholder="ex.: iPhone"
                  value={goalName}
                  onChange={(e) => setGoalName(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Valor (R$)</label>
                <MoneyInput aria-label="Valor (R$)" value={goalValue} onChange={setGoalValue} />
              </div>
              <div className="field full">
                <label>Prazo desejado (opcional)</label>
                <DateField
                  label="Prazo desejado"
                  value={goalDeadline}
                  onChange={setGoalDeadline}
                  onInvalidChange={setInvalidDeadline}
                />
              </div>
            </div>
            {goalState === 'partial' && (
              <p className="tiny" style={{ color: 'var(--warning)' }}>
                Informe o nome e o valor da meta ou deixe os dois campos vazios para pular.
              </p>
            )}
            <button
              className="btn btn-primary btn-block"
              disabled={goalState === 'partial' || invalidDeadline}
              onClick={finish}
            >
              {goalState === 'complete' ? 'Concluir' : 'Pular por agora'}
            </button>
          </div>
        )}

        {step > 0 && (
          <button className="link" style={{ marginTop: 16 }} onClick={() => setStep((s) => s - 1)}>
            ‹ Voltar
          </button>
        )}
      </div>
    </main>
  )
}
