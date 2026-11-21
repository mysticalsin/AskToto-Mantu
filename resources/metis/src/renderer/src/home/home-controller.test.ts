import { describe, expect, it, vi } from 'vitest'
import { CONV_A, CONV_B, syntheticSnapshot, TURN_1, TURN_2 } from './__fixtures__/home-snapshot'
import { createHomeController, type HomeApi } from './home-controller'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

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
  it('does not read conversations while signed out and shows an explicit sign-in state', async () => {
    const snapshot = vi.fn(async () => {
      throw new Error('IPC refused: signed-out')
    })
    const signedIn = vi.fn(async () => false)
    const api = { ...fakeApi({ snapshot }).api, signedIn }
    const c = createHomeController(api as HomeApi)
    await c.refresh()
    expect(signedIn).toHaveBeenCalled()
    expect(snapshot).not.toHaveBeenCalled()
    expect(c.getState()).toMatchObject({ status: 'signed-out', notice: 'Sign in to enable' })
  })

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

  it('opening selects in main, loads the newest page and marks an unread conversation read through its newest turn', async () => {
    const t = fakeApi()
    const c = createHomeController(t.api)
    await c.refresh()
    await c.open(CONV_A)
    expect(t.api.select).toHaveBeenCalledWith(CONV_A)
    expect(t.api.history).toHaveBeenCalledWith(CONV_A, { limit: 50 })
    expect(t.api.markRead).toHaveBeenCalledWith(CONV_A, TURN_2)
    expect(c.getState().history?.turns.map((x) => x.id)).toEqual([TURN_1, TURN_2])
  })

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
