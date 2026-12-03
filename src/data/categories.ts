import { Category, Settings } from '../models/types'
import { BUSINESS_CATEGORIES, isBusiness, isDriver, isDrivingExpense, RIDE_INCOME_CATEGORIES } from '../services/profile'

export const DEFAULT_CATEGORIES: Category[] = [
  // Receitas
  { id: 'corridas', name: 'Corridas', type: 'income', icon: '🚗' },
  { id: 'salario', name: 'Salário', type: 'income', icon: '💼' },
  { id: 'aluguel', name: 'Aluguéis', type: 'income', icon: '🔑' },
  { id: 'freelance', name: 'Freelance', type: 'income', icon: '🧑‍💻' },
  { id: 'vendas', name: 'Vendas', type: 'income', icon: '🏷️' },
  { id: 'outros-in', name: 'Outros', type: 'income', icon: '💰' },
  // Despesas
  { id: 'combustivel', name: 'Combustível', type: 'expense', icon: '⛽' },
  { id: 'alimentacao', name: 'Alimentação', type: 'expense', icon: '🍔' },
  { id: 'manutencao', name: 'Manutenção', type: 'expense', icon: '🔧' },
  { id: 'aluguel-veiculo', name: 'Locação de veículo', type: 'expense', icon: '🚙' },
  { id: 'estacionamento', name: 'Estacionamento', type: 'expense', icon: '🅿️' },
  { id: 'pedagio', name: 'Pedágio', type: 'expense', icon: '🛣️' },
  { id: 'assinaturas', name: 'Assinaturas', type: 'expense', icon: '📱' },
  { id: 'casa', name: 'Casa', type: 'expense', icon: '🏠' },
  { id: 'obra', name: 'Obra e construção', type: 'expense', icon: '🧱' },
  { id: 'lazer', name: 'Lazer', type: 'expense', icon: '🎮' },
  { id: 'compras', name: 'Compras', type: 'expense', icon: '🛍️' },
  { id: 'autocuidado', name: 'Autocuidado', type: 'expense', icon: '🧴' },
  { id: 'outros-out', name: 'Outros', type: 'expense', icon: '📦' },
  // Lista curta de quem NÃO é motorista (02/12/2026). O motorista não vê
  // estas, e quem não é motorista não vê Alimentação, Lazer, Assinaturas e
  // Autocuidado — que continuam existindo para o histórico já gravado.
  { id: 'contas', name: 'Contas', type: 'expense', icon: '🧾' },
  { id: 'mercado', name: 'Mercado', type: 'expense', icon: '🛒' },
  { id: 'saidas', name: 'Lazer e saídas', type: 'expense', icon: '🍻' },
  { id: 'viagem', name: 'Viagem', type: 'expense', icon: '✈️' },
  { id: 'imovel-investimento', name: 'Imóvel e investimento', type: 'expense', icon: '🏢' },
  // Reserva/investimento: usada só por lançamentos type:'saving' (14.3).
  // Arquivada para não aparecer como opção de despesa nos seletores.
  { id: 'reserva', name: 'Reserva', type: 'expense', icon: '🏦', archived: true },
]

const BUSINESS_DEFAULT_CATEGORIES: Category[] = [
  { id: BUSINESS_CATEGORIES.service, name: 'Atendimentos', type: 'income', icon: '✦' },
  { id: BUSINESS_CATEGORIES.sale, name: 'Venda de produtos', type: 'income', icon: '🏷️' },
  { id: BUSINESS_CATEGORIES.materials, name: 'Material e produtos', type: 'expense', icon: '📦' },
  { id: BUSINESS_CATEGORIES.expenses, name: 'Despesas do salão', type: 'expense', icon: '🧾' },
]

export const catById = (cats: Category[], id: string): Category =>
  cats.find(c => c.id === id) || { id, name: id, type: 'expense', icon: '📦' }

/**
 * Categorias que o app pode OFERECER hoje: arquivada some dos seletores, e
 * `reserva` é a exceção histórica (só `type: 'saving'` a usa, e ela nasce
 * arquivada justamente para não aparecer como despesa).
 *
 * Fonte única de propósito. `buildCapabilities` usava este filtro inline e o
 * aprendizado usava outro (só "a categoria existe?"): o resultado é que o
 * aprendizado propunha uma categoria arquivada, a validação recusava por
 * categoria inexistente e o lançamento inteiro sumia.
 */
export const usableCategories = (cats: Category[]): Category[] =>
  cats.filter(c => !c.archived || c.id === 'reserva')

