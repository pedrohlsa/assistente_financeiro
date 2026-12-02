import assert from 'node:assert/strict'
import { stateForGoalDisplay } from '../src/services/displayTarget'
import { parseNaturalFull } from '../src/services/nlp'
import { askAssistant } from '../src/services/ai'
import { currentBalance, kmCost } from '../src/services/calc'
import { plainChatText } from '../src/utils/text'
import { AppState, Transaction } from '../src/models/types'
import { DEFAULT_CATEGORIES } from '../src/data/categories'
import { runNavigationTests } from '../tests/navigation'
import { createDeferredSave } from '../src/store/persistence'
import { hydrateForTest, reducer } from '../src/store/store'

// Uma agenda concluída não é receita. Uma confirmação repetida registra um único recebimento.
{
  const initial=hydrateForTest({settings:{profile:'negocio'},businessClients:[{id:'a',name:'Ana'}]})
  assert.equal(initial.settings.monthlyProfitTarget,0)
  const old=hydrateForTest({settings:{onboarded:true,monthlyProfitTarget:4500}})
  assert.equal(stateForGoalDisplay(old).settings.monthlyProfitTarget,0)
  assert.equal(old.settings.monthlyProfitTarget,4500)
  const confirmed=reducer(old,{type:'settings',patch:{monthlyProfitTarget:4500}})
  assert.equal(stateForGoalDisplay(confirmed).settings.monthlyProfitTarget,4500)
  const appointment={id:'hora',clientId:'a',date:'2026-01-15',service:'Cílios',price:180.5,status:'completed' as const}
  const done=reducer(initial,{type:'saveBusinessAppointment',appointment})
  assert.equal(done.transactions.length,0)
  const tx:Transaction={id:'tx',type:'income',category:'atendimentos',date:appointment.date,amount:180.5,businessAppointmentId:'hora',businessClientId:'a'}
  const paid=reducer(done,{type:'addTx',tx})
  assert.equal(paid.transactions.length,1)
  assert.equal(reducer(paid,{type:'addTx',tx:{...tx,id:'retry'}}),paid)
  assert.equal(reducer(done,{type:'addTx',tx:{...tx,businessClientId:'outra'}}),done)
  assert.equal(hydrateForTest(JSON.parse(JSON.stringify(paid))).transactions[0].businessClientId,'a')
}

const state = (): AppState => ({
  settings: {
    name: 'Teste', currency: 'BRL', theme: 'light', profile: 'driver',
    priority: '', onboarded: true, demo: false, monthlyProfitTarget: 4500,
    safetyMarginPct: 10, workDays: [1, 2, 3, 4, 5, 6],
    homeCards: ['km'], fuelPricePerLiter: 0, kmPerLiter: 0,
    minPerKm: 0, comfortPerKm: 0, fixedMonthlyCosts: 0,
    notifications: true, balance: 0, ask99Fee: true, platform99Fee: 1,
    remoteAi: true,
  },
  transactions: [], categories: DEFAULT_CATEGORIES, workSessions: [],
  fuelRecords: [], vehicle: null, maintenance: [], goals: [], deficits: [],
  recurring: [], budgets: [], chat: [], dismissedDeficitDates: [],
  cards: [], installmentPlans: [], installments: [], cardPayments: [], cardCharges: [],
})

{
  const { actions } = parseNaturalFull(
    'Fiz uma corrida, ganhei 150 depois fiz mais 47 reais em uma corrida privada',
    { driver: true },
  )
  const incomes = actions.filter(a => a.kind === 'income')
  assert.deepEqual(incomes.map(a => a.amount), [150, 47])
  assert.ok(incomes.every(a => a.category === 'corridas'))
  assert.equal(actions.find(a => a.kind === 'work')?.trips, 2)
}

