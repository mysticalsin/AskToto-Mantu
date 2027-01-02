import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ChatTurn } from '@shared/ipc'
import { foldedModeId } from '@shared/meeting-mode'
import type { AppendResult, DraftGetResult, EmptyResult, HistoryResult, OpenResult } from '@shared/conversations'

/** The slice of `window.toto.conversations` this surface uses. */
export interface ConversationBridge {
  open(assistantId: string, meetingFile?: string, fresh?: boolean): Promise<OpenResult>
  history(conversationId: string, page: { before?: string; after?: string; limit: number }): Promise<HistoryResult>
  append(input: {
    conversationId: string
    assistantId: string
    runId: string
    turns: Array<{ role: 'user' | 'assistant'; text: string }>
  }): Promise<AppendResult>
  draftGet(conversationId: string): Promise<DraftGetResult>
  draftSet(conversationId: string, text: string): Promise<EmptyResult>
}

export interface ConversationPersistenceDeps {
  bridge: ConversationBridge
  getInput(): string
  setInput(text: string): void
  /** The follow-up memory the Ask surface sends with its next question. */
  history: { current: ChatTurn[] }
  lastTurnAt: { current: number }
  /** Whether Ask follow-up memory is on: stored turns are only replayed into the context while it is on. */
  memoryEnabled(): boolean
  /**
   * Whether the person let Metis keep their chats on this computer (askSaveConversations, off by default). Turns and
   * composer drafts are only written to or read from disk while it is on, and turns are only kept while follow-up
   * memory is on as well. While it is off no thread is opened either: main would create a record for it. Omitted
   * means off, the product default.
   */
  persistEnabled?(): boolean
  onActiveId(id: string | null): void
  /** Main drops what it holds for follow-ups (the Dust conversation, its clock, the last capture), as for New chat. */
  forgetContext?(): void
  debounceMs?: number
  seedTurns?: number
}

export interface ConversationPersistence {
  /** Opens the thread for an assistant, restores the follow-up memory and the composer draft. */
  start(assistantId: string, owner?: string | null): Promise<void>
  /** The composer text changed: saves the draft in main after a short pause. */
  inputChanged(text: string): void
  /** A completed Ask turn: records it, and follows the link when main started a successor thread. */
  record(assistantId: string, runId: string, question: string, answer: string): Promise<void>
  /** "New chat": a fresh empty thread (the old one stays readable in main). */
  newThread(assistantId: string): Promise<void>
  /** A chat was deleted: nothing of it is sent again, and the next question starts a new thread. */
  forget(conversationId: string): Promise<void>
  dispose(): void
}

const chatDeletions = new Set<(conversationId: string) => void>()
const SAVED_CHAT_FILE = /^ask-(c_[0-9a-f]{32})(?:~u-(?:[0-9a-f]{24}|none))?\.md$/

/** History deleted `file`. A meeting's file is no chat and changes nothing here. */
export function chatDeleted(file: string): void {
  const id = SAVED_CHAT_FILE.exec(file)?.[1]
  if (id) for (const forget of chatDeletions) forget(id)
}

/** Returns the unsubscribe. */
export function onChatDeleted(listener: (conversationId: string) => void): () => void {
  chatDeletions.add(listener)
  return () => void chatDeletions.delete(listener)
}

/** The persisted-thread assistant for a conversation mode: one thread per mode. */
export const assistantIdForMode = (mode: string): string => `sys-${foldedModeId(mode)}`

const SIGNED_OUT = new Set(['signed-out', 'stale'])
/** A chat open that never answers must not leave the thread pending. */
export const CHAT_LOAD_TIMEOUT_MS = 4_000

const UNAVAILABLE = { ok: false as const, reason: 'unavailable' as const }

/** Bound one bridge call. A hang becomes a typed refusal so start() always settles. */
function withChatLoadTimeout<T extends { ok: boolean }>(
  promise: Promise<T>,
  ms: number
): Promise<T | typeof UNAVAILABLE> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(UNAVAILABLE), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(UNAVAILABLE)
      }
    )
  })
}

