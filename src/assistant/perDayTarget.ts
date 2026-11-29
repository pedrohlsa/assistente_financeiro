import type { AppState } from '../models/types'
import { occurrencesBetween } from '../services/calc'
import { isDriver } from '../services/profile'
import { addDays, fmtBRL, fromISO, parseMoney, todayISO } from '../utils/format'
import { normalizeName, weekdayName } from '../utils/text'
import { findAllDates } from './dates'
import { normalizeNumberWords } from './numbers'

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
    + `Usei ${origem}.${!motorista ? '' : cadastrada ? ' Essa conta já faz parte da meta diária.' : ' É o que precisa sobrar depois dos gastos do dia. Se esse valor não está em Planejamento, ele vem além da meta diária.'} Nada foi registrado.`
}
