import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatTurn } from '@shared/ipc'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  CHAT_LOAD_TIMEOUT_MS,
  chatDeleted,
  createConversationPersistence,
  onChatDeleted,
  type ConversationBridge
} from './conversation-persistence'

const CID = `c_${'a'.repeat(32)}`
const CID2 = `c_${'b'.repeat(32)}`
const view = (id: string) => ({
  id,
  assistantId: 'sys-general',
  status: 'live' as const,
  deadReason: null,
  linkedFrom: null,
  supersededBy: null,
  updatedAt: 1,
  turnCount: 0
})
const turn = (n: number, role: 'user' | 'assistant', text: string, at = 1000 + n) => ({
  id: `t_${String(n).repeat(32)}`,
  seq: n,
  role,
  text,
  at
})

function rig(overrides: Partial<ConversationBridge> = {}, memory = true, persist = true) {
  const bridge: ConversationBridge = {
    open: vi.fn(async () => ({ ok: true as const, conversation: view(CID), created: false })),
    history: vi.fn(async () => ({
      ok: true as const,
      turns: [turn(1, 'user', 'q1'), turn(2, 'assistant', 'a1', 5000)],
      nextBefore: null,
      latestSeq: 2,
      anchor: null,
      status: 'live' as const,
      deadReason: null
    })),
    append: vi.fn(async (input) => ({
      ok: true as const,
      conversationId: input.conversationId,
      linkedFrom: null,
      deadReason: null,
      lastSeq: 4
    })),
    draftGet: vi.fn(async () => ({ ok: true as const, text: 'half-typed', updatedAt: 1 })),
    draftSet: vi.fn(async () => ({ ok: true as const })),
    ...overrides
  }
  const state = {
    input: '',
    history: { current: [] as ChatTurn[] },
    lastTurnAt: { current: 0 },
    ids: [] as Array<string | null>
  }
  const forgetContext = vi.fn()
  const controller = createConversationPersistence({
    bridge,
    getInput: () => state.input,
    setInput: (text) => (state.input = text),
    history: state.history,
    lastTurnAt: state.lastTurnAt,
    memoryEnabled: () => memory,
    persistEnabled: () => persist,
    onActiveId: (id) => state.ids.push(id),
    forgetContext
  })
  return { bridge, state, controller, forgetContext }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('conversation persistence for the Ask surface (G49)', () => {
  it('restores the draft into an empty input, but never over what the person already typed', async () => {
    const a = rig()
    await a.controller.start('sys-general')
    expect(a.state.input).toBe('half-typed')
    const b = rig()
    b.state.input = 'already typing'
    await b.controller.start('sys-general')
    expect(b.state.input).toBe('already typing')
  })

  it('seeds an empty follow-up memory from the last page, and keeps a memory the session already has', async () => {
    const a = rig()
    await a.controller.start('sys-general')
    expect(a.state.history.current).toEqual([
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' }
    ])
    expect(a.state.lastTurnAt.current).toBe(5000)
    expect(a.bridge.history).toHaveBeenCalledWith(CID, { limit: 12 })
    const b = rig()
    b.state.history.current = [{ role: 'user', content: 'this session' }]
    await b.controller.start('sys-general')
    expect(b.state.history.current).toEqual([{ role: 'user', content: 'this session' }])
  })

  it('reads and records no turns while follow-up memory is off, but still restores the draft', async () => {
    const r = rig({}, false)
    await r.controller.start('sys-general')
    expect(r.bridge.history).not.toHaveBeenCalled()
    expect(r.state.input).toBe('half-typed')
    await r.controller.record('sys-general', 'run1', 'q', 'a')
    expect(r.bridge.append).not.toHaveBeenCalled()
  })

  it('debounces the draft save and sends only the last text', async () => {
    const r = rig()
    await r.controller.start('sys-general')
    r.controller.inputChanged('h')
    r.controller.inputChanged('he')
    r.controller.inputChanged('hello')
    await vi.advanceTimersByTimeAsync(399)
    expect(r.bridge.draftSet).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.bridge.draftSet).toHaveBeenCalledTimes(1)
    expect(r.bridge.draftSet).toHaveBeenCalledWith(CID, 'hello')
  })

  it('records a completed turn with its run id and adopts the successor id after a linked append', async () => {
    const r = rig({
      append: vi.fn(async () => ({
        ok: true as const,
        conversationId: CID2,
        linkedFrom: CID,
        deadReason: 'remote-lost' as const,
        lastSeq: 2
      }))
    })
    await r.controller.start('sys-general')
    await r.controller.record('sys-general', 'run-9', 'question', 'answer')
    expect(r.bridge.append).toHaveBeenCalledWith({
      conversationId: CID,
      assistantId: 'sys-general',
      runId: 'run-9',
      turns: [
        { role: 'user', text: 'question' },
        { role: 'assistant', text: 'answer' }
      ]
    })
    expect(r.state.ids.at(-1)).toBe(CID2)
  })

  it('clears the visible memory and the restored draft when main answers signed-out, and sends nothing more', async () => {
    const r = rig()
    await r.controller.start('sys-general')
    expect(r.state.input).toBe('half-typed')
    ;(r.bridge.append as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, reason: 'signed-out' })
    await r.controller.record('sys-general', 'run-1', 'q', 'a')
    expect(r.state.history.current).toEqual([])
    expect(r.state.input).toBe('')
    expect(r.state.ids.at(-1)).toBeNull()
    r.controller.inputChanged('typed after sign-out')
    await vi.advanceTimersByTimeAsync(1000)
    expect(r.bridge.draftSet).not.toHaveBeenCalled()
  })

  it('drops a late reply from an earlier start (a mode change in flight)', async () => {
    let release: (v: Awaited<ReturnType<ConversationBridge['open']>>) => void = () => undefined
    const slow = new Promise<Awaited<ReturnType<ConversationBridge['open']>>>((resolve) => (release = resolve))
    const r = rig({
      open: vi
        .fn()
        .mockReturnValueOnce(slow)
        .mockResolvedValue({ ok: true, conversation: view(CID2), created: false })
    })
    const first = r.controller.start('sys-sales')
    await r.controller.start('sys-general')
    release({ ok: true, conversation: view(CID), created: false })
    await first
    expect(r.state.ids.at(-1)).toBe(CID2)
  })

  it('settles a chat open that never returns, instead of leaving the load pending', async () => {
    const r = rig({ open: vi.fn(() => new Promise(() => undefined)) })
    const started = r.controller.start('sys-general')
    let settled = false
    void started.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(CHAT_LOAD_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await started
    expect(settled).toBe(true)
    expect(r.state.ids.at(-1)).not.toBe(CID)
  })

  it('starts a fresh empty thread on New chat and forgets the follow-up memory', async () => {
    const r = rig({ open: vi.fn(async () => ({ ok: true as const, conversation: view(CID2), created: true })) })
    r.state.history.current = [{ role: 'user', content: 'old' }]
    await r.controller.newThread('sys-general')
    expect(r.bridge.open).toHaveBeenCalledWith('sys-general', undefined, true)
    expect(r.state.history.current).toEqual([])
    expect(r.state.ids.at(-1)).toBe(CID2)
  })
})