export function createConversationPersistence(deps: ConversationPersistenceDeps): ConversationPersistence {
  const { bridge } = deps
  const debounceMs = deps.debounceMs ?? 400
  const seedTurns = deps.seedTurns ?? 12
  const persistOn = (): boolean => deps.persistEnabled?.() === true
  let activeId: string | null = null
  /** The assistant (one per conversation mode) whose thread `activeId` is. */
  let activeAssistant: string | null = null
  /** Each assistant's own thread, so a request that completes after a mode switch is filed where it started. */
  const threads = new Map<string, string>()
  /** The threads whose turns the follow-up memory may hold: the open one, and those it continued from. */
  const inMemory = new Set<string>()
  /** Every thread opened since the last fresh start. Unlike `inMemory` it survives a mode switch, as main's does. */
  const heldByMain = new Set<string>()
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The draft text main holds (restored or saved): what is cleared from the screen if the person is signed out. */
  let remembered = ''
  /** Undefined until a start names an owner. A later different owner drops the previous thread before seeding. */
  let boundOwner: string | undefined

  const setActive = (id: string | null): void => {
    activeId = id
    if (id !== null) inMemory.add(id)
    if (id !== null) heldByMain.add(id)
    if (id !== null && activeAssistant !== null) threads.set(activeAssistant, id)
    deps.onActiveId(id)
  }
  const cancelSave = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  /** Signed out or the owner changed: nothing private stays visible, and nothing more is sent. */
  const dropVisible = (): void => {
    cancelSave()
    epoch += 1
    threads.clear()
    inMemory.clear()
    heldByMain.clear()
    setActive(null)
    deps.history.current = []
    deps.lastTurnAt.current = 0
    if (remembered !== '' && deps.getInput() === remembered) deps.setInput('')
    remembered = ''
  }
  const refused = (result: { ok: boolean; reason?: string }): boolean => {
    if (result.ok) return false
    if (result.reason !== undefined && SIGNED_OUT.has(result.reason)) dropVisible()
    return true
  }
  const load = async (assistantId: string, fresh: boolean, mine: number): Promise<void> => {
    // Saving is off: no bridge call at all, main would commit a conversation row for the open.
    if (!persistOn()) {
      setActive(null)
      return
    }
    const opened = await withChatLoadTimeout(bridge.open(assistantId, undefined, fresh), CHAT_LOAD_TIMEOUT_MS)
    if (mine !== epoch || refused(opened) || !opened.ok) return
    const id = opened.conversation.id
    setActive(id)
    if (fresh) return
    if (deps.memoryEnabled()) {
      const page = await withChatLoadTimeout(bridge.history(id, { limit: seedTurns }), CHAT_LOAD_TIMEOUT_MS)
      if (mine !== epoch || refused(page) || !page.ok) return
      // Only an empty memory is seeded: what the person already asked this session is newer than what was stored.
      if (deps.history.current.length === 0 && page.turns.length > 0) {
        deps.history.current = page.turns.map((t): ChatTurn => ({ role: t.role, content: t.text }))
        deps.lastTurnAt.current = page.turns[page.turns.length - 1]!.at
      }
    }
    const draft = await withChatLoadTimeout(bridge.draftGet(id), CHAT_LOAD_TIMEOUT_MS)
    if (mine !== epoch || refused(draft) || !draft.ok) return
    if (draft.text !== null && deps.getInput() === '') {
      remembered = draft.text
      deps.setInput(draft.text)
    }
  }

  const newThread = async (assistantId: string): Promise<void> => {
    cancelSave()
    epoch += 1
    remembered = ''
    deps.history.current = []
    inMemory.clear()
    heldByMain.clear()
    activeAssistant = assistantId
    setActive(null)
    await load(assistantId, true, epoch)
  }

  return {
    newThread,

    async forget(conversationId) {
      for (const [assistant, id] of threads) if (id === conversationId) threads.delete(assistant)
      if (!heldByMain.delete(conversationId)) return
      deps.forgetContext?.()
      if (!inMemory.has(conversationId) || activeAssistant === null) return
      deps.lastTurnAt.current = 0
      await newThread(activeAssistant)
    },

    async start(assistantId, owner) {
      if (owner === null) return
      if (typeof owner === 'string' && boundOwner !== undefined && boundOwner !== owner) {
        dropVisible()
        deps.setInput('')
      }
      if (typeof owner === 'string') boundOwner = owner
      cancelSave()
      epoch += 1
      remembered = ''
      // Switching assistant (a mode change) switches thread: the previous one's turns must never be sent as context
      // for this one, and its thread must not receive this one's turns. The new thread's own history is seeded below
      // when memory is on; otherwise the context starts empty.
      if (activeAssistant !== null && activeAssistant !== assistantId) {
        deps.history.current = []
        deps.lastTurnAt.current = 0
        inMemory.clear()
        setActive(null)
      }
      activeAssistant = assistantId
      await load(assistantId, false, epoch)
    },

    inputChanged(text) {
      cancelSave()
      const id = activeId
      if (id === null || text === remembered || !persistOn()) return
      const mine = epoch
      timer = setTimeout(() => {
        timer = null
        if (mine !== epoch) return
        remembered = text
        void withChatLoadTimeout(bridge.draftSet(id, text), CHAT_LOAD_TIMEOUT_MS).then((result) => {
          if (mine === epoch) refused(result)
        })
      }, debounceMs)
    },

    async record(assistantId, runId, question, answer) {
      // The thread of the assistant the request was SENT under: a mode switch since then must not re-home the answer.
      const id = assistantId === activeAssistant ? activeId : (threads.get(assistantId) ?? null)
      if (id === null || !persistOn() || !deps.memoryEnabled() || question === '' || answer === '') return
      const sentAs = boundOwner
      const mine = epoch
      const result = await withChatLoadTimeout(
        bridge.append({
          conversationId: id,
          assistantId,
          runId,
          turns: [
            { role: 'user', text: question },
            { role: 'assistant', text: answer }
          ]
        }),
        CHAT_LOAD_TIMEOUT_MS
      )
      if (sentAs !== undefined && boundOwner !== sentAs) return
      if (refused(result) || !result.ok) return
      // Main may have continued the conversation in a linked successor thread: follow it.
      if (assistantId === activeAssistant && mine === epoch) {
        if (result.conversationId !== activeId) setActive(result.conversationId)
      } else if (threads.get(assistantId) === id && result.conversationId !== id) {
        threads.set(assistantId, result.conversationId)
      }
    },

    dispose() {
      cancelSave()
      epoch += 1
    }
  }
}

