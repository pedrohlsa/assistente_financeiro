import type { AppState } from '../models/types'
import { normalizeName } from '../utils/text'
import { fmtBRL, fromISO } from '../utils/format'
import { isDriver } from '../services/profile'

// Perguntas de mundo que o app responde sem inventar: a data de hoje, e o
// preço do combustível (que ele NÃO sabe, mas pode dizer o último que o
// usuário registrou). Antes viravam "Total gasto hoje (dado real)".

const DATA = /\b(?:que|qual)\s+(?:o\s+)?dia\s+(?:e\s+)?(?:de\s+)?hoje\b|\bhoje\s+e\s+(?:que|qual)\s+dia\b|\bque\s+dia\s+e\s+hoje\b|\bque\s+data\s+e\s+hoje\b/
// "Quanto tá o litro" (sem nomear o combustível) é o preço que ELE pagou e já
// tem rota própria, com último preço e média; aqui só o combustível nomeado.
const PRECO = /\b(?:preco|valor)\s+d[oa]\s+(?:gasolina|etanol|diesel|gnv|alcool)\b|\bquanto\s+(?:ta|esta|custa)\s+(?:a\s+gasolina|o\s+etanol|o\s+alcool|o\s+diesel|o\s+gnv)\b/

export function answerWorldFact(state: AppState, message: string, today: string): string | undefined {
  const t = normalizeName(message)
  if (/\d/.test(t)) return undefined
  if (DATA.test(t)) {
    const d = fromISO(today).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    return `Hoje é ${d}.`
  }
  if (PRECO.test(t) && !/\b(?:paguei|gastei|abasteci|ultim[oa])\b/.test(t)) {
    // Abastecimento sem tipo é gasolina (mesma leitura de `corrections.ts`).
    const pedido = /\b(?:etanol|alcool)\b/.test(t) ? 'Etanol' : /\bgnv\b/.test(t) ? 'GNV' : /\bdiesel\b/.test(t) ? 'Diesel' : /\bgasolina\b/.test(t) ? 'Gasolina' : undefined
    const doTipo = (f: AppState['fuelRecords'][number]) => !pedido || (f.fuelType || 'Gasolina') === pedido
    const ultimo = isDriver(state.settings)
      ? state.fuelRecords.filter(f => f.pricePerLiter > 0 && doTipo(f)).sort((a, b) => b.date.localeCompare(a.date))[0]
      : undefined
    const nome = pedido === 'GNV' ? 'GNV' : pedido ? pedido.toLowerCase() : ''
    return 'Não sei o preço nos postos hoje: eu só vejo o que você registra.'
      + (ultimo ? ` O último litro${nome ? ` de ${nome}` : ''} que você registrou saiu ${fmtBRL(ultimo.pricePerLiter)}, em ${fromISO(ultimo.date).toLocaleDateString('pt-BR')} (dado real).`
        : isDriver(state.settings) && pedido && state.fuelRecords.length ? ` Você ainda não registrou abastecimento de ${nome}.` : '')
  }
  return undefined
}
