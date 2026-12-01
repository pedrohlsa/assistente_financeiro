import type { AppState } from '../models/types'
import { cashObligationsUntil, dailyGoal, occurrencesBetween } from '../services/calc'
import { isDriver } from '../services/profile'
import { addDays, fmtBRL, fmtNum, fromISO, parseMoney, todayISO } from '../utils/format'
import { normalizeName, sentenceCase, weekdayName } from '../utils/text'
import { brDate, findAllDates, findDate } from './dates'
import { normalizeNumberWords } from './numbers'
import { normalizeQuery } from './query/parse'

/**
 * "Quanto preciso fazer por dia pra pagar 550 até sexta?", "preciso juntar 550
 * até sexta, quanto por dia?": conta com os números da frase (regra 66), e
 * nunca registro (regra 33a). Antes, a primeira perguntava se os R$ 550 foram
 * recebidos ou pagos, e a segunda criava uma meta chamada "Objetivo".
 */
const PEDE_POR_DIA = /\bquanto\s+(?:eu\s+)?(?:preciso|tenho\s+que|devo|teria\s+que)\s+(?:fazer|tirar|ganhar|juntar|rodar|faturar|separar|guardar|levantar)\s+(?:por|ao|a\s+cada|todo)\s+dia\b|\bpreciso\s+(?:juntar|fazer|tirar|pagar|guardar|separar|levantar)\s+(?:r\$\s*)?\d[^?]*\bquanto\s+(?:por|ao)\s+dia\b|\bquanto\s+(?:por|ao)\s+dia\s+(?:pra|para)\s+(?:juntar|pagar|guardar|separar|fazer)\b/
const DIAS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado']

export function readPerDayTarget(message: string): boolean {
  return PEDE_POR_DIA.test(normalizeName(message))
}

function prazo(texto: string, today: string): { date: string; label: string } | undefined {
  if (/\bate\s+o\s+(?:fim|final)\s+do\s+mes\b/.test(texto)) {
    const d = fromISO(today)
    const fim = new Date(d.getFullYear(), d.getMonth() + 1, 0)
    return { date: addDays(today, fim.getDate() - d.getDate()), label: 'o fim do mês' }
  }
  // "Até SEXTA" é a próxima sexta (hoje, se hoje for sexta): o leitor de datas
  // de registro devolve a sexta passada, porque registro é do passado.
  const dia = texto.match(/\bate\s+(?:a\s+|o\s+)?(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:-feira)?\b/)
  if (dia) {
    const alvo = DIAS.indexOf(dia[1])
    const hoje = fromISO(today).getDay()
    const date = addDays(today, (alvo - hoje + 7) % 7)
    return { date, label: `${weekdayName(alvo).toLowerCase()}, ${fromISO(date).toLocaleDateString('pt-BR')}` }
  }
  const futura = findAllDates(texto, today).find(d => d.kind === 'future' || (d.kind === 'date' && d.date >= today))
  return futura && 'date' in futura ? { date: futura.date, label: futura.label } : undefined
}

