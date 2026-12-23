import { describe, expect, it } from 'vitest'
import { AskStartSchema, DEFAULT_SETTINGS, IPC, type Settings } from '@shared/ipc'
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
  const state = { stamp: 'owner:1' as string | null, corpus: 'c1', true: true, held: false, better: false }
  const cache = createGeneralAnswerCacheStore({
    io: { read: async (p) => files.get(p) ?? null, write: async (p, d) => void files.set(p, d) },
    seal: (p) => Buffer.from(p),
    open: (b) => b.toString(),
    scope: () => SCOPE
  })
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  const ask = (prompt: string, settings: Partial<Settings> = {}, bypassCache = false) => {
    const host: AskMemoryHost = {
      req: AskStartSchema.parse({ id: 'q', mode: 'answer', prompt, bypassCache }),
      settings: { ...DEFAULT_SETTINGS, provider: 'anthropic', ...settings },
      turn: { send: (channel, payload) => sent.push({ channel, payload: payload as Record<string, unknown> }) > 0 },
      listening: false,
      cache,
      proofs: { stamp: () => state.stamp, corpus: async () => state.corpus, stillTrue: async () => state.true },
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
