/**
 * Bug-ledger property tests for brain-index envelope decoding and provider registry invariants.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-175: truncated/mutated/corrupted envelopes never throw uncaught and never pass truncated
 *              OSCrypt v10 blobs across the native safeStorage boundary.
 *   - MQA-226: every Cloudflare model ID uses the bare @cf/... form accepted by the live endpoint,
 *              never the rejected workers-ai/ prefix.
 *   - MQA-227: provider registry vision capability invariants stay fail-closed and consistent.
 */
import { safeStorage } from 'electron'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  filterAllowedProviders,
  MODEL_TIERS,
  PROVIDER_IDS,
  PROVIDERS,
  resolveModel,
  resolveModelTier
} from '@shared/providers'
import { modelSupportsVision } from '../features/screen-ocr/visual-escalation'
import { unwrapContentKey, unwrapWithKeychain } from '../infra/security/content-key-wrap'
import { decodeSavedResult, envelopeKeyKind } from '../transcripts'

vi.mock('electron')

const SEED = 20261208
const RUNS = 150

const ENC_MARKER_V1 = Buffer.from('ATKENC1\n', 'utf8')
const ENC_MARKER_V2 = Buffer.from('ATKENC2\n', 'utf8')

describe('MQA-175: corrupted, truncated, and mutated envelopes degrade without throwing or crossing OSCrypt with short v10 blobs', () => {
  beforeEach(() => {
    vi.mocked(safeStorage.decryptString).mockClear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('never throws uncaught on arbitrary truncated or mutated v2 JSON envelopes', () => {
    const mutatedV2Arb = fc.oneof(
      // Raw random bytes after ATKENC2\n
      fc
        .uint8Array({ minLength: 0, maxLength: 160 })
        .map((u8) => Buffer.concat([ENC_MARKER_V2, Buffer.from(u8)])),
      // Valid JSON with arbitrary/corrupted fields
      fc
        .record({
          v: fc.oneof(fc.constant(2), fc.integer({ min: -5, max: 10 }), fc.constant('2')),
          iv: fc.base64String({ minLength: 0, maxLength: 32 }),
          tag: fc.base64String({ minLength: 0, maxLength: 32 }),
          ct: fc.base64String({ minLength: 0, maxLength: 64 }),
          kLocal: fc.oneof(
            fc.base64String({ minLength: 0, maxLength: 48 }).map((b) => `S:${b}`),
            fc.base64String({ minLength: 0, maxLength: 48 }).map((b) => `F:${b}`),
            fc.string({ minLength: 0, maxLength: 40 })
          )
        })
        .map((obj) => Buffer.concat([ENC_MARKER_V2, Buffer.from(JSON.stringify(obj), 'utf8')])),
      // Truncated JSON prefix
      fc
        .integer({ min: 1, max: 60 })
        .map((cut) =>
          Buffer.concat([
            ENC_MARKER_V2,
            Buffer.from(
              JSON.stringify({ v: 2, iv: 'AAAA', tag: 'BBBB', ct: 'CCCC', kLocal: 'F:DDDD' }).slice(0, cut),
              'utf8'
            )
          ])
        )
    )

    fc.assert(
      fc.property(mutatedV2Arb, (buf) => {
        const kind = envelopeKeyKind(buf)
        expect(['plain', 'keychain', 'file', 'malformed']).toContain(kind)

        const decoded = decodeSavedResult(buf)
        expect(typeof decoded.ok).toBe('boolean')
        if (!decoded.ok) {
          expect(typeof decoded.reason).toBe('string')
        }
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('never hands safeStorage.decryptString any truncated OSCrypt v10 blob (length < 15)', () => {
    const shortV10PayloadArb = fc
      .uint8Array({ minLength: 0, maxLength: 11 })
      .map((tail) => Buffer.concat([Buffer.from('v10', 'utf8'), Buffer.from(tail)]))

    fc.assert(
      fc.property(shortV10PayloadArb, fc.constantFrom('S:', ''), (shortV10, prefix) => {
        vi.mocked(safeStorage.decryptString).mockClear()

        // Direct unwrapWithKeychain guard
        expect(() => unwrapWithKeychain(shortV10)).toThrow(/truncated oscrypt v10/i)

        // unwrapContentKey returns typed unavailable without throwing
        const wrapped = `${prefix}${shortV10.toString('base64')}`
        const unwrapped = unwrapContentKey(wrapped)
        expect(unwrapped.ok).toBe(false)
        if (!unwrapped.ok) expect(unwrapped.reason).toBe('unavailable')

        // Full v2 envelope decode
        const v2 = Buffer.concat([
          ENC_MARKER_V2,
          Buffer.from(
            JSON.stringify({
              v: 2,
              iv: Buffer.alloc(12).toString('base64'),
              tag: Buffer.alloc(16).toString('base64'),
              ct: Buffer.alloc(16).toString('base64'),
              kLocal: wrapped
            }),
            'utf8'
          )
        ])
        expect(decodeSavedResult(v2).ok).toBe(false)

        // Legacy v1 envelope decode
        const v1 = Buffer.concat([ENC_MARKER_V1, shortV10])
        expect(decodeSavedResult(v1).ok).toBe(false)

        // Native boundary must NEVER have seen a short v10 blob
        expect(vi.mocked(safeStorage.decryptString)).not.toHaveBeenCalled()
      }),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })

  it('never touches safeStorage.decryptString when ASKTOTO_LOCAL_KEYSTORE is active across arbitrary v1/v2 envelopes', () => {
    vi.stubEnv('ASKTOTO_LOCAL_KEYSTORE', '1')
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 16, maxLength: 64 }), (raw) => {
        vi.mocked(safeStorage.decryptString).mockClear()
        const blob = Buffer.from(raw)
        const wrapped = `S:${blob.toString('base64')}`

        const unwrapped = unwrapContentKey(wrapped)
        expect(unwrapped.ok).toBe(false)
        if (!unwrapped.ok) expect(unwrapped.reason).toBe('refused')

        const v1 = Buffer.concat([ENC_MARKER_V1, blob])
        expect(decodeSavedResult(v1)).toEqual({ ok: false, reason: 'refused' })
        expect(vi.mocked(safeStorage.decryptString)).not.toHaveBeenCalled()
      }),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })
})

describe('MQA-226 / MQA-227: provider registry ID, tier, allowlist, and vision invariants', () => {
  it('MQA-226: every Cloudflare model ID and resolved tier uses bare @cf/<org>/<model> and never workers-ai/', () => {
    const cf = PROVIDERS.cloudflare
    const allDeclared = [
      ...cf.models,
      cf.defaultModel,
      cf.fastModel,
      cf.thinkModel ?? cf.defaultModel,
      cf.deepModel ?? cf.defaultModel
    ]

    fc.assert(
      fc.property(
        fc.constantFrom(...MODEL_TIERS),
        fc.constantFrom(...allDeclared),
        fc.boolean(),
        (tier, declaredId, fast) => {
          expect(declaredId).toMatch(/^@cf\/[^/\s]+\/[^/\s]+$/)
          expect(declaredId.startsWith('workers-ai/')).toBe(false)

          const resolvedTier = resolveModelTier('cloudflare', {}, {}, tier)
          expect(resolvedTier).toMatch(/^@cf\/[^/\s]+\/[^/\s]+$/)
          expect(resolvedTier.startsWith('workers-ai/')).toBe(false)
          expect(cf.models).toContain(resolvedTier)

          const resolvedBase = resolveModel('cloudflare', {}, fast)
          expect(resolvedBase).toMatch(/^@cf\/[^/\s]+\/[^/\s]+$/)
          expect(cf.models).toContain(resolvedBase)
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })

  it('MQA-226: filterAllowedProviders preserves order, never invents IDs, and every provider entry is self-consistent', () => {
    const extraStringArb = fc.string({ minLength: 1, maxLength: 16 })

    fc.assert(
      fc.property(
        fc.option(fc.array(fc.oneof(fc.constantFrom<string>(...PROVIDER_IDS), extraStringArb), { maxLength: 12 }), {
          nil: null
        }),
        (allowlist) => {
          const filtered = filterAllowedProviders(PROVIDER_IDS, allowlist)
          if (allowlist === null) {
            expect(filtered).toEqual(PROVIDER_IDS)
          } else {
            const allowSet = new Set(allowlist)
            for (const id of filtered) {
              expect(PROVIDER_IDS).toContain(id)
              expect(allowSet.has(id)).toBe(true)
            }
            const indices = filtered.map((id) => PROVIDER_IDS.indexOf(id))
            for (let i = 1; i < indices.length; i++) {
              expect(indices[i]).toBeGreaterThan(indices[i - 1])
            }
          }
        }
      ),
      { seed: SEED + 4, numRuns: RUNS }
    )

    for (const id of PROVIDER_IDS) {
      const def = PROVIDERS[id]
      expect(def.id).toBe(id)
      expect(def.label.length).toBeGreaterThan(0)
      if (def.models.length > 0) {
        expect(def.defaultModel.length).toBeGreaterThan(0)
        expect(def.fastModel.length).toBeGreaterThan(0)
      }
      for (const m of def.models) {
        expect(m.startsWith('workers-ai/')).toBe(false)
      }
    }
  })

  it('MQA-227: every registered provider keeps vision false and non-vision routes stay off visual escalation', () => {
    const slugSegmentArb = fc.stringOf(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-'.split('')), {
      minLength: 2,
      maxLength: 12
    })
    const nonVisionModelArb = fc
      .tuple(slugSegmentArb, slugSegmentArb)
      .map(([org, name]) => `@cf/${org}/${name}`)
      .filter(
        (m) =>
          !/gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gemini|claude|grok-2-vision|grok-4|kimi-k2\.5|pixtral|llava|vision|(^|\/)o[134](-|$)/i.test(
            m
          )
      )

    fc.assert(
      fc.property(
        fc.constantFrom(...PROVIDER_IDS),
        fc.constantFrom('local', 'cli', 'deepseek'),
        fc.constantFrom(...PROVIDERS.cloudflare.models),
        nonVisionModelArb,
        fc.string({ minLength: 0, maxLength: 30 }),
        (providerId, closedProvider, cfModel, generatedCfModel, arbitraryModel) => {
          expect(PROVIDERS[providerId].vision).toBe(false)
          for (const m of PROVIDERS[providerId].models) {
            expect(m).not.toMatch(/qwen-vl|pixtral/i)
          }

          // Cloudflare listed models and generic non-vision @cf/ models must never escalate to image payloads
          expect(modelSupportsVision('cloudflare', cfModel)).toBe(false)
          expect(modelSupportsVision('cloudflare', generatedCfModel)).toBe(false)

          // Closed providers never accept image payloads regardless of model name
          expect(modelSupportsVision(closedProvider, arbitraryModel)).toBe(false)
        }
      ),
      { seed: SEED + 5, numRuns: RUNS }
    )
  })
})
