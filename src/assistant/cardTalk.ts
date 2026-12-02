// Fala de leigo sobre FATURA de cartão, lida antes do parser genérico.
//
// O parser genérico não conhece os nomes dos cartões do usuário, e por isso:
// "paguei 100 do Inter" virava DESPESA de R$ 100 (a compra já tinha sido
// contada como parcela — regra 10), "passei 840 no Nubank pra pagar o Inter,
// caiu 800" virava RECEITA de R$ 800 (dinheiro do cartão nunca é renda —
// regra 11), "paguei metade da fatura" propunha a fatura inteira e "adiantei
// 200 da fatura" era recusado. Aqui só entra frase que cita um cartão
// CADASTRADO pelo nome; o resto segue o caminho de sempre.
//
// Adiantar e pagar com outro cartão são coisas diferentes:
// - ADIANTAR é pagar parte da fatura que ainda está ABERTA (antes de fechar).
//   Depois do fechamento não existe adiantamento: é pagamento da fatura.
// - PAGAR COM OUTRO CARTÃO é passar o cartão B na maquininha e usar o dinheiro
//   na fatura do cartão A: entrada financiada no B + pagamento da fatura do A.

import type { AppState, CreditCard, ParsedAction } from '../models/types'
import { cardInvoice, currentInvoice } from '../services/cards'
import { fmtBRL, parseMoney } from '../utils/format'
import { normalizeName } from '../utils/text'
import { normalizeNumberWords } from './numbers'

export type CardTalk =
  | { kind: 'actions'; actions: ParsedAction[]; note?: string }
  | { kind: 'answer'; reply: string }

const VALOR = String.raw`(?:r\$\s*)?(\d[\d.]*(?:,\d{1,2})?)(?:\s*(?:reais|conto|pila))?`

const dia = (iso: string) => Number(iso.slice(8, 10))
const metade = (v: number) => Math.round(v * 50) / 100

