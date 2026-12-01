// Sonda multi-turno do orquestrador, para LER as respostas (regra 35).
//
//   PERFIL=driver npx tsx scripts/probe-turnos.mts "fiz 320 hoje || OK || quanto falta pra meta?"
//
// PERFIL: driver | autonomo (estados ricos), vazio | vazio-autonomo, ou qualquer
// perfil para um estado limpo (clt, other, negocio). Turnos separados por " || ".
// "OK" confirma a proposta na tela, pelo mesmo applyBatchPure do app.
// Nada vai à IA remota: remoteEnabled é sempre false.
// HOJE=AAAA-MM-DD muda a data do orquestrador, mas resolveLocal lê o relógio
// REAL (regra 35): com HOJE diferente de hoje, "quanto falta pra meta" compara
// dias diferentes. Para perguntas sobre hoje, deixe HOJE de fora.

import { orchestrate } from '../src/assistant/orchestrator'
import { applyBatchPure } from '../src/assistant/execute'
import { autonomoRico, motoristaRico } from '../tests/fixtures/richState'
import { buildState } from '../tests/assistant/harness'
import { todayISO } from '../src/utils/format'

const today = process.env.HOJE || todayISO()
const perfil = process.env.PERFIL || 'driver'
const mk = () => perfil === 'driver' ? motoristaRico(today)
  : perfil === 'autonomo' ? autonomoRico(today)
  : perfil === 'vazio' ? buildState({ profile: 'driver' })
  : perfil === 'vazio-autonomo' ? buildState({ profile: 'autonomo' })
  : buildState({ profile: perfil as any })

for (const conversa of process.argv.slice(2)) {
  let state = mk(); let pending: any; let pendingClarification: any; let draft: any; let focus: any
  console.log('=====', conversa)
  for (const raw of conversa.split(' || ')) {
    if (raw === 'OK' && pending?.length) {
      const r = applyBatchPure(state, pending.map((p: any, i: number) => ({ id: 'p' + i, action: p.action })), { now: { date: today, time: '12:00' } })
      console.log('  [confirmado]', JSON.stringify(r.results.map((x: any) => x.ok ? 'ok' : x.code)))
      state = r.state; pending = undefined; continue
    }
    const out = await orchestrate({ state, message: raw, today, remoteEnabled: false, pending, pendingClarification, draft, focus })
    const r = out.response
    console.log('>', raw)
    console.log('  ', r.mode, '|', r.reply.replace(/\n/g, ' ⏎ ').slice(0, 400))
    for (const a of r.actions) console.log('    ·', JSON.stringify(a.action))
    if (r.mode === 'clarify') console.log('    ?', JSON.stringify(r.clarification).slice(0, 300))
    pending = r.actions.length ? r.actions : out.keepPending ? pending : undefined
    pendingClarification = r.mode === 'clarify' ? r.clarification : undefined
    draft = out.draft === null ? undefined : out.draft ?? draft
    focus = out.focus ?? focus
  }
}