describe('saving conversations to disk is its own switch (privacy default)', () => {
  it('with follow-up memory ON but saving OFF, nothing is read from or written to disk', async () => {
    const a = rig({}, true, false)
    await a.controller.start('sys-general')
    await a.controller.newThread('sys-general')
    // Not even the open: main commits a conversation row (id, owner, tenant, assistant) for it.
    expect(a.bridge.open).not.toHaveBeenCalled()
    expect(a.state.ids.at(-1) ?? null).toBeNull()
    expect(a.bridge.history).not.toHaveBeenCalled()
    expect(a.bridge.draftGet).not.toHaveBeenCalled()
    a.state.input = 'typing a secret'
    a.controller.inputChanged('typing a secret')
    await vi.advanceTimersByTimeAsync(1000)
    expect(a.bridge.draftSet).not.toHaveBeenCalled()
    await a.controller.record('sys-general', 'r1', 'q', 'a')
    expect(a.bridge.append).not.toHaveBeenCalled()
  })

  it('an omitted persistEnabled means off, the product default: nothing is opened or written', async () => {
    const bridge = rig().bridge
    const controller = createConversationPersistence({
      bridge,
      getInput: () => 'typing',
      setInput: () => {},
      history: { current: [] },
      lastTurnAt: { current: 0 },
      memoryEnabled: () => true,
      onActiveId: () => {}
    })
    await controller.start('sys-general')
    controller.inputChanged('typing')
    await vi.advanceTimersByTimeAsync(1000)
    await controller.record('sys-general', 'r1', 'q', 'a')
    expect(bridge.open).not.toHaveBeenCalled()
    expect(bridge.draftSet).not.toHaveBeenCalled()
    expect(bridge.append).not.toHaveBeenCalled()
  })

  it('with saving ON, turns are stored and restored as before', async () => {
    const a = rig({}, true, true)
    await a.controller.start('sys-general')
    expect(a.bridge.history).toHaveBeenCalled()
    await a.controller.record('sys-general', 'r1', 'q', 'a')
    expect(a.bridge.append).toHaveBeenCalledTimes(1)
  })

  it('with saving ON but follow-up memory OFF, nothing is replayed or stored (each question answers alone)', async () => {
    const a = rig({}, false, true)
    await a.controller.start('sys-general')
    expect(a.bridge.history).not.toHaveBeenCalled()
    await a.controller.record('sys-general', 'r1', 'q', 'a')
    expect(a.bridge.append).not.toHaveBeenCalled()
  })

  it('an owner change clears the whole composer and the previous thread before the next owner is seeded', async () => {
    const a = rig()
    await a.controller.start('sys-general', 'signed-in:Work:acct-a')
    a.state.input = 'left on the screen'
    a.state.history.current = [{ role: 'user', content: 'old' }]
    await a.controller.start('sys-general', 'signed-in:Work:acct-b')
    expect(a.state.input).toBe('half-typed')
    expect(a.state.history.current.map((turn) => turn.content)).toEqual(['q1', 'a1'])
  })

  it('does not open a thread while the owner is still unknown', async () => {
    const a = rig()
    await a.controller.start('sys-general', null)
    expect(a.bridge.open).not.toHaveBeenCalled()
  })

  it('a refused append does not drop the owner who now holds the thread', async () => {
    let release: (value: { ok: false; reason: 'stale' }) => void = () => {}
    const a = rig({
      append: () =>
        new Promise((resolve) => {
          release = resolve
        })
    })
    await a.controller.start('sys-general', 'signed-in:Work:acct-a')
    const recording = a.controller.record('sys-general', 'r1', 'q', 'a')
    await a.controller.start('sys-general', 'signed-in:Work:acct-b')
    a.state.input = 'kept for the next owner'
    release({ ok: false, reason: 'stale' })
    await recording
    expect(a.state.input).toBe('kept for the next owner')
    expect(a.state.ids.at(-1)).toBe(CID)
  })

  it('a late successor does not replace the thread a new chat already opened', async () => {
    const successor = `c_${'c'.repeat(32)}`
    const fresh = `c_${'d'.repeat(32)}`
    let release: (value: {
      ok: true
      conversationId: string
      linkedFrom: null
      deadReason: null
      lastSeq: number
    }) => void = () => {}
    let appends = 0
    const a = rig({
      open: vi.fn(async (_assistantId: string, _before?: string, isFresh?: boolean) => ({
        ok: true as const,
        conversation: view(isFresh ? fresh : CID),
        created: isFresh === true
      })),
      append: vi.fn((input: { conversationId: string }) => {
        appends += 1
        if (appends === 1) {
          return new Promise((resolve) => {
            release = resolve
          })
        }
        return Promise.resolve({
          ok: true as const,
          conversationId: input.conversationId,
          linkedFrom: null,
          deadReason: null,
          lastSeq: 4
        })
      })
    })
    await a.controller.start('sys-general')
    const recording = a.controller.record('sys-general', 'r1', 'q', 'a')
    await a.controller.newThread('sys-general')
    release({ ok: true, conversationId: successor, linkedFrom: null, deadReason: null, lastSeq: 4 })
    await recording
    await a.controller.start('sys-interview')
    await a.controller.record('sys-general', 'r2', 'later', 'answer')
    expect(a.bridge.append).toHaveBeenLastCalledWith(
      expect.objectContaining({ conversationId: fresh, assistantId: 'sys-general' })
    )
  })
})

