import type { AppState, VehicleDoc, VehicleDocKind } from '../models/types'
import { normalizeName } from '../utils/text'
import { fmtBRL, fromISO, todayISO } from '../utils/format'
import { isDriver } from '../services/profile'
import { DOC_KIND_LABEL, docStatus, docsNeedingAttention } from '../services/vehicleDocs'

// Perguntas sobre Documentos e seguros. Sem isto, "qual o telefone do
// guincho?" e "qual a franquia do meu seguro?" viravam "Total gasto este mês
// (dado real)", e "quando vence meu seguro?" respondia só pelas contas fixas.
// Só no motorista (regra 3); frase com número ou verbo de pagamento é registro
// ou aviso de multa chegando (regra 69) e segue para o parser.

const KIND_WORDS: [VehicleDocKind, RegExp][] = [
  ['seguro', /\bseguros?\b|\bseguradora\b|\bapolice\b/],
  ['ipva', /\bipva\b/],
  ['licenciamento', /\blicenciamento\b|\bcrlv\b|\bdocumento\s+do\s+carro\b/],
  ['cnh', /\bcnh\b|\bcarteira\s+de\s+motorista\b|\bhabilitacao\b|\bcarteira\b(?=.*\b(?:vencid|venc|valid|ear)\b)/],
  ['vistoria', /\bvistoria\b/],
  ['multa', /\bmultas?\b/],
]

const PERGUNTA = /\?|\b(?:quando|qual|quais|quanto|tenho|tem|ta|esta|estao|ja|venceu|vence|vencid[ao]s?|validade|vencimento|prazo|em\s+dia)\b/
const REGISTRO = /\d|\b(?:paguei|pagou|pago|gastei|chegou|chegaram|recebi|levei|tomei|ganhei)\b/

const dateBR = (iso: string) => fromISO(iso).toLocaleDateString('pt-BR')
const line = (d: VehicleDoc, today: string) => {
  const st = docStatus(d, today)
  const recurso = st.appealDays !== undefined ? `; recurso até ${dateBR(d.appealUntil!)}` : ''
  return `• ${d.title}: ${st.label.toLowerCase()} (${dateBR(d.dueDate)})${d.amount && !d.paidAt ? `, ${fmtBRL(d.amount)}` : ''}${recurso}`
}
const ONDE = 'Anote em Meu veículo → Documentos e seguros que eu aviso antes de vencer.'

export function answerVehicleDocQuestion(state: AppState, message: string, today = todayISO()): string | undefined {
  const t = normalizeName(message)
  if (REGISTRO.test(t) || !PERGUNTA.test(t)) return undefined
  if (!isDriver(state.settings)) {
    // Fora do motorista o app não guarda seguro de carro, mas a pergunta caía
    // no planejador como "Total gasto este mês (dado real)".
    const telefone = /\b(?:telefone|numero|contato)\b/.test(t) && /\b(?:guincho|assistencia|reboque|seguradora)\b/.test(t)
    return telefone || /\bfranquia\b/.test(t)
      ? 'Não tenho esse dado: no seu perfil o app não guarda telefone de assistência nem franquia de seguro. Nada foi registrado.'
      : undefined
  }
  const docs = state.vehicleDocs || []
  const kind = KIND_WORDS.find(([, re]) => re.test(t))?.[0]

  if (/\b(?:telefone|numero|contato|ligar)\b/.test(t) && /\b(?:guincho|assistencia|reboque|seguro|seguradora)\b/.test(t)) {
    const com = docs.filter(d => d.kind === 'seguro' && d.assistancePhone)
    if (!com.length) return `Você não anotou o telefone da assistência. ${ONDE.replace('que eu aviso antes de vencer', 'no seguro, campo "Guincho e assistência 24h"')}`
    return com.map(d => `${d.title}${d.insurer ? ` (${d.insurer})` : ''}: guincho e assistência 24h no ${d.assistancePhone}.`).join('\n')
      + '\n\nEm Meu veículo → Documentos e seguros tem o botão de ligar.'
  }
  if (/\bfranquia\b/.test(t)) {
    const com = docs.filter(d => d.kind === 'seguro' && d.franchise)
    if (!com.length) return docs.some(d => d.kind === 'seguro')
      ? 'Você não anotou a franquia do seguro. Edite o seguro em Meu veículo → Documentos e seguros.'
      : `Você não anotou o seguro. ${ONDE}`
    return com.map(d => `A franquia do ${d.title} é ${fmtBRL(d.franchise!)}.`).join('\n')
      + '\n\nÉ o valor que você paga se acionar o seguro; vale separar na Caixinha do carro.'
  }
  if (kind === 'multa') {
    const abertas = docs.filter(d => d.kind === 'multa' && !d.paidAt)
    if (!abertas.length) return 'Não há multa em aberto anotada. Quando chegar uma, anote em Meu veículo → Documentos e seguros, com o prazo para recorrer.'
    const total = abertas.reduce((a, d) => a + (d.amount || 0), 0)
    return `${abertas.length === 1 ? 'Sim, 1 multa em aberto' : `Sim, ${abertas.length} multas em aberto`}${total > 0 ? `, ${fmtBRL(total)} no total` : ''}:\n\n`
      + abertas.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map(d => line(d, today)).join('\n')
  }
  if (kind) {
    const doTipo = docs.filter(d => d.kind === kind).sort((a, b) => b.dueDate.localeCompare(a.dueDate))
    if (!doTipo.length) return `Você não anotou ${kind === 'cnh' ? 'a CNH' : kind === 'vistoria' ? 'a vistoria' : `o ${DOC_KIND_LABEL[kind]}`}. ${ONDE}`
    const atual = doTipo[0]
    const st = docStatus(atual, today)
    const simNao = /\bvencid[ao]s?\b|\bvenceu\b/.test(t) ? (st.state === 'expired' ? 'Sim. ' : 'Não. ')
      : /\bem\s+dia\b/.test(t) ? (st.state === 'expired' ? 'Não. ' : 'Sim. ') : ''
    const ear = kind === 'cnh' && atual.ear === false ? ' Ela não tem a observação EAR, que as plataformas exigem.' : ''
    return `${simNao}${line(atual, today).slice(2)}.${ear}`
  }
  if (/\bdocumentos?\b/.test(t) && /\b(?:venc|validade|em\s+dia)/.test(t)) {
    const atencao = docsNeedingAttention(state, today)
    if (!docs.length) return `Você ainda não anotou nenhum documento. ${ONDE}`
    if (!atencao.length) return 'Nenhum documento vencido nem perto de vencer.'
    return `${atencao.length === 1 ? '1 documento pede atenção' : `${atencao.length} documentos pedem atenção`}:\n\n${atencao.map(s => line(s.doc, today)).join('\n')}`
  }
  return undefined
}
