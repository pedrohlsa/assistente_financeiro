// "O salário já caiu?", "a Casa 2 já pagou?", "recebi da Casa 1 esse mês?".
//
// A pergunta é se um dinheiro CHEGOU — e o app só sabe o que foi registrado.
// Antes, "caiu" era lido como comparação ("o gasto caiu?") e a resposta era
// "Não, subiu. Total gasto este mês…", e "já pagou?" ia para a ajuda genérica.
//
// Regras desta resposta:
// - O alvo é RECONHECIDO, nunca adivinhado: uma origem que já aparece nos
//   lançamentos (mesmo texto, sem aproximação — regra 41), uma entrada prevista
//   pelo nome, ou a categoria de receita dita na frase. Sem alvo, não responde.
// - Fala em "registrado", porque o app não vê o banco.
// - Previsão continua previsão (regra 18): o que está cadastrado e não foi
//   confirmado aparece como previsto, nunca como recebido.

import type { AppState, RecurringExpense, Transaction } from '../models/types'
import { guessCategory } from '../data/categories'
import { occurrenceAmount, occurrencesBetween, recurringActiveOn, recurringOccurrenceState } from '../services/calc'
import { addDays, fmtBRL, todayISO } from '../utils/format'
import { normalizeName, sentenceCase } from '../utils/text'
import { brDate } from './dates'
import { wordsToNumber } from './numbers'

const VERBO = /\b(?:ja\s+)?(?:caiu|cairam|entrou|entraram|chegou|chegaram|pagou|pagaram|depositou|depositaram|mandou|mandaram|transferiu|transferiram)\b/
const RECEBI = /^(?:(?:eu|sera\s+que)\s+)?(?:ja\s+)?recebi\s+(?:o\s+|a\s+)?(?:d[aeo]s?\s+)?(.+?)$/
const ESTE_MES = /\b(?:esse|este|nesse|neste)\s+mes\b|\bdo\s+mes\b/g
const SUJEITO_VAZIO = /^(?:o|a|os|as|meu|minha|meus|minhas|ja|sera|que|inquilin[oa]|d[aeo]s?|e|ai|hein|ne|\s)*$/
const GENERICO = /^(?:o\s+|a\s+)?(?:pix|dinheiro|pagamento|deposito|transferencia|grana|valor)$/

interface Alvo { rotulo: string; casa: (t: Transaction) => boolean; previstas: RecurringExpense[] }

const mesDe = (iso: string) => iso.slice(0, 7)

function alvoDe(s: AppState, sujeito: string): Alvo | null {
  const suj = ` ${sujeito.replace(/\s+/g, ' ').trim()} `
  // Origem já usada, como PALAVRAS inteiras dentro do sujeito ("aluguel da
  // casa 1" contém "casa 1"). A mais longa ganha: "casa 10" antes de "casa 1".
  const origens = new Map<string, string>()
  for (const t of s.transactions) {
    if (t.type !== 'income' || !t.origin?.trim()) continue
    origens.set(normalizeName(t.origin), t.origin.trim())
  }
  const origem = [...origens.keys()].sort((a, b) => b.length - a.length).find(o => suj.includes(` ${o} `))
  const recorrentes = (s.recurring || []).filter(r => r.kind === 'income' && r.active !== false)
  if (origem) {
    return {
      rotulo: origens.get(origem)!,
      casa: t => t.type === 'income' && normalizeName(t.origin || '') === origem,
      previstas: recorrentes.filter(r => normalizeName(r.origin || '') === origem || normalizeName(r.name) === origem),
    }
  }
  const prevista = recorrentes.sort((a, b) => b.name.length - a.name.length).find(r => suj.includes(` ${normalizeName(r.name)} `))
  if (prevista) {
    return {
      rotulo: prevista.name.trim(),
      casa: t => t.type === 'income' && (t.recurringId === prevista.id || t.category === prevista.category),
      previstas: [prevista],
    }
  }
  const cat = guessCategory(sujeito, 'income')
  if (cat && cat !== 'corridas') {
    const nome = s.categories.find(c => c.id === cat)?.name || cat
    return {
      rotulo: nome,
      casa: t => t.type === 'income' && t.category === cat,
      previstas: recorrentes.filter(r => r.category === cat),
    }
  }
  return null
}