{
  const { actions } = parseNaturalFull(
    'ACABEI de ABASTECER 190 no posto, deu 41 litros estou atualmente com 220.007 km rodados',
    { driver: true },
  )
  const fuel = actions.find(a => a.kind === 'fuel')
  assert.deepEqual(fuel, { kind: 'fuel', amount: 190, liters: 41, odometer: 220007 })
  assert.equal(actions.some(a => a.kind === 'work' && a.km), false)
}

{
  const { actions } = parseNaturalFull(
    'Ganhei 430 UBER, mais 399 da 99, gastei 163 reais de gasolina deram 24 litros, consegui rodar 161km',
    { driver: true },
  )
  const incomes = actions.filter(a => a.kind === 'income')
  assert.deepEqual(incomes.map(a => [a.amount, a.description]), [[430, 'Uber'], [399, '99']])
  const fuel = actions.find(a => a.kind === 'fuel')
  assert.equal(fuel?.amount, 163)
  assert.equal(fuel?.liters, 24)
  const work = actions.find(a => a.kind === 'work')
  assert.equal(work?.km, 161)
  // Plataforma é origem de receita, não viagem: sem quantidade dita, nada de
  // "2 viagens" inventadas (regra 34).
  assert.equal(work?.trips, undefined)
}

{
  const { actions } = parseNaturalFull('MAIS uma corrida de 49 reais', { driver: true })
  assert.equal(actions.find(a => a.kind === 'income')?.amount, 49)
  assert.equal(actions.find(a => a.kind === 'work')?.trips, 1)
}

{
  const { actions } = parseNaturalFull('Fiz uma corrida na 99 no valor de 37 reais', { driver: true })
  assert.equal(actions.find(a => a.kind === 'income')?.amount, 37)
  assert.equal(actions.find(a => a.kind === 'income')?.description, '99')
}

{
  const reply = askAssistant(state(), 'Vou te passar quantos km fiz hoje, quanto ganhei e quanto gastei, beleza?')
  assert.equal(reply.actions, undefined)
  assert.match(reply.text, /^Claro\./)
}

{
  const s = state()
  s.budgets = [{ id: 'food', category: 'alimentacao', limit: 350 }]
  const reply = askAssistant(s, 'Gastei 200 reais em almoço hoje, quanto ainda tenho de limite para alimentação?')
  assert.equal(reply.actions?.length, 1)
  assert.match(reply.text, /R\$\s*150,00/)
}

{
  assert.equal(plainChatText('Você ainda tem **R$ 150,00** e `R$ 20,00` hoje.'), 'Você ainda tem R$ 150,00 e R$ 20,00 hoje.')
  assert.deepEqual(kmCost(state()), {
    fuelPerKm: 0, maintenancePerKm: 0, fixedPerKm: 0,
    operational: 0, total: 0, minRecommended: 0, comfort: 0,
  })
}

const navChecks = runNavigationTests()

{
  const original = state()
  original.settings.balanceAsOf = '2026-09-01'
  const minha: Transaction = { id: 'local', type: 'income', date: '2026-09-10', amount: 50, category: 'outros-in' }
  const nova: Transaction = { ...minha, id: 'do-backup', amount: 100 }
  original.transactions = [minha]
  const backup = {
    ...original,
    transactions: [{ ...minha, amount: 999 }, nova, { ...nova, amount: 200 }, null] as unknown as Transaction[],
    workSessions: 'lista inválida' as unknown as AppState['workSessions'],
    chat: [null, {
      id: 'chat-backup', role: 'assistant', text: 'Confirmar a despesa?', time: '12:00',
      proposal: [{ id: 'despesa-antiga', action: { kind: 'expense', amount: 200, category: 'casa' } }],
      clarification: { question: 'Escolha erro antigo', options: [{ label: 'Sim', value: 'sim' }] },
    }] as unknown as AppState['chat'],
  }
  const merged = reducer(original, { type: 'mergeState', state: backup })
  assert.deepEqual(merged.transactions, [minha, nova], 'a mescla mantém o item local e insere cada ID novo uma vez')
  assert.equal(currentBalance(merged, '2026-09-15'), 150)
  assert.deepEqual(reducer(merged, { type: 'mergeState', state: backup }).transactions, merged.transactions)

  const recovered = hydrateForTest(backup)
  const restored = reducer(original, { type: 'hydrate', state: backup })
  assert.deepEqual(restored, recovered, 'restauração e recarga passam pela mesma limpeza')
  assert.deepEqual(restored.transactions.map(t => [t.id, t.amount]), [['local', 999], ['do-backup', 100]])
  assert.equal(restored.chat.length, 1)
  assert.equal(restored.chat[0].text, 'Confirmar a despesa?')
  assert.equal(restored.chat[0].proposal, undefined)
  assert.equal(restored.chat[0].clarification, undefined)
}

