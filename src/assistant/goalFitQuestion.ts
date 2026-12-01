import type { AppState, FinancialGoal } from '../models/types'
import { normalizeName } from '../utils/text'
import { fmtBRL } from '../utils/format'
import { isDriver } from '../services/profile'
import { goalFeasibility, monthYearLabel, shareText, type GoalFeasibility } from '../services/goalFeasibility'

// "Essa meta cabe no meu mês?" é pergunta de sim ou não (regra 57) sobre a
// meta de COMPRA com prazo, respondida pelo mesmo cálculo do card de Metas
// (`goalFeasibility`) — dois números diferentes para a mesma meta seriam a
// regra 58 de novo. Local sempre: nada é registrado e nada vai ao remoto.
// Motorista fica de fora (regra 2): a frase segue o caminho de antes.

const PERGUNTA_DE_CABER = /\b(?:cabe|caber|cabem|realista|realistas|viavel|viaveis|apertad[oa]s?|distante|pesad[oa]|puxad[oa])\b/
const ASSUNTO_META = /\b(?:meta|metas|objetivo|objetivos)\b/
// A meta mensal de guardar e a meta do dia são outra conversa.
const OUTRA_META = /\bmeta\s+(?:mensal|diaria|de\s+hoje|do\s+dia|do\s+mes|de\s+guardar|de\s+lucro)\b/

export function isGoalFitQuestion(message: string): boolean {
  const t = normalizeName(message)
  if (/\d/.test(t)) return false
  return ASSUNTO_META.test(t) && PERGUNTA_DE_CABER.test(t) && !OUTRA_META.test(t)
}

function linha(g: FinancialGoal, f: GoalFeasibility, sozinha: boolean): string {
  const ritmo = `pede ${fmtBRL(f.monthlyPace, 0)} por mês até ${monthYearLabel(g.deadline!)}`
  const sujeito = sozinha ? `a meta ${g.name}` : g.name
  if (f.level === 'unknown') return `${sujeito} ${ritmo}`
  const parte = `${sujeito} ${ritmo}, ${shareText(f)}`
  const sugestao = f.suggestedDeadline ? ` Estendendo o prazo para ${monthYearLabel(f.suggestedDeadline)}, fica perto de 30%.` : ''
  const manteve = f.kept ? ' Você escolheu manter assim.' : ''
  if (f.level === 'far') return `Não: ${parte}. É bem distante da sua realidade.${sugestao}${manteve}`
  if (f.level === 'tight') return `Sim, mas o mês fica apertado: ${parte}.${sugestao}${manteve}`
  return `Sim: ${parte}.`
}

const CONVITE = 'Para comparar, eu preciso saber quanto entra por mês: informe em Mais → Configurações ("Quanto entra por mês, em média") ou registre suas entradas por dois meses completos.'

export function answerGoalFitQuestion(state: AppState, message: string, today?: string): string | undefined {
  if (!isGoalFitQuestion(message)) return undefined
  if (isDriver(state.settings)) return undefined
  const ativas = state.goals.filter(g => !g.done && g.target - g.saved > 0)
  if (!ativas.length) return 'Você ainda não tem meta em andamento. Crie uma em Metas com valor e prazo, e eu digo se ela cabe no seu mês. Nada foi registrado.'
  const t = normalizeName(message)
  const nomeada = ativas.filter(g => normalizeName(g.name) && t.includes(normalizeName(g.name)))
  const alvo = nomeada.length ? nomeada : ativas
  const avaliadas = alvo.map(g => ({ g, f: goalFeasibility(state, g, today) }))
  const comPrazo = avaliadas.filter((x): x is { g: FinancialGoal; f: GoalFeasibility } => !!x.f)
  if (!comPrazo.length) {
    const nomes = alvo.map(g => g.name).join(', ')
    return `Sem prazo, não há um valor por mês para comparar com o que você recebe (${nomes}). Defina um prazo em Metas e eu faço a conta. Nada foi registrado.`
  }
  const desconhecida = comPrazo[0].f.level === 'unknown'
  if (desconhecida) {
    const ritmos = comPrazo.map(x => linha(x.g, x.f, comPrazo.length === 1))
    const inicio = comPrazo.length === 1 ? `Ainda não sei: ${ritmos[0]}.` : `Ainda não sei. ${ritmos.map(r => r.charAt(0).toUpperCase() + r.slice(1)).join('; ')}.`
    return `${inicio} ${CONVITE} Nada foi registrado.`
  }
  if (comPrazo.length === 1) return `${linha(comPrazo[0].g, comPrazo[0].f, true)} Nada foi registrado.`
  const algumaLonge = comPrazo.some(x => x.f.level === 'far')
  const algumaAperta = comPrazo.some(x => x.f.level === 'tight')
  const resumo = algumaLonge ? 'Nem todas cabem.' : algumaAperta ? 'Sim, mas o mês fica apertado.' : 'Sim, todas cabem.'
  const somaRitmo = comPrazo.reduce((a, x) => a + x.f.monthlyPace, 0)
  const renda = comPrazo[0].f.income
  const juntas = renda.source !== 'unknown' && somaRitmo / renda.monthly > 0.3
    ? ` Juntas, pedem ${fmtBRL(somaRitmo, 0)} por mês, cerca de ${Math.round(somaRitmo / renda.monthly * 100)}% do que você recebe.`
    : ''
  return `${resumo}\n\n${comPrazo.map(x => `• ${linha(x.g, x.f, false)}`).join('\n')}${juntas ? `\n\n${juntas.trim()}` : ''}\n\nNada foi registrado.`
}