/** Mês ('YYYY-MM') seguinte. */
const mesSeguinte = (mk: string): string => {
  const [y, m] = mk.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

/** A fatura que ainda dá para adiantar: a atual, se não fechou; senão, a próxima. */
export function invoiceToAdvance(s: AppState, card: CreditCard, today: string) {
  const atual = currentInvoice(s, card, today)
  return today <= atual.closingDate ? atual : cardInvoice(s, card, mesSeguinte(atual.monthKey), today)
}

/** A fatura que está para pagar: a atual com pendência, senão a que ainda está aberta. */
function invoiceToPay(s: AppState, card: CreditCard, today: string) {
  const atual = currentInvoice(s, card, today)
  return atual.pending > 0.009 ? atual : invoiceToAdvance(s, card, today)
}

/** Cartões citados pelo NOME exato (sem acento e sem caixa), na ordem em que aparecem. */
function cardsInText(s: AppState, text: string): CreditCard[] {
  const said = ` ${normalizeName(text)} `
  return (s.cards || [])
    .filter(c => c && !c.archived && normalizeName(c.name))
    .map(c => ({ c, at: said.search(new RegExp(String.raw`(?<![\wà-ÿ])${normalizeName(c.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\wà-ÿ])`)) }))
    .filter(x => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(x => x.c)
}

/**
 * Qual cartão foi PASSADO na maquininha e qual teve a fatura paga. O passado é
 * o que vem logo depois de "passei … no/na" ou de "passando (o/a)"; a ordem da
 * frase não decide ("paguei a fatura do Inter passando o Nubank").
 */
function passedAndPaid(text: string, cards: CreditCard[]): [CreditCard, CreditCard] {
  const depois = (c: CreditCard) => new RegExp(String.raw`(?:\bpassei\s+\S+\s+(?:no|na)|\bpassando\s+(?:o|a)?|\bcom\s+(?:o|a)?)\s*(?:cartao\s+(?:d[oa]\s+)?)?${normalizeName(c.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\wà-ÿ])`).test(text)
  const usado = cards.find(depois) || cards[0]
  return [usado, cards.find(c => c !== usado)!]
}

export function readCardTalk(s: AppState, input: string, today: string): CardTalk | undefined {
  if (!(s.cards || []).some(c => !c.archived)) return undefined
  const text = normalizeName(normalizeNumberWords(input).text).replace(/[?!.]+$/, '').trim()
  const cards = cardsInText(s, text)
  if (!cards.length) return undefined
  const pergunta = /\?\s*$/.test(input.trim()) || /^(?:quando|qnd|qdo|que\s+dia|qual\s+dia|da\s+pra|dá\s+pra|posso|consigo|tem\s+como)\b/.test(text)

  // "Quando fecha o Nubank?" — o dia do fechamento e quanto já tem.
  if (/^(?:quando|qnd|qdo|que\s+dia|qual\s+dia)\b.*\bfecha/.test(text) && cards.length === 1) {
    const inv = invoiceToAdvance(s, cards[0], today)
    return { kind: 'answer', reply: `A fatura do ${cards[0].name} fecha no dia ${dia(inv.closingDate)} e vence no dia ${dia(inv.dueDate)}. Até agora tem ${fmtBRL(inv.total)} nela${inv.paid > 0.009 ? ` e você já adiantou ${fmtBRL(inv.paid)}` : ''}.` }
  }

  // "Dá pra adiantar a fatura do Inter?"
  if (pergunta && /\badiant|\bantecip/.test(text) && cards.length === 1) {
    const card = cards[0]
    const comoFazer = `No chat, diga quanto adiantou (por exemplo "adiantei 200 do ${card.name}") e eu lanço na fatura do mês que ainda está aberta. Ou use "Adiantar fatura" em Cartões e parcelamentos.`
    const atual = currentInvoice(s, card, today)
    if (today > atual.closingDate && atual.pending > 0.009) {
      const proxima = invoiceToAdvance(s, card, today)
      return { kind: 'answer', reply: `Essa não: a fatura do ${card.name} fechou no dia ${dia(atual.closingDate)}. Depois que fecha, é pagar os ${fmtBRL(atual.pending)} até o dia ${dia(atual.dueDate)}. A próxima, que fecha no dia ${dia(proxima.closingDate)}, você pode adiantar. ${comoFazer}` }
    }
    const inv = invoiceToAdvance(s, card, today)
    return { kind: 'answer', reply: `Dá sim: a fatura do ${card.name} está aberta até o dia ${dia(inv.closingDate)}, com ${fmtBRL(inv.pending)} para fechar. ${comoFazer}` }
  }
  if (pergunta) return undefined

  // "Passei 840 no Nubank pra pagar o Inter, caiu 800" — pagar com outro cartão.
  // Em qualquer ordem: "passei 840 no Nubank pra pagar o Inter", "pra pagar o
  // Inter passei 840 no Nubank", "paguei o Inter com o Nubank, passei 840".
  const viaOutro = text.match(new RegExp(String.raw`\bpassei\s+${VALOR}`))
  const pagandoFatura = /\b(?:pra|para)\s+pagar\b|\bpaguei\b/.test(text)
  if (viaOutro && pagandoFatura && cards.length === 2) {
    const [usado, pago] = passedAndPaid(text, cards)
    const cobrado = parseMoney(viaOutro[1])
    const caiu = text.match(new RegExp(String.raw`\b(?:caiu|ficou|sobrou|veio|entrou)\s+${VALOR}`))
    const liquido = caiu ? parseMoney(caiu[1]) : cobrado
    const vezes = text.match(/\b(\d{1,2})\s*x\b|\bem\s+(\d{1,2})\s+vezes\b/)
    if (!(cobrado > 0) || !(liquido > 0) || liquido > cobrado + 0.009) return undefined
    const inv = invoiceToPay(s, pago, today)
    return {
      kind: 'actions',
      actions: [
        { kind: 'financed-cash-inflow', total: cobrado, netReceived: liquido, installments: vezes ? Number(vezes[1] || vezes[2]) : 1, cardName: usado.name, source: `Fatura do ${pago.name}` },
        { kind: 'card-payment', cardName: pago.name, cardId: pago.id, amount: liquido, referenceMonth: inv.monthKey },
      ],
      note: `A dívida passa do ${pago.name} para o ${usado.name}${cobrado > liquido ? `, e a maquininha ficou com ${fmtBRL(cobrado - liquido)}` : ''}. Isso não é renda e o seu saldo em conta não muda.`,
    }
  }
  if (/\bpassando\b.*\bmaquininha\b|\bmaquininha\b.*\bpra\s+pagar\b/.test(text) && cards.length === 2) {
    const [usado, pago] = passedAndPaid(text, cards)
    return { kind: 'answer', reply: `Para registrar a fatura do ${pago.name} paga com o ${usado.name}, diga quanto foi cobrado e quanto caiu, por exemplo: "passei 840 no ${usado.name} pra pagar o ${pago.name}, caiu 800". Ou use "Paguei com outro cartão" em Cartões.` }
  }
  if (cards.length !== 1) return undefined
  const card = cards[0]

  // "Adiantei 200 da fatura do Nubank", "paguei 200 adiantado no Nubank".
  const adiantou = text.match(new RegExp(String.raw`\badiantei\s+${VALOR}`)) || text.match(new RegExp(String.raw`\bpaguei\s+${VALOR}\s+(?:adiantado|antecipado|de\s+adiantamento)\b`))
  if (adiantou) {
    const valor = parseMoney(adiantou[1])
    if (!(valor > 0)) return undefined
    const atual = currentInvoice(s, card, today)
    if (today > atual.closingDate && atual.pending > 0.009) {
      return { kind: 'actions', actions: [{ kind: 'card-payment', cardName: card.name, cardId: card.id, amount: valor, referenceMonth: atual.monthKey }],
        note: `A fatura do ${card.name} já tinha fechado no dia ${dia(atual.closingDate)}, então isso conta como pagamento dela, não como adiantamento.` }
    }
    const inv = invoiceToAdvance(s, card, today)
    if (valor > inv.pending + 0.009) return { kind: 'answer', reply: `A fatura do ${card.name} que fecha no dia ${dia(inv.closingDate)} tem ${fmtBRL(inv.pending)} para pagar, menos que os ${fmtBRL(valor)} que você disse. Confira o valor em Cartões.` }
    return { kind: 'actions', actions: [{ kind: 'card-payment', cardName: card.name, cardId: card.id, amount: valor, referenceMonth: inv.monthKey }],
      note: `Adiantamento: ficam ${fmtBRL(inv.pending - valor)} para a fatura que fecha no dia ${dia(inv.closingDate)}.` }
  }

  // "Paguei metade da fatura do Nubank".
  if (/\bpaguei\s+(?:a\s+)?metade\s+da\s+fatura\b/.test(text)) {
    const inv = invoiceToPay(s, card, today)
    if (!(inv.pending > 0.009)) return undefined
    return { kind: 'actions', actions: [{ kind: 'card-payment', cardName: card.name, cardId: card.id, amount: metade(inv.pending), referenceMonth: inv.monthKey }],
      note: `Metade dos ${fmtBRL(inv.pending)} que estavam pendentes.` }
  }

  // "Paguei 100 do Inter" / "paguei 100 da fatura do Inter": pagamento da
  // fatura, nunca despesa nova. "Paguei 100 NO Inter" pode ser compra — fica
  // com o caminho de sempre.
  const doCartao = text.match(new RegExp(String.raw`^(?:eu\s+)?paguei\s+${VALOR}\s+(?:da\s+fatura\s+)?d[oa]\s+(?:cartao\s+(?:d[oa]\s+)?)?(.+)$`))
  if (doCartao && normalizeName(doCartao[2]) === normalizeName(card.name)) {
    const valor = parseMoney(doCartao[1])
    if (!(valor > 0)) return undefined
    const inv = invoiceToPay(s, card, today)
    if (!(inv.pending > 0.009)) return undefined
    return { kind: 'actions', actions: [{ kind: 'card-payment', cardName: card.name, cardId: card.id, amount: valor, referenceMonth: inv.monthKey }] }
  }
  return undefined
}
