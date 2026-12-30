import { heldQuestion } from './ask-context'
import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import { ASK_MEMORY_IDLE_MS, type ChatTurn } from '@shared/ipc'
import type { AnswerState } from '../state'
import { setActiveMode } from './active-mode'
import { answerThread } from './answer-thread'
import { assistantIdForMode, useConversationPersistence } from './conversation-persistence'
import { forgetStaleTurns, rememberTurn } from './stale-outputs'

const MAX_STALE_RUNS = 64

/** Mutable follow-up memory owned by App: each ref is also read or written by App's own handlers. */
export interface ConversationMemoryRefs {
  /** Multi-turn memory for plain Ask follow-ups. */
  history: MutableRefObject<ChatTurn[]>
  /** Multi-turn memory for Copilot follow-ups during Listen. */
  copilotHistory: MutableRefObject<ChatTurn[]>
  /** When the last Ask turn completed (renderer half of main's fresh-question staleness check). */
  lastTurnAt: MutableRefObject<number>
  /** The Ask turn waiting for its answer, keyed by run id. */
  pendingUser: MutableRefObject<{ id: string; q: string } | null>
  /** G49: the conversation mode (one persisted thread each) and the composer the thread is bound to. */
  persist: { mode: string; input: string; setInput: (text: string) => void; owner?: string | null; listening?: boolean }
}

export interface ConversationMemory {
  /** The persisted thread Ask is writing to (null until main answers); what composer attachments bind to. */
  activeConversationId: string | null
  /** A conversation boundary ("New chat", a new meeting): clears follow-up memory and starts a fresh persisted thread. */
  newThread(): void
}

/**
 * The effects that keep renderer-side conversation memory in step with the answer hooks: record a
 * completed Ask turn, clear everything when the follow-up memory setting flips, and record completed
 * Copilot suggestions. The effects run in this order, exactly as they did inline in App. A fourth (G15) forgets
 * the runs main reports as stale: their turns leave both memories, and an ambient suggestion still on screen is
 * dismissed, because the transcript line it was built from was corrected. A requested answer stays visible.
 */
export function useConversationMemory(
  askAnswer: AnswerState | null,
  suggest: { answer: AnswerState | null; clear: () => void },
  askFollowUpMemory: boolean | undefined,
  askSaveConversations: boolean | undefined,
  refs: ConversationMemoryRefs
): ConversationMemory {
  const { history, copilotHistory, lastTurnAt, pendingUser, persist } = refs
  const assistantId = assistantIdForMode(persist.mode)
  useLayoutEffect(() => setActiveMode(persist.mode), [persist.mode])
  const persistence = useConversationPersistence({
    assistantId,
    input: persist.input,
    setInput: persist.setInput,
    history,
    lastTurnAt,
    memoryEnabled: askFollowUpMemory === true,
    persistEnabled: askSaveConversations === true,
    owner: persist.owner
  })
  useEffect(() => {
    if (persist.owner === undefined) return
    history.current = []
    copilotHistory.current = []
    lastTurnAt.current = 0
    pendingUser.current = null
  }, [persist.owner])
  const suggestAnswer = suggest.answer
  // The latest card and dismiss handler, read when a report arrives; the subscription itself is made once.
  const latest = useRef(suggest)
  latest.current = suggest
  // Runs main reported stale (bounded): one that finishes recording after its report must not enter memory at all.
  const staleRuns = useRef<string[]>([])

  // When the latest question went out, and whether a meeting was on: main judges the idle window then.
  const sent = useRef({ id: '', at: 0, listening: false })

  // record a completed Ask turn into conversation memory (for follow-ups)
  useEffect(() => {
    const a = askAnswer
    if (a && sent.current.id !== a.id)
      sent.current = { id: a.id, at: Date.now(), listening: persist.listening === true }
    if (!a || a.streaming || a.error) return
    const p = pendingUser.current
    if (!p || p.id !== a.id) return
    pendingUser.current = null
    if (a.completion === 'incomplete') return // user cancelled (no error) — don't record a truncated turn
    if (staleRuns.current.includes(a.id)) return
    // The request belongs to the mode it was SENT in. If the mode changed while it ran, it is filed in that mode's own
    // thread and never enters the current mode's follow-up context.
    const thread = answerThread(a.modeId, assistantId)
    if (thread.current) {
      // Turns past the idle window are gone, as main ruled for this question. A meeting keeps them.
      const { at, listening } = sent.current
      if (!listening && at - lastTurnAt.current > ASK_MEMORY_IDLE_MS) history.current = []
      const question: ChatTurn = { role: 'user', content: p.q }
      rememberTurn(question, a.id)
      const next: ChatTurn[] = [...history.current, question, { role: 'assistant', content: a.text }]
      history.current = next.slice(-12)
      lastTurnAt.current = Date.now()
    }
    persistence.record(a.id, p.q, a.text, thread.assistantId)
  }, [askAnswer])

  // Flipping follow-up memory is itself a conversation boundary: Q&A recorded while the toggle was OFF
  // (this effect's refs accumulate regardless of the setting) must never surface once it's turned ON.
  // Main resets its own carriers on the same transition (IPC.settingsSet); this clears the renderer's.
  // A mode change is one too: the new mode answers from its own thread, never the previous mode's turns.
  // Also runs on mount/settings-load, where the refs are empty — harmless.
  useEffect(() => {
    history.current = []
    copilotHistory.current = []
    lastTurnAt.current = 0
  }, [askFollowUpMemory, assistantId])

  // record completed Copilot suggestions into memory (for in-conversation follow-ups)
  useEffect(() => {
    const a = suggestAnswer
    if (!a || a.streaming || a.error || !a.prompt || staleRuns.current.includes(a.id)) return
    // A suggestion requested in another mode finishing after a switch is not context for the current mode.
    if (!answerThread(a.modeId, assistantId).current) return
    const question: ChatTurn = { role: 'user', content: heldQuestion(a.prompt) }
    rememberTurn(question, a.id)
    const next: ChatTurn[] = [...copilotHistory.current, question, { role: 'assistant', content: a.text }]
    copilotHistory.current = next.slice(-12)
  }, [suggestAnswer])

  // G15: a transcript line was corrected after these runs read it. Never replay them as follow-up context.
  useEffect(() => {
    return window.toto.onSessionOutputsStale(({ ids }) => {
      const stale = new Set(ids)
      staleRuns.current = [...staleRuns.current, ...ids].slice(-MAX_STALE_RUNS)
      history.current = forgetStaleTurns(history.current, stale)
      copilotHistory.current = forgetStaleTurns(copilotHistory.current, stale)
      const card = latest.current.answer
      if (card?.ephemeral && stale.has(card.id)) latest.current.clear()
    })
  }, [history, copilotHistory])

  return { activeConversationId: persistence.activeConversationId, newThread: persistence.newThread }
}