export function answerPerDayTarget(s: AppState, message: string, today = todayISO()): string | undefined {
  const texto = normalizeName(normalizeNumberWords(message).text)
  if (!PEDE_POR_DIA.test(texto)) return undefined
  let limite = prazo(texto, today)
  // O valor é o número que não faz parte da data: "até dia 5" não é dinheiro.
  const semDatas = findAllDates(texto, today).reduceRight((t, d) => t.slice(0, d.start) + t.slice(d.end), texto)
  const valorDito = semDatas.match(/(?:r\$\s*)?(\d+(?:[.,]\d+)*)(?!\s*(?:dias?|km|horas?|h\b|%))/)
  let valor = valorDito ? parseMoney(valorDito[1]) : NaN
  let origem = 'o valor que você disse'
  let cadastrada = false
  // "Pra pagar AS CONTAS": o total do que vence até o prazo (ou o fim do mês),
  // pela mesma fonte da resposta "o que vence" (regra 58).
  if (!(valor > 0) && /\b(?:as|minhas|todas\s+as)\s+contas\b/.test(texto)) {
    const d = fromISO(today)
    const ate = limite?.date || addDays(today, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate())
    const contas = cashObligationsUntil(s, ate, today).filter(o => !o.unconfirmed)
    const total = Math.round(contas.reduce((a, o) => a + o.amount, 0) * 100) / 100
    if (!(total > 0)) return `Nada cadastrado vence até ${fromISO(ate).toLocaleDateString('pt-BR')}, então não há conta para dividir. Nada foi registrado.`
    valor = total
    origem = `o total das ${contas.length} ${contas.length === 1 ? 'conta' : 'contas'} que vencem até ${fromISO(ate).toLocaleDateString('pt-BR')} em Planejamento, cartões e parcelas`
    cadastrada = true
    limite = limite || { date: ate, label: fromISO(ate).toLocaleDateString('pt-BR') }
  }
  if (!(valor > 0)) {
    // Sem valor na frase: uma conta cadastrada com o nome citado responde.
    const conta = s.recurring.find(r => r.kind !== 'income' && r.active !== false && texto.includes(normalizeName(r.name)))
    const proxima = conta ? occurrencesBetween(conta, today, addDays(today, 62), today)[0] : undefined
    if (!conta || !proxima) {
      // "Pra fechar o mês", "pra bater a meta": quem responde é a meta do mês.
      if (!/\b(?:pra|para)\s+(?:pagar|quitar|juntar|guardar|separar|cobrir)\b/.test(texto)) return undefined
      return 'Quanto é esse valor? Diga, por exemplo, "quanto preciso fazer por dia pra pagar 550 até sexta?", que eu faço a conta. Nada foi registrado.'
    }
    valor = conta.amount
    origem = `o valor cadastrado de ${conta.name} em Planejamento`
    cadastrada = true
    limite = limite || { date: proxima, label: `o vencimento, ${fromISO(proxima).toLocaleDateString('pt-BR')}` }
  }
  let semPrazo = false
  if (!limite) {
    const d = fromISO(today)
    const fim = new Date(d.getFullYear(), d.getMonth() + 1, 0)
    limite = { date: addDays(today, fim.getDate() - d.getDate()), label: 'o fim do mês' }
    semPrazo = true
  }
  const motorista = isDriver(s.settings)
  let dias = 0
  for (let d = today; d <= limite.date; d = addDays(d, 1)) {
    if (!motorista || s.settings.workDays.includes(fromISO(d).getDay())) dias++
  }
  if (!dias) {
    return `Até ${limite.label} não há ${motorista ? 'dia de trabalho' : 'dia'} pela frente para dividir os ${fmtBRL(valor)}. Nada foi registrado.`
  }
  const contaHoje = !motorista || s.settings.workDays.includes(fromISO(today).getDay())
  const porDia = Math.ceil((valor / dias) * 100) / 100
  const unidade = motorista ? (dias === 1 ? 'dia de trabalho' : 'dias de trabalho') : (dias === 1 ? 'dia' : 'dias')
  return `${fmtBRL(porDia)} por dia: são ${fmtBRL(valor)} em ${dias} ${unidade} até ${limite.label}${contaHoje ? ', contando hoje' : ''}.\n\n`
    + (semPrazo ? 'Você não disse até quando, então contei até o fim do mês. Com outro prazo, diga "até sexta" ou "até dia 10". ' : '')
    + `Usei ${origem}.${!motorista ? '' : cadastrada ? (/^o total das/.test(origem) ? ' Essas contas já fazem parte da meta diária.' : ' Essa conta já faz parte da meta diária.') : ' É o que precisa sobrar depois dos gastos do dia. Se esse valor não está em Planejamento, ele vem além da meta diária.'} Nada foi registrado.`
}

/**
 * "Se eu fizer 312,45 POR DIA, quanto faço no mês?": projeção com o valor da
 * frase (regra 66). Perguntava se os R$ 312,45 foram ganho ou gasto. No
 * motorista, o mês conta os dias de trabalho configurados; nos outros perfis,
 * os dias corridos.
 */