/** Sujeito da pergunta de chegada, ou `null` quando a frase não é uma. */
function sujeitoDe(t: string): string | null {
  // Valor na frase é registro ("caiu 3200 do salário"), não pergunta. Dígito
  // ÚNICO pode ser parte do nome ("Casa 2").
  if (/\d{2,}|\d[.,]\d|r\$/.test(t)) return null
  if (/\b(?:quanto|quantos|quantas|qual|quais|quando|onde|como|por\s*que)\b/.test(t)) return null
  if (/\bn[aã]o\b/.test(t)) return null
  const limpo = t.replace(/[?!.,]/g, ' ').replace(ESTE_MES, ' ').replace(/\s+/g, ' ').trim()
  const r = limpo.match(RECEBI)
  if (r && /\?|^sera\b|\bja\b/.test(t)) return r[1]
  const v = limpo.match(VERBO)
  if (!v || v.index === undefined) return null
  // O verbo fecha a pergunta: depois dele só pode haver "já", "hoje", "ainda".
  if (limpo.slice(v.index + v[0].length).replace(/\b(?:ja|hoje|ainda|ai|hein|ne|na\s+conta|pra\s+mim)\b/g, '').trim()) return null
  if (!/\?|\bja\b|^sera\b/.test(t)) return null
  const sujeito = limpo.slice(0, v.index).replace(/^(?:sera\s+que\s+)/, '').trim()
  return sujeito
}

const RENDA_QUE_CHEGA = /\b(?:salario|aluguel|alugueis|comissao|freela|freelance|pensao|beneficio|bolsa|vale|decimo|13o?|ferias|restituicao|reembolso|adiantamento|casa\s+\d|cliente|inquilin[oa]|patrao|empresa)\b/
const VERBO_SO_DE_CHEGADA = /\b(?:pagou|pagaram|depositou|depositaram|mandou|mandaram|transferiu|transferiram)\b/

/**
 * Sem estado: a frase TEM a forma de "o dinheiro chegou?". "Caiu" só conta com
 * uma renda nomeada — "o gasto caiu?" continua sendo comparação, da consulta.
 */
export function pareceChegada(input: string): boolean {
  const t = normalizeName(input)
  const sujeito = sujeitoDe(t)
  if (sujeito === null || SUJEITO_VAZIO.test(sujeito) || GENERICO.test(sujeito)) return false
  if (/\b(?:gastos?|despesas?|contas?|custos?|consumo|lucro|sobra|resultado|faturamento|renda|receitas?|ganhos?|saldo)\b/.test(sujeito)) return false
  return RENDA_QUE_CHEGA.test(sujeito) || VERBO_SO_DE_CHEGADA.test(t) || RECEBI.test(t.replace(/[?!.,]/g, ' ').trim())
}

export function respostaDeChegada(s: AppState, input: string, hoje = todayISO()): string | undefined {
  const t = normalizeName(input)
  const sujeito = sujeitoDe(t)
  if (sujeito === null || SUJEITO_VAZIO.test(sujeito) || GENERICO.test(sujeito)) return undefined
  const alvo = alvoDe(s, sujeito)
  return alvo ? respostaDoAlvo(s, alvo, hoje) : undefined
}

// Para perguntas de aluguel, um imóvel previsto pode ainda não ter extrato.
export function respostaDeChegadaDeAluguel(s: AppState, input: string, hoje: string, retoma: boolean): string | undefined {
  const text = normalizeName(input)
  const followup = retoma ? text.replace(/[?!.,]/g, ' ').replace(ESTE_MES, ' ').trim().match(/^e\s+(.+)$/)?.[1] : undefined
  const subject = sujeitoDe(text) || followup
  if (!subject) return undefined
  const nameOf = (r: RecurringExpense) => r.origin?.trim() || r.name.replace(/^aluguel(?:\s+d[ao])?\s+/i, '').trim()
  const rents = (s.recurring || []).filter(r => r.kind === 'income' && r.category === 'aluguel' && r.active !== false)
  const names = [...rents.map(nameOf), ...s.transactions.flatMap(tx =>
    tx.type === 'income' && tx.category === 'aluguel' && tx.origin ? [tx.origin.trim()] : [])]
  const normalized = subject.trim().replace(/^(?:[oa]|d[aeo])\s+/, '').replace(/^(?:aluguel|inquilin[oa])\s+(?:d[aeo]\s+)?/, '')
  const spoken = normalized.match(/^(casa|apartamento|apto|kitnet|kitinete|imovel)\s+(?:numero\s+)?(.+)$/)
  const number = spoken ? wordsToNumber(spoken[2].split(/\s+/)) : null
  const digitName = number && spoken ? `${spoken[1]} ${number}` : undefined
  const name = names.find(n => normalizeName(n) === normalized) || names.find(n => normalizeName(n) === digitName)
  if (!name) return undefined

  const key = normalizeName(name)
  const previstas = rents.filter(r => normalizeName(nameOf(r)) === key)
  return respostaDoAlvo(s, {
    rotulo: name,
    casa: tx => tx.type === 'income' && tx.category === 'aluguel'
      && (normalizeName(tx.origin) === key || previstas.some(r => tx.recurringId === r.id)),
    previstas,
  }, hoje)
}

