import { describe, expect, it, vi } from 'vitest'
import { CONV_A, CONV_B, syntheticSnapshot, TURN_1, TURN_2 } from './__fixtures__/home-snapshot'
import { createHomeController, type HomeApi } from './home-controller'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

const TURN_3 = `t_${'3'.repeat(32)}`
const TURN_4 = `t_${'4'.repeat(32)}`
const OPEN_TURNS = [
  { id: TURN_1, seq: 1, role: 'user' as const, text: 'synthetic question', at: 1 },
  { id: TURN_2, seq: 2, role: 'assistant' as const, text: 'synthetic answer', at: 2 }
]
const LATER_3 = { id: TURN_3, seq: 3, role: 'assistant' as const, text: 'synthetic later reply', at: 3 }

function snapshotWithTurnCount(turnCount: number, updatedAt = 300) {
  const snap = syntheticSnapshot()
  snap.workspace.selectedConversationId = CONV_A
  snap.workspace.items = snap.workspace.items.map((item) =>
    item.conversation.id === CONV_A
      ? { ...item, conversation: { ...item.conversation, turnCount, updatedAt } }
      : item
  )
  return snap
}

function historyOk(
  turns: { id: string; seq: number; role: 'user' | 'assistant'; text: string; at: number }[],
  latestSeq: number
) {
  return {
    ok: true as const,
    turns,
    nextBefore: null,
    latestSeq,
    anchor: null,
    status: 'live' as const,
    deadReason: null
  }
}

const hexTurn = (seq: number) => ({
  id: `t_${seq.toString(16).padStart(32, '0')}`,
  seq,
  role: 'assistant' as const,
  text: 'synthetic later reply',
  at: seq
})

function fakeApi(over: Partial<HomeApi> = {}) {
  let changed: (() => void) | null = null
  let snap = syntheticSnapshot()
  const api = {
    snapshot: vi.fn(async () => snap),
    select: vi.fn(async (id: string | null) => {
      snap = syntheticSnapshot({ workspace: { ...snap.workspace, selectedConversationId: id } })
      return { ok: true, rev: 2 }
    }),
    markRead: vi.fn(async () => ({ ok: true, rev: 3 })),
    markUnread: vi.fn(async () => ({ ok: true, rev: 4 })),
    setArchived: vi.fn(async () => ({ ok: true, rev: 5 })),
    setPinned: vi.fn(async () => ({ ok: true, rev: 6 })),
    search: vi.fn(async () => ({
      ok: true,
      hits: [
        { conversationId: CONV_A, label: 'active', turnId: TURN_1, snippet: 'synthetic budget line', matched: 'turn' }
      ],
      truncated: false
    })),
    history: vi.fn(async () => ({
      ok: true,
      turns: [
        { id: TURN_1, seq: 1, role: 'user', text: 'synthetic question', at: 1 },
        { id: TURN_2, seq: 2, role: 'assistant', text: 'synthetic answer', at: 2 }
      ],
      nextBefore: null,
      latestSeq: 2,
      anchor: null,
      status: 'live',
      deadReason: null
    })),
    onChanged: vi.fn((l: () => void) => {
      changed = l
      return () => {
        changed = null
      }
    }),
    ...over
  }
  return { api, push: () => changed?.(), setSnap: (s: ReturnType<typeof syntheticSnapshot>) => (snap = s) }
}