const PROJECAO = /^(?:e\s+)?se\s+(?:eu\s+)?(?:fizer|fazer|faturar|tirar|ganhar|conseguir|gastar)\s+(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*reais)?\s+(?:por|ao|todo|cada)\s+dia\b[^?]*\b(?:quanto|qto|qnto)\b[^?]*\b(mes|semana)\b/

export function answerPerDayProjection(s: AppState, message: string, today = todayISO()): string | undefined {
  const t = normalizeName(normalizeNumberWords(message).text)
  const m = t.match(PROJECAO)
  if (!m) return undefined
  const porDia = parseMoney(m[1])
  if (!(porDia > 0)) return undefined
  const motorista = isDriver(s.settings)
  const gasto = /\bse\s+(?:eu\s+)?gastar\b/.test(t)
  const contar = (de: string, ate: string) => {
    let n = 0
    for (let d = de; d <= ate; d = addDays(d, 1)) if (!motorista || s.settings.workDays.includes(fromISO(d).getDay())) n++
    return n
  }
  const d = fromISO(today)
  const [de, ate, nome] = m[2] === 'semana'
    ? [today, addDays(today, 6), 'na semana']
    : [addDays(today, 1 - d.getDate()), addDays(today, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate()), 'no mês']
  const dias = contar(de, ate)
  const unidade = motorista && !gasto ? (dias === 1 ? 'dia de trabalho' : 'dias de trabalho') : (dias === 1 ? 'dia' : 'dias')
  const verbo = gasto ? 'saem' : 'são'
  return `${fmtBRL(porDia * dias)} ${nome}: ${verbo} ${fmtBRL(porDia)} por dia em ${dias} ${unidade}.\n\nConta feita com o valor da sua frase. Simulação — nada foi registrado.`
}

const FUTURE_GOAL_DAY = /\b(?:depois\s+de\s+)?amanha\b/
const NEED_TO_EARN = String.raw`(?:preciso|tenho que|devo) (?:fazer|ganhar|faturar|tirar|lucrar)`
const ASK_WHAT_TO_EARN = new RegExp(String.raw`^(?:quanto(?: que)? (?:eu )?${NEED_TO_EARN}|(?:eu )?${NEED_TO_EARN} quanto)(?: (?:pra|para) (?:bater|fechar|atingir) (?:a )?meta)?$`)
const ASK_DAILY_GOAL = /^(?:qual (?:e )?(?:a )?(?:minha )?meta(?: diaria)?|quanto (?:ainda )?falta (?:pra|para) (?:(?:bater|fechar|atingir) )?(?:a )?meta)$/

export function answerFutureDailyGoal(s: AppState, message: string, today: string): string | undefined {
  if (!isDriver(s.settings)) return undefined
  const text = normalizeQuery(message).replace(/[.!?]+$/, '').replace(/^e\s+/, '').trim()
  const when = FUTURE_GOAL_DAY.exec(text)
  if (!when) return undefined

  const before = text.slice(0, when.index).replace(/(?:\s|^)(?:de|pra|para)\s*$/, '')
  const after = text.slice(when.index + when[0].length)
  const question = `${before} ${after}`.replace(/[, ]+/g, ' ').trim()
  if (!ASK_DAILY_GOAL.test(question) && !ASK_WHAT_TO_EARN.test(question)) return undefined
  const day = findDate(when[0], today)
  if (day?.kind !== 'future') return undefined

  const label = `${day.label} (${brDate(day.date)})`
  if (!s.settings.workDays.includes(fromISO(day.date).getDay())) {
    return `${sentenceCase(label)} está fora dos seus dias de trabalho configurados.`
  }
  const target = dailyGoal(s, day.date).total
  if (!(target > 0) || !Number.isFinite(target)) {
    return `Você ainda não tem meta diária para ${label}. Ela depende do objetivo de lucro do mês e das contas cadastradas.`
  }
  const gross = /\bfaturar\b/.test(question) ? ' Para estimar o faturamento necessário, some os gastos que espera ter no dia.' : ''
  return `Para ${label}, a meta estimada é ${fmtBRL(target)} de lucro, depois das despesas. Usei as contas, metas e déficits cadastrados agora. O valor pode mudar até lá.${gross}`
}