function respostaDoAlvo(s: AppState, alvo: Alvo, hoje: string): string {
  const mes = mesDe(hoje)
  const doMes = s.transactions.filter(x => alvo.casa(x) && mesDe(x.date) === mes && x.date <= hoje)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (doMes.length) {
    const total = doMes.reduce((a, x) => a + x.amount, 0)
    const lista = doMes.slice(-3).map(x => `• ${brDate(x.date)}: ${fmtBRL(x.amount)}`).join('\n')
    // Pagou só uma parte: "sim" escondia o que ainda falta do aluguel.
    const emAberto = alvo.previstas.flatMap(r => occurrencesBetween(r, addDays(hoje, -60), addDays(hoje, 20), hoje)
      .filter(d => recurringActiveOn(r, d) && !recurringOccurrenceState(s, r, d, hoje).resolved)
      .map(d => ({ r, d, falta: occurrenceAmount(s, r, d, hoje) })))
      .filter(o => o.falta < o.r.amount - 0.009 && o.falta > 0.009)
    if (emAberto.length) {
      const faltas = emAberto.map(o => `faltam ${fmtBRL(o.falta)} de ${fmtBRL(o.r.amount)} (${sentenceCase(o.r.name)}, vencimento ${brDate(o.d)})`).join('; ')
      return `Só em parte: ${alvo.rotulo} entrou ${fmtBRL(total)} este mês (dado real) e ${faltas}. O que falta continua previsto, fora do saldo, até entrar.\n\n${lista}`
    }
    return `Sim — está registrado: ${alvo.rotulo} entrou ${fmtBRL(total)} este mês (dado real).\n\n${lista}`
  }

  const anterior = s.transactions.filter(x => alvo.casa(x) && x.date < `${mes}-01`)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  const partes = [`Ainda não — não há entrada de ${alvo.rotulo} registrada este mês.`]
  const fimMes = `${mes}-31`
  const prevista = alvo.previstas
    .flatMap(r => occurrencesBetween(r, `${mes}-01`, fimMes).map(d => ({ r, d })))
    .filter(o => !(o.r.occurrences || []).some((x: any) => x.date === o.d))
    .sort((a, b) => a.d.localeCompare(b.d))[0]
  if (prevista) partes.push(`Está prevista para ${brDate(prevista.d)}: ${fmtBRL(prevista.r.amount)} (previsão, ainda não confirmada).`)
  if (anterior) partes.push(`A última foi ${fmtBRL(anterior.amount)} em ${brDate(anterior.date)}.`)
  const exemplo = prevista ? prevista.r.amount : anterior ? anterior.amount : 1000
  partes.push(`Se já caiu, me diga — por exemplo, "recebi ${Math.round(exemplo)} ${/^(?:casa|cliente|loja|apart|sala|kitnet)/i.test(alvo.rotulo) ? `da ${alvo.rotulo}` : `de ${alvo.rotulo.toLowerCase()}`}" — que eu registro.`)
  return partes.join('\n\n')
}

// ---------------------------------------------------------------------------
// "Quanto falta pro salário cair?", "quando cai o aluguel da Casa 1?"
// ---------------------------------------------------------------------------
// Respondia "Você não tem parcelamentos em aberto com 'salario cair'": a
// palavra "falta" levava a pergunta para as parcelas. A próxima entrada sai da
// PREVISÃO cadastrada (regra 18) e é dita como previsão.

const PROXIMA = /\b(?:quanto\s+(?:tempo\s+)?falta|quantos\s+dias\s+falta[m]?|quando)\b[^?]*\b(?:cair|cai|entrar|entra|vem|vir|chegar|chega|receber|recebo|pinga|pingar)\b/

export function pedeProximaEntrada(input: string): boolean {
  const t = normalizeName(input)
  return !/\d{2,}/.test(t) && PROXIMA.test(t) && RENDA_QUE_CHEGA.test(t)
}

