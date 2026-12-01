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

const PERGUNTA_DE_CABER = /\b(?:cabe|caber|cabem|realista|realistas|viavel|viaveis|possivel|possiveis|apertad[oa]s?|distante|pesad[oa]|puxad[oa]|exagerad[oa]s?|ainda\s+da)\b|(?<!\bmais\s)\balt[oa]s?\b(?!\s+(?:de|da|do)\b)/
const ASSUNTO_META = /\b(?:meta|metas|objetivo|objetivos)\b/
// A meta mensal de guardar e a meta do dia são outra conversa.
const OUTRA_META = /\bmeta\s+(?:mensal|diaria|de\s+hoje|do\s+dia|do\s+mes|de\s+guardar|de\s+lucro)\b/
// "Dá pra juntar pra casa até 2040?": sem a palavra "meta", vale quando a
// frase cita uma meta pelo nome (conferido em `answerGoalFitQuestion`).
const DA_PRA = /\b(?:da|dara|daria)\s+para\s+(?:juntar|comprar|completar|chegar|guardar)\b/
// O ano do prazo não é valor: "até 2040" virava R$ 2.040 no simulador.
const ANO = /\b(?:ate|em|no\s+ano\s+de)\s+(?:o\s+(?:fim|final)\s+de\s+)?(20\d{2})\b(?!\s*(?:reais|real|conto|r\$|por\s+mes|mil\b|k\b))/

const semAno = (t: string) => t.replace(ANO, ' ')

export function isGoalFitQuestion(message: string): boolean {
  const t = semAno(normalizeName(message))
  if (/\d/.test(t)) return false
  return ASSUNTO_META.test(t) && PERGUNTA_DE_CABER.test(t) && !OUTRA_META.test(t)
}

function nomeNaFrase(g: FinancialGoal, t: string, palavra?: string): boolean {
  const n = normalizeName(g.name)
  if (!n) return false
  return new RegExp(`(?<![\\wÀ-ÿ])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\wÀ-ÿ])`).test(t)
    || (!!palavra && n.split(' ').includes(palavra))
}

/** A palavra que nomeia a meta em "a meta do carro", "meta da viagem". */
function palavraDaMeta(t: string): string | undefined {
  const m = t.match(/\b(?:meta|objetivo)\s+(?:d[oa]s?|de|para\s+(?:o|a)?)\s*([a-z0-9]{3,})\b/)
  return m && !/^(?:mes|dia|hoje|guardar|lucro)$/.test(m[1]) ? m[1] : undefined
}

function linha(g: FinancialGoal, f: GoalFeasibility, sozinha: boolean): string {
  const sujeito = sozinha ? `a meta ${g.name}` : g.name
  if (f.overdue) {
    const passou = `O prazo d${sozinha ? 'a meta' : 'e'} ${g.name} era ${monthYearLabel(f.deadline)} e já passou: faltam ${fmtBRL(f.remaining, 0)}`
    return f.suggestedDeadline ? `${passou}. Guardando até 30% do que você recebe, dá para chegar em ${monthYearLabel(f.suggestedDeadline)}.` : `${passou}.`
  }
  const ritmo = `pede ${fmtBRL(f.monthlyPace, 0)} por mês até ${monthYearLabel(f.deadline)}`
  if (f.level === 'unknown') return `${sujeito} ${ritmo}`
  const parte = `${sujeito} ${ritmo}, ${shareText(f)}`
  const sugestao = f.suggestedDeadline ? ` Estendendo o prazo para ${monthYearLabel(f.suggestedDeadline)}, fica perto de 30%.` : ''
  const manteve = f.kept ? ' Você escolheu manter assim.' : ''
  if (f.level === 'far') return `Não: ${parte}. É bem distante da sua realidade.${sugestao}${manteve}`
  if (f.level === 'tight') return `Sim, mas o mês fica apertado: ${parte}.${sugestao}${manteve}`
  return `Sim: ${parte}.`
}

/**
 * A resposta de uma linha para UMA meta, quando a renda é conhecida — o que o
 * plano de guardar ("vou conseguir comprar a casa?") usa sem mês completo de
 * sobra para comparar. `undefined` para motorista, sem prazo ou sem renda.
 */