/**
 * "Minha meta é 250,50 por dia": meta não é lançamento. Perguntava se os
 * R$ 250,50 foram ganho ou gasto. A meta diária do motorista é calculada
 * (`dailyGoal`), e o jeito de mudá-la é o objetivo de lucro do mês.
 */
export function answerStatedDailyGoal(s: AppState, message: string): string | undefined {
  const t = normalizeName(normalizeNumberWords(message).text)
  if (!/^(?:e\s+)?(?:a\s+)?minha\s+meta\s+(?:diaria\s+)?(?:e|eh|sera|vai\s+ser|agora\s+e|passa\s+a\s+ser)\s+(?:de\s+)?(?:r\$\s*)?\d/.test(t)) return undefined
  if (!/\b(?:por|ao|todo|cada)\s+dia\b|\bdiaria\b/.test(t)) return undefined
  if (!isDriver(s.settings)) return undefined
  const atual = dailyGoal(s).total
  return 'Meta não é lançamento: não registrei nada.\n\n'
    + `A meta diária é calculada pelo app a partir do objetivo de lucro do mês, das contas e das metas${atual > 0 ? `; hoje ela está em ${fmtBRL(atual)}` : ''}. `
    + 'Para mudar, ajuste o objetivo de lucro do mês em Configurações.'
}

/**
 * "O seguro do carro VENCE DIA 15, 230": conta que vai vencer, dita como
 * afirmação. Era lida como pergunta ("Nada cadastrado vence até 15/12"). Não é
 * pagamento (regra 69) nem pergunta: o lugar dela é o Planejamento.
 */
export function answerBillDueStatement(s: AppState, message: string): string | undefined {
  if (/\?/.test(message)) return undefined
  const t = normalizeName(normalizeNumberWords(message).text).replace(/[.!]+$/, '').trim()
  if (/\b(?:paguei|pago|quitei|gastei|vou\s+pagar)\b/.test(t)) return undefined
  const m = t.match(/^(?:(?:o|a|meu|minha)\s+)?([a-z][a-z ]{2,30}?)\s+vence\s+(?:no\s+|todo\s+)?dia\s+(\d{1,2})\s*(?:,|e|-)?\s*(?:(?:e|eh|de|no\s+valor\s+de|fica|da)\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais)?$/)
    || t.match(/^(?:(?:o|a|meu|minha)\s+)?([a-z][a-z ]{2,30}?)\s+(?:de\s+)?(?:r\$\s*)?(\d+(?:[.,]\d+)?)\s*(?:reais)?\s+vence\s+(?:no\s+|todo\s+)?dia\s+(\d{1,2})$/)
  if (!m) return undefined
  const valorPrimeiro = /^\d/.test(m[2]) && !/vence/.test(t.slice(0, t.indexOf(m[2])))
  const [dia, valorTxt] = valorPrimeiro ? [m[3], m[2]] : [m[2], m[3]]
  const valor = parseMoney(valorTxt)
  if (!(valor > 0) || Number(dia) < 1 || Number(dia) > 31) return undefined
  const nome = m[1].trim()
  const cadastrada = s.recurring.find(r => r.kind !== 'income' && r.active !== false && normalizeName(r.name) === normalizeName(nome))
  // Seguro, IPVA e licenciamento do motorista têm lugar próprio, com aviso e
  // franquia; conta fixa de casa continua no Planejamento.
  const documentoDoCarro = isDriver(s.settings) && /\b(?:seguro|ipva|licenciamento)\b/.test(normalizeName(nome))
  return `Entendi: ${nome} de ${fmtBRL(valor)} vence dia ${Number(dia)}. Não registrei nada, porque ainda não foi pago.\n\n`
    + (cadastrada
      ? `Essa conta já está no seu Planejamento (${fmtBRL(cadastrada.amount)} cadastrados). Quando pagar, diga "paguei ${nome}" que eu confirmo o vencimento.`
      : `${documentoDoCarro ? 'Anote em Meu veículo → Documentos e seguros' : 'Cadastre em Planejamento'}, com o valor e o dia, para eu avisar antes de vencer. Quando pagar, diga "paguei ${fmtNum(valor, valor % 1 ? 2 : 0)} de ${nome}" que eu lanço.`)
}
