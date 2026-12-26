import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildGeneralCacheKey } from '@shared/general-answer-cache'
import { createGeneralAnswerCache, createGeneralAnswerCacheStore } from './general-answer-cache-store'

const PID = '0123456789abcdef01234567'
const OWNER = 'a'.repeat(64)
const TENANT = 'b'.repeat(64)
const SCOPE = { partitionId: PID, ownerKey: OWNER, tenantKey: TENANT }

const codec = {
  seal: (plain: string) => Buffer.from(`SEALED:${plain}`, 'utf8'),
  open: (buf: Buffer) => {
    const s = buf.toString('utf8')
    if (!s.startsWith('SEALED:')) throw new Error('bad seal')
    return s.slice(7)
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('general-answer-cache-store', () => {
  it('seals entries per partition on disk, persists across cold reloads, and tracks token savings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-ans-cache-'))
    dirs.push(dir)
    const ownerSession = { currentOwnerKey: () => OWNER, currentTenantKey: () => TENANT }
    const cache1 = createGeneralAnswerCache(dir, ownerSession, codec, () => PID)

    const key = buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'auto', 'off')
    expect(
      await cache1.put(key, 'CAPEX is capital expenditure; OPEX is operating expense.', {
        inputTokens: 300,
        outputTokens: 120
      })
    ).toBe(true)
    expect(existsSync(join(dir, 'general-answer-cache'))).toBe(true)
    expect(readdirSync(join(dir, 'general-answer-cache'))).toEqual([`${PID}.bin`])

    // Fresh instance simulates app restart (cold load from sealed file)
    const cache2 = createGeneralAnswerCache(dir, ownerSession, codec, () => PID)
    const hit = await cache2.lookup(
      buildGeneralCacheKey("Hey Metis, what's the difference between CAPEX and OPEX?", 'auto', 'off')
    )
    expect(hit).not.toBeNull()
    expect(hit?.matchKind).toBe('exact')
    expect(hit?.entry.answer).toContain('CAPEX')

    const stats = await cache2.stats()
    expect(stats.entries).toBe(1)
    expect(stats.hits).toBe(1)
    expect(stats.estimatedTokensSaved).toBe(420)

    await cache2.clear()
    expect(await cache2.stats()).toEqual({ entries: 0, hits: 0, estimatedTokensSaved: 0 })
  })

  it('enforces LRU maxEntries cap and TTL expiration', async () => {
    const files = new Map<string, Buffer>()
    let nowMs = 1_000_000
    const store = createGeneralAnswerCacheStore({
      io: {
        read: async (p) => files.get(p) ?? null,
        write: async (p, data) => {
          files.set(p, data)
        }
      },
      seal: codec.seal,
      open: codec.open,
      scope: () => SCOPE,
      now: () => nowMs,
      maxEntries: 2,
      ttlMs: 60_000
    })

    const k1 = buildGeneralCacheKey('What is GraphQL in web APIs?', 'auto', 'off')
    const k2 = buildGeneralCacheKey('What is Docker containerization?', 'auto', 'off')
    const k3 = buildGeneralCacheKey('What is Kubernetes orchestration?', 'auto', 'off')
    await store.put(k1, 'GraphQL is a query language for APIs.', { inputTokens: 100, outputTokens: 50 })
    nowMs += 1000
    await store.put(k2, 'Docker packages apps into containers.', { inputTokens: 100, outputTokens: 50 })
    nowMs += 1000
    // Touch k1 so k2 becomes coldest
    expect(await store.lookup(k1)).not.toBeNull()
    nowMs += 1000
    await store.put(k3, 'Kubernetes orchestrates containers.', { inputTokens: 100, outputTokens: 50 })

    expect(await store.lookup(k1)).not.toBeNull()
    expect(await store.lookup(k3)).not.toBeNull()
    expect(await store.lookup(k2)).toBeNull()

    // Expire past TTL
    nowMs += 120_000
    expect(await store.lookup(k1)).toBeNull()
  })

  it('keeps which model and step answered, across a cold reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-ans-cache-'))
    dirs.push(dir)
    const ownerSession = { currentOwnerKey: () => OWNER, currentTenantKey: () => TENANT }
    const key = buildGeneralCacheKey('What is the difference between CAPEX and OPEX?', 'auto', 'off')
    const answeredBy = { provider: 'claude-cli', model: 'sonnet', tier: 'think', steppedUp: true }
    const tokens = { inputTokens: 3, outputTokens: 2, answeredBy }
    await createGeneralAnswerCache(dir, ownerSession, codec, () => PID).put(key, 'CAPEX is spend on assets.', tokens)
    const hit = await createGeneralAnswerCache(dir, ownerSession, codec, () => PID).lookup(key)
    expect(hit?.entry).toMatchObject({ answeredBy })
  })
})
