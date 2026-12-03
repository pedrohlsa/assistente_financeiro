import { stateForGoalDisplay } from '../services/displayTarget'
import { Moon, Sun } from 'lucide-react'
import { Avatar, Chip, ChipRow, Picker, ProfileCard } from '../components/design'
// Configurações (seções 34, 35, 36 — backup/exportação/privacidade)
import React, { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { resetAllData, useStore } from '../store/store'
import { monthKey, parseMoney, todayISO, uid } from '../utils/format'
import { ConfirmDialog, MoneyInput, useToast } from '../components/ui'
import type { Category } from '../models/types'

const SALAO_ENTRADA: [string, string][] = [['service', 'Atendimento do salão'], ['sale', 'Venda de produto'], ['pessoal', 'Fora do salão']]
const SALAO_SAIDA: [string, string][] = [['expenses', 'Gasto do salão'], ['materials', 'Material e produtos'], ['pessoal', 'Pessoal']]
const rotuloSalao = (c: Category) => {
  const lista = c.type === 'income' ? SALAO_ENTRADA : SALAO_SAIDA
  const atual = !c.salon || c.salon === 'none' ? 'pessoal' : c.salon
  return `No salão: ${(lista.find(([v]) => v === atual) || lista[lista.length - 1])[1].toLowerCase()}`
}
import { GOAL_CADENCE_LABEL, GoalCadence, goalCadenceOf, isBusiness, isDriver, monthlyTargetLabel, normalizeProfile, PROFILE_LABEL, PROFILE_OPTIONS } from '../services/profile'
import { canShareFile, saveTextFile, shareTextFile } from '../services/exportFile'
import { backupJson, monthlySummaryCsv, transactionsCsv } from '../services/financialExports'
import { backupStatus, backupStatusText } from '../services/backupReminder'
import { incomeReportPdf } from '../services/incomeReport'

const WD = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb']

/** Exemplos do próprio perfil: "Aluguel Casa 1" no salão ou no motorista soava como app genérico. */
function categoryExamples(settings: Parameters<typeof isDriver>[0]): string {
  if (isDriver(settings)) return '"Lavagem do carro", "Corrida particular", "Aluguel do carro"'
  if (isBusiness(settings)) return '"Esmaltes", "Aluguel da cadeira", "Curso de cílios"'
  if (settings.profile === 'clt') return '"Vale-refeição", "Plano de saúde", "Hora extra"'
  if (settings.profile === 'autonomo') return '"Aluguel Casa 1", "Cliente João", "IPTU do imóvel"'
  return '"Mercado do mês", "Farmácia", "Presentes"'
}

export default function SettingsScreen() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const secao = searchParams.get('secao')
  // Mais → "Backup e exportação" abre direto na seção. O rAF espera o
  // window.scrollTo(0, 0) que o App faz em toda navegação nova; a segunda
  // passada corrige o deslocamento da animação de entrada (.fade-slide, 0,18 s),
  // que ainda está em curso no primeiro quadro e deixava o card 17 px acima.
  useEffect(() => {
    if (!secao) return
    const go = () => document.getElementById(`secao-${secao}`)?.scrollIntoView({ block: 'start' })
    const frame = requestAnimationFrame(go)
    const settle = window.setTimeout(go, 220)
    return () => { cancelAnimationFrame(frame); window.clearTimeout(settle) }
  }, [secao])
  const s = stateForGoalDisplay(state).settings
  const driverMode = isDriver(s)
  const businessMode = isBusiness(s)
  // Fora do motorista: menos ajuste técnico à vista e palavras do dia a dia (regra 2).
  const simples = !driverMode
  const fileRef = useRef<HTMLInputElement>(null)
  const [changingProfile,setChangingProfile]=useState(false)
  const prefs=s.workPreferences || {}
  const [newCat, setNewCat] = useState('')
  const [newCatType, setNewCatType] = useState<'income' | 'expense'>('expense')
  const [newCatSalon, setNewCatSalon] = useState<string>('service')
  const negocio = isBusiness(state.settings)
  // Nova categoria de entrada no negócio já nasce como atendimento; a de saída, como gasto do salão.
  useEffect(() => { setNewCatSalon(newCatType === 'income' ? 'service' : 'expenses') }, [newCatType])
  const [pendingImport, setPendingImport] = useState<any>(null)
  const [reportMonths, setReportMonths] = useState(6)
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [confirmClearActivity, setConfirmClearActivity] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  // Apagar sem cópia não tem volta. A cópia salva NESTE diálogo é o que libera
  // o botão destrutivo; um backup antigo não protege o que entrou depois dele.
  const [copiaAntesDeApagar, setCopiaAntesDeApagar] = useState(false)
  // Último arquivo exportado, para o botão de enviar aparecer só depois de
  // existir arquivo — oferecer "compartilhar" antes disso é oferecer nada.
  const [lastExport, setLastExport] = useState<{ filename: string; mime: string; content: string } | null>(null)

  const num = (v: string, fallback: number) => { const n = parseMoney(v); return isNaN(n) ? fallback : n }

  /**
   * Exportar de verdade. O caminho antigo (`<a download>` com Blob) não fazia
   * nada dentro do APK — o WebView do Capacitor não tem DownloadListener — e o
   * app dizia "exportado" para um arquivo que nunca existiu. Agora a mensagem
   * só aparece quando o arquivo foi realmente escrito, e diz onde ele ficou.
   */
  const download = async (content: string, filename: string, mime: string, rotulo: string, onSaved?: () => void): Promise<boolean> => {
    const out = await saveTextFile(filename, mime, content)
    if (!out.ok) {
      if (!out.cancelled) toast({ text: `Não consegui salvar o arquivo. ${out.error || ''}`.trim() })
      return false
    }
    onSaved?.()
    setLastExport(canShareFile() ? { filename, mime, content } : null)
    toast({ text: out.where ? `${rotulo} salvo em ${out.where}.` : `${rotulo} exportado.` })
    return true
  }

  const exportBackup = () =>
    download(backupJson(state), `assistfin-backup-${todayISO()}.json`, 'application/json', 'Backup',
      () => dispatch({ type: 'settings', patch: { lastBackupAt: todayISO(), backupReminderSnoozedUntil: undefined } }))

  const temDados = state.transactions.length > 0 || state.goals.length > 0 || state.recurring.length > 0
    || (state.cards || []).length > 0 || (state.installmentPlans || []).length > 0
  const pedirApagar = (qual: 'tudo' | 'registros') => {
    setCopiaAntesDeApagar(!temDados)
    if (qual === 'tudo') setConfirmReset(true)
    else setConfirmClearActivity(true)
  }
  const salvarCopiaAntes = async () => {
    if (await exportBackup()) setCopiaAntesDeApagar(true)
  }
  const passoDaCopia = copiaAntesDeApagar
    ? <span className="tiny" style={{ display: 'block', marginTop: 10, color: 'var(--positive)' }}>Cópia de segurança salva. Agora você já pode apagar.</span>
    : <span className="tiny" style={{ display: 'block', marginTop: 10 }}>Antes, salve uma cópia de segurança. Se mudar de ideia, é ela que traz tudo de volta.</span>
  const acaoDaCopia = { label: 'Salvar cópia de segurança', tone: 'primary' as const, onClick: () => { void salvarCopiaAntes() } }

  const exportCsv = () =>
    download(transactionsCsv(state), `assistfin-movimentacoes-${todayISO()}.csv`, 'text/csv;charset=utf-8', 'CSV')

  // Para quem não tem holerite: os meses fechados, com a receita realizada.
  const exportIncomeReport = () =>
    download(incomeReportPdf(state, reportMonths), `assistfin-comprovante-de-renda-${todayISO()}.pdf`, 'application/pdf', 'Comprovante de renda')

  const exportMonthlySummary = () => {
    const today = todayISO()
    download(monthlySummaryCsv(state, today), `assistfin-resumo-${monthKey(today)}.csv`, 'text/csv;charset=utf-8', 'Resumo mensal')
  }

  /** Importa validando e perguntando antes de substituir (14.10). */
  const importBackup = (file: File) => {
    const reader = new FileReader()
    reader.onload = () => {
      let parsed: any
      try {
        parsed = JSON.parse(String(reader.result))
        if (!parsed.settings || !Array.isArray(parsed.transactions)) throw new Error('formato')
      } catch {
        toast({ text: 'Arquivo inválido — nada foi alterado.' })
        return
      }
      setPendingImport(parsed)
    }
    reader.onerror = () => toast({ text: 'Não consegui ler o backup. Seus dados foram mantidos.' })
    reader.readAsText(file)
  }

  return (
    <div className="fade-slide">
      <div className="page-header">
        <button className="back-btn" aria-label="Voltar" onClick={() => navigate(-1)}>‹</button>
        <h1>Configurações</h1>
      </div>

      <div className="card stack">
        <h3>Perfil</h3>
        <div className="field">
          <ProfileCard profile={s.profile} selected onClick={()=>setChangingProfile(v=>!v)}/>
          {changingProfile && PROFILE_OPTIONS.filter(p=>p!==s.profile).map(p=><ProfileCard key={p} profile={p} selected={false} onClick={()=>{dispatch({type:'settings',patch:{profile:p}});setChangingProfile(false)}}/>)}
        </div>
        <div className="field"><label htmlFor="account-name">Seu nome</label>
          <input id="account-name" className="input" value={s.name} onChange={e => dispatch({ type: 'settings', patch: { name: e.target.value } })} /></div>
        <div className="field"><label>Tema</label>
          <Picker label="Tema" value={s.theme==='dark'?'dark':'light'} onChange={t=>dispatch({type:'settings',patch:{theme:t==='dark'?'dark':'light'}})} options={[{value:'light',label:'Claro',icon:<Sun size={16}/>},{value:'dark',label:'Escuro',icon:<Moon size={16}/>}]} />

        </div>
        <div className="field"><label>Moeda</label>
          <span>Real (R$)</span>
        </div>
      </div>

      {s!==state.settings && <p className="card small">O cadastro antigo sugeria um objetivo automaticamente. Informe aqui quanto quer guardar ou ganhar por mês.</p>}
      <section className="card stack"><h3>Trabalho</h3>
        {driverMode?<><div className="field"><label>Veículo</label><Picker label="Veículo" value={prefs.vehicle||''} options={['Próprio','Financiado','Alugado'].map(v=>({label:v,value:v}))} onChange={vehicle=>dispatch({type:'settings',patch:{workPreferences:{...prefs,vehicle}}})}/></div>
        <div className="field"><label>Seguro</label><Picker label="Seguro" value={prefs.insurance||''} options={['Sim','Não'].map(v=>({label:v,value:v}))} onChange={insurance=>dispatch({type:'settings',patch:{workPreferences:{...prefs,insurance}}})}/></div>
        <ChipRow label="Aplicativos" wrap>{['Uber','99','inDrive','Outro'].map(app=><Chip key={app} selected={prefs.platforms?.includes(app)} onClick={()=>{const apps=prefs.platforms||[];dispatch({type:'settings',patch:{workPreferences:{...prefs,platforms:apps.includes(app)?apps.filter(a=>a!==app):[...apps,app]}}})}}>{app}</Chip>)}</ChipRow></>:
        <label className="field">{businessMode?'Principal serviço':'Principal fonte de renda'}<input className="input" maxLength={80} value={prefs.activity||''} onChange={e=>dispatch({type:'settings',patch:{workPreferences:{...prefs,activity:e.target.value}}})}/></label>}
        {!driverMode&&<ChipRow label="Dias de trabalho" wrap>{WD.map((d,i)=><Chip key={d} selected={s.workDays.includes(i)} onClick={()=>dispatch({type:'settings',patch:{workDays:s.workDays.includes(i)?s.workDays.filter(n=>n!==i):[...s.workDays,i]}})}>{d}</Chip>)}</ChipRow>}
      </section>
      {driverMode ? (
        <div className="card stack">
          <h3>Meta e trabalho</h3>
          <div className="field"><label>Objetivo de lucro mensal (R$)</label>
            <SettingsMoney aria-label="Objetivo de lucro mensal (R$)" key={s.monthlyProfitTarget} value={s.monthlyProfitTarget} onSave={v=>dispatch({type:'settings',patch:{monthlyProfitTarget:v}})}/></div>
          <div className="field"><label>Margem de segurança (%)</label>
            <input aria-label="Margem de segurança (%)" className="input" inputMode="numeric" defaultValue={String(s.safetyMarginPct)} onBlur={e => dispatch({ type: 'settings', patch: { safetyMarginPct: num(e.target.value, s.safetyMarginPct) } })} /></div>
          <div className="field"><label>Dias em que você trabalha</label>
            <div className="chips chips-wrap">
              {WD.map((d, i) => (
                <button key={d} className={`chip ${s.workDays.includes(i) ? 'active' : ''}`}
                  onClick={() => dispatch({ type: 'settings', patch: { workDays: s.workDays.includes(i) ? s.workDays.filter(x => x !== i) : [...s.workDays, i] } })}>{d}</button>
              ))}
            </div>
          </div>
        </div>
      ) : businessMode ? (
        <>
          <BusinessTargetField key={s.monthlyProfitTarget} label={monthlyTargetLabel(s)} value={s.monthlyProfitTarget} onSave={monthlyProfitTarget =>
            dispatch({ type: 'settings', patch: { monthlyProfitTarget } })} />
          <div className="card stack" id="secao-renda">
            <IncomeEstimateField key={s.monthlyIncomeEstimate ?? ''} value={s.monthlyIncomeEstimate}
              onSave={monthlyIncomeEstimate => dispatch({ type: 'settings', patch: { monthlyIncomeEstimate } })} />
          </div>
        </>
      ) : (
        <div className="card stack" id="secao-renda">
          <h3>{simples ? 'Seu mês' : 'Planejamento mensal'}</h3>
          <IncomeEstimateField key={s.monthlyIncomeEstimate ?? ''} value={s.monthlyIncomeEstimate}
            onSave={monthlyIncomeEstimate => dispatch({ type: 'settings', patch: { monthlyIncomeEstimate } })} />
          <div className="field"><label>Quanto deseja guardar por mês (R$)</label>
            <SettingsMoney aria-label="Quanto deseja guardar por mês (R$)" key={s.monthlyProfitTarget} value={s.monthlyProfitTarget} onSave={v=>dispatch({type:'settings',patch:{monthlyProfitTarget:v}})}/></div>
          <details className="small">
            <summary>Ajustes avançados</summary>
            <div className="field" style={{ marginTop: 8 }}><label>Margem de segurança (%)</label>
              <input aria-label="Margem de segurança (%)" className="input" inputMode="numeric" defaultValue={String(s.safetyMarginPct)} onBlur={e => dispatch({ type: 'settings', patch: { safetyMarginPct: num(e.target.value, s.safetyMarginPct) } })} /></div>
          </details>
          <p className="tiny">Com isso eu aviso quando uma meta não cabe no seu mês e mostro quanto falta guardar.</p>
        </div>
      )}

      {driverMode && (
        <div className="card stack">
          <h3>Motorista de app</h3>
          <div className="spread">
            <div>
              <div className="small" style={{ fontWeight: 650 }}>Taxa 99</div>
              <div className="tiny">Ao registrar uma receita de corridas, pergunto se foi saque da 99 e desconto a taxa.</div>
            </div>
            <button className={`chip ${s.ask99Fee ? 'active' : ''}`} onClick={() => dispatch({ type: 'settings', patch: { ask99Fee: !s.ask99Fee } })}>
              {s.ask99Fee ? 'Ativada' : 'Desativada'}
            </button>
          </div>
          {s.ask99Fee && (
            <div className="field"><label>Valor da taxa de saque (R$)</label>
              <SettingsMoney aria-label="Valor da taxa de saque (R$)" key={s.platform99Fee} value={s.platform99Fee} onSave={v=>dispatch({type:'settings',patch:{platform99Fee:v}})}/></div>
          )}
        </div>
      )}

      {driverMode && (
        <div className="card stack">
          <h3>Custos do veículo</h3>
          <div className="form-grid">
            <div className="field"><label>Preço combustível manual (R$/L)</label>
              <SettingsMoney aria-label="Preço combustível manual (R$/L)" key={s.fuelPricePerLiter} value={s.fuelPricePerLiter} onSave={v=>dispatch({type:'settings',patch:{fuelPricePerLiter:v}})}/></div>
            <div className="field"><label>Consumo manual (km/L)</label>
              <input aria-label="Consumo manual (km/L)" className="input" inputMode="decimal" defaultValue={s.kmPerLiter || ''} placeholder="0" onBlur={e => dispatch({ type: 'settings', patch: { kmPerLiter: num(e.target.value, 0) } })} /></div>
            <div className="field"><label>Custos fixos mensais (R$)</label>
              <SettingsMoney aria-label="Custos fixos mensais (R$)" key={s.fixedMonthlyCosts} value={s.fixedMonthlyCosts} onSave={v=>dispatch({type:'settings',patch:{fixedMonthlyCosts:v}})}/></div>
            <div className="field"><label>Mínimo por km (R$)</label>
              <SettingsMoney aria-label="Mínimo por km (R$)" key={s.minPerKm} value={s.minPerKm} onSave={v=>dispatch({type:'settings',patch:{minPerKm:v}})}/></div>
            <div className="field"><label>Confortável por km (R$)</label>
              <SettingsMoney aria-label="Confortável por km (R$)" key={s.comfortPerKm} value={s.comfortPerKm} onSave={v=>dispatch({type:'settings',patch:{comfortPerKm:v}})}/></div>
          </div>
          <p className="tiny">Tudo começa zerado. Abastecimentos com valor, litros e hodômetro formam as médias reais; os campos manuais servem apenas como referência quando ainda não há histórico.</p>
        </div>
      )}

      <div className="card stack">
        <h3>Categorias personalizadas</h3>
        <p className="tiny">
          Crie fontes de renda e despesas do seu jeito — {categoryExamples(state.settings)}.
          Arquivar uma categoria só a esconde dos seletores: os lançamentos antigos continuam intactos.
        </p>
        <div className="row">
          <input className="input" placeholder="Nome da categoria" value={newCat} onChange={e => setNewCat(e.target.value)} />
          <Avatar name={newCat}/></div><div><Picker label="Tipo de categoria" value={newCatType} onChange={v=>setNewCatType(v==='income'?'income':'expense')} options={[{value:'expense',label:'Despesa'},{value:'income',label:'Receita'}]}/>
        </div>
        {negocio && (
          <div className="field">
            <span>{newCatType === 'income' ? 'Esse dinheiro é do salão?' : 'Esse gasto é do salão?'}</span>
            <ChipRow label="Conta no salão" wrap>
              {(newCatType === 'income' ? SALAO_ENTRADA : SALAO_SAIDA).map(([v, rotulo]) => (
                <Chip key={v} selected={newCatSalon === v} onClick={() => setNewCatSalon(v)}>{rotulo}</Chip>
              ))}
            </ChipRow>
            <span className="tiny">{newCatType === 'income' ? 'Atendimento aparece no "Fiz um atendimento" e soma em "Este mês no salão".' : 'Gasto do salão desconta do lucro do salão.'}</span>
          </div>
        )}
        <button className="btn btn-soft btn-sm" disabled={!newCat.trim()} onClick={() => {
          const salon = negocio ? (newCatSalon === 'pessoal' ? 'none' : newCatSalon) as Category['salon'] : undefined
          dispatch({ type: 'addCategory', c: { id: uid(), name: newCat.trim(), type: newCatType, icon: '🏷️', custom: true, ...(salon ? { salon } : {}) } })
          setNewCat(''); toast({ text: 'Categoria criada.' })
        }}>Adicionar categoria</button>

        {state.categories.filter(c => c.custom).length > 0 && (
          <div className="stack" style={{ marginTop: 6, gap: 2 }}>
            {state.categories.filter(c => c.custom).map(c => (
              <div key={c.id} className="spread" style={{ padding: '4px 0' }}>
                <span className="small" style={{ opacity: c.archived ? 0.5 : 1 }}>
                  <Avatar name={c.name}/> {c.name} <span className="tiny">({c.type === 'income' ? 'entrada' : 'despesa'}{c.archived ? ' · arquivada' : ''})</span>
                </span>
                <span className="row" style={{ gap: 12 }}>
                  {negocio && !c.archived && (
                    <button className="link tiny" onClick={() => {
                      const opcoes = (c.type === 'income' ? SALAO_ENTRADA : SALAO_SAIDA).map(([v]) => v)
                      const atual = !c.salon || c.salon === 'none' ? 'pessoal' : c.salon
                      const prox = opcoes[(opcoes.indexOf(atual) + 1) % opcoes.length]
                      dispatch({ type: 'updateCategory', id: c.id, patch: { salon: (prox === 'pessoal' ? 'none' : prox) as Category['salon'] } })
                    }}>{rotuloSalao(c)}</button>
                  )}
                  <button className="link tiny" onClick={() => dispatch({ type: 'archiveCategory', id: c.id, archived: !c.archived })}>
                    {c.archived ? 'Reativar' : 'Arquivar'}
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* RITMO EXIBIDO NAS METAS (itens 36 e 37) — preferência visual dos
          objetivos de compra. Não muda a frequência das contas recorrentes.
        */}
      {!simples && <div className="card stack">
        <h3>Ritmo exibido no app</h3>
        <p className="tiny">
          {businessMode ? "Essa opção muda o ritmo dos objetivos de compra. A meta de lucro continua mensal." :
            "A opção escolhida aqui será refletida na tela inicial e nas metas. Ela muda o período exibido, não transforma previsões em movimentações realizadas."}
        </p>
        <div className="chips">
          {(['daily', 'weekly', 'monthly'] as GoalCadence[]).map(c => (
            <button key={c} className={`chip ${goalCadenceOf(s) === c ? 'active' : ''}`}
              onClick={() => dispatch({ type: 'settings', patch: { goalCadence: c } })}>
              {GOAL_CADENCE_LABEL[c]}
            </button>
          ))}
        </div>
      </div>}

      <div className="card stack">
        <h3>Notificações</h3>
        <div className="spread">
          <span className="small">{simples ? 'Avisos na tela inicial' : 'Alertas inteligentes na Home'}</span>
          <button className={`chip ${s.notifications ? 'active' : ''}`} onClick={() => dispatch({ type: 'settings', patch: { notifications: !s.notifications } })}>
            {s.notifications ? 'Ativados' : 'Desativados'}
          </button>
        </div>
      </div>

      {/* PRIVACIDADE E IA (14.11) */}
      <div className="card stack" id="secao-privacidade">
        <h3>{simples ? 'Privacidade' : 'Privacidade e uso da IA'}</h3>
        {simples && <p className="small">Seus dados ficam só neste aparelho. O assistente responde quase tudo aqui mesmo, sem internet.</p>}
        <details open={!simples}>
        {simples && <summary className="small">Saiba o que sai do aparelho</summary>}
        <p className="tiny">
          <strong>Armazenados no seu aparelho:</strong> suas movimentações, contas, metas, categorias,
          saldo e configurações. Você pode registrar e consultar seus dados offline.
        </p>
        <p className="tiny">
          <strong>Quando você usa o assistente:</strong> a maioria dos pedidos é respondida
          localmente, sem sair do aparelho. Quando usamos a IA remota, enviamos a mensagem atual
          (ou a parte ainda não entendida), o assunto da conversa, perfil, categorias e nomes de
          cartões e metas. Se necessário, também vão totais resumidos. O histórico de movimentações
          e o saldo em conta não fazem parte do contexto automático. Dados que você escrever na
          mensagem podem ser enviados.
        </p>
        <p className="tiny">
          As chaves de acesso à IA ficam apenas no servidor, nunca dentro do aplicativo.
        </p>
        </details>
        <div className="spread">
          <div>
            <div className="small" style={{ fontWeight: 650 }}>{simples ? 'Assistente pela internet' : 'IA remota'}</div>
            <div className="tiny">{simples ? 'Usado só para perguntas que o app não sabe responder sozinho. Desligado, o assistente continua funcionando sem internet.' : 'Desligada, o assistente continua respondendo com o cálculo local (offline).'}</div>
          </div>
          <button className={`chip ${s.remoteAi !== false ? 'active' : ''}`} onClick={() => dispatch({ type: 'settings', patch: { remoteAi: s.remoteAi === false } })}>
            {s.remoteAi !== false ? 'Ativada' : 'Desativada'}
          </button>
        </div>
      </div>

      <div className="card stack">
        <h3>{simples ? 'O assistente aprende com você' : 'Assistente adaptativo'}</h3>
        {simples && <p className="small">Ele lembra a categoria e o jeito que você escreve cada coisa. Fica só neste aparelho e nunca registra nada sem você confirmar.</p>}
        <details open={!simples}>
        {simples && <summary className="small">Saiba mais</summary>}
        <p className="tiny">
          O assistente aprende com os lançamentos que <strong>você confirma</strong> neste aparelho.
          Com isso ele sugere a categoria que você costuma usar, mantém a grafia que você já escreveu
          (para "Zé da esquina" não virar dois lugares) e avisa quando um valor foge do seu normal.
        </p>
        <p className="tiny">
          Esse aprendizado <strong>fica no seu aparelho</strong> e não é compartilhado com outras pessoas
          nem com outros clientes do app. Ele é calculado a partir do seu próprio histórico, então
          apagar ou corrigir uma movimentação muda o aprendizado junto. E ele nunca registra nada
          sozinho: toda proposta continua precisando do seu Confirmar.
        </p>
        </details>
        <div className="spread">
          <div>
            <div className="small" style={{ fontWeight: 650 }}>Aprender com meu histórico</div>
            <div className="tiny">
              Desligado, o assistente continua entendendo suas mensagens e fazendo todas as contas —
              só para de usar o seu passado para sugerir categoria e atalhos. Nada já registrado muda.
            </div>
          </div>
          <button
            className={`chip ${s.adaptiveAssistant !== false ? 'active' : ''}`}
            onClick={() => dispatch({ type: 'settings', patch: { adaptiveAssistant: s.adaptiveAssistant === false } })}
          >
            {s.adaptiveAssistant !== false ? 'Ativado' : 'Desativado'}
          </button>
        </div>
      </div>

      <div className="card stack" id="secao-backup">
        <h3>{simples ? 'Cópia de segurança e arquivos' : 'Dados, backup e exportação'}</h3>
        <div className="field"><span>Comprovante de renda: meses completos</span>
          <ChipRow label="Meses do comprovante">{[3, 6, 12].map(n => <Chip key={n} selected={reportMonths === n} onClick={() => setReportMonths(n)}>{n} meses</Chip>)}</ChipRow>
        </div>
        <p className="tiny">Seus dados ficam armazenados localmente no seu aparelho e funcionam offline. {backupStatusText(backupStatus(state))}{backupStatus(state) ? '.' : ''}</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-soft btn-sm" onClick={exportBackup}>Backup completo (JSON)</button>
          <button className="btn btn-soft btn-sm" onClick={exportCsv}>Movimentações (CSV)</button>
          <button className="btn btn-soft btn-sm" onClick={exportMonthlySummary}>Resumo do mês (CSV)</button>
          <button className="btn btn-soft btn-sm" onClick={exportIncomeReport}>Comprovante de renda (PDF)</button>
          <button className="btn btn-soft btn-sm" onClick={() => fileRef.current?.click()}>Importar backup</button>
          {lastExport && (
            <button className="btn btn-soft btn-sm"
              onClick={() => shareTextFile(lastExport.filename, lastExport.mime, lastExport.content)}>
              Enviar {lastExport.filename.endsWith('.json') ? 'backup' : 'planilha'}
            </button>
          )}
          <input ref={fileRef} type="file" accept=".json" hidden onChange={e => { if (e.target.files?.[0]) importBackup(e.target.files[0]); e.target.value = '' }} />
        </div>

        {pendingImport && (
          <div className="card" style={{ borderColor: 'var(--warning)', borderWidth: 1.5, marginTop: 4 }}>
            <h3>Como importar?</h3>
            <p className="tiny" style={{ margin: '6px 0 10px' }}>
              O arquivo tem {pendingImport.transactions?.length || 0} movimentação(ões).
              Seus dados atuais só serão apagados se você escolher "Substituir tudo".
            </p>
            <div className="suggestion-row">
              <button className="chip active" onClick={() => {
                dispatch({ type: 'mergeState', state: pendingImport })
                setPendingImport(null); toast({ text: 'Backup mesclado.' })
              }}>Mesclar</button>
              <button className="chip" onClick={() => setConfirmReplace(true)}>Substituir tudo</button>
              <button className="chip" onClick={() => setPendingImport(null)}>Cancelar</button>
            </div>
          </div>
        )}
        <div className="divider" />
        {/* Só em desenvolvimento: dados fictícios não são oferecidos ao usuário final. */}
        {import.meta.env.DEV && !state.settings.demo && state.transactions.length === 0 && (
          <button className="btn btn-soft btn-sm" onClick={() => { dispatch({ type: 'loadDemo' }); toast({ text: 'Dados de demonstração carregados.' }) }}>Carregar dados de demonstração (dev)</button>
        )}
        <button className="btn btn-danger-soft btn-sm" onClick={() => pedirApagar('registros')}>Limpar lançamentos e trabalho</button>
        <button className="btn btn-danger-soft btn-sm" onClick={() => pedirApagar('tudo')}>Apagar tudo e refazer cadastro</button>
      </div>

      {/* Confirmação própria da interface: window.confirm é bloqueado ou ignorado
          em parte dos WebViews do Android, e era por isso que o botão parecia
          não funcionar enquanto o comando pela IA funcionava (item 39). */}
      <ConfirmDialog
        open={confirmReplace}
        onClose={() => setConfirmReplace(false)}
        title="Substituir todos os dados?"
        text="Os dados atuais deste aparelho serão substituídos pelos dados do backup. Essa ação não pode ser desfeita."
        actions={[{
          label: 'Substituir pelos dados do backup',
          tone: 'danger',
          onClick: () => {
            if (!pendingImport) return
            dispatch({ type: 'hydrate', state: pendingImport })
            setPendingImport(null)
            setConfirmReplace(false)
            toast({ text: 'Backup restaurado.' })
          },
        }]}
      />
      <ConfirmDialog
        open={confirmClearActivity}
        onClose={() => setConfirmClearActivity(false)}
        title="Limpar lançamentos e trabalho?"
        text={<>{businessMode ? "Isso apaga os lançamentos, a conversa e os registros de atividade de todos os perfis. Perfil, contas, orçamentos, metas e cartões são mantidos." : "Isso apaga movimentações, abastecimentos, manutenções, km, viagens, horas e conversa. Seu perfil, veículo, contas, orçamentos, metas e cartões continuam cadastrados."}{passoDaCopia}</>}
        actions={copiaAntesDeApagar ? [{
          label: 'Limpar registros',
          tone: 'danger',
          onClick: () => {
            dispatch({ type: 'clearActivity' })
            setConfirmClearActivity(false)
            toast({ text: 'Registros limpos. Você pode recomeçar.' })
          },
        }] : [acaoDaCopia]}
      />
      <ConfirmDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Apagar todos os dados?"
        text={<>Isso apagará permanentemente movimentações, metas, contas, cartões, parcelas e configurações deste aparelho. Essa ação não pode ser desfeita.{passoDaCopia}</>}
        actions={copiaAntesDeApagar ? [{
          label: 'Apagar definitivamente',
          tone: 'danger',
          onClick: () => { setConfirmReset(false); resetAllData(dispatch) },
        }] : [acaoDaCopia]}
      />
    </div>
  )
}

function BusinessTargetField({ label, value, onSave }: { label: string; value: number; onSave: (value: number) => void }) {
  const [input, setInput] = useState(() => String(value))
  return (
    <div className="card field">
      <label htmlFor="business-profit-target">{label} (R$)</label>
      <MoneyInput id="business-profit-target" value={input} onChange={setInput} onBlur={event => {
        const amount = parseMoney(event.target.value)
        if (Number.isFinite(amount) && amount >= 0 && amount !== value) onSave(amount)
      }} />
    </div>
  )
}

/** Vazio = não informado (o campo some do estado), nunca "R$ 0,00 de renda". */
function IncomeEstimateField({ value, onSave }: { value?: number; onSave: (value: number | undefined) => void }) {
  const [text, setText] = useState(value ? String(value) : '')
  return (
    <div className="field">
      <label htmlFor="income-estimate">Quanto entra por mês, em média (R$)?</label>
      <MoneyInput id="income-estimate" value={text} onChange={setText} onBlur={e => {
        const raw = e.target.value.trim()
        if (!raw) { if (value !== undefined) onSave(undefined); return }
        const n = parseMoney(raw)
        if (Number.isFinite(n) && n > 0) { if (n !== value) onSave(n) } else setText(value ? String(value) : '')
      }} />
      <span className="tiny">Pode ser aproximado. É só para eu avisar quando uma meta não cabe no seu mês.</span>
    </div>
  )
}

function SettingsMoney({value,onSave,'aria-label':label}:{value:number;onSave:(n:number)=>void;'aria-label'?:string}) {
  const [text,setText]=useState(value?String(value):'')
  return <MoneyInput aria-label={label} value={text} onChange={setText} onBlur={e=>{const n=e.target.value.trim()?parseMoney(e.target.value):0;if(Number.isFinite(n)&&n>=0){if(n!==value)onSave(n)}else setText(String(value))}}/>
}