export function isEntryCategoryVisible(category: Category, settings: Settings): boolean {
  if (isBusiness(settings)) return !isDrivingExpense(category.id) && !RIDE_INCOME_CATEGORIES.includes(category.id)
  return !Object.values(BUSINESS_CATEGORIES).some(id => id === category.id)
}

/** Saídas de quem não é motorista, na ordem em que aparecem. */
export const SIMPLE_EXPENSE_ORDER = ['casa', 'contas', 'obra', 'saidas', 'mercado', 'compras', 'viagem', 'imovel-investimento', 'outros-out']
/** Só do motorista: a lista longa de antes (regra 2). */
const DRIVER_ONLY_EXPENSES = ['alimentacao', 'lazer', 'assinaturas', 'autocuidado']
export const SIMPLE_ONLY_EXPENSES = ['contas', 'mercado', 'saidas', 'viagem', 'imovel-investimento']

/** Opções dos formulários e filtros. A consulta do histórico continua independente. */
export function isProfileChoice(category: Category, settings: Settings): boolean {
  if (category.archived) return false
  if (category.custom) return true
  if (category.type === 'expense') {
    // O salão também guarda o autocuidado dela (02/12/2026).
    const escondida = isDriver(settings) ? SIMPLE_ONLY_EXPENSES.includes(category.id)
      : DRIVER_ONLY_EXPENSES.includes(category.id) && !(isBusiness(settings) && category.id === 'autocuidado')
    if (escondida) return false
  }
  if (isBusiness(settings)) {
    if (Object.values(BUSINESS_CATEGORIES).some(id => id === category.id)) return true
    // Gasto pessoal também acontece: o mercado no cartão virava "Despesas do
    // salão". O lucro do salão segue somando só as categorias dele
    // (`businessMovementBucket`). Entrada pessoal fica em Outros.
    return category.type === 'expense' ? isEntryCategoryVisible(category, settings) : category.id === 'outros-in'
  }
  return isEntryCategoryVisible(category, settings) &&
    (isDriver(settings) || (!isDrivingExpense(category.id) && !RIDE_INCOME_CATEGORIES.includes(category.id)))
}

/** As opções de um seletor, na ordem do perfil: no Negócio próprio, as do salão primeiro. */
export function profileCategories(cats: Category[], settings: Settings, type: Category['type']): Category[] {
  const filtered = cats.filter(c => c.type === type && !c.archived && isProfileChoice(c, settings))
  // Fora do motorista, as saídas seguem a ordem combinada; a personalizada
  // entra antes de Outros, que é sempre a última.
  const ordem = (c: Category) => {
    const i = SIMPLE_EXPENSE_ORDER.indexOf(c.id)
    return i >= 0 ? (c.id === 'outros-out' ? 1000 : i) : 500
  }
  const list = type === 'expense' && !isDriver(settings) ? [...filtered].sort((a, b) => ordem(a) - ordem(b)) : filtered
  if (!isBusiness(settings)) return list
  const doSalao = (c: Category) => Object.values(BUSINESS_CATEGORIES).some(id => id === c.id) ? 0 : 1
  return [...list].sort((a, b) => doSalao(a) - doSalao(b))
}

/** Mantém o valor inicial do seletor entre as opções disponíveis deste perfil. */
export function initialCategory(cats: Category[], settings:Settings, type:Category['type'], preferred:string):string {
  const choices=profileCategories(cats,settings,type)
  // No salão o padrão continua sendo do salão: com as categorias pessoais
  // abertas, "compras" ganharia de "Material e produtos".
  if (isBusiness(settings) && !Object.values(BUSINESS_CATEGORIES).some(id=>id===preferred)) return choices[0]?.id ?? ''
  return choices.find(c=>c.id===preferred)?.id ?? choices[0]?.id ?? ''
}

/**
 * Funde as categorias padrão nas categorias já salvas do usuário.
 * - preserva TODAS as categorias atuais, inclusive personalizadas e arquivadas;
 * - acrescenta apenas as padrão que faltam, comparando por `id`;
 * - nunca duplica, nunca renomeia o que o usuário já tem, nunca apaga histórico.
 * Sem isso, quem já usava o app nunca receberia uma categoria padrão nova.
 */
export function mergeDefaultCategories(current?: Category[] | null, settings?: Settings): Category[] {
  const defaults = settings && isBusiness(settings) ? [...DEFAULT_CATEGORIES, ...BUSINESS_DEFAULT_CATEGORIES] : DEFAULT_CATEGORIES
  if (!current?.length) return defaults
  const known = new Set(current.map(c => c.id))
  const missing = defaults.filter(c => !known.has(c.id))
  return missing.length ? [...current, ...missing] : current
}

