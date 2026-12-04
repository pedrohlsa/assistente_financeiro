// Sinal dito no chat do negócio: "sinal de 90 do Jacare", "recebi um sinal
// de 90", "a Ana deixou 90 de sinal". Antes a frase não tinha verbo que o
// parser conhecesse e ia para a IA remota (e, sem rede, falhava). Aqui vira
// uma entrada "Sinal de <serviço>" — o serviço vem do próximo horário da
// cliente; sem horário, fica "Sinal" e o app diz como completar. A entrada é
// ligada ao horário pelo store (`linkDeposits`), e ao terminar entra só o resto.

import type { AppState, BusinessAppointment, BusinessClient, ParsedAction } from '../models/types'
import { isBusiness } from '../services/profile'
import { parseMoney } from '../utils/format'
import { normalizeName, sameName, sentenceCase } from '../utils/text'
import { normalizeNumberWords } from './numbers'

const VALOR = String.raw`(?:r\$\s*)?(\d[\d.]*(?:,\d{1,2})?)(?:\s*(?:reais|conto|pila))?`
const QUEM = String.raw`([a-zà-ÿ][a-zà-ÿ ]{1,40}?)`

const FORMAS: RegExp[] = [
  // "sinal de 90 do jacare", "recebi um sinal de 90 da Ana", "recebi o sinal de 90"
  new RegExp(String.raw`^(?:(?:eu\s+)?recebi\s+)?(?:o\s+|um\s+)?sinal\s+(?:de\s+)?${VALOR}(?:\s+(?:d[oa]|da\s+cliente|do\s+cliente)\s+${QUEM})?$`),
  // "recebi 90 de sinal da Ana"
  new RegExp(String.raw`^(?:(?:eu\s+)?recebi|entrou|caiu)\s+${VALOR}\s+de\s+sinal(?:\s+(?:d[oa])\s+${QUEM})?$`),
  // "a Ana deixou/pagou/mandou 90 de sinal", "a Ana me pagou 90 de sinal".
  // O nome tem até três palavras: "a Ana marcou unha pra quinta e me pagou 40
  // de sinal" é relato de agenda, não uma cliente chamada "Ana marcou unha…".
  new RegExp(String.raw`^(?:(?:a|o)\s+)?([a-zà-ÿ]+(?:\s+[a-zà-ÿ]+){0,2}?)\s+(?:me\s+)?(?:deixou|pagou|mandou|fez|deu)\s+(?:o\s+)?(?:sinal\s+de\s+${VALOR}|${VALOR}\s+de\s+sinal)$`),
]

function proximoHorario(state: AppState, client: BusinessClient | undefined, today: string): BusinessAppointment | undefined {
  if (!client) return undefined
  return (state.businessAppointments || [])
    .filter(a => a && a.clientId === client.id && a.status !== 'cancelled' && !a.deposit && a.date >= today)
    .sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))[0]
}

export function readSalonDeposit(state: AppState, input: string, today: string):
  { action: ParsedAction; note: string } | undefined {
  if (!isBusiness(state.settings)) return undefined
  const text = normalizeName(normalizeNumberWords(input).text).replace(/[.!]+$/, '').trim()
  if (!/\bsinal\b/.test(text) || /\?\s*$/.test(input.trim())) return undefined
  for (const forma of FORMAS) {
    const m = text.match(forma)
    if (!m) continue
    // A terceira forma traz o nome antes do valor.
    const [valorTexto, nome] = forma === FORMAS[2] ? [m[2] || m[3], m[1]] : [m[1], m[2]]
    const amount = parseMoney(valorTexto || '')
    if (!(amount > 0)) return undefined
    const dito = nome?.trim()
    const clientes = (state.businessClients || []).filter(c => c && dito && sameName(c.name, dito))
    const cliente = clientes.length === 1 ? clientes[0] : undefined
    const horario = proximoHorario(state, cliente, today)
    const origem = cliente?.name || (dito ? sentenceCase(dito) : undefined)
    const action: ParsedAction = {
      kind: 'income', amount, category: 'atendimentos',
      description: horario ? `Sinal de ${horario.service}` : 'Sinal',
      ...(origem ? { origin: origem } : {}),
    }
    const quando = horario && `${horario.date.slice(8, 10)}/${horario.date.slice(5, 7)}`
    const note = horario
      ? `É o sinal do horário de ${horario.service.toLowerCase()} marcado para ${quando} (${origem}). Quando terminar, entra só o restante.`
      : cliente
        ? `${origem} não tem horário marcado. Se quiser, diga de qual serviço foi o sinal, ou marque o horário na Agenda.`
        : origem
          ? `Não achei ${origem} entre as clientes da Agenda. O sinal entra no saldo; cadastrando a cliente, ele fica ligado ao horário.`
          : 'De qual cliente e de qual serviço? Se quiser, diga, por exemplo: "sinal de 90 da Ana para extensão de cílios".'
    return { action, note }
  }
  return undefined
}
