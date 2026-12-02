// Fala simples: o que o assistente diz, reescrito para quem não é do ramo.
// Aplicada só na TELA e só fora do motorista (regra 2). O orquestrador, o
// corpus e a IA continuam com o texto técnico; aqui só se troca FRASE inteira
// de uma lista fechada, nunca um número (o teste PLN-nenhum-numero-muda trava).

const TROCAS: [RegExp, string][] = [
  [/^Entendi isso:/m, 'Vou registrar isto:'],
  [/Confirmar os registros\?/g, 'Posso registrar?'],
  [/(^|\n)Confirmar\?(?=\s*$)/g, '$1Posso registrar?'],
  [/\bReceita de R\$/g, 'Entrada de R$'],
  [/\bDespesa de R\$/g, 'Saída de R$'],
  [/Confirmar pagamento da conta fixa/g, 'Confirmar a conta de todo mês'],
  [/Vincular lançamento existente à conta fixa/g, 'Ligar um registro que já existe à conta de todo mês'],
  [/ \(dado real\)/g, ''],
  [/ Dados reais\./g, ''],
  [/\(previsão\)/g, '(é só previsão)'],
  [/São valores previstos, não realizados\./g, 'Ainda não aconteceu: é o que está previsto.'],
  [/Base: (\d+) lançamentos entre (\S+) e (\S+)\./g, 'Conta feita com $1 registros, de $2 a $3.'],
  [/Base: 1 lançamento em (\S+)\./g, 'Conta feita com 1 registro, de $1.'],
  [/Base: (\d+) lançamentos em (\S+)\./g, 'Conta feita com $1 registros, de $2.'],
  [/(^|\n)Total recebido - /g, '$1Entrou em '],
  [/(^|\n)Total gasto - /g, '$1Saiu em '],
  [/(^|\n)Total recebido\b/g, '$1Entrou'],
  [/(^|\n)Total gasto\b/g, '$1Saiu'],
  [/\bcontas fixas\b/g, 'contas de todo mês'],
  [/\bconta fixa\b/g, 'conta de todo mês'],
  [/\bContas fixas\b/g, 'Contas de todo mês'],
  [/\bConta fixa\b/g, 'Conta de todo mês'],
  [/\blançamentos\b/g, 'registros'],
  [/\blançamento\b/g, 'registro'],
  [/\bLançamentos\b/g, 'Registros'],
  [/\bLançamento\b/g, 'Registro'],
]

export function falaSimples(texto: string): string {
  return TROCAS.reduce((t, [de, para]) => t.replace(de, para), texto)
}

/** O nome de cada tipo de ação no cartão da proposta, fora do motorista. */
const ROTULOS: Record<string, string> = {
  income: 'Entrada',
  expense: 'Saída',
  'recurring-confirm': 'Conta ou entrada de todo mês',
  'financed-cash-inflow': 'Dinheiro do cartão (não é renda)',
  'edit-transaction': 'Corrigir um registro',
  'card-purchase': 'Compra parcelada',
  'card-payment': 'Pagar a fatura',
  balance: 'Saldo da conta',
}

export const rotuloSimples = (kind: string): string | undefined => ROTULOS[kind]
