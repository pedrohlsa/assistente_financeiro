import { ChipRow } from '../components/design'
// Assistente — a tela é fina de propósito.
//
// Toda a interpretação (segmentação, cobertura, roteamento local×remoto,
// rascunhos, correções) vive em `src/assistant/orchestrator.ts`. Antes ela
// estava espalhada aqui em dois `if`, e era por isso que metade da mensagem se
// perdia. Aqui só há: enviar, renderizar e confirmar.

import React, { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { applyAssistantBatch, useStore } from '../store/store'
import { remoteBridge } from '../services/ai'
import { orchestrate } from '../assistant/orchestrator'
import { buildCapabilities } from '../assistant/capabilities'
import type { AssistantDraft } from '../assistant/drafts'
import { isActionFailure } from '../assistant/contracts'
import { mensagemDaExecucao } from '../assistant/claims'
import type { ActionFailure, AssistantClarification } from '../assistant/contracts'
import { ChatMessage, ProposedAction } from '../models/types'
import { nowTime, uid } from '../utils/format'
import { Icon, useToast } from '../components/ui'
import { ProposalCard } from '../components/ProposalCard'
import { isBusiness, isDriver, shouldAsk99Fee } from '../services/profile'
import { plainChatText } from '../utils/text'
import { fmtBRL } from '../utils/format'
import { listenOnce, SPEECH_MESSAGES, SpeechError, speechAvailable, stopListening } from '../services/speech'
import { assistantSuggestions } from '../assistant/suggestions'
import { falaSimples } from '../assistant/plainSpeech'
import type { ConversationFocus } from '../assistant/conversation'

/**
 * Resposta que manda a pessoa a uma tela ("Configure em Mais → Configurações
 * → Planejamento mensal") ganha o botão que leva até lá: ler o caminho e ir
 * procurar é justamente o que quem não é do ramo não faz.
 */
const ATALHOS: [RegExp, string, string][] = [
  [/Planejamento mensal/, '/config?secao=renda', 'Abrir planejamento mensal'],
  [/Cart[õo]es e (?:parcelamentos|compras parceladas)|\bCart[õo]es\b.*(?:fatura|Paguei com outro)/, '/cartoes', 'Abrir cartões'],
  [/Mais → Planejamento\b|\bem Planejamento\b|Contas e entradas/, '/planejamento', 'Abrir contas e entradas'],
  [/\bAgenda\b/, '/agenda', 'Abrir agenda'],
]
function atalhosDaResposta(texto: string): { to: string; label: string }[] {
  const vistos = new Set<string>()
  return ATALHOS.filter(([re, to]) => re.test(texto) && !vistos.has(to) && vistos.add(to)).map(([, to, label]) => ({ to, label }))
}

export default function Chat() {
  const { state, dispatch } = useStore()
  const toast = useToast()
  const location = useLocation() as any
  const [input, setInput] = useState('')
  // A cada abertura do assistente os exemplos começam de outro ponto.
  // A cada abertura e a cada mensagem enviada, os exemplos começam de outro ponto.
  const [giro, setGiro] = useState(() => 1 + Math.floor(Math.random() * 1000))
  const [recording, setRecording] = useState(false)
  const voiceSession = useRef(0)
  // Botão de microfone que não faz nada é pior do que botão nenhum: some quando
  // o aparelho não tem ditado.
  const [micOk, setMicOk] = useState(true)
  const [thinking, setThinking] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const askHandled = useRef(false)
  const businessMode=isBusiness(state.settings)
  const driverMode = isDriver(state.settings)

  /**
   * Rascunho da conversa em andamento. Fica em memória de propósito: uma
   * pergunta pendente NÃO deve ressuscitar depois de recarregar o app.
   */
  const draftRef = useRef<AssistantDraft | null>(null)
  /** Proposta ainda na tela — alvo das correções ("não foi 100, foi 80"). */
  const pendingRef = useRef<{ msgId: string; actions: ProposedAction[] } | null>(null)
  /**
   * Pergunta de esclarecimento ainda aberta. Sem ela o orquestrador não sabe
   * que a próxima mensagem é a RESPOSTA de uma pergunta, e o efeito embutido em
   * cada opção nunca era aplicado: clicar num botão mandava o rótulo como texto
   * solto e o usuário recebia a mensagem genérica de ajuda.
   */
  const clarificationRef = useRef<{ msgId: string; value: AssistantClarification } | null>(null)
  const restoredContext = useRef(false)
  if (!restoredContext.current) {
    // Voltar de outra tela mantém os cartões visíveis da mesma sessão.
    // Na inicialização do app, a reidratação já removeu os cartões antigos.
    const recent = state.chat.slice().reverse()
    const proposal = recent.find(m => m.proposal?.some(p => !p.outcome?.ok))
    const clarification = recent.find(m => m.clarification)
    if (proposal) pendingRef.current = { msgId: proposal.id, actions: proposal.proposal.filter(p => !p.outcome?.ok) }
    if (clarification) clarificationRef.current = { msgId: clarification.id, value: clarification.clarification }
    restoredContext.current = true
  }
  /**
   * Foco conversacional. Fica em memoria pelo mesmo motivo do rascunho: "e mes
   * passado?" so faz sentido enquanto a conversa esta acontecendo, e uma
   * referencia que ressuscita depois do reload aponta para algo que o usuario
   * ja esqueceu.
   */
  const focusRef = useRef<ConversationFocus | undefined>(undefined)

  const caps = buildCapabilities(state)

  const send = async (text: string, displayText = text) => {
    setGiro(g => g + 1)
    const t = text.trim()
    if (!t || thinking) return
    if (recording) {
      voiceSession.current++
      stopListening()
      setRecording(false)
    }
    const previousClarification = clarificationRef.current
    const previousProposal = pendingRef.current
    if (previousClarification) dispatch({ type: 'chatClearClarification', id: previousClarification.msgId })
    dispatch({ type: 'chat', msg: { id: uid(), role: 'user', text: displayText.trim(), time: nowTime() } })
    setInput('')
    setThinking(true)

    const out = await orchestrate({
      state,
      message: t,
      // Sem histórico da conversa: as respostas LOCAIS anteriores carregam
      // descrição, valor e saldo de lançamento, e iam para a IA remota junto com
      // as perguntas. O que o remoto precisa saber da conversa sai do foco, do
      // rascunho e da proposta na tela, como estrutura — ver remoteContext.ts.
      draft: draftRef.current || undefined,
      pending: previousProposal?.actions.map(p => ({
        id: p.id, action: p.action, engine: p.engine || 'local', confidence: p.confidence || 'high',
      })),
      pendingClarification: previousClarification?.value,
      focus: focusRef.current,
      remoteEnabled: state.settings.remoteAi !== false,
      ...remoteBridge(),
      devDiagnostics: import.meta.env?.DEV === true,
    })
    setThinking(false)
    if (out.correctedPending && previousProposal && pendingRef.current !== previousProposal) {
      if (clarificationRef.current === previousClarification) clarificationRef.current = null
      dispatch({ type: 'chat', msg: { id: uid(), role: 'assistant', time: nowTime(),
        text: 'A proposta mudou enquanto eu lia sua mensagem. Diga de novo o que quer corrigir ou acrescentar.' } })
      return
    }

    if (out.response.diagnostics) {
      // Só em desenvolvimento; nunca aparece para o usuário final e nunca
      // registra valores financeiros completos.
      // eslint-disable-next-line no-console
      console.debug('[assistant]', {
        engine: out.response.diagnostics.engine,
        coverage: out.response.diagnostics.coverage,
        clauses: out.response.diagnostics.clauses.map(c => `${c.intent}${c.handled ? '' : '?'}`),
        rejected: out.response.diagnostics.rejected,
        ms: out.response.diagnostics.elapsedMs,
      })
    }

    draftRef.current = out.draft
    if (out.focus) focusRef.current = out.focus
    // Correção aplicada: a proposta antiga some da mensagem anterior.
    if (out.correctedPending) {
      if (previousProposal) dispatch({ type: 'chatResolve', id: previousProposal.msgId })
      pendingRef.current = null
    }

    const msgId = uid()
    const proposal: ProposedAction[] | undefined = out.response.actions.length
      ? out.response.actions.map(a => ({
          id: a.id, action: a.action, engine: a.engine,
          confidence: a.confidence, duplicateWarning: a.duplicateWarning,
          patternWarning: a.patternWarning,
        }))
      : undefined

    dispatch({
      type: 'chat',
      msg: {
        id: msgId, role: 'assistant', text: out.response.reply, time: nowTime(),
        proposal,
        preferenceProposal: out.preferenceMutation,
        clarification: out.response.mode === 'clarify' ? (out.response as any).clarification : undefined,
        engine: out.response.engine,
        contractVersion: out.response.version,
      },
    })

    // `keepPending`: explicar não é cancelar. A proposta continua no card da
    // mensagem anterior, e a frase seguinte ("quantas vezes eu fiz isso?",
    // "não, foi 80") ainda se refere a ela.
    if (proposal) pendingRef.current = { msgId, actions: proposal }
    else if (!out.keepPending) pendingRef.current = null
    if (previousClarification) dispatch({ type: 'chatClearClarification', id: previousClarification.msgId })
    clarificationRef.current = out.response.mode === 'clarify' ? { msgId, value: out.response.clarification } : null
  }

  // pergunta vinda da Home
  useEffect(() => {
    const ask = location.state?.ask
    if (ask && !askHandled.current) {
      askHandled.current = true
      window.history.replaceState({}, '')
      send(ask)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 999999 })
    window.scrollTo({ top: document.body.scrollHeight })
  }, [state.chat.length])

  useEffect(() => {
    let vivo = true
    speechAvailable().then(ok => { if (vivo) setMicOk(ok) })
    return () => {
      vivo = false
      voiceSession.current++
      stopListening()
    }
  }, [])

  // ---------- Confirmação ----------

  const updateProposal = (msgId: string, next: ProposedAction[]) => {
    dispatch({ type: 'chatUpdateProposal', id: msgId, proposal: next })
    if (pendingRef.current?.msgId === msgId) {
      const remaining = next.filter(p => !p.outcome?.ok)
      pendingRef.current = remaining.length ? { msgId, actions: remaining } : null
    }
  }

  const commit = (msgId: string, items: ProposedAction[], all: ProposedAction[]) => {
    const origem = state.chat.find(m => m.id === msgId)
    const { results, applied } = applyAssistantBatch(
      dispatch, state, items.map(p => ({ id: p.id, action: p.action })), 'ai',
      // Auditoria: o motor que produziu a proposta e o ID da mensagem que a
      // originou. O texto da conversa NÃO vai junto — ele já está em `chat`.
      { engine: origem?.engine as any, messageId: msgId },
    )
    const byId = new Map(results.map(r => [r.actionId, r]))

    // Cada card recebe o SEU resultado. Nada de "não encontrei a meta" para
    // cartão inexistente ou fatura sem pendência.
    const next = all.map(p => {
      const r = byId.get(p.id)
      if (!r) return p
      if (isActionFailure(r)) return { ...p, outcome: { ok: false, message: r.message } }
      // Lote atômico que falhou: NADA foi gravado, então marcar os outros itens
      // como "registrado" seria mentira — e travava a interface, porque só quem
      // não tem `outcome` pode ser editado ou removido para tentar de novo.
      if (!applied) return p
      return { ...p, outcome: { ok: true } }
    })
    updateProposal(msgId, next)

    const okCount = results.filter(r => r.ok).length
    // `filter(predicado)` não estreita o tipo do array sob `strict: false`;
    // o laço com o predicado estreita sempre (ver regra 24).
    const failures: ActionFailure[] = []
    for (const r of results) if (isActionFailure(r)) failures.push(r)

    // "Registrado" só depois de o lote atômico ser gravado (assistant/claims.ts).
    const text = mensagemDaExecucao(applied, okCount, failures)
    dispatch({ type: 'chat', msg: { id: uid(), role: 'assistant', text, time: nowTime(), batchId: undefined } })
    if (applied) toast({ text: okCount > 1 ? `${okCount} registros salvos.` : 'Registro salvo.' })

    // Regra da 99: pergunta separada, só no perfil motorista e só para receita
    // de corridas. Citar a 99 nunca desconta sozinho.
    if (applied) {
      const fee = state.settings.platform99Fee
      if (items.some(p => shouldAsk99Fee(state, p.action))) {
        const feeId = uid()
        dispatch({
          type: 'chat',
          msg: {
            id: feeId, role: 'assistant', time: nowTime(),
            text: 'Você quer registrar a taxa da 99 agora? Ela só deve entrar quando o saque realmente acontecer.',
            proposal: [{
              id: uid(),
              action: { kind: 'expense', amount: fee, category: 'outros-out', description: 'Taxa 99' },
              engine: 'local', confidence: 'high',
            }],
          },
        })
      }
    }
  }

  const cancel = (msgId: string) => {
    dispatch({ type: 'chatResolve', id: msgId })
    if (pendingRef.current?.msgId === msgId) pendingRef.current = null
    if (clarificationRef.current?.msgId === msgId) clarificationRef.current = null
    dispatch({ type: 'chat', msg: { id: uid(), role: 'assistant', text: 'Ok, descartei. Pode reformular se quiser.', time: nowTime() } })
  }

  const confirmPreference = (msgId: string) => {
    const mutation = state.chat.find(m => m.id === msgId)?.preferenceProposal
    if (!mutation) return
    if (mutation.type === 'upsert') dispatch({ type: 'assistantPreferenceUpsert', preference: mutation.preference })
    else dispatch({ type: 'assistantPreferenceRemove', id: mutation.id })
    dispatch({ type: 'chatResolve', id: msgId })
    dispatch({ type: 'chat', msg: { id: uid(), role: 'assistant', text: mutation.type === 'upsert'
      ? 'Preferência salva. Vou usá-la nas próximas mensagens.'
      : 'Preferência removida. Os lançamentos antigos continuam iguais.', time: nowTime() } })
  }

  const chooseClarification = (msgId: string, value: string, label: string) => {
    const current = clarificationRef.current
    if (current?.msgId !== msgId) return
    const useValue = current.value.field === 'invoice-reference' || current.value.field === 'date-choice'
      || current.value.field === 'card-purchase-declined'
    send(useValue ? value : label || value, label || value)
  }

  // ---------- Voz ----------

  const startVoice = async () => {
    // No APK quem ouve é o app de voz do Android; no navegador, a Web Speech
    // API. `listenOnce` esconde essa diferença — a tela só pede uma fala.
    const session = ++voiceSession.current
    if (recording) {
      stopListening()
      setRecording(false)
      return
    }
    setRecording(true)
    try {
      const { text, cancelled } = await listenOnce('Fale o que você quer registrar')
      if (voiceSession.current !== session) return
      setRecording(false)
      // Desistir de falar não é erro: nada de mensagem de falha.
      if (!cancelled && text.trim()) send(text)
    } catch (e) {
      if (voiceSession.current !== session) return
      setRecording(false)
      const motivo = e instanceof SpeechError ? e.reason : 'error'
      toast({ text: SPEECH_MESSAGES[motivo] })
    }
  }

  const ultimaMensagem = state.chat[state.chat.length - 1]
  const esperandoResposta = !!ultimaMensagem && ultimaMensagem.role === 'assistant'
    && (!!ultimaMensagem.proposal?.some(p => !p.outcome?.ok) || !!ultimaMensagem.clarification?.options?.length || !!ultimaMensagem.preferenceProposal)

  return (
    <div className="chat-screen fade-slide">
      <div className="spread" style={{ marginBottom: 12 }}>
        <h1>Assistente</h1>
        <div className="row" style={{ gap: 12 }}>
          <button className="link" onClick={() => window.location.reload()} title="Recarregar dados">↻ Atualizar</button>
          {state.chat.length > 0 && <button className="link" onClick={() => { pendingRef.current = null; draftRef.current = null; clarificationRef.current = null; focusRef.current = undefined; dispatch({ type: 'chatClear' }) }}>Limpar</button>}
        </div>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        {state.chat.length === 0 && (
          <div className="card" style={{ background: 'var(--accent-soft)', borderColor: 'transparent' }}>
            <h3 style={{ marginBottom: 6 }}>O que aconteceu hoje?</h3>
            <p className="small muted">
              {businessMode?'Conte um atendimento ou uma compra do salão. Por exemplo, “comprei cola por 45 reais”.':driverMode
                ? 'Escreva ou fale naturalmente: ganhos, gastos, km, abastecimentos e manutenções — ou pergunte sobre seu dinheiro. Pode mandar tudo numa mensagem só.'
                : 'Escreva ou fale naturalmente: o que entrou, o que saiu, contas e metas — ou pergunte sobre seu dinheiro. Pode mandar tudo numa mensagem só.'}
            </p>
          </div>
        )}

        {state.chat.map(m => (
          <div key={m.id} className={`bubble ${m.role === 'user' ? 'user' : 'ai'}`}>
            {m.role==='user'?plainChatText(m.text):(driverMode ? plainChatText(m.text) : falaSimples(plainChatText(m.text))).split(/(R\$[\s\u00a0]*[\d.]+,\d{2})/g).map((part,i)=>part.startsWith('R$')?<strong className="chat-money" key={i}>{part}</strong>:part)}

            {m.role !== 'user' && atalhosDaResposta(m.text).length > 0 && (
              <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {atalhosDaResposta(m.text).map(at => <Link key={at.to} to={at.to} className="btn btn-soft btn-sm">{at.label}</Link>)}
              </div>
            )}

            {/* LEGADO: mensagens salvas antes do contrato v1 */}
            {m.pending && m.pending.length > 0 && (
              <div style={{ marginTop: 10 }} className="tiny muted">
                Esta proposta é de uma versão anterior do assistente e não pode mais ser confirmada. Mande de novo, por favor.
              </div>
            )}

            {m.clarification?.options && m.clarification.options.length > 0 && (
              <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {m.clarification.options.map(o => (
                  <button key={o.value} className="btn btn-soft btn-sm"
                    onClick={() => chooseClarification(m.id, o.value, o.label)}>{driverMode ? o.label : falaSimples(o.label)}</button>
                ))}
                <button className="btn btn-danger-soft btn-sm" onClick={() => cancel(m.id)}>Cancelar</button>
              </div>
            )}

            {m.proposal && m.proposal.length > 0 && (
              <ProposalCard
                proposal={m.proposal}
                categories={state.categories}
                caps={caps}
                simples={!driverMode}
                onConfirmAll={() => commit(m.id, m.proposal!.filter(p => !p.outcome?.ok), m.proposal!)}
                onConfirmOne={id => commit(m.id, m.proposal!.filter(p => p.id === id), m.proposal!)}
                onEdit={(id, action) => updateProposal(m.id, m.proposal!.map(p => (p.id === id ? { ...p, action, outcome: undefined } : p)))}
                onRemove={id => {
                  const next = m.proposal!.filter(p => p.id !== id)
                  updateProposal(m.id, next)
                  if (!next.length) cancel(m.id)
                }}
                onCancel={() => cancel(m.id)}
              />
            )}

            {m.preferenceProposal && (
              <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-soft btn-sm" onClick={() => confirmPreference(m.id)}>Confirmar</button>
                <button className="btn btn-danger-soft btn-sm" onClick={() => cancel(m.id)}>Cancelar</button>
              </div>
            )}
          </div>
        ))}

        {thinking && (
          <div className="bubble ai" role="status" aria-label="Pensando">
            <span className="thinking-dots"><span>●</span><span>●</span><span>●</span></span>
          </div>
        )}
        {/* As sugestões continuam depois da primeira mensagem: sumiam ali, e
            quem não sabe o que perguntar ficava diante de um campo vazio. Só
            saem enquanto há proposta ou pergunta esperando resposta, para um
            toque não ser lido como correção do que está na tela. */}
        {!thinking && !esperandoResposta && (
          <ChipRow label="Sugestões do perfil">
            {assistantSuggestions(state, { now: new Date(), seed: giro }).map(sg => (
              // O usuário precisa saber o que o toque vai fazer antes de tocar:
              // atalho começa um registro (e termina num Confirmar), pergunta
              // só consulta e nunca mexe em nada.
              <button
                key={sg.text}
                className={`chip ${sg.kind === 'shortcut' ? 'chip-shortcut' : ''}`}
                title={sg.kind === 'shortcut' ? 'Atalho de registro — ainda vai pedir confirmação' : 'Pergunta — não registra nada'}
                onClick={() => send(sg.text)}
              >
                {sg.kind === 'shortcut' ? '+ ' : ''}{sg.text}
              </button>
            ))}
          </ChipRow>
        )}
      </div>

      <div className="chat-input-bar">
        <textarea
          rows={1}
          placeholder={recording ? 'Ouvindo...' : businessMode?'Fiz uma extensão de cílios…':driverMode?'Fiz 320 de corridas…':'O que entrou ou saiu?'}
          value={input}
          onChange={e => {
            setInput(e.target.value)
            // Cresce com o conteúdo até o teto de CSS (max-height), aí rola.
            e.target.style.height = 'auto'
            e.target.style.height = `${e.target.scrollHeight}px`
          }}
          onKeyDown={e => {
            // Enter envia; Shift+Enter quebra linha, como em qualquer chat.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send(input)
              ;(e.target as HTMLTextAreaElement).style.height = 'auto'
            }
          }}
        />
        {micOk && (
          <button className={`icon-btn secondary ${recording ? 'recording' : ''}`}
            aria-label={recording ? 'Parar de ouvir' : 'Falar'} onClick={startVoice}>{Icon.mic}</button>
        )}
        <button className="icon-btn" aria-label="Enviar" onClick={() => send(input)}>{Icon.send}</button>
      </div>
    </div>
  )
}