{
  const disk: Array<{ amount: number }> = []
  const save = createDeferredSave<{ amount: number }>(s => disk.push(s), 10)
  save.queue({ amount: 100 })
  save.queue({ amount: 180 })
  save.flush() // a página sai antes de vencer o debounce
  assert.deepEqual(disk, [{ amount: 180 }])
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(disk.length, 1, 'o timer cancelado não grava outra vez')
  save.queue({ amount: 999 })
  save.cancel() // reset remove a chave e cancela o estado antigo
  save.flush()
  assert.equal(disk.length, 1, 'sair após reset não ressuscita os dados antigos')
  save.queue({ amount: 0 })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(disk, [{ amount: 180 }, { amount: 0 }])
  save.cancel()
}

// App instalado no iPhone pela web: manifesto, ícones, metas do Safari e o
// service worker que deixa abrir sem internet.
{
  const { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'))
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  const png = (f: string) => { const b = readFileSync('public' + f); assert.equal(b.toString('hex', 1, 4), '504e47', f); return [b.readUInt32BE(16), b.readUInt32BE(20)] }
  for (const icon of manifest.icons) {
    const [w, h] = png(icon.src)
    assert.equal(`${w}x${h}`, icon.sizes, icon.src)
  }
  assert.deepEqual(png('/icons/apple-touch-icon.png'), [180, 180])
  const html = readFileSync('index.html', 'utf8')
  for (const tag of ['rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon" href="/icons/apple-touch-icon.png"', 'name="apple-mobile-web-app-capable" content="yes"', 'viewport-fit=cover']) {
    assert.ok(html.includes(tag), tag)
  }

  const dir = mkdtempSync(join(tmpdir(), 'assistfin-sw-'))
  mkdirSync(join(dir, 'assets'))
  for (const f of ['index.html', 'assets/index-abc.js', 'assets/Chat-def.js', 'assets/index-abc.js.map', 'sw.js', 'manifest.webmanifest']) writeFileSync(join(dir, f), f)
  execFileSync(process.execPath, ['scripts/build-sw.mjs', dir])
  const sw = readFileSync(join(dir, 'sw.js'), 'utf8')
  const precache = JSON.parse(sw.match(/const PRECACHE = (\[.*\])/)![1])
  assert.deepEqual(precache, ['/', '/assets/Chat-def.js', '/assets/index-abc.js', '/manifest.webmanifest'], 'tela carregada sob demanda entra; .map e o próprio sw.js não')
  assert.ok(sw.includes("url.pathname.startsWith('/api/')"), 'a IA nunca é guardada')
  assert.ok(sw.includes('ignoreVary: true'), 'servidor com "Vary: Origin" não pode invalidar a cópia guardada')
  const v1 = sw.match(/const VERSION = "(\w+)"/)![1]
  writeFileSync(join(dir, 'assets/index-abc.js'), 'mudou')
  execFileSync(process.execPath, ['scripts/build-sw.mjs', dir])
  assert.notEqual(readFileSync(join(dir, 'sw.js'), 'utf8').match(/const VERSION = "(\w+)"/)![1], v1, 'build novo, cache novo')
  rmSync(dir, { recursive: true, force: true })
}

console.log(`Todos os testes do núcleo passaram (inclui ${navChecks} verificações de navegação).`)
