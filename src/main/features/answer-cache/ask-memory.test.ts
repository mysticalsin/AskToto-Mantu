import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskStartSchema, DEFAULT_SETTINGS, IPC, type AskStart, type Settings } from '@shared/ipc'
import { createAskMemory, type AskMemoryHost, type BrainSaw } from './ask-memory'
import { recordGeneralAnswerToCache } from './answer-cache-ask'
import { createGeneralAnswerCacheStore } from './general-answer-cache-store'

const SCOPE = { partitionId: '0123456789abcdef01234567', ownerKey: 'a'.repeat(64), tenantKey: 'b'.repeat(64) }
const GENERAL = 'What is the difference between TCP and UDP?'
const MEETING = 'What did we agree with Acme on the pilot?'
const NOTHING: BrainSaw = { status: 'empty', sourceReferences: [] }
const FOUND: BrainSaw = {
  status: 'ready',
  sourceReferences: [{ source: 'kickoff.md', sourceRootId: 'c'.repeat(64), sourceDigest: 'd'.repeat(64) }],
  recordFingerprints: [{ kind: 'account', slug: 'acme', digest: 'e'.repeat(64) }]
}

function world() {
  const files = new Map<string, Buffer>()
  const state = {
    stamp: 'owner:1' as string | null,
    /** What another device changed becomes known only when the disk is asked. */
    look: () => {},
    corpus: 'c1',
    /** The disk gives no answer to this one. */
    hung: null as 'look' | 'corpus' | 'stillTrue' | null,
    true: true,
    held: false,
    better: false
  }
  const cache = createGeneralAnswerCacheStore({
    io: { read: async (p) => files.get(p) ?? null, write: async (p, d) => void files.set(p, d) },
    seal: (p) => Buffer.from(p),
    open: (b) => b.toString(),
    scope: () => SCOPE
  })
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  const answer = async <T>(proof: typeof state.hung, value: () => T): Promise<T> => {
    if (state.hung === proof) await new Promise(() => {})
    return value()
  }
  const ask = (prompt: string, settings: Partial<Settings> = {}, bypassCache = false, req?: AskStart) => {
    const host: AskMemoryHost = {
      req: req ?? AskStartSchema.parse({ id: 'q', mode: 'answer', prompt, bypassCache }),
      settings: { ...DEFAULT_SETTINGS, provider: 'anthropic', ...settings },
      turn: { send: (channel, payload) => sent.push({ channel, payload: payload as Record<string, unknown> }) > 0 },
      listening: false,
      cache,
      proofs: {
        look: () => answer('look', () => state.look()),
        stamp: () => state.stamp,
        corpus: () => answer('corpus', () => state.corpus),
        stillTrue: () => answer('stillTrue', () => state.true)
      },
      holdsContext: async () => state.held,
      betterReady: () => state.better,
      audit: () => {},
      firstVisible: () => {},
      operatorHit: () => {}
    }
    return createAskMemory(host)
  }
  /** One ask answered by a model, then remembered the way the ask path does it. */
  const answered = async (prompt: string, saw: BrainSaw, provider = 'anthropic') => {
    const memory = ask(prompt)
    await memory.serve()
    memory.saw(saw)
    const key = await memory.writeKey({})
    return recordGeneralAnswerToCache(
      key,
      prompt,
      'A saved answer about it.',
      {},
      {
        cache,
        audit: () => {},
        answeredBy: { provider, model: 'm', tier: 'base', steppedUp: false }
      }
    )
  }
  return { state, sent, ask, answered, cache }
}