export function goalFitSentence(state: AppState, goal: FinancialGoal, today?: string): string | undefined {
  const f = goalFeasibility(state, goal, today)
  if (!f || f.level === 'unknown') return undefined
  return linha(goal, f, true)
}

/**
 * A ÚNICA meta em andamento que a frase cita pelo nome ("pra meta casa", "a
 * meta da viagem cabe?"). Duas citadas, nenhuma ou motorista: `undefined` —
 * "essa meta" depois disso não tem a quem se referir com certeza.
 */
export function goalNamedIn(state: AppState, message: string): FinancialGoal | undefined {
  if (isDriver(state.settings)) return undefined
  const t = semAno(normalizeName(message))
  if (!/\b(?:meta|objetivo)\b/.test(t) && !DA_PRA.test(t)) return undefined
  const palavra = palavraDaMeta(t)
  const citadas = state.goals.filter(g => !g.done && g.target - g.saved > 0 && nomeNaFrase(g, t, palavra))
  return citadas.length === 1 ? citadas[0] : undefined
}

// "Essa meta", "a meta", "minha meta" — no singular e sem nome. "Minhas metas"
// continua falando de todas.
const META_NO_SINGULAR = /\b(?:ess|est|dess|dest)a\s+meta\b|\b(?:a|minha)\s+meta\b(?!\s+(?:d[oa]s?|de|para)\b)/

// "Essa meta", "dessa meta", "nessa meta" — no singular, sem qualificador
// ("essa meta mensal" e "essa meta de 5000" são outra conversa).
const DEITICO = /(?<![\p{L}\d])([dn])?(?:essa|esta)\s+meta(?![\p{L}\d])(?!\s+(?:mensal|di[aá]ria|de\s+hoje|do\s+dia|do\s+m[eê]s|de\s+guardar|de\s+lucro|d[oa]s?|de)(?![\p{L}\d]))/giu

/**
 * Troca "essa meta" pelo NOME da meta a que ela se refere, para todo caminho
 * do roteador (plano de guardar, progresso, depósito, pergunta de caber) ler
 * a mesma coisa. A referência é a meta da conversa; sem conversa, a única meta
 * em andamento. Se a meta da conversa não está salva (proposta ainda na tela,
 * ou cancelada), não há troca: escolher outra seria falar de uma meta que o
 * usuário não citou. Sem referência, vira "a meta" genérica e o caminho de
 * cada pergunta pergunta qual.
 */
export function resolveGoalReference(state: AppState, message: string, focusGoal?: string): string {
  if (isDriver(state.settings)) return message
  DEITICO.lastIndex = 0
  if (!DEITICO.test(message)) return message
  const ativas = state.goals.filter(g => !g.done && g.target - g.saved > 0)
  const alvo = focusGoal
    ? ativas.find(g => normalizeName(g.name) === normalizeName(focusGoal))
    : ativas.length === 1 ? ativas[0] : undefined
  if (focusGoal && !alvo) return message
  return message.replace(DEITICO, (_m, p?: string) => `${p ? `${p.toLowerCase()}a` : 'a'} meta${alvo ? ` ${alvo.name}` : ''}`)
}

const CONVITE = 'Para comparar, eu preciso saber quanto entra por mês: informe em Mais → Configurações ("Quanto entra por mês, em média") ou registre suas entradas por dois meses completos.'

