import { describe, expect, it, vi } from 'vitest'
import { AskStartSchema, DEFAULT_SETTINGS, IPC } from '@shared/ipc'
import { createGeneralAnswerCacheStore } from './general-answer-cache-store'
import { recordGeneralAnswerToCache, resolveGeneralCacheCandidate, tryAnswerFromGeneralCache } from './answer-cache-ask'

const SCOPE = {
  partitionId: '0123456789abcdef01234567',
  ownerKey: 'a'.repeat(64),
  tenantKey: 'b'.repeat(64)
}

function makeCache() {
  const files = new Map<string, Buffer>()
  return createGeneralAnswerCacheStore({
    io: {
      read: async (p) => files.get(p) ?? null,
      write: async (p, d) => {
        files.set(p, d)
      }
    },
    seal: (p) => Buffer.from(p, 'utf8'),
    open: (b) => b.toString('utf8'),
    scope: () => SCOPE
  })
}

describe('answer-cache-ask end-to-end turn flow', () => {
  it('serves a repeated general question in 0 LLM tokens through meta/delta/done and records zero-content Operator telemetry', async () => {
    const cache = makeCache()
    const settings = { ...DEFAULT_SETTINGS, provider: 'anthropic' as const, generalAnswerCache: true }
    const req1 = AskStartSchema.parse({
      id: 'a1',
      mode: 'answer',
      prompt: 'What is the difference between TCP and UDP?'
    })
    const flags = { listeningActive: false, hasBrainContext: false, hasResearchContext: false, hasScreenContext: false }

    const key1 = resolveGeneralCacheCandidate(req1, settings, flags)
    expect(key1).not.toBeNull()

    const sent: Array<{ channel: string; payload: unknown }> = []
    const turn = {
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
        return true
      }
    }
    const audit = vi.fn()
    const firstVisible = vi.fn()
    const recordOperatorHit = vi.fn()

    // First ask misses cache
    expect(
      await tryAnswerFromGeneralCache(req1, turn, settings, key1, { cache, audit, firstVisible, recordOperatorHit })
    ).toBe(false)
    expect(sent).toEqual([])

    // Store completed LLM response
    expect(
      await recordGeneralAnswerToCache(
        key1,
        req1.prompt,
        'TCP is connection-oriented and guarantees ordered delivery; UDP is connectionless and faster.',
        { inputTokens: 280, outputTokens: 90 },
        { cache, audit }
      )
    ).toBe(true)

    // Second ask (polite phrasing variant) hits cache at 0 tokens
    const req2 = AskStartSchema.parse({
      id: 'a2',
      mode: 'answer',
      prompt: 'Hey Metis, can you tell me what is the difference between TCP and UDP?'
    })
    const key2 = resolveGeneralCacheCandidate(req2, settings, flags)
    expect(
      await tryAnswerFromGeneralCache(req2, turn, settings, key2, { cache, audit, firstVisible, recordOperatorHit })
    ).toBe(true)

    expect(sent.map((e) => e.channel)).toEqual([IPC.streamMeta, IPC.streamDelta, IPC.streamDone])
    expect(sent[0]?.payload).toMatchObject({ id: 'a2', cached: true, savedTokens: 370 })
    expect(sent[1]?.payload).toMatchObject({ id: 'a2', text: expect.stringContaining('TCP is connection-oriented') })
    expect(sent[2]?.payload).toMatchObject({
      id: 'a2',
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 370,
      cacheStatus: 'hit'
    })
    expect(firstVisible).toHaveBeenCalledWith('a2')
    expect(recordOperatorHit).toHaveBeenCalledWith(expect.objectContaining({ id: 'a2', savedTokens: 370 }))
  })

  it('bypasses lookup when bypassCache=true (Retry / Ask fresh) while still allowing write-back refresh', async () => {
    const settings = { ...DEFAULT_SETTINGS, provider: 'anthropic' as const, generalAnswerCache: true }
    const req = AskStartSchema.parse({
      id: 'a3',
      mode: 'answer',
      prompt: 'What is the difference between TCP and UDP?',
      bypassCache: true
    })
    const flags = { listeningActive: false, hasBrainContext: false, hasResearchContext: false, hasScreenContext: false }

    // Lookup key is null because bypassCache is true
    expect(resolveGeneralCacheCandidate(req, settings, flags)).toBeNull()
    // Write-back key with ignoreBypass=true still resolves so the fresh answer updates the cache
    expect(resolveGeneralCacheCandidate(req, settings, flags, { ignoreBypass: true })).not.toBeNull()
  })
})

describe('a question asked again right away', () => {
  const settings = { ...DEFAULT_SETTINGS, provider: 'anthropic' as const, generalAnswerCache: true }
  const flags = { listeningActive: false, hasBrainContext: false, hasResearchContext: false, hasScreenContext: false }
  const prompt = 'What is the difference between TCP and UDP?'
  const ask = (history: { role: 'user' | 'assistant'; content: string }[]) =>
    resolveGeneralCacheCandidate(AskStartSchema.parse({ id: 'r', mode: 'answer', prompt, history }), settings, flags)
  const same = [
    { role: 'user' as const, content: prompt },
    { role: 'assistant' as const, content: 'TCP is ordered; UDP is not.' }
  ]

  it('uses the saved answer when the conversation holds nothing but this question', () => {
    expect(ask(same)).toEqual(ask([]))
    expect(ask(same)).not.toBeNull()
  })

  it('stays a follow-up after an answer whose question is no longer in the history', () => {
    expect(ask([{ role: 'assistant', content: 'QUIC runs over UDP.' }])).toBeNull()
  })

  it('stays a follow-up once anything else was asked', () => {
    expect(ask([{ role: 'user', content: 'Explain QUIC to me' }, ...same])).toBeNull()
  })
})