describe('ask-memory', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('serves a general answer before the brain is read, dated', async () => {
    const w = world()
    expect(await w.answered(GENERAL, NOTHING)).toBe(true)
    expect(await w.ask(GENERAL).serve()).toBe(true)
    expect(w.sent.map((e) => e.channel)).toEqual([IPC.streamMeta, IPC.streamDelta, IPC.streamDone])
    expect(w.sent[0]?.payload).toMatchObject({ cached: true, cachedAt: expect.any(Number) })
  })

  it('looks in the brain first once the brain has changed, then serves if it still knows nothing', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    w.state.stamp = 'owner:2'
    const memory = w.ask(GENERAL)
    expect(await memory.serve()).toBe(false)
    memory.saw(NOTHING)
    expect(await memory.serve({})).toBe(true)
  })

  it('asks the disk before it trusts what it remembered, so a change from another device counts', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    w.state.look = () => (w.state.stamp = 'owner:2')
    expect(await w.ask(GENERAL).serve()).toBe(false)
    expect(w.sent).toEqual([])
  })

  it.each([
    'look',
    'corpus',
    'stillTrue'
  ] as const)('goes on after two seconds when the disk gives no answer to %s, and keeps the saved answer', async (proof) => {
    const w = world()
    await w.answered(MEETING, FOUND)
    w.state.hung = proof
    vi.useFakeTimers()
    let served: boolean | undefined
    void w
      .ask(MEETING)
      .serve()
      .then((hit) => (served = hit))
    await vi.advanceTimersByTimeAsync(1_999)
    expect(served).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(served).toBe(false)
    expect(w.sent).toEqual([])

    w.state.hung = null
    expect(await w.ask(MEETING).serve()).toBe(true)
  })

  it('does not hold a question back for the key of its answer: without one after two seconds', async () => {
    const w = world()
    const memory = w.ask(MEETING)
    await memory.serve()
    memory.saw(FOUND)
    w.state.hung = 'corpus'
    vi.useFakeTimers()
    let key: Awaited<ReturnType<typeof memory.writeKey>> | undefined
    void memory.writeKey({}).then((made) => (key = made))
    await vi.advanceTimersByTimeAsync(1_999)
    expect(key).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(key).toBeNull()
  })

  it('misses after a changed brain that now knows something', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    w.state.stamp = 'owner:2'
    const memory = w.ask(GENERAL)
    memory.saw(FOUND)
    expect(await memory.serve({})).toBe(false)
  })

  it('serves an answer from meetings while its sources hold, and misses when they do not', async () => {
    const changes: ((s: ReturnType<typeof world>['state']) => void)[] = [
      (s) => (s.true = false),
      (s) => (s.corpus = 'c2'),
      (s) => (s.stamp = 'other-owner:1'),
      (s) => (s.stamp = null)
    ]
    for (const change of changes) {
      const w = world()
      expect(await w.answered(MEETING, FOUND)).toBe(true)
      expect(await w.ask(MEETING).serve()).toBe(true)
      change(w.state)
      expect(await w.ask(MEETING).serve()).toBe(false)
    }
  })

  it('does not remember an answer when the brain was cut off, and says notes were skipped', async () => {
    const w = world()
    const memory = w.ask(GENERAL)
    memory.saw(undefined)
    expect(await memory.writeKey({})).toBeNull()
    expect(memory.skippedNotes()).toBe(true)
  })

  it('misses when the question needs a stronger model than the one that answered', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    expect(await w.ask(GENERAL, { thinkingMode: 'always' }).serve()).toBe(false)
  })

  it('never serves an on-device answer while a better model is ready', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING, 'local')
    w.state.better = true
    expect(await w.ask(GENERAL).serve()).toBe(false)
    w.state.better = false
    expect(await w.ask(GENERAL).serve()).toBe(true)
  })

  it('misses while a granted document, a snapshot or a remembered preference would join the question', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    w.state.held = true
    expect(await w.ask(GENERAL).serve()).toBe(false)
  })

  it('forgets the saved answer when the person asks again', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    expect(await w.ask(GENERAL, {}, true).serve()).toBe(false)
    expect(await w.ask(GENERAL).serve()).toBe(false)
  })

  it('drops every answer from meetings on request and keeps the general ones', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    await w.answered(MEETING, FOUND)
    await w.cache.dropMeetingAnswers()
    expect((await w.cache.stats()).entries).toBe(1)
  })

  const after = (prompt: string) =>
    AskStartSchema.parse({
      id: 'q',
      mode: 'answer',
      prompt,
      history: [
        { role: 'user', content: 'Explain QUIC to me' },
        { role: 'assistant', content: 'QUIC runs over UDP.' }
      ]
    })

  it('sends a complete question without the conversation, so it is saved and served again', async () => {
    const w = world()
    const req = after(GENERAL)
    const memory = w.ask(GENERAL, {}, false, req)
    expect(req.history).toEqual([])
    memory.saw(NOTHING)
    expect(await memory.writeKey({})).not.toBeNull()
    await w.answered(GENERAL, NOTHING)
    expect(await w.ask(GENERAL, {}, false, after(GENERAL)).serve()).toBe(true)
  })

  it('keeps the conversation for a follow-up, for Dust memory, and with saved answers off', () => {
    const w = world()
    const kept: [string, Partial<Settings>][] = [
      ['What are the main risks?', {}],
      [GENERAL, { provider: 'dust', askFollowUpMemory: true }],
      [GENERAL, { generalAnswerCache: false }]
    ]
    for (const [prompt, settings] of kept) {
      const req = after(prompt)
      w.ask(prompt, settings, false, req)
      expect(req.history).toHaveLength(2)
    }
  })

  it('a hit still being written cannot bring back a cleared answer', async () => {
    const w = world()
    await w.answered(GENERAL, NOTHING)
    const hit = w.ask(GENERAL).serve()
    await w.cache.clear()
    await hit
    await new Promise((r) => setTimeout(r, 20))
    expect((await w.cache.stats()).entries).toBe(0)
  })
})