describe('a saved chat deleted in History', () => {
  it('leaves the follow-up memory, and the next question goes to a new thread', async () => {
    const open = vi.fn(async (_assistant: string, _meeting?: string, fresh?: boolean) => ({
      ok: true as const,
      conversation: view(fresh ? CID2 : CID),
      created: !!fresh
    }))
    const r = rig({ open })
    await r.controller.start('sys-general')
    expect(r.state.history.current).toHaveLength(2)
    await r.controller.forget(CID)
    expect(r.state.history.current).toEqual([])
    await r.controller.record('sys-general', 'run-2', 'question', 'answer')
    expect(r.bridge.append).toHaveBeenCalledWith(expect.objectContaining({ conversationId: CID2 }))
  })

  it('has main drop what it holds for follow-ups, also after a mode switch', async () => {
    const open = vi.fn(async (assistant: string) => ({
      ok: true as const,
      conversation: view(assistant === 'sys-general' ? CID : CID2),
      created: false
    }))
    const r = rig({ open })
    await r.controller.start('sys-general')
    await r.controller.start('sys-interview')
    await r.controller.forget(CID)
    expect(r.forgetContext).toHaveBeenCalledTimes(1)
    await r.controller.forget(CID2)
    expect(r.forgetContext).toHaveBeenCalledTimes(2)
    expect(readModuleSource(__dirname, './conversation-persistence').text).toContain(
      'forgetContext: () => void window.toto.resetAskContext()'
    )
  })

  it('changes nothing when another chat was deleted', async () => {
    const r = rig()
    await r.controller.start('sys-general')
    await r.controller.forget(CID2)
    expect(r.state.history.current).toHaveLength(2)
    expect(r.bridge.open).toHaveBeenCalledTimes(1)
    expect(r.forgetContext).not.toHaveBeenCalled()
  })

  it('reaches the Ask surface: the hook listens for it', () => {
    expect(readModuleSource(__dirname, './conversation-persistence').text).toContain(
      'useEffect(() => onChatDeleted((id) => void persistence.forget(id)), [persistence])'
    )
  })

  it('is named by its file, under any account mark, and a meeting file is not one', () => {
    const forgotten: string[] = []
    const stop = onChatDeleted((id) => forgotten.push(id))
    chatDeleted(`ask-${CID}.md`)
    chatDeleted(`ask-${CID2}~u-none.md`)
    chatDeleted('2026-01-01-planning.md')
    stop()
    chatDeleted(`ask-${CID}.md`)
    expect(forgotten).toEqual([CID, CID2])
  })
})