// Palavras-chave para categorização inteligente (seção 12).
// A ORDEM importa: a primeira categoria cujo termo aparecer no texto ganha.
// Por isso "obra" vem antes de "casa" (cimento/reforma não é conta de casa) e
// "combustivel" vem antes de tudo que possa casar com "gás".
export const CATEGORY_KEYWORDS: Record<string, string[]> = {
  // Os termos são RADICAIS de propósito: 'gasolin'/'gazolin' cobrem a grafia
  // certa e o erro de digitação de sempre ("gazolina"), que antes mandava o
  // gasto para "outros" e sumia do custo de combustível do motorista.
  combustivel: ['gasolin', 'gazolin', 'gasolna', 'etanol', 'alcool', 'álcool', 'diesel', 'dizel', 'disel', 'gnv', 'gás veicular', 'gas veicular', 'gás do carro', 'posto ', 'postos', 'shell', 'ipiranga', 'petrobras', 'br ', 'abasteci', 'combustivel', 'combustível', 'combustievl'],
  obra: ['cimento', 'areia', 'tijolo', 'bloco', 'brita', 'argamassa', 'rejunte', 'telha', 'madeira', 'vergalhão', 'vergalhao', 'material de construção', 'material de construcao', 'obra ', 'obras', 'construção', 'construcao', 'reforma', 'pedreiro'],
  // 'almocei' e 'jantei' cobrem o verbo: "quanto almocei esse mês" é
  // Alimentação, e sem eles a pergunta dava o gasto do mês inteiro.
  alimentacao: ['mcdonald', 'mc donald', 'burger', 'subway', 'habib', 'pizza', 'lanchonete', 'acai', 'açaí', 'almoço', 'almoco', 'almocei', 'almoçar', 'almocar', 'lanchar', 'lanchei', 'almoçamos', 'almocamos', 'janta', 'jantar', 'jantei', 'jantamos', 'lanche', 'lanxe', 'almosso', 'almoso', 'comida', 'ifood', 'restaurante', 'padaria', 'mercad', 'supermercad', 'minimercad', 'hipermercad', 'mercearia', 'sacolão', 'sacolao', 'quitanda', 'café', 'cafe', 'marmita', 'marmitex', 'quentinha', 'prato feito', 'pastel', 'esfirra', 'espetinho', 'churrasco', 'refrigerante', 'refri ', 'sanduíche', 'sanduiche', 'cachorro quente', 'x tudo', 'x salada', 'x bacon', 'x egg', 'x burg', 'tapioca', 'cuscuz', 'pizza', 'burger', 'hamb', 'salgad', 'coxinha', 'açaí', 'acai', 'sorvete', 'pão', 'pao ', 'paes', 'pães', 'pãozinho', 'paozinho', 'leite', 'queijo', 'ovos', 'carne', 'frango', 'arroz', 'feijão', 'feijao', 'fruta', 'verdura', 'açougue', 'acougue', 'hortifruti', 'uma agua', 'uma água', 'umas aguas', 'umas águas', 'garrafa de agua', 'garrafa de água', 'garrafinha', 'agua mineral', 'água mineral', 'agua de coco', 'água de coco', 'agua com gas', 'água com gás'],
  'aluguel-veiculo': [
    'aluguel do carro', 'aluguel de carro', 'aluguel do veículo', 'aluguel de veículo', 'aluguel do veiculo', 'aluguel de veiculo',
    'aluguel da moto', 'aluguel de moto', 'diária do carro', 'diaria do carro', 'diária de carro', 'diaria de carro',
    'diária do veículo', 'diaria do veiculo', 'diária da moto', 'diaria da moto',
    'locação de carro', 'locacao de carro', 'locação do carro', 'locacao do carro', 'locação de veículo', 'locacao de veiculo',
    'carro alugado', 'moto alugada', 'locadora', 'semanal do carro', 'semana do carro', 'mensalidade do carro',
  ],
  manutencao: ['óleo', 'oleo', 'pneu', 'freio', 'pastilha', 'revisão', 'revisao', 'mecânico', 'mecanico', 'oficina', 'borracheiro', 'borracharia', 'funilaria', 'lanternagem', 'alinhamento', 'balanceamento', 'calibragem', 'peça ', 'peca ', 'peças', 'pecas', 'autopeça', 'autopeca', 'filtro', 'vela ', 'velas', 'correia', 'amortecedor', 'conserto', 'câmbio', 'cambio', 'embreagem', 'suspensão', 'suspensao', 'radiador', 'bateria do carro', 'retífica', 'retifica', 'manutenção', 'manutencao', 'lavagem', 'lava ', 'lava jato', 'kit relação', 'kit relacao', 'relação da moto', 'relacao da moto', 'coroa e pinhão', 'coroa e pinhao', 'ducha', 'lâmpada do farol', 'lampada do farol'],
  estacionamento: ['estacionamento', 'estacionei', 'flanelinha', 'flanela ', 'zona azul', 'parquímetro', 'parquimetro'],
  pedagio: ['pedágio', 'pedagio', 'sem parar', 'veloe', 'conectcar'],
  assinaturas: ['netflix', 'spotify', 'assinatura', 'plano', 'internet', 'celular', 'amazon prime', 'disney', 'hbo', 'globoplay', 'youtube premium'],
  // "gás" sozinho NÃO entra aqui: é ambíguo (cozinha ou GNV) e o assistente
  // pergunta em vez de escolher — ver isAmbiguousGas() em services/nlp.ts.
  casa: ['aluguel', 'luz ', 'energia', 'água ', 'agua ', 'gás de cozinha', 'gas de cozinha', 'botijão', 'botijao', 'glp', 'condomínio', 'condominio', 'iptu'],
  lazer: ['cinema', 'bar ', 'bares', 'barzinho', 'balada', 'show ', 'shows', 'jogo', 'festa', 'cerveja', 'passeio'],
  compras: ['roupa', 'tênis', 'tenis', 'shopping', 'loja', 'presente', 'farmácia', 'farmacia', ' camisa', ' camiseta', ' blusa', ' bermuda', ' vestido', ' sapato', ' chinelo', ' sandália', ' sandalia'],
  autocuidado: ['autocuidado', 'auto cuidado', 'cabeleireiro', 'barbeiro', 'barbearia', 'salão', 'salao', 'manicure', 'pedicure', 'cosmético', 'cosmetico', 'skincare', 'academia'],
  corridas: ['corrida', 'uber', '99 ', 'indriver', 'app ', 'aplicativo', 'viagem', 'passageiro'],
  // "Recebi o vale": o adiantamento do salário (vale-refeição também é do emprego).
  salario: ['salário', 'salario', 'pagamento', 'holerite', 'vale ', 'adiantamento', 'decimo terceiro', 'décimo terceiro', '13o salario', 'ferias', 'férias'],
  aluguel: ['aluguel', 'aluguéis', 'alugueis', 'inquilino', 'locação', 'locacao', 'imóvel', 'imovel', 'casa alugada'],
  freelance: ['freela', 'freelance', 'bico', 'job', 'faxina', 'diaria', 'diária', 'servico ', 'serviço ', 'conserto', 'manicure em', 'aula particular'],
  vendas: ['venda', 'vendi', 'sinal ', 'encomenda', 'comissao', 'comissão'],
  // Por último: só decide quando nada mais específico casou. São palavras que
  // SÃO despesa por natureza ("taxa 5", "boleto 300") — sem elas a frase
  // telegráfica caía na ajuda, porque número com substantivo desconhecido não
  // vira gasto (é o que impede "casa 1" de virar R$ 1,00).
  'outros-out': [' taxa', ' tarifa', ' multa', ' boleto', ' juros', ' anuidade'],
}

export function guessCategory(text: string, type: 'income' | 'expense'): string | undefined {
  // O espaço no começo deixa palavra-chave exigir início de palavra: " pao"
  // casa "pao de queijo", nunca "japao".
  // Toda palavra-chave casa no INÍCIO de uma palavra: no meio, 'posto' achava
  // "imposto", 'obra' achava "cobraram" e 'bar' achava "embarque". As curtas
  // terminam em espaço e só casam a palavra inteira ("bar ", não "barbeiro").
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
    if (words.some(w => t.includes(w.startsWith(' ') ? w : ` ${w}`))) {
      const isIncomeCat = ['corridas', 'salario', 'aluguel', 'freelance', 'vendas'].includes(cat)
      if ((type === 'income') === isIncomeCat) return cat
    }
  }
  return undefined
}

// Mora em `assistant/contracts.ts`, que o servidor importa sem empacotador:
// lá ele não pode depender de outro módulo (regra 24).
export { simpleExpenseCategory } from '../assistant/contracts'