describe('Home controller (G51)', () => {
  it('reads main’s snapshot; signed out and malformed replies are states, not crashes', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    expect(c.getState().status).toBe('ready')
    const signedOut = createHomeController(fakeApi({ snapshot: async () => ({ ok: false, reason: 'signed-out' }) }).api)
    await signedOut.refresh()
    expect(signedOut.getState().status).toBe('signed-out')
    const junk = createHomeController(fakeApi({ snapshot: async () => ({ ok: true, ownerKey: 'x' }) }).api)
    await junk.refresh()
    expect(junk.getState().status).toBe('unavailable')
    const thrown = createHomeController(
      fakeApi({
        snapshot: async () => {
          throw new Error('IPC denied')
        }
      }).api
    )
    await thrown.refresh()
    expect(thrown.getState().status).toBe('unavailable')
  })

  it(
    'opening selects in main, loads the newest page and marks an unread conversation read through its newest turn',
    async () => {
      const t = fakeApi()
      const c = createHomeController(t.api)
      await c.refresh()
      await c.open(CONV_A)
      expect(t.api.select).toHaveBeenCalledWith(CONV_A)
      expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50 })
      expect(t.api.markRead).toHaveBeenCalledWith(CONV_A, TURN_2)
      expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
    }
  )

  it('opening a read conversation does not write a read mark', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    await c.open(CONV_B)
    expect(t.api.markRead).not.toHaveBeenCalled()
  })

  it('a selection made elsewhere is followed, but not marked read by Home', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    const snap = syntheticSnapshot()
    snap.workspace.selectedConversationId = CONV_A
    t.setSnap(snap)
    t.push()
    await flush()
    await flush()
    expect(c.getState().history?.conversationId).toBe(CONV_A)
    expect(t.api.markRead).not.toHaveBeenCalled()
  })

  it('finishes the open chat with turns that arrived after the loaded page', async () => {
    const TURN_3 = `t_${'3'.repeat(32)}`
    const page = (over: { turnCount: number; updatedAt: number }) => {
      const snap = syntheticSnapshot()
      snap.workspace.selectedConversationId = CONV_A
      snap.workspace.items = snap.workspace.items.map((item) =>
        item.conversation.id === CONV_A
          ? { ...item, conversation: { ...item.conversation, turnCount: over.turnCount, updatedAt: over.updatedAt } }
          : item
      )
      return snap
    }
    const later = { id: TURN_3, seq: 3, role: 'assistant' as const, text: 'synthetic later reply', at: 3 }
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => ({
        ok: true,
        turns: options.after
          ? [later]
          : [
              { id: TURN_1, seq: 1, role: 'user', text: 'synthetic question', at: 1 },
              { id: TURN_2, seq: 2, role: 'assistant', text: 'synthetic answer', at: 2 }
            ],
        nextBefore: null,
        latestSeq: options.after ? 3 : 2,
        anchor: null,
        status: 'live',
        deadReason: null
      }))
    })
    t.setSnap(page({ turnCount: 2, updatedAt: 300 }))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
    t.setSnap(page({ turnCount: 3, updatedAt: 400 }))
    await c.refresh()
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50, after: 's2' })
    expect(c.getState().history?.loading).toBe(false)
    expect(c.getState().history?.failed).toBe(false)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3])
    expect(t.api.markRead).not.toHaveBeenCalled()
  })

  it('asks again for a later page when the first catch-up read fails', async () => {
    const TURN_3 = `t_${'3'.repeat(32)}`
    const later = { id: TURN_3, seq: 3, role: 'assistant' as const, text: 'synthetic later reply', at: 3 }
    const page = (turnCount: number) => {
      const snap = syntheticSnapshot()
      snap.workspace.selectedConversationId = CONV_A
      snap.workspace.items = snap.workspace.items.map((item) =>
        item.conversation.id === CONV_A
          ? { ...item, conversation: { ...item.conversation, turnCount, updatedAt: 300 } }
          : item
      )
      return snap
    }
    let afterCalls = 0
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => {
        if (options.after) {
          afterCalls += 1
          if (afterCalls === 1) return null
          return {
            ok: true,
            turns: [later],
            nextBefore: null,
            latestSeq: 3,
            anchor: null,
            status: 'live',
            deadReason: null
          }
        }
        return {
          ok: true,
          turns: [
            { id: TURN_1, seq: 1, role: 'user', text: 'synthetic question', at: 1 },
            { id: TURN_2, seq: 2, role: 'assistant', text: 'synthetic answer', at: 2 }
          ],
          nextBefore: null,
          latestSeq: 3,
          anchor: null,
          status: 'live',
          deadReason: null
        }
      })
    })
    t.setSnap(page(3))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
    expect(afterCalls).toBe(1)
    await c.refresh()
    expect(afterCalls).toBe(2)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3])
    expect(c.getState().history?.failed).toBe(false)
  })

  it('catches up a turn that arrives while the open history read is still in flight', async () => {
    let releaseFirst: (value: unknown) => void = () => {}
    const t = fakeApi({
      history: vi.fn((_id: string, options: { after?: string }) => {
        if (options.after) return Promise.resolve(historyOk([LATER_3], 3))
        return new Promise((resolve) => {
          releaseFirst = resolve
        })
      })
    })
    t.setSnap(snapshotWithTurnCount(2))
    const c = createHomeController(t.api)
    let firstDone = false
    const firstRefresh = c.refresh().then(() => {
      firstDone = true
    })
    for (let i = 0; i < 20 && t.api.history.mock.calls.length < 1; i += 1) await Promise.resolve()
    expect(t.api.history).toHaveBeenCalledTimes(1)
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50 })
    t.setSnap(snapshotWithTurnCount(3, 400))
    // The second refresh has to finish while that first history read is still pending.
    await c.refresh()
    expect(firstDone).toBe(false)
    expect(t.api.history).toHaveBeenCalledTimes(1)
    releaseFirst(historyOk(OPEN_TURNS, 2))
    await firstRefresh
    await flush()
    expect(t.api.history).toHaveBeenCalledTimes(2)
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50, after: 's2' })
    expect(c.getState().history?.loading).toBe(false)
    expect(c.getState().history?.failed).toBe(false)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3])
    expect(t.api.markRead).not.toHaveBeenCalled()
    expect(t.api.snapshot).toHaveBeenCalledTimes(2)
  })

  it('keeps asking while the snapshot turn count stays ahead of the loaded tip', async () => {
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => {
        if (options.after === 's2') {
          return historyOk(
            [
              { id: TURN_2, seq: 2, role: 'assistant', text: 'synthetic answer', at: 2 },
              { id: TURN_3, seq: 3, role: 'assistant', text: 'synthetic later reply', at: 3 }
            ],
            3
          )
        }
        if (options.after === 's3') {
          return historyOk([{ id: TURN_4, seq: 4, role: 'assistant', text: 'synthetic later reply', at: 4 }], 4)
        }
        return historyOk(OPEN_TURNS, 2)
      })
    })
    t.setSnap(snapshotWithTurnCount(4))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50, after: 's2' })
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50, after: 's3' })
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3, TURN_4])
  })

  it('does not treat a failed catch-up as current when the open page is behind the snapshot', async () => {
    let afterCalls = 0
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => {
        if (!options.after) return historyOk(OPEN_TURNS, 2)
        afterCalls += 1
        if (afterCalls === 1) return { ok: false, reason: 'unavailable' }
        return historyOk([LATER_3], 3)
      })
    })
    t.setSnap(snapshotWithTurnCount(3))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(afterCalls).toBe(1)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
    await c.refresh()
    expect(afterCalls).toBe(2)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3])
    expect(c.getState().history?.failed).toBe(false)
  })

  it('does not treat an empty catch-up page as current when the snapshot is still ahead', async () => {
    let afterCalls = 0
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => {
        if (!options.after) return historyOk(OPEN_TURNS, 2)
        afterCalls += 1
        if (afterCalls === 1) return historyOk([], 2)
        return historyOk([LATER_3], 3)
      })
    })
    t.setSnap(snapshotWithTurnCount(3))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(afterCalls).toBe(1)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
    await c.refresh()
    expect(afterCalls).toBe(2)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2, TURN_3])
  })

  it('re-reads the newest page when the open read is empty and the snapshot is ahead', async () => {
    let calls = 0
    let releaseFirst: (value: unknown) => void = () => {}
    const t = fakeApi({
      history: vi.fn(() => {
        calls += 1
        if (calls === 1) {
          return new Promise((resolve) => {
            releaseFirst = resolve
          })
        }
        return Promise.resolve(historyOk(OPEN_TURNS, 2))
      })
    })
    t.setSnap(snapshotWithTurnCount(2))
    const c = createHomeController(t.api)
    let firstDone = false
    const firstRefresh = c.refresh().then(() => {
      firstDone = true
    })
    for (let i = 0; i < 20 && calls < 1; i += 1) await Promise.resolve()
    expect(calls).toBe(1)
    await c.refresh()
    expect(firstDone).toBe(false)
    expect(calls).toBe(1)
    releaseFirst(historyOk([], 0))
    await firstRefresh
    await flush()
    expect(calls).toBe(2)
    expect(t.api.history).toHaveBeenNthCalledWith(1, CONV_A, { limit: 50 })
    expect(t.api.history).toHaveBeenNthCalledWith(2, CONV_A, { limit: 50 })
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
  })

  it('reloads an empty open page on the next refresh when the re-read is still empty', async () => {
    let calls = 0
    const t = fakeApi({
      history: vi.fn(async () => {
        calls += 1
        if (calls < 3) return historyOk([], 0)
        return historyOk(OPEN_TURNS, 2)
      })
    })
    t.setSnap(snapshotWithTurnCount(2))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(calls).toBe(2)
    expect(c.getState().history?.turns).toEqual([])
    await c.refresh()
    expect(calls).toBe(3)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
  })

  it('does not stamp a snapshot the loaded tip does not cover after forty catch-up pages', async () => {
    const t = fakeApi({
      history: vi.fn(async (_id: string, options: { after?: string }) => {
        if (!options.after) return historyOk(OPEN_TURNS, 2)
        const seq = Number(options.after.slice(1)) + 1
        return historyOk([hexTurn(seq)], seq)
      })
    })
    t.setSnap(snapshotWithTurnCount(90))
    const c = createHomeController(t.api)
    await c.refresh()
    expect(t.api.history).toHaveBeenNthCalledWith(41, CONV_A, { limit: 50, after: 's41' })
    expect(c.getState().history?.turns.map((turn) => turn.seq)).toEqual(Array.from({ length: 42 }, (_, i) => i + 1))
    await c.refresh()
    expect(t.api.history).toHaveBeenNthCalledWith(42, CONV_A, { limit: 50, after: 's42' })
  })

  it('every action goes to main and is followed by a fresh read; a refusal shows one sentence', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    const reads = t.api.snapshot.mock.calls.length
    await c.setPinned(CONV_A, true)
    await c.setArchived(CONV_A, true)
    await c.markUnread(CONV_A)
    expect(t.api.setPinned).toHaveBeenCalledWith('conversation', CONV_A, true)
    expect(t.api.setArchived).toHaveBeenCalledWith(CONV_A, true)
    expect(t.api.snapshot.mock.calls.length).toBe(reads + 3)
    t.api.setPinned.mockResolvedValueOnce({ ok: false, reason: 'limit' } as never)
    await c.setPinned(CONV_B, true)
    expect(c.getState().notice).toBe("Métis couldn't update that. Try again.")
  })

  it('search waits for two characters and a stale reply never replaces a newer one', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    await c.search('b')
    expect(t.api.search).not.toHaveBeenCalled()
    expect(c.getState().hits).toBeNull()
    let release: (v: unknown) => void = () => {}
    t.api.search.mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    const first = c.search('bu')
    await c.search('budget')
    release({ ok: true, hits: [], truncated: false })
    await first
    expect(c.getState().hits).toHaveLength(1)
    expect(t.api.search).toHaveBeenLastCalledWith('budget', { limit: 20, includeArchived: false })
  })

  it('a push from main re-reads; dispose stops listening', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    const before = t.api.snapshot.mock.calls.length
    t.push()
    await flush()
    expect(t.api.snapshot.mock.calls.length).toBe(before + 1)
    c.dispose()
    t.push()
    await flush()
    expect(t.api.snapshot.mock.calls.length).toBe(before + 1)
  })
})
