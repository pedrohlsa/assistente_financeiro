import type { AppState } from '../models/types'
import { normalizeName } from '../utils/text'
import { fmtBRL, fmtNum } from '../utils/format'
import { isDriver } from '../services/profile'
import { rentVsOwnDefaults } from '../services/rentVsOwn'

// "Vale a pena alugar carro ou comprar?" caía na ajuda, e "compensa mais
// alugar ou financiar?" virava "Resultado este mês (dado real)" — uma resposta
// com cara de fato para uma pergunta que não é sobre o mês. A resposta honesta
// é a comparação com os números da pessoa, que a calculadora de Meu veículo
// faz; aqui o assistente diz o que já sabe e o que falta. Nada é registrado.

const ALUGAR = String.raw`(?:alugar|alugado|aluguel|locar|locado|locacao)`
const TER = String.raw`(?:comprar|compra|financiar|financiado|financiamento|proprio|quitado|ter\s+(?:o\s+)?(?:meu\s+)?carro|ter\s+um\s+carro)`

export function isRentVsOwnQuestion(message: string): boolean {
  const t = normalizeName(message)
  if (!/\b(?:carro|veiculo|moto)\b|\b(?:alugar|financiar)\b/.test(t)) return false
  if (/\d/.test(t)) return false
  const ambos = new RegExp(String.raw`\b${ALUGAR}\b.*\b${TER}\b|\b${TER}\b.*\b${ALUGAR}\b`).test(t)
  const decisao = /\b(?:vale\s+a\s+pena|compensa|melhor|mais\s+barato|sai\s+mais\s+caro|ou)\b/.test(t)
  return ambos && decisao
}

export function answerRentVsOwn(state: AppState, message: string): string | undefined {
  if (!isRentVsOwnQuestion(message)) return undefined
  if (!isDriver(state.settings)) {
    return 'Essa comparação usa os custos do carro de trabalho, que o app acompanha no perfil motorista. Nada foi registrado.'
  }
  const d = rentVsOwnDefaults(state)
  const sei: string[] = []
  if (d.kmPerMonth > 0) sei.push(`você roda cerca de ${fmtNum(d.kmPerMonth, 0)} km por mês`)
  if (d.rentWeekly > 0) sei.push(`o aluguel registrado nas últimas 8 semanas dá ${fmtBRL(d.rentWeekly)} por semana`)
  if (d.ownMaintenancePerKm > 0) sei.push(`a manutenção do seu carro sai ${fmtBRL(d.ownMaintenancePerKm)} por km`)
  if (d.ownInsuranceYear > 0) sei.push(`o seguro anotado é de ${fmtBRL(d.ownInsuranceYear)}`)
  return 'Depende dos seus números, então eu não vou chutar. A conta compara o aluguel com o custo de TER o carro: parcela, seguro, IPVA, manutenção e a perda de valor do carro por ano. O combustível é igual nos dois e fica fora.\n\n'
    + (sei.length ? `O que eu já sei: ${sei.join('; ')}.\n\n` : '')
    + 'Abra Meu veículo → "Alugar ou ter carro próprio?" e preencha o que faltar: a comparação sai na hora, por mês e por km. É simulação: nada é registrado.'
}
