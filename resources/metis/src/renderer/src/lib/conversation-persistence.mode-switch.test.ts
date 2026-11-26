import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatTurn } from '@shared/ipc'
import { createConversationPersistence, type ConversationBridge } from './conversation-persistence'
import { answerThread } from './answer-thread'
import { otherModeLabel } from './active-mode'

const SALES = 'sys-sales'
const INTERVIEW = 'sys-interview'
const CID_SALES = `c_${'a'.repeat(32)}`
const CID_INTERVIEW = `c_${'b'.repeat(32)}`
const CID_SALES_NEXT = `c_${'c'.repeat(32)}`
const OWNER = 'signed-in:Work:a@x'
const view = (id: string, assistantId: string) => ({
  id,
  assistantId,
  status: 'live' as const,
  deadReason: null,
  linkedFrom: null,
  supersededBy: null,
  updatedAt: 1,
  turnCount: 0
})
const turn = (n: number, role: 'user' | 'assistant', text: string) => ({
  id: `t_${String(n).repeat(32)}`,
  seq: n,
  role,
  text,
  at: 1000 + n
})
const threadOf = (assistantId: string): string => (assistantId === SALES ? CID_SALES : CID_INTERVIEW)

function rig(options: { memory?: boolean; interviewTurns?: ReturnType<typeof turn>[] } = {}) {
  const bridge: ConversationBridge = {
    open: vi.fn(async (assistantId: string) => ({
      ok: true as const,
      conversation: view(threadOf(assistantId), assistantId),
      created: false
    })),
    history: vi.fn(async (conversationId: string) => ({
      ok: true as const,
      turns: conversationId === CID_INTERVIEW ? (options.interviewTurns ?? []) : [],
      nextBefore: null,
      latestSeq: 0,
      anchor: null,
      status: 'live' as const,
      deadReason: null
    })),
    append: vi.fn(async (input) => ({
      ok: true as const,
      conversationId: input.conversationId,
      linkedFrom: null,
      deadReason: null,
      lastSeq: 2
    })),
    draftGet: vi.fn(async () => ({ ok: true as const, text: null, updatedAt: 0 })),
    draftSet: vi.fn(async () => ({ ok: true as const }))
  }
  const state = {
    input: '',
    history: { current: [] as ChatTurn[] },
    lastTurnAt: { current: 0 },
    ids: [] as Array<string | null>
  }
  const controller = createConversationPersistence({
    bridge,
    getInput: () => state.input,
    setInput: (text) => (state.input = text),
    history: state.history,
    lastTurnAt: state.lastTurnAt,
    memoryEnabled: () => options.memory ?? true,
    onActiveId: (id) => state.ids.push(id)
  })
  return { bridge, state, controller }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a mode change switches the conversation context to that mode own thread', () => {
  it('never carries the previous mode follow-up turns into the new mode (memory on, new thread empty)', async () => {
    const r = rig()
    await r.controller.start(SALES, OWNER)
    r.state.history.current = [
      { role: 'user', content: 'what is our discount floor?' },
      { role: 'assistant', content: 'SALES-ONLY answer: 15 percent' }
    ]
    r.state.lastTurnAt.current = 5000
    await r.controller.start(INTERVIEW, OWNER)
    expect(r.state.history.current).toEqual([])
    expect(r.state.lastTurnAt.current).toBe(0)
  })

  it('seeds only the new mode own stored turns', async () => {
    const r = rig({ interviewTurns: [turn(1, 'user', 'interview q'), turn(2, 'assistant', 'interview a')] })
    await r.controller.start(SALES, OWNER)
    r.state.history.current = [{ role: 'user', content: 'sales q' }]
    await r.controller.start(INTERVIEW, OWNER)
    expect(r.state.history.current).toEqual([
      { role: 'user', content: 'interview q' },
      { role: 'assistant', content: 'interview a' }
    ])
  })

  it('clears the old turns even when follow-up memory is off, and does not read stored turns', async () => {
    const r = rig({ memory: false })
    await r.controller.start(SALES, OWNER)
    r.state.history.current = [{ role: 'user', content: 'sales q' }]
    await r.controller.start(INTERVIEW, OWNER)
    expect(r.state.history.current).toEqual([])
    expect(r.bridge.history).not.toHaveBeenCalled()
  })

  it('keeps a memory the session already has when the same assistant restarts', async () => {
    const r = rig()
    await r.controller.start(SALES, OWNER)
    r.state.history.current = [{ role: 'user', content: 'still mine' }]
    await r.controller.start(SALES, OWNER)
    expect(r.state.history.current).toEqual([{ role: 'user', content: 'still mine' }])
  })
})

