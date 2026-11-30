import type { AppState } from '../models/types'
import { fuelCostBasis } from '../services/calc'
import { isDriver } from '../services/profile'
import { fmtBRL, fmtNum, parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { normalizeNumberWords } from './numbers'

/**
 * "Se a gasolina for 5,89, quanto gasto pra rodar 180 km?", "com a gasolina a
 * 5,89 quanto gasto por km?": conta de combustível com o preço e a distância
 * da frase (regra 66), e o consumo da mesma régua do custo por km
 * (`fuelCostBasis`, regra 58). Antes, o preço do litro virava uma DESPESA de
 * R$ 5,89, e "quanto gasto pra rodar 180 km" era recusada.
 */
const PERGUNTA = /\?|\b(?:quanto|qto|qnto|qual)\b/
const SOBRE_RODAR = /\b(?:rodar|rodo|rodaria|andar|ando|viagem\s+de|ir\s+e\s+voltar|percorrer)\b|\bpor\s+km\b|\b(?:o|cada)\s+km\b/
const COMBUSTIVEL = /\b(?:ga[sz]olina|etanol|alcool|diesel|gnv|combustivel|litro)\b/

export function answerFuelForDistance(s: AppState, message: string): string | undefined {
  const t = normalizeName(normalizeNumberWords(message).text)
  if (!PERGUNTA.test(t) || !SOBRE_RODAR.test(t) || !COMBUSTIVEL.test(t)) return undefined
  // Gasto já feito ("gastei 50 de gasolina pra rodar…") é relato, não conta.
  if (/\b(?:gastei|paguei|abasteci|coloquei)\b/.test(t)) return undefined
  // Variação de preço, quilometragem a mais, lucro e manutenção são do motor
  // de cenário ("se eu rodar MAIS 100 km com a gasolina 12% mais cara").
  if (/\bmais\s+\d|\d\s*%|\bpor\s+cento\b|\bde\s+(?:r\$\s*)?\d+(?:[.,]\d+)?\s+(?:pra|para)\s|\b(?:subir|aumentar|aumentasse|subisse|cair|baixar)\b|\blucro\b|\bmanutencao\b|\bcobr(?:ar|o)\b|\bsobr(?:a|ar|ou)\b|\bganh(?:o|ar)\b|\bminimo\b|\bvale\s+a\s+pena\b|\bcompensa\b|\bdias\s+por\s+semana\b|\bse\s+eu\s+rodar\b/.test(t)) return undefined
  // Fora do motorista não há conta de km (regra 3), mas a hipótese também não
  // vira gasto: "se a gasolina for 5,89…" gravava R$ 5,89.
  if (!isDriver(s.settings)) return 'Isso é uma pergunta com um preço hipotético, não um gasto: não registrei nada.'

  const precoDito = t.match(/\b(?:ga[sz]olina|etanol|alcool|diesel|gnv|litro)\b[^\d?]{0,25}?(?:r\$\s*)?(\d{1,2}[.,]\d{1,3})(?!\d|[.,]\d)/)
    || t.match(/(?:r\$\s*)?(\d{1,2}[.,]\d{1,3})\s*(?:reais\s+)?(?:o|por|cada)\s+litro\b/)
  const consumoDito = t.match(/\b(?:faz|faco|fazendo|rende|rendendo|media\s+de)\s+(\d{1,2}(?:[.,]\d)?)\s*(?:km\s*(?:\/|por)\s*(?:l|litro)|km\s+com\s+um\s+litro)\b/)
    || t.match(/\b(\d{1,2}(?:[.,]\d)?)\s*km\s*\/\s*l\b/)
  const distancia = t.match(/\b(\d{1,4}(?:[.,]\d+)?)\s*(?:km|quilometros?)\b(?!\s*\/\s*l)(?!\s+por\s+litro)(?!\s+com\s+um\s+litro)/)

  const base = fuelCostBasis(s)
  const preco = precoDito ? parseMoney(precoDito[1]) : base.pricePerLiter
  const kmPorLitro = consumoDito ? parseMoney(consumoDito[1]) : base.kmPerLiter
  if (!(preco > 0)) return 'Para essa conta preciso do preço do litro. Diga, por exemplo, "com a gasolina a 5,89, quanto gasto pra rodar 180 km?". Nada foi registrado.'
  if (!(kmPorLitro > 0)) return 'Ainda não sei quantos km seu carro faz por litro. Registre dois abastecimentos com o km do hodômetro, ou diga na pergunta: "faz 12 km por litro". Nada foi registrado.'

  const fontes = [
    `${fmtBRL(preco)} o litro (${precoDito ? 'da sua frase' : 'seu último preço registrado'})`,
    `${fmtNum(kmPorLitro, 1)} km/L (${consumoDito ? 'da sua frase' : 'da sua média'})`,
  ].join(' e ')
  const km = distancia && !/\bpor\s+km\b|\b(?:o|cada)\s+km\b/.test(t) ? parseMoney(distancia[1]) : NaN
  if (km > 0) {
    const litros = km / kmPorLitro
    return `Para rodar ${fmtNum(km)} km: cerca de ${fmtNum(litros, 1)} L, ${fmtBRL(litros * preco)} de combustível.\n\n`
      + `Usei ${fontes}. Simulação — nada foi registrado.`
  }
  return `Cerca de ${fmtBRL(preco / kmPorLitro)} de combustível por km.\n\nUsei ${fontes}. Simulação — nada foi registrado.`
}