export function respostaDeProximaEntrada(s: AppState, input: string, hoje = todayISO()): string | undefined {
  if (!pedeProximaEntrada(input)) return undefined
  const t = normalizeName(input).replace(/[?!.,]/g, ' ')
  const alvo = alvoDe(s, t)
  if (!alvo) return undefined
  const ate = new Date(`${hoje}T12:00:00`)
  ate.setDate(ate.getDate() + 70)
  const limite = ate.toISOString().slice(0, 10)
  const proxima = alvo.previstas
    .flatMap(r => occurrencesBetween(r, hoje, limite).map(d => ({ r, d })))
    .filter(o => !(o.r.occurrences || []).some((x: any) => x.date === o.d))
    .sort((a, b) => a.d.localeCompare(b.d))[0]
  if (proxima) {
    const dias = Math.round((new Date(`${proxima.d}T12:00:00`).getTime() - new Date(`${hoje}T12:00:00`).getTime()) / 86400000)
    const abre = dias === 0 ? 'É hoje' : dias === 1 ? 'Falta 1 dia' : `Faltam ${dias} dias`
    return `${abre}: ${alvo.rotulo} tem previsão para ${brDate(proxima.d)}, de ${fmtBRL(proxima.r.amount)}. É a previsão cadastrada — só vira saldo quando você confirmar que caiu.`
  }
  const mes = mesDe(hoje)
  const doMes = s.transactions.filter(x => alvo.casa(x) && mesDe(x.date) === mes && x.date <= hoje)
  const ultima = s.transactions.filter(x => alvo.casa(x) && x.date <= hoje).sort((a, b) => b.date.localeCompare(a.date))[0]
  return `Não tenho previsão cadastrada para ${alvo.rotulo}, então não sei a data.`
    + (doMes.length ? ` Este mês já está registrado: ${fmtBRL(doMes.reduce((a, x) => a + x.amount, 0))}.` : ultima ? ` A última registrada foi ${fmtBRL(ultima.amount)} em ${brDate(ultima.date)}.` : '')
    + ' Cadastre em Planejamento, com o dia em que costuma cair, que eu passo a avisar.'
}

// ---------------------------------------------------------------------------
// "O inquilino da casa 2 atrasou", "a Casa 1 ainda não pagou"
// ---------------------------------------------------------------------------
// Caía na ajuda genérica. O usuário está CONTANDO que o dinheiro não veio: o
// app não registra nada e diz o que sabe — o que está registrado no mês, a
// previsão (que continua previsão, regra 18) e como lançar quando pagar.

const ATRASO = /^(?:(?:o|a|meu|minha)\s+)?(.+?)\s+(?:atrasou|atrasaram|esta\s+atrasad[oa]s?|ta\s+atrasad[oa]s?|nao\s+pagou|ainda\s+nao\s+pagou|nao\s+me\s+pagou|ainda\s+nao\s+me\s+pagou)(?:\s+(?:o\s+aluguel|a\s+parcela|esse\s+mes|este\s+mes|ainda|de\s+novo|hoje))*$/

export function respostaDeAtraso(s: AppState, input: string, hoje = todayISO()): string | undefined {
  const t = normalizeName(input).replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim()
  if (/\d{2,}/.test(t)) return undefined
  const m = t.match(ATRASO)
  if (!m) return undefined
  const alvo = alvoDe(s, m[1])
  if (!alvo) return undefined
  const mes = mesDe(hoje)
  const doMes = s.transactions.filter(x => alvo.casa(x) && mesDe(x.date) === mes && x.date <= hoje)
  const partes = ['Entendido — não registrei nada.']
  if (doMes.length) {
    partes.push(`Só para conferir: está registrado que ${alvo.rotulo} entrou ${fmtBRL(doMes.reduce((a, x) => a + x.amount, 0))} este mês. Se esse registro estiver errado, me diga qual corrigir.`)
  } else {
    partes.push(`Não há entrada de ${alvo.rotulo} registrada este mês.`)
    const prevista = alvo.previstas
      .flatMap(r => occurrencesBetween(r, `${mes}-01`, `${mes}-31`).map(d => ({ r, d })))
      .filter(o => !(o.r.occurrences || []).some((x: any) => x.date === o.d))
      .sort((a, b) => a.d.localeCompare(b.d))[0]
    if (prevista) partes.push(`A previsão era ${brDate(prevista.d)}, de ${fmtBRL(prevista.r.amount)} — ela continua como previsão, fora do saldo, até você confirmar.`)
    const anterior = s.transactions.filter(x => alvo.casa(x) && x.date < `${mes}-01`).sort((a, b) => b.date.localeCompare(a.date))[0]
    if (anterior) partes.push(`A última foi ${fmtBRL(anterior.amount)} em ${brDate(anterior.date)}.`)
    const exemplo = prevista ? prevista.r.amount : anterior ? anterior.amount : 1000
    partes.push(`Quando pagar, diga "recebi ${Math.round(exemplo)} ${/^(?:casa|cliente|loja|apart|sala|kitnet)/i.test(alvo.rotulo) ? `da ${alvo.rotulo}` : `de ${alvo.rotulo.toLowerCase()}`}" que eu lanço.`)
  }
  return partes.join('\n\n')
}