describe('a request is filed in the thread of the mode it was sent in', () => {
  it('records a sales answer that completes after the switch into the sales thread, not the interview one', async () => {
    const r = rig()
    await r.controller.start(SALES, OWNER)
    await r.controller.start(INTERVIEW, OWNER)
    expect(r.state.ids.at(-1)).toBe(CID_INTERVIEW)
    await r.controller.record(SALES, 'run-sales', 'sales question', 'sales answer')
    expect(r.bridge.append).toHaveBeenCalledTimes(1)
    expect(vi.mocked(r.bridge.append).mock.calls[0]![0]).toMatchObject({
      conversationId: CID_SALES,
      assistantId: SALES,
      runId: 'run-sales'
    })
    // The composer stays bound to the new mode thread.
    expect(r.state.ids.at(-1)).toBe(CID_INTERVIEW)
  })

  it('files it correctly even while the new mode thread is still loading', async () => {
    const r = rig()
    await r.controller.start(SALES, OWNER)
    const loading = r.controller.start(INTERVIEW, OWNER)
    await r.controller.record(SALES, 'run-sales', 'q', 'a')
    await loading
    expect(vi.mocked(r.bridge.append).mock.calls[0]![0].conversationId).toBe(CID_SALES)
  })

  it('records an answer for the current mode into the current thread', async () => {
    const r = rig()
    await r.controller.start(SALES, OWNER)
    await r.controller.start(INTERVIEW, OWNER)
    await r.controller.record(INTERVIEW, 'run-iv', 'q', 'a')
    expect(vi.mocked(r.bridge.append).mock.calls[0]![0].conversationId).toBe(CID_INTERVIEW)
  })

  it("a linked successor answered for the previous owner's thread after the owner changed is forgotten, not followed", async () => {
    let release: (v: Awaited<ReturnType<ConversationBridge['append']>>) => void = () => undefined
    const slow = new Promise<Awaited<ReturnType<ConversationBridge['append']>>>((resolve) => (release = resolve))
    const r = rig()
    vi.mocked(r.bridge.append).mockReturnValueOnce(slow)
    await r.controller.start(SALES, OWNER)
    await r.controller.start(INTERVIEW, OWNER)
    const pending = r.controller.record(SALES, 'run-sales', 'q', 'a')
    ;(r.bridge.open as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    await r.controller.start(INTERVIEW, 'signed-out:Work:')
    release({ ok: true, conversationId: CID_SALES_NEXT, linkedFrom: CID_SALES, deadReason: 'remote-lost', lastSeq: 2 })
    await pending
    await r.controller.record(SALES, 'run-sales-2', 'q2', 'a2')
    expect(r.bridge.append).toHaveBeenCalledTimes(1)
    expect(r.state.ids.at(-1)).toBeNull()
  })
})

describe('an in-flight manual request that finishes after a mode switch', () => {
  it('belongs to the mode it was sent in and is not context for the current mode', () => {
    expect(answerThread('sales', INTERVIEW)).toEqual({ assistantId: SALES, current: false })
    expect(answerThread('interview', INTERVIEW)).toEqual({ assistantId: INTERVIEW, current: true })
    // Legacy answers with no recorded mode keep the old behaviour.
    expect(answerThread(undefined, INTERVIEW)).toEqual({ assistantId: INTERVIEW, current: true })
  })

  it('is labelled with the mode it was generated in only when that differs from the current mode', () => {
    expect(otherModeLabel('sales', 'interview')).toBe('Sales')
    expect(otherModeLabel('sales', 'sales')).toBeNull()
    expect(otherModeLabel(undefined, 'sales')).toBeNull()
    expect(otherModeLabel('my-custom', 'sales')).toBe('my-custom')
  })
})
