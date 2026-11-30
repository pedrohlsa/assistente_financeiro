import { parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'

/**
 * "Quanto dá 287,45 menos 89,90?": conta com os dois números da frase (regra
 * 66). Respondia "Total gasto este mês", um número real que não tinha nada a
 * ver com a pergunta. Só as quatro operações, com dois números e nada mais:
 * qualquer outra palavra deixa a frase para quem entende o assunto.
 */
const NUM = String.raw`(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)`
const CONTA = new RegExp(String.raw`^(?:e\s+)?(?:quanto|qto|qnto)\s+(?:(?:que\s+)?(?:da|e|eh|fica|sobra|ficaria|daria))\s+${NUM}\s*(menos|mais|vezes|x|dividido\s+por|sobre|\+|-|\*|\/)\s*${NUM}\s*\??$`)

export function answerSimpleArithmetic(message: string): string | undefined {
  const t = normalizeName(message).replace(/\s+/g, ' ').trim()
  const m = t.match(CONTA)
  if (!m) return undefined
  const a = parseMoney(m[1])
  const b = parseMoney(m[3])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined
  const op = m[2]
  if (/^(?:dividido\s+por|sobre|\/)$/.test(op) && b === 0) return 'Não dá para dividir por zero. Nada foi registrado.'
  const r = /^(?:menos|-)$/.test(op) ? a - b : /^(?:mais|\+)$/.test(op) ? a + b : /^(?:vezes|x|\*)$/.test(op) ? a * b : a / b
  const valor = Math.round(r * 100) / 100
  const casas = Number.isInteger(valor) ? 0 : 2
  const palavra = /^(?:menos|-)$/.test(op) ? 'menos' : /^(?:mais|\+)$/.test(op) ? 'mais' : /^(?:vezes|x|\*)$/.test(op) ? 'vezes' : 'dividido por'
  // Os números aparecem como foram ditos; o resultado, com os centavos inteiros ("38,40").
  const resultado = valor.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
  return `${m[1]} ${palavra} ${m[3]} dá ${resultado}. Conta feita só com os números da frase; nada foi registrado.`
}
