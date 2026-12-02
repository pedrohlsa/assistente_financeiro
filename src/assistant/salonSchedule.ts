// Perguntas sobre a AGENDA do salão, respondidas só com o que está marcado.
//
// O risco aqui não é número errado, é DIA errado: "tem horário pra encaixar
// uma cliente hoje?" respondido com a agenda de amanhã faz a dona do salão
// marcar em cima de outra cliente. Por isso:
// - toda resposta escreve o dia por extenso ("hoje, quarta-feira, 02/12");
// - dia da semana na agenda é o PRÓXIMO (hoje conta), nunca o que passou;
// - pergunta com um dia que o app não entendeu PERGUNTA o dia, nunca chuta hoje;
// - "está livre às 15h?" mostra o que está marcado perto; o app não sabe quanto
//   dura cada serviço nem o horário do salão, então não afirma que cabe.

import type { AppState, BusinessAppointment } from '../models/types'
import { addDays, fromISO, isCalendarDate } from '../utils/format'
import { normalizeName, sameName, weekdayName } from '../utils/text'
import { findDate } from './dates'

const DIAS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado']

/** "hoje, quarta-feira, 02/12" — o dia escrito de um jeito que não deixa dúvida. */
export function dayText(iso: string, today: string): string {
  const d = fromISO(iso)
  const semana = weekdayName(d.getDay()).toLowerCase()
  const data = `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
  const rel = iso === today ? 'hoje, ' : iso === addDays(today, 1) ? 'amanhã, ' : iso === addDays(today, 2) ? 'depois de amanhã, ' : ''
  return `${rel}${semana}, ${data}`
}

type Pedido = { from: string; to: string; single: boolean } | { erro: string } | { outro: true }

/** O dia (ou a semana) da pergunta. Sem nenhuma palavra de dia, é hoje. */
export function scheduleDay(text: string, today: string): Pedido {
  const t = ` ${text} `
  if (/\bdepois\s+de\s+amanha\b/.test(t)) { const d = addDays(today, 2); return { from: d, to: d, single: true } }
  if (/\bamanha\b/.test(t)) { const d = addDays(today, 1); return { from: d, to: d, single: true } }
  if (/\b(?:hoje|hj|agora|ainda\s+hoje)\b/.test(t)) return { from: today, to: today, single: true }
  if (/\b(?:semana\s+que\s+vem|proxima\s+semana)\b/.test(t)) {
    const dom = addDays(today, 7 - fromISO(today).getDay())
    return { from: dom, to: addDays(dom, 6), single: false }
  }
  if (/\b(?:essa|esta|nessa|nesta)\s+semana\b/.test(t)) {
    return { from: today, to: addDays(today, 6 - fromISO(today).getDay()), single: false }
  }
  const semana = t.match(/\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:-?\s*feira)?\b/)
  if (semana) {
    const alvo = DIAS.indexOf(semana[1])
    const falta = (alvo - fromISO(today).getDay() + 7) % 7
    // "Sexta que vem" com hoje sendo sexta é a da outra semana.
    const extra = falta === 0 && /\bque\s+vem\b|\bproxim[ao]\b/.test(t) ? 7 : 0
    const d = addDays(today, falta + extra)
    return { from: d, to: d, single: true }
  }
  const dm = t.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{2,4}))?\b/)
  if (dm) {
    const y = dm[3] ? (dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3])) : Number(today.slice(0, 4))
    let iso = `${y}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`
    if (!dm[3] && isCalendarDate(iso) && iso < today) iso = `${y + 1}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`
    return isCalendarDate(iso) ? { from: iso, to: iso, single: true } : { erro: 'Não entendi a data. Qual dia você quer ver na agenda?' }
  }
  const diaN = t.match(/\bdia\s+(\d{1,2})\b/)
  if (diaN) {
    const n = Number(diaN[1])
    const [y, m] = today.split('-').map(Number)
    const neste = `${y}-${String(m).padStart(2, '0')}-${String(n).padStart(2, '0')}`
    const proximoMes = m === 12 ? `${y + 1}-01-${String(n).padStart(2, '0')}` : `${y}-${String(m + 1).padStart(2, '0')}-${String(n).padStart(2, '0')}`
    const iso = isCalendarDate(neste) && neste >= today ? neste : proximoMes
    return isCalendarDate(iso) ? { from: iso, to: iso, single: true } : { erro: `Esse mês não tem dia ${n}. Qual dia você quer ver na agenda?` }
  }
  // Ontem e anteontem também valem ("quem veio ontem?").
  const outra = findDate(text, today)
  if (outra && (outra.kind === 'date' || outra.kind === 'future')) return { from: outra.date, to: outra.date, single: true }
  // "Mês passado", "esse mês": período de consulta, não um dia da agenda.
  if (outra?.kind === 'period') return { outro: true }
  if (outra) return { erro: 'Qual dia você quer ver na agenda?' }
  return { from: today, to: today, single: true }
}

/** "às 15h", "15:30", "as 3 da tarde" → "15:00". */
export function scheduleTime(text: string): string | undefined {
  const m = text.match(/\b(?:as|a)?\s*(\d{1,2})(?:\s*(?::|h)\s*(\d{2})|\s*h(?:oras?)?)?(?:\s+(?:da|de)\s+(manha|tarde|noite))?\b/g)
  for (const pedaco of m || []) {
    const p = pedaco.trim().match(/^(?:as|a)?\s*(\d{1,2})(?:\s*(?::|h)\s*(\d{2})|\s*(h)(?:oras?)?)?(?:\s+(?:da|de)\s+(manha|tarde|noite))?$/)
    if (!p) continue
    const temMarca = !!(p[2] || p[3] || p[4]) || /^\s*as?\s/.test(pedaco)
    if (!temMarca) continue
    let h = Number(p[1])
    const min = p[2] ? Number(p[2]) : 0
    if ((p[4] === 'tarde' || p[4] === 'noite') && h < 12) h += 12
    if (h > 23 || min > 59) continue
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
  }
  return undefined
}

const PERGUNTA_AGENDA = /\b(?:horario|horarios|vaga|vagas|agenda|livre|encaixar|encaixe|marcar|agendar|marcad[oa]s?|agendad[oa]s?|atendimentos?|clientes?\s+(?:vem|vai|tem)|quem\s+(?:vem|vai\s+vir|esta\s+marcad|ta\s+marcad|tenho)|tenho\s+cliente|quantas?\s+clientes?)\b/
const PERGUNTA = /\?\s*$|^(?:minha\s+agenda\b|(?:a\s+)?agenda\s+(?:de|da|do|pra|para|hoje|hj|amanha|desta|dessa|essa|esta)\b|(?:a\s+)?agenda$|tem|tenho|quem|quantos|quantas|quais|qual|que\s+horas?|quando|da\s+pra|posso|consigo|to\s+livre|estou\s+livre|ta\s+livre|esta\s+livre|minha\s+agenda|como\s+(?:esta|ta)\s+(?:a\s+)?(?:minha\s+)?agenda)\b/

function marcados(state: AppState, from: string, to: string): BusinessAppointment[] {
  return (state.businessAppointments || [])
    .filter(a => a && a.date >= from && a.date <= to && (!a.status || a.status === 'scheduled'))
    .sort((a, b) => (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')))
}

const linha = (state: AppState, a: BusinessAppointment) => {
  const nome = (state.businessClients || []).find(c => c.id === a.clientId)?.name || 'Cliente'
  return `• ${a.time || 'Sem horário'} · ${nome} · ${a.service}`
}

const minutos = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Responde perguntas de agenda do salão; `undefined` quando a frase não é sobre a agenda. */
export function answerSalonSchedule(state: AppState, message: string, today: string): string | undefined {
  const text = normalizeName(message).replace(/[!.]+$/, '').trim()
  if (!PERGUNTA.test(text)) return undefined
  // Dinheiro e o que JÁ foi feito ("quanto entrou de atendimentos", "quantos
  // atendimentos fiz mês passado") são consulta de lançamentos, não de agenda.
  if (/\b(?:quanto|entrou|recebi|ganhei|faturei|lucrei|lucro|paguei|gastei|comprei|valor|fiz|fez|atendi|realizei)\b/.test(text)) return undefined

  // "Quando a Juliana vem?" / "qual o horário da Juliana?"
  const clientes = (state.businessClients || []).filter(Boolean)
  const citada = clientes.find(c => new RegExp(String.raw`(?<![\wà-ÿ])${normalizeName(c.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\wà-ÿ])`).test(text))
  if (citada && /\b(?:quando|que\s+dia|qual\s+(?:o\s+)?(?:dia|horario)|que\s+horas?|horario\s+d[ao]|vem\s+quando|marcad[oa]\s+quando|proxim[oa])\b/.test(text)) {
    const homonimas = clientes.filter(c => sameName(c.name, citada.name))
    if (homonimas.length > 1) return `Tem mais de uma cliente chamada ${citada.name}. Abra a Agenda para ver qual é.`
    const prox = marcados(state, today, '9999-12-31').filter(a => a.clientId === citada.id)
    if (!prox.length) return `${citada.name} não tem horário marcado daqui para a frente.`
    const [p] = prox
    return `${citada.name} está marcada para ${dayText(p.date, today)}${p.time ? `, às ${p.time}` : ', sem horário definido'} (${p.service}).${prox.length > 1 ? ` Depois disso, mais ${prox.length - 1} ${prox.length === 2 ? 'horário' : 'horários'}.` : ''}`
  }

  if (!PERGUNTA_AGENDA.test(text)) return undefined
  const dia = scheduleDay(text, today)
  if ('outro' in dia) return undefined
  if ('erro' in dia) return dia.erro
  // Pergunta de sim ou não começa por sim ou não (regra 57).
  const simNao = /^(?:tenho|tem)\s+(?:alguem|algum|alguma|cliente|atendimento|horario\s+marcado)/.test(text) && !/\b(?:livre|vaga|vago|disponivel|encaixar)\b/.test(text)
  const itens = marcados(state, dia.from, dia.to)
  const quando = dia.single ? dayText(dia.from, today) : `de ${dayText(dia.from, today)} a ${dayText(dia.to, today)}`

  if (!dia.single) {
    if (!itens.length) return `${simNao ? 'Não. ' : ''}Nenhum atendimento agendado ${quando}.`
    const porDia = [...new Set(itens.map(a => a.date))].map(d => `${dayText(d, today)}: ${itens.filter(a => a.date === d).length}`)
    return `${simNao ? 'Sim. ' : ''}${itens.length} ${itens.length === 1 ? 'atendimento agendado' : 'atendimentos agendados'} ${quando}.\n${porDia.map(l => `• ${l}`).join('\n')}`
  }

  const hora = scheduleTime(text)
  const querVaga = /\b(?:livre|vaga|vagas|encaixar|encaixe|da\s+pra\s+marcar|posso\s+marcar|consigo\s+marcar|tem\s+horario|horario\s+(?:livre|vago|disponivel)|disponivel)\b/.test(text)
  const passou = dia.from < today

  if (hora) {
    const exato = itens.filter(a => a.time === hora)
    const perto = itens.filter(a => a.time && a.time !== hora && Math.abs(minutos(a.time) - minutos(hora)) < 120)
    const cabeca = `${dayText(dia.from, today).replace(/^./, c => c.toUpperCase())}, às ${hora}:`
    if (exato.length) return `${cabeca} já tem ${exato.map(a => linha(state, a).slice(2)).join('; ')}. Esse horário está ocupado.`
    const vizinhos = perto.length ? ` Perto desse horário: ${perto.map(a => `${a.time} (${(state.businessClients || []).find(c => c.id === a.clientId)?.name || 'cliente'})`).join(', ')}. Confira se dá tempo entre um e outro.` : ' Não tem nada marcado duas horas antes nem depois.'
    return `${cabeca} ninguém marcado nesse horário.${vizinhos}`
  }

  if (!itens.length) {
    if (passou) return `${simNao ? 'Não. ' : ''}Nenhum atendimento ficou agendado para ${quando}.`
    return querVaga ? `Sim: ${quando} não tem nenhum atendimento agendado.` : `${simNao ? 'Não. ' : ''}Nenhum atendimento agendado ${quando}.`
  }
  const cabeca = `${simNao ? 'Sim. ' : ''}${itens.length} ${itens.length === 1 ? 'atendimento agendado' : 'atendimentos agendados'} ${quando}:`
  const lista = [cabeca, ...itens.slice(0, 12).map(a => linha(state, a))]
  if (itens.length > 12) lista.push('Abra a Agenda para ver os demais.')
  if (querVaga) lista.push('Fora desses horários, não tem ninguém marcado. Diga um horário ("às 15h") que eu confiro o que está perto.')
  return lista.join('\n')
}