export interface ConversationPersistenceHook {
  /** The thread the Ask surface is writing to, for anything that binds to the conversation (attachments). */
  activeConversationId: string | null
  /** `assistantId` is the thread the request was sent under; omitted = the current one. */
  record(runId: string, question: string, answer: string, assistantId?: string): void
  newThread(): void
}

/**
 * Binds the Ask composer to its persisted thread: loads the thread, the last turns and the composer draft when the
 * assistant changes, saves the draft as the person types, records completed turns, and starts a fresh thread on "New
 * chat". The logic lives in `createConversationPersistence`; this is only the React binding.
 */
export function useConversationPersistence(options: {
  assistantId: string
  input: string
  setInput: (text: string) => void
  history: MutableRefObject<ChatTurn[]>
  lastTurnAt: MutableRefObject<number>
  memoryEnabled: boolean
  persistEnabled: boolean
  /** Null while auth or settings are still loading. Omitted keeps the single-owner tests. */
  owner?: string | null
}): ConversationPersistenceHook {
  const { assistantId, input, memoryEnabled, persistEnabled, owner } = options
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null)
  const latest = useRef(options)
  latest.current = options
  const controller = useRef<ConversationPersistence | null>(null)
  if (controller.current === null) {
    controller.current = createConversationPersistence({
      get bridge() {
        return window.toto.conversations
      },
      getInput: () => latest.current.input,
      setInput: (text) => latest.current.setInput(text),
      history: {
        get current() {
          return latest.current.history.current
        },
        set current(turns) {
          latest.current.history.current = turns
        }
      },
      lastTurnAt: {
        get current() {
          return latest.current.lastTurnAt.current
        },
        set current(at) {
          latest.current.lastTurnAt.current = at
        }
      },
      memoryEnabled: () => latest.current.memoryEnabled,
      persistEnabled: () => latest.current.persistEnabled,
      onActiveId: setActiveConversationId,
      forgetContext: () => void window.toto.resetAskContext().catch(() => {})
    } as ConversationPersistenceDeps)
  }
  const persistence = controller.current

  useEffect(() => {
    if (owner === null) return
    void persistence.start(assistantId, owner)
    return () => persistence.dispose()
  }, [assistantId, memoryEnabled, persistEnabled, persistence, owner])
  useEffect(() => persistence.inputChanged(input), [input, persistence])
  useEffect(() => onChatDeleted((id) => void persistence.forget(id)), [persistence])

  return {
    activeConversationId,
    record: (runId, question, answer, assistantId) =>
      void persistence.record(assistantId ?? latest.current.assistantId, runId, question, answer),
    newThread: () => void persistence.newThread(latest.current.assistantId)
  }
}
