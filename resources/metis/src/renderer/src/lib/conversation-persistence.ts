import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ChatTurn } from '@shared/ipc'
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
  /** Whether Ask follow-up memory is on: turns are only persisted and replayed while the person has it on. */
  memoryEnabled(): boolean
  onActiveId(id: string | null): void
  debounceMs?: number
  seedTurns?: number
}

export interface ConversationPersistence {
  /**
   * Opens the thread for an assistant, restores the follow-up memory and the composer draft. A different owner
   * (sign-out, another account, another profile) drops everything of the previous one first, as a signed-out reply
   * does, and clears the composer; a mode change only switches thread.
   */
  start(assistantId: string, owner: string): Promise<void>
  /** The composer text changed: saves the draft in main after a short pause. */
  inputChanged(text: string): void
  /**
   * A completed Ask turn: records it, and follows the link when main started a successor thread; a reply landing
   * under another owner is forgotten.
   */
  record(assistantId: string, runId: string, question: string, answer: string): Promise<void>
  /** "New chat": a fresh empty thread (the old one stays readable in main). */
  newThread(assistantId: string): Promise<void>
  dispose(): void
}

/** The persisted-thread assistant for a conversation mode: one thread per mode. */
export const assistantIdForMode = (mode: string): string => `sys-${mode}`

const SIGNED_OUT = new Set(['signed-out', 'stale'])

export function createConversationPersistence(deps: ConversationPersistenceDeps): ConversationPersistence {
  const { bridge } = deps
  const debounceMs = deps.debounceMs ?? 400
  const seedTurns = deps.seedTurns ?? 12
  let activeId: string | null = null
  /** The assistant (one per conversation mode) whose thread `activeId` is. */
  let activeAssistant: string | null = null
  /** Each assistant's own thread, so a request that completes after a mode switch is filed where it started. */
  const threads = new Map<string, string>()
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The draft text main holds (restored or saved): what is cleared from the screen if the person is signed out. */
  let remembered = ''
  /** The owner whose thread, memory and draft this controller holds; null before the first start. */
  let boundOwner: string | null = null

  const setActive = (id: string | null): void => {
    activeId = id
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
    const opened = await bridge.open(assistantId, undefined, fresh)
    if (mine !== epoch || refused(opened) || !opened.ok) return
    const id = opened.conversation.id
    setActive(id)
    if (fresh) return
    if (deps.memoryEnabled()) {
      const page = await bridge.history(id, { limit: seedTurns })
      if (mine !== epoch || refused(page) || !page.ok) return
      // Only an empty memory is seeded: what the person already asked this session is newer than what was stored.
      if (deps.history.current.length === 0 && page.turns.length > 0) {
        deps.history.current = page.turns.map((t): ChatTurn => ({ role: t.role, content: t.text }))
        deps.lastTurnAt.current = page.turns[page.turns.length - 1]!.at
      }
    }
    const draft = await bridge.draftGet(id)
    if (mine !== epoch || refused(draft) || !draft.ok) return
    if (draft.text !== null && deps.getInput() === '') {
      remembered = draft.text
      deps.setInput(draft.text)
    }
  }

  return {
    async start(assistantId, owner) {
      // Before `remembered` is reset below: the drop clears the composer only while it still holds the restored draft.
      if (boundOwner !== null && boundOwner !== owner) {
        dropVisible()
        // The previous owner's composer never carries over, text typed inside the save debounce included: `dropVisible`
        // clears only what main holds, which is right for a signed-out reply racing a person mid-typing, not here.
        deps.setInput('')
      }
      boundOwner = owner
      cancelSave()
      epoch += 1
      remembered = ''
      // Switching assistant (a mode change) switches thread: the previous one's turns must never be sent as context
      // for this one, and its thread must not receive this one's turns. The new thread's own history is seeded below
      // when memory is on; otherwise the context starts empty.
      if (activeAssistant !== null && activeAssistant !== assistantId) {
        deps.history.current = []
        deps.lastTurnAt.current = 0
        setActive(null)
      }
      activeAssistant = assistantId
      await load(assistantId, false, epoch)
    },

    inputChanged(text) {
      cancelSave()
      const id = activeId
      if (id === null || text === remembered) return
      const mine = epoch
      timer = setTimeout(() => {
        timer = null
        if (mine !== epoch) return
        remembered = text
        void bridge.draftSet(id, text).then((result) => {
          if (mine === epoch) refused(result)
        })
      }, debounceMs)
    },

    async record(assistantId, runId, question, answer) {
      // The thread of the assistant the request was SENT under: a mode switch since then must not re-home the answer.
      const id = assistantId === activeAssistant ? activeId : (threads.get(assistantId) ?? null)
      if (id === null || !deps.memoryEnabled() || question === '' || answer === '') return
      const mine = epoch
      const owner = boundOwner
      const result = await bridge.append({
        conversationId: id,
        assistantId,
        runId,
        turns: [
          { role: 'user', text: question },
          { role: 'assistant', text: answer }
        ]
      })
      // The owner changed while the request was out: the reply is the previous owner's, whatever it says. A refusal
      // must not drop what the next owner already holds, and an ok reply has nothing left to file.
      if (boundOwner !== owner) return
      if (refused(result) || !result.ok) return
      // Main may have continued the conversation in a linked successor thread: follow it, but only while the thread the
      // request was sent under is still on file (New chat replaced it otherwise).
      if (assistantId === activeAssistant && mine === epoch) {
        if (result.conversationId !== activeId) setActive(result.conversationId)
      } else if (threads.get(assistantId) === id && result.conversationId !== id) {
        threads.set(assistantId, result.conversationId)
      }
    },

    async newThread(assistantId) {
      cancelSave()
      epoch += 1
      remembered = ''
      deps.history.current = []
      activeAssistant = assistantId
      setActive(null)
      await load(assistantId, true, epoch)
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
  /** The owner key (`recoveredDraftOwnerKey`) the thread belongs to; null while the owner is still unknown at boot. */
  owner: string | null
}): ConversationPersistenceHook {
  const { assistantId, input, memoryEnabled, owner } = options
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
      onActiveId: setActiveConversationId
    } as ConversationPersistenceDeps)
  }
  const persistence = controller.current

  useEffect(() => {
    if (owner === null) return
    void persistence.start(assistantId, owner)
    return () => persistence.dispose()
  }, [assistantId, memoryEnabled, owner, persistence])
  useEffect(() => persistence.inputChanged(input), [input, persistence])

  return {
    activeConversationId,
    record: (runId, question, answer, assistantId) =>
      void persistence.record(assistantId ?? latest.current.assistantId, runId, question, answer),
    newThread: () => void persistence.newThread(latest.current.assistantId)
  }
}
