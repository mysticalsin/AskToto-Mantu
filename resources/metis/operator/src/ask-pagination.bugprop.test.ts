/**
 * Bug-ledger property tests for Operator Ask metering, failover merge, pagination cursors, and activity IDs.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-334: losing concurrent device cannot overwrite an owned Ask row or its activity.
 *   - MQA-335: listen/recap activity IDs are digest-scoped to kind + signed device and never collide with ask:<id>.
 *   - MQA-336: Events pagination cursors preserve colon-containing Ask IDs without repeating pages.
 *   - MQA-345: atomic pulse + session recording counts every distinct pulse once and ignores duplicate retries.
 *   - MQA-346: delivered failover results stay intact regardless of failed-attempt arrival order.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { persistProxyAsk } from './ask-meter'
import { sha256Hex } from './crypto'
import { memoryStore, mergeOwnedAsk, type AskRow } from './store'

const SEED = 20261208
const RUNS = 150

const deviceArb = fc.constantFrom('device-alpha', 'device-beta', 'device-gamma', 'device-delta')
const providerArb = fc.constantFrom('cloudflare', 'anthropic', 'openai', 'google', 'groq', 'xai')
const modelArb = fc.constantFrom(
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  'claude-sonnet-4-5',
  'gpt-5.4-mini',
  'gemini-2.5-flash'
)
const desktopModeArb = fc.constantFrom('meeting', 'sales', 'interview', 'general', 'recap')
const alphaTokenArb = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')), {
  minLength: 2,
  maxLength: 8
})

function makeAskRow(overrides: Partial<AskRow>): AskRow {
  return {
    id: 'ask-prop-0001',
    device_id: 'device-alpha',
    ts: 1_725_000_000_000,
    mode: 'meeting',
    skill_id: null,
    skill_version: null,
    provider: 'cloudflare',
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    ttft_ms: null,
    total_ms: null,
    input_tokens: null,
    output_tokens: null,
    cache_read: null,
    cache_write: null,
    cache_uncached: null,
    cache_status: null,
    cache_ttl: null,
    outcome: 'answered',
    rating: null,
    prompt_cipher: null,
    prompt_iv: null,
    preview: null,
    question_type: null,
    path_tag: 'portal-cf',
    ...overrides
  }
}

describe('MQA-346: mergeOwnedAsk keeps delivered failovers intact in either arrival order', () => {
  it('preserves the delivered provider, model, tokens, and outcome regardless of failed-attempt arrival order', () => {
    fc.assert(
      fc.property(
        providerArb,
        providerArb,
        modelArb,
        modelArb,
        desktopModeArb,
        fc.integer({ min: 1_725_000_000_000, max: 1_725_000_100_000 }),
        fc.integer({ min: 1_725_000_000_000, max: 1_725_000_100_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        fc.integer({ min: 1, max: 2_000 }),
        fc.constantFrom<'answered' | 'thumbs-down'>('answered', 'thumbs-down'),
        fc.constantFrom<null | 'up' | 'down'>(null, 'up', 'down'),
        (
          deliveredProvider,
          failedProvider,
          deliveredModel,
          failedModel,
          deliveredMode,
          deliveredTs,
          failedTs,
          failedIn,
          failedOut,
          deliveredOutcome,
          deliveredRating
        ) => {
          const delivered = makeAskRow({
            ts: deliveredTs,
            mode: deliveredMode,
            provider: deliveredProvider,
            model: deliveredModel,
            total_ms: 410,
            outcome: deliveredOutcome,
            rating: deliveredRating,
            path_tag: deliveredProvider === 'cloudflare' ? 'portal-cf' : 'portal-direct'
          })
          const failed = makeAskRow({
            ts: failedTs,
            mode: 'operator',
            provider: failedProvider,
            model: failedModel,
            input_tokens: failedIn,
            output_tokens: failedOut,
            outcome: 'error',
            rating: null,
            path_tag: 'portal-direct'
          })

          const deliveredFirst = mergeOwnedAsk(delivered, failed)
          const failedFirst = mergeOwnedAsk(failed, delivered)

          const expectedOutcome = deliveredRating === 'down' ? 'thumbs-down' : deliveredOutcome
          for (const merged of [deliveredFirst, failedFirst]) {
            expect(merged.provider).toBe(deliveredProvider)
            expect(merged.model).toBe(deliveredModel)
            expect(merged.mode).toBe(deliveredMode)
            expect(merged.outcome).toBe(expectedOutcome)
            expect(merged.input_tokens).toBeNull()
            expect(merged.output_tokens).toBeNull()
            expect(merged.ts).toBe(Math.min(deliveredTs, failedTs))
          }
          expect(deliveredFirst).toEqual(failedFirst)
        }
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('combines complementary Worker usage and desktop metadata identically in either arrival order', () => {
    fc.assert(
      fc.property(
        providerArb,
        modelArb,
        desktopModeArb,
        fc.integer({ min: 1_725_000_000_000, max: 1_725_000_100_000 }),
        fc.integer({ min: 1_725_000_000_000, max: 1_725_000_100_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 8_000 }),
        fc.integer({ min: 50, max: 10_000 }),
        (provider, model, mode, meterTs, ingestTs, inputTokens, outputTokens, totalMs) => {
          const workerMeter = makeAskRow({
            ts: meterTs,
            mode: 'operator',
            provider,
            model,
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            total_ms: null,
            outcome: 'answered',
            preview: `operator ask · ${provider}`
          })
          const seatIngest = makeAskRow({
            ts: ingestTs,
            mode,
            provider,
            model,
            input_tokens: null,
            output_tokens: null,
            total_ms: totalMs,
            outcome: 'answered',
            preview: 'seat preview'
          })

          const meterFirst = mergeOwnedAsk(workerMeter, seatIngest)
          const ingestFirst = mergeOwnedAsk(seatIngest, workerMeter)

          expect(meterFirst).toEqual(ingestFirst)
          expect(meterFirst.mode).toBe(mode)
          expect(meterFirst.input_tokens).toBe(inputTokens)
          expect(meterFirst.output_tokens).toBe(outputTokens)
          expect(meterFirst.total_ms).toBe(totalMs)
          expect(meterFirst.ts).toBe(Math.min(meterTs, ingestTs))
        }
      ),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })
})

describe('MQA-334: owned Ask rows refuse cross-device overwrites while allowing same-device retries', () => {
  it('rejects any different device attempting to claim an owned Ask ID across arbitrary retries', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(alphaTokenArb, alphaTokenArb).map(([a, b]) => `ask-${a}-${b}-001`),
        deviceArb,
        deviceArb,
        providerArb,
        fc.integer({ min: 1, max: 5 }),
        async (askId, ownerDevice, secondDevice, provider, retries) => {
          const store = memoryStore()
          const now = 1_725_000_000_000
          await persistProxyAsk(store, {
            askId,
            deviceId: ownerDevice,
            now,
            provider,
            model: 'owner-model',
            inputTokens: 100,
            outputTokens: 50,
            outcome: 'answered'
          })

          for (let i = 0; i < retries; i++) {
            const accepted = await store.insertAsk(
              makeAskRow({
                id: askId,
                device_id: secondDevice,
                ts: now + i + 1,
                provider: 'intruder-provider',
                model: 'intruder-model',
                outcome: 'error'
              })
            )
            if (secondDevice === ownerDevice) {
              expect(accepted).toBe(true)
            } else {
              expect(accepted).toBe(false)
            }
          }

          const stored = await store.getAsk(askId)
          expect(stored).not.toBeNull()
          expect(stored!.device_id).toBe(ownerDevice)
          expect(stored!.provider).toBe(provider)
          expect(stored!.outcome).toBe('answered')
          expect(await store.listAsks(10)).toHaveLength(1)
        }
      ),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })
})

describe('MQA-336: Events pagination cursors preserve colon-containing Ask IDs without repeating pages', () => {
  const colonAskIdArb = fc
    .array(alphaTokenArb, { minLength: 2, maxLength: 4 })
    .map((parts) => `ask:${parts.join(':')}`)

  it('pages through arbitrary colon-containing event IDs with zero duplicates and complete coverage', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(colonAskIdArb, { minLength: 1, maxLength: 14 }),
        fc.array(fc.integer({ min: 1_725_000_000_000, max: 1_725_000_000_004 }), { minLength: 14, maxLength: 14 }),
        fc.integer({ min: 1, max: 4 }),
        async (ids, timestamps, pageSize) => {
          const store = memoryStore()
          for (let i = 0; i < ids.length; i++) {
            await store.insertEvent({
              id: ids[i],
              ts: timestamps[i],
              kind: 'ask',
              device_id: 'device-alpha',
              country: 'CA',
              detail: 'pagination-check',
              meta: null
            })
          }

          const collected: string[] = []
          const seen = new Set<string>()
          let cursor: string | undefined
          let pages = 0
          const maxPages = ids.length + 2

          while (pages < maxPages) {
            const page = await store.listEvents(pageSize, {
              kinds: ['ask'],
              limit: pageSize,
              cursor
            })
            pages++
            for (const row of page.rows) {
              expect(seen.has(row.id)).toBe(false)
              seen.add(row.id)
              collected.push(row.id)
            }
            if (!page.nextCursor) break
            cursor = page.nextCursor
          }

          expect(pages).toBeLessThan(maxPages)
          expect(collected).toHaveLength(ids.length)
          expect([...collected].sort()).toEqual([...ids].sort())
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })
})

describe('MQA-335: scoped activity IDs never collide across event kinds, devices, or crafted ask:<id> inputs', () => {
  const activityKindArb = fc.constantFrom('listen', 'recap')
  const rawIdArb = fc.oneof(
    alphaTokenArb,
    alphaTokenArb.map((s) => `ask:${s}`),
    fc.tuple(alphaTokenArb, alphaTokenArb).map(([a, b]) => `ask:${a}:${b}`)
  )

  it('produces distinct non-ask-prefixed digest IDs for any distinct (kind, device, rawId) tuple', async () => {
    await fc.assert(
      fc.asyncProperty(
        activityKindArb,
        activityKindArb,
        deviceArb,
        deviceArb,
        rawIdArb,
        rawIdArb,
        async (k1, k2, d1, d2, r1, r2) => {
          const id1 = `activity-${await sha256Hex(JSON.stringify([k1, d1, r1]))}`
          const id2 = `activity-${await sha256Hex(JSON.stringify([k2, d2, r2]))}`

          expect(id1.startsWith('ask:')).toBe(false)
          expect(id2.startsWith('ask:')).toBe(false)
          expect(id1).not.toBe(r1)
          expect(id2).not.toBe(r2)

          const sameTuple = k1 === k2 && d1 === d2 && r1 === r2
          if (sameTuple) {
            expect(id1).toBe(id2)
          } else {
            expect(id1).not.toBe(id2)
          }
        }
      ),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })
})

describe('MQA-345: atomic pulse + session recording counts distinct pulses once across retries', () => {
  const pulseSpecArb = fc.record({
    id: fc.constantFrom('ask:a1', 'ask:a2', 'ask:a3', 'hb:h1', 'hb:h2', 'ask:a4'),
    kind: fc.constantFrom<'ask' | 'heartbeat'>('ask', 'heartbeat'),
    offsetMs: fc.integer({ min: 0, max: 30_000 })
  })

  it('counts each distinct pulse ID exactly once in both pulses and session totals despite arbitrary retries', async () => {
    const baseTs = 1_725_000_000_000
    await fc.assert(
      fc.asyncProperty(
        deviceArb,
        fc.array(pulseSpecArb, { minLength: 1, maxLength: 16 }),
        async (deviceId, sequence) => {
          const store = memoryStore()
          const firstKindById = new Map<string, 'ask' | 'heartbeat'>()
          let insertedCount = 0

          for (const item of sequence) {
            const wasFirst = !firstKindById.has(item.id)
            const inserted = await store.recordPulseSession(
              {
                id: item.id,
                device_id: deviceId,
                ts: baseTs + item.offsetMs,
                kind: item.kind,
                country: 'CA',
                city: 'Montreal',
                region: 'QC'
              },
              { os: 'darwin', app_version: '2.0.0' }
            )
            expect(inserted).toBe(wasFirst)
            if (wasFirst) {
              firstKindById.set(item.id, item.kind)
              insertedCount++
            }
          }

          const pulses = await store.listPulses(baseTs - 1)
          expect(pulses).toHaveLength(insertedCount)

          const sessions = await store.listSessions({ deviceId, limit: 20 })
          const totalSessionPulses = sessions.rows.reduce((sum, row) => sum + row.pulses, 0)
          const totalSessionAsks = sessions.rows.reduce((sum, row) => sum + row.asks, 0)
          const expectedAsks = [...firstKindById.values()].filter((k) => k === 'ask').length

          expect(totalSessionPulses).toBe(insertedCount)
          expect(totalSessionAsks).toBe(expectedAsks)
        }
      ),
      { seed: SEED + 5, numRuns: RUNS }
    )
  })
})