/** `focusGoal`: a meta da conversa (`goalInFocus`), que "essa meta" quer dizer. */
export function answerGoalFitQuestion(state: AppState, message: string, today?: string, focusGoal?: string): string | undefined {
  if (isDriver(state.settings)) return undefined
  const bruto = normalizeName(message)
  const t = semAno(bruto)
  const ativas = state.goals.filter(g => !g.done && g.target - g.saved > 0)
  const porNome = !ASSUNTO_META.test(t) && DA_PRA.test(t) && !/\d/.test(t) && ativas.some(g => nomeNaFrase(g, t))
  if (!porNome && !isGoalFitQuestion(message)) return undefined
  if (!ativas.length) return 'Você ainda não tem meta em andamento. Crie uma em Metas com valor e prazo, e eu digo se ela cabe no seu mês. Nada foi registrado.'
  const palavra = palavraDaMeta(t)
  const nomeada = ativas.filter(g => nomeNaFrase(g, t, palavra))
  // "A meta do carro cabe?" sem meta Carro: responder pela Casa seria falar de
  // outra coisa como se fosse a pedida.
  if (!nomeada.length && palavra && !/^(?:minha|minhas|sua|essa|esta|nossa)$/.test(palavra)) {
    return `Não encontrei a meta ${palavra}. Suas metas em andamento: ${ativas.map(g => g.name).join(', ')}. Nada foi registrado.`
  }
  const emFoco = !nomeada.length && ativas.length > 1 && focusGoal && META_NO_SINGULAR.test(t) && !/\bmetas\b/.test(t)
    ? ativas.filter(g => normalizeName(g.name) === normalizeName(focusGoal)) : []
  const alvo = nomeada.length ? nomeada : emFoco.length === 1 ? emFoco : ativas
  // Um ano diferente do prazo da meta é hipótese sobre outro prazo.
  const ano = bruto.match(ANO)?.[1]
  const hipotese = alvo.length === 1 && ano && alvo[0].deadline && alvo[0].deadline.slice(0, 4) !== ano
    ? { ...alvo[0], deadline: `${ano}-12-31`, paceKeptAt: undefined } : undefined
  const avaliadas = (hipotese ? [hipotese] : alvo).map(g => ({ g, f: goalFeasibility(state, g, today) }))
  const comPrazo = avaliadas.filter((x): x is { g: FinancialGoal; f: GoalFeasibility } => !!x.f)
  if (!comPrazo.length) {
    const nomes = alvo.map(g => g.name).join(', ')
    return `Sem prazo, não há um valor por mês para comparar com o que você recebe (${nomes}). Defina um prazo em Metas e eu faço a conta. Nada foi registrado.`
  }
  const prefixo = hipotese ? `Com prazo em dezembro de ${ano} (a meta está para ${monthYearLabel(alvo[0].deadline!)}): ` : ''
  const comPrefixo = (texto: string) => prefixo ? prefixo + texto.charAt(0).toLowerCase() + texto.slice(1) : texto
  const desconhecida = comPrazo[0].f.level === 'unknown'
  if (desconhecida) {
    const ritmos = comPrazo.map(x => linha(x.g, x.f, comPrazo.length === 1))
    const inicio = comPrazo.length === 1
      ? (comPrazo[0].f.overdue ? ritmos[0] : `Ainda não sei: ${ritmos[0]}.`)
      : `Ainda não sei. ${ritmos.map(r => r.charAt(0).toUpperCase() + r.slice(1).replace(/\.$/, '')).join('; ')}.`
    return `${comPrefixo(inicio)} ${CONVITE} Nada foi registrado.`
  }
  if (comPrazo.length === 1) return `${comPrefixo(linha(comPrazo[0].g, comPrazo[0].f, true))} Nada foi registrado.`
  const algumaLonge = comPrazo.some(x => x.f.level === 'far' || x.f.overdue)
  const algumaAperta = comPrazo.some(x => x.f.level === 'tight')
  const resumo = algumaLonge ? 'Nem todas cabem.' : algumaAperta ? 'Sim, mas o mês fica apertado.' : 'Sim, todas cabem.'
  const somaRitmo = comPrazo.filter(x => !x.f.overdue).reduce((a, x) => a + x.f.monthlyPace, 0)
  const renda = comPrazo[0].f.income
  const juntas = renda.source !== 'unknown' && somaRitmo / renda.monthly > 0.3
    ? ` Juntas, as metas no prazo pedem ${fmtBRL(somaRitmo, 0)} por mês, cerca de ${Math.round(somaRitmo / renda.monthly * 100)}% do que você recebe.`
    : ''
  return `${resumo}\n\n${comPrazo.map(x => `• ${linha(x.g, x.f, false)}`).join('\n')}${juntas ? `\n\n${juntas.trim()}` : ''}\n\nNada foi registrado.`
}
