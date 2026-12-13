/**
 * Bug-ledger property tests for exhaustion classification, reset-header parsing,
 * and circuit-breaker cooldown monotonicity.
 *
 * Ledger refs (docs/qa/BUG-LEDGER.md):
 *   - MQA-117: 429 / rate-limit must trip the circuit breaker immediately (1 strike).
 *   - MQA-118: hard credit/quota exhaustion ("credit balance is too low", 402, insufficient_quota)
 *              must classify as quota-exhausted and cool for ~1h.
 *   - MQA-119: subscription usage-cap must classify as usage-cap and honor bounded reset epochs.
 *   - MQA-125: "this request would exceed your account's rate limit" must classify as rate-limit,
 *              never a 1h usage-cap.
 *   - MQA-126: bare-millisecond reset header ("743ms") must never inflate 60,000x into minutes.
 *   - MQA-127: consecutive auth failures on a provider already cooling for rate-limit must escalate
 *              to auth cooldown with monotonically non-decreasing expiry.
 */
import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ProviderId } from '@shared/providers'
import { classifyExhaustion, parseCliUsageReset, parseRetryAfterMs } from './llm/exhaustion'
import {
  AUTH_FAILURES_BEFORE_UNHEALTHY,
  COOLDOWN_MS,
  QUOTA_COOLDOWN_MS,
  RATE_LIMIT_COOLDOWN_MS,
  isAuthFailure,
  isCoolingDown,
  recordAuthFailure,
  recordExhausted,
  recordRateLimited,
  recordSuccess,
  resetAllProviderHealth,
  unhealthyProviders
} from './llm/provider-health'
import { HEADROOM_TTL_MS, isBudgetExhausted, noteHeadroomFromHeaders, resetAllHeadroom } from './llm/usage-headroom'

const SEED = 20261208
const RUNS = 200

const MIN_COOLDOWN_MS = 15 * 1000
const MAX_RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000
const MAX_COOLDOWN_MS = 8 * 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const CLOUD_PROVIDERS: readonly ProviderId[] = [
  'anthropic',
  'openai',
  'nvidia',
  'deepseek',
  'minimax',
  'kimi',
  'openrouter',
  'groq',
  'mistral',
  'grok',
  'gemini',
  'cloudflare'
]

function headerBag(entries: Record<string, string>): { get: (name: string) => string | null } {
  const lower: Record<string, string> = {}
  for (const [k, v] of Object.entries(entries)) lower[k.toLowerCase()] = v
  return { get: (name) => lower[name.toLowerCase()] ?? null }
}

beforeEach(() => {
  resetAllProviderHealth()
  resetAllHeadroom()
})

describe('MQA-126: reset-duration parsing stays bounded and strictly monotonic across ms / s / m / h', () => {
  it('usage-headroom bare millisecond reset headers ("Nms") expire at t0 + N ms, never inflated into minutes', () => {
    const providerArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_900_000_000_000 })
    // Stay strictly below HEADROOM_TTL_MS (30s) so resetAt drives recovery rather than TTL expiry.
    const msArb = fc.integer({ min: 2, max: HEADROOM_TTL_MS - 1_000 })
    const resetHeaderNameArb = fc.constantFrom(
      'x-ratelimit-reset-tokens',
      'anthropic-ratelimit-tokens-reset',
      'x-ratelimit-reset-requests',
      'anthropic-ratelimit-requests-reset'
    )

    fc.assert(
      fc.property(providerArb, t0Arb, msArb, resetHeaderNameArb, (provider, t0, ms, resetHeader) => {
        resetAllHeadroom()
        noteHeadroomFromHeaders(
          provider,
          headerBag({
            'x-ratelimit-remaining-tokens': '0',
            'x-ratelimit-limit-tokens': '100000',
            [resetHeader]: `${ms}ms`
          }),
          t0
        )

        // Still exhausted 1ms before resetAt, recovered exactly at t0 + ms (never t0 + ms * 60_000).
        expect(isBudgetExhausted(provider, t0 + ms - 1)).toBe(true)
        expect(isBudgetExhausted(provider, t0 + ms)).toBe(false)
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('usage-headroom millisecond vs second vs minute headers obey strict recovery ordering (ms < s < m)', () => {
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_800_000_000_000 })
    const nArb = fc.integer({ min: 1, max: 9 })

    fc.assert(
      fc.property(t0Arb, nArb, (t0, n) => {
        resetAllHeadroom()
        // Same numeric magnitude N in ms, s, and m across three distinct providers.
        noteHeadroomFromHeaders(
          'groq',
          headerBag({
            'x-ratelimit-remaining-tokens': '0',
            'x-ratelimit-limit-tokens': '100000',
            'x-ratelimit-reset-tokens': `${n}ms`
          }),
          t0
        )
        noteHeadroomFromHeaders(
          'openai',
          headerBag({
            'x-ratelimit-remaining-tokens': '0',
            'x-ratelimit-limit-tokens': '100000',
            'x-ratelimit-reset-tokens': `${n}s`
          }),
          t0
        )
        noteHeadroomFromHeaders(
          'anthropic',
          headerBag({
            'x-ratelimit-remaining-tokens': '0',
            'x-ratelimit-limit-tokens': '100000',
            'x-ratelimit-reset-tokens': `${n}m`
          }),
          t0
        )

        // At t0 + n ms: ms header has already cleared, while seconds and minutes are still exhausted.
        expect(isBudgetExhausted('groq', t0 + n)).toBe(false)
        expect(isBudgetExhausted('openai', t0 + n)).toBe(true)
        expect(isBudgetExhausted('anthropic', t0 + n)).toBe(true)

        // At t0 + n * 1000 ms (within TTL since n <= 9): seconds cleared, minutes still exhausted.
        expect(isBudgetExhausted('openai', t0 + n * 1000)).toBe(false)
        expect(isBudgetExhausted('anthropic', t0 + n * 1000)).toBe(true)
      }),
      { seed: SEED + 1, numRuns: RUNS }
    )
  })

  it('parseRetryAfterMs preserves exact scale and strict monotonicity across ms < s < m < h for every positive N', () => {
    const nArb = fc.integer({ min: 1, max: 5_000 })
    const leadArb = fc.constantFrom('retry in ', 'try again in ', 'wait ', 'reset in ', '')

    fc.assert(
      fc.property(nArb, leadArb, (n, lead) => {
        const msVal = parseRetryAfterMs(`${lead}${n}ms`)
        const sVal = parseRetryAfterMs(`${lead}${n}s`)
        const mVal = parseRetryAfterMs(`${lead}${n}m`)
        const hVal = parseRetryAfterMs(`${lead}${n}h`)

        expect(msVal).toBe(n)
        expect(sVal).toBe(n * 1000)
        expect(mVal).toBe(n * 60_000)
        expect(hVal).toBe(n * HOUR_MS)

        expect(msVal!).toBeLessThan(sVal!)
        expect(sVal!).toBeLessThan(mVal!)
        expect(mVal!).toBeLessThan(hVal!)

        // Bare Retry-After integer is seconds.
        expect(parseRetryAfterMs(`Retry-After: ${n}`)).toBe(n * 1000)
      }),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })

  it('MQA-119: parseCliUsageReset accepts future epochs within (now, now + 30d) and rejects past or far-future epochs', () => {
    const nowArb = fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 })
    const validDeltaSecArb = fc.integer({ min: 1, max: 29 * 24 * 3600 })
    const farFutureExtraDaysArb = fc.integer({ min: 31, max: 3650 })
    const pastDeltaSecArb = fc.integer({ min: 1, max: 100_000 })

    fc.assert(
      fc.property(
        nowArb,
        validDeltaSecArb,
        farFutureExtraDaysArb,
        pastDeltaSecArb,
        (now, validDeltaSec, farDays, pastDeltaSec) => {
          const nowSec = Math.floor(now / 1000)
          const validEpochSec = nowSec + validDeltaSec
          const validParsed = parseCliUsageReset(`Claude AI usage limit reached|${validEpochSec}`, now)
          expect(validParsed).toBe(validEpochSec * 1000)
          expect(validParsed!).toBeGreaterThan(now)
          expect(validParsed!).toBeLessThan(now + 30 * DAY_MS)

          const pastEpochSec = nowSec - pastDeltaSec
          expect(parseCliUsageReset(`Claude AI usage limit reached|${pastEpochSec}`, now)).toBeNull()

          const farEpochSec = nowSec + farDays * 24 * 3600
          expect(parseCliUsageReset(`Claude AI usage limit reached|${farEpochSec}`, now)).toBeNull()
        }
      ),
      { seed: SEED + 3, numRuns: RUNS }
    )
  })
})

describe('MQA-125 / MQA-118 / MQA-119: exhaustion classification precedence (quota > usage-cap > rate-limit)', () => {
  const noiseArb = fc.constantFrom('', 'API error: ', 'upstream rejected: ', 'provider notice: ', 'HTTP ')
  const statusArb = fc.constantFrom<number | null | undefined>(undefined, null, 400, 402, 429, 529)

  it('MQA-125: account rate-limit wording and bare 429/529 always classify as rate-limit, never usage-cap', () => {
    const rateLimitMsgArb = fc.constantFrom(
      "This request would exceed your account's rate limit. Please slow down.",
      'This request would exceed your account rate limit',
      '429 Too Many Requests',
      'rate_limit_exceeded: requests per minute limit hit',
      '529 overloaded_error',
      'TPM limit reached for this model'
    )
    // Exclude 402 because bare "\b402\b" in message text intentionally matches HTTP 402 Payment Required.
    const retrySecArb = fc.option(
      fc.integer({ min: 1, max: 600 }).filter((n) => n !== 402),
      { nil: undefined }
    )

    fc.assert(
      fc.property(noiseArb, rateLimitMsgArb, retrySecArb, statusArb, (noise, body, retrySec, status) => {
        const msg = retrySec != null ? `${noise}${body} Retry-After: ${retrySec}` : `${noise}${body}`
        const sig = classifyExhaustion(msg, status)
        expect(sig).not.toBeNull()
        expect(sig?.kind).toBe('rate-limit')
        expect(sig?.resetAt).toBeNull()
        if (retrySec != null) expect(sig?.retryAfterMs).toBe(retrySec * 1000)
      }),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })

  it('MQA-118: terminal credit/quota wording always beats rate-limit, 429, and usage-cap wording', () => {
    const creditMsgArb = fc.constantFrom(
      'Your credit balance is too low to access the API.',
      'insufficient_quota: check billing details',
      '402 Insufficient Balance',
      'You exceeded your current quota',
      'billing hard limit reached',
      'out of credits'
    )
    const competingSignalArb = fc.constantFrom(
      '',
      ' 429 Too Many Requests',
      ' Retry-After: 30',
      ' usage limit reached',
      ' rate_limit_exceeded'
    )

    fc.assert(
      fc.property(noiseArb, creditMsgArb, competingSignalArb, statusArb, (noise, credit, competing, status) => {
        const sig = classifyExhaustion(`${noise}${credit}${competing}`, status)
        expect(sig?.kind).toBe('quota-exhausted')
        expect(sig?.retryAfterMs).toBeNull()
        expect(sig?.resetAt).toBeNull()
      }),
      { seed: SEED + 5, numRuns: RUNS }
    )
  })

  it('MQA-119: subscription usage-cap beats rate-limit / 429 when no money wording is present, and preserves valid reset epochs', () => {
    const capPhraseArb = fc.constantFrom(
      'Claude AI usage limit reached',
      "You've reached your usage limit",
      'You\u2019ve hit your usage limit',
      'session usage limit reached',
      'weekly usage limit reached'
    )
    const nowArb = fc.integer({ min: 1_750_000_000_000, max: 1_850_000_000_000 })
    const deltaSecArb = fc.integer({ min: 60, max: 7 * 24 * 3600 })

    fc.assert(
      fc.property(capPhraseArb, nowArb, deltaSecArb, fc.boolean(), (phrase, now, deltaSec, with429) => {
        const resetSec = Math.floor(now / 1000) + deltaSec
        const prefix = with429 ? '429 ' : ''
        const sig = classifyExhaustion(`${prefix}${phrase}|${resetSec}`, with429 ? 429 : undefined, now)

        expect(sig?.kind).toBe('usage-cap')
        expect(sig?.resetAt).toBe(resetSec * 1000)
        expect(sig?.retryAfterMs).toBe(resetSec * 1000 - now)
      }),
      { seed: SEED + 6, numRuns: RUNS }
    )
  })

  it('pure auth and transport errors return null from classifyExhaustion (auth owns 401/403)', () => {
    const nonExhaustionArb = fc.constantFrom(
      '401 Unauthorized',
      '403 permission denied',
      'invalid_api_key',
      'Your session expired. Please log in again.',
      '500 Internal Server Error',
      'ECONNRESET',
      'fetch failed'
    )
    fc.assert(
      fc.property(noiseArb, nonExhaustionArb, (noise, msg) => {
        expect(classifyExhaustion(`${noise}${msg}`)).toBeNull()
      }),
      { seed: SEED + 7, numRuns: 150 }
    )
  })
})

describe('MQA-117 / MQA-118 / MQA-119 / MQA-127: circuit-breaker bounds and cooldown monotonicity', () => {
  it('MQA-117: a single rate-limit cools immediately with expiry clamped to [15s, 30m] and is not an auth failure', () => {
    const providerArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_800_000_000_000 })
    const retryMsArb = fc.option(fc.integer({ min: -10_000, max: 5 * HOUR_MS }), { nil: undefined })

    fc.assert(
      fc.property(providerArb, t0Arb, retryMsArb, (provider, t0, retryMs) => {
        resetAllProviderHealth()
        expect(isAuthFailure('429 Too Many Requests')).toBe(false)

        recordRateLimited(provider, retryMs, t0)
        expect(isCoolingDown(provider, t0)).toBe(true)

        const entry = unhealthyProviders(t0).find((u) => u.provider === provider)
        expect(entry).toBeDefined()
        expect(entry!.reason).toBe('rate-limit')

        const expectedDelta = Math.max(
          MIN_COOLDOWN_MS,
          Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, retryMs ?? RATE_LIMIT_COOLDOWN_MS)
        )
        expect(entry!.until).toBe(t0 + expectedDelta)
        expect(entry!.until).toBeGreaterThanOrEqual(t0 + MIN_COOLDOWN_MS)
        expect(entry!.until).toBeLessThanOrEqual(t0 + MAX_RATE_LIMIT_COOLDOWN_MS)

        // Self-heals exactly at until.
        expect(isCoolingDown(provider, entry!.until - 1)).toBe(true)
        expect(isCoolingDown(provider, entry!.until)).toBe(false)
      }),
      { seed: SEED + 8, numRuns: RUNS }
    )
  })

  it('MQA-118 / MQA-119: quota-exhausted and usage-cap cool immediately and clamp expiry to [15s, 8d]', () => {
    const providerArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const kindArb = fc.constantFrom<'quota-exhausted' | 'usage-cap'>('quota-exhausted', 'usage-cap')
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_800_000_000_000 })
    const deltaMsArb = fc.option(fc.integer({ min: -DAY_MS, max: 400 * DAY_MS }), { nil: undefined })

    fc.assert(
      fc.property(providerArb, kindArb, t0Arb, deltaMsArb, (provider, kind, t0, deltaMs) => {
        resetAllProviderHealth()
        const opts = deltaMs != null ? { resetAt: t0 + deltaMs } : {}
        recordExhausted(provider, kind, opts, t0)

        expect(isCoolingDown(provider, t0)).toBe(true)
        const entry = unhealthyProviders(t0).find((u) => u.provider === provider)
        expect(entry?.reason).toBe(kind)

        const raw = deltaMs != null ? t0 + deltaMs : t0 + QUOTA_COOLDOWN_MS
        const expectedUntil = Math.max(t0 + MIN_COOLDOWN_MS, Math.min(t0 + MAX_COOLDOWN_MS, raw))
        expect(entry?.until).toBe(expectedUntil)
        expect(isCoolingDown(provider, expectedUntil)).toBe(false)
      }),
      { seed: SEED + 9, numRuns: RUNS }
    )
  })

  it('MQA-127: repeated auth failures escalate a rate-limited provider to auth cooldown with monotonically non-decreasing expiry', () => {
    const providerArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_800_000_000_000 })
    const rateLimitMsArb = fc.integer({ min: 1_000, max: 25 * 60_000 })
    const stepMsArb = fc.integer({ min: 0, max: 10_000 })
    const extraAuthStrikesArb = fc.integer({ min: 0, max: 4 })

    fc.assert(
      fc.property(
        providerArb,
        t0Arb,
        rateLimitMsArb,
        stepMsArb,
        extraAuthStrikesArb,
        (provider, t0, rateLimitMs, stepMs, extraStrikes) => {
          resetAllProviderHealth()
          // Start cooling due to a 429 rate-limit.
          recordRateLimited(provider, rateLimitMs, t0)
          const before = unhealthyProviders(t0).find((u) => u.provider === provider)!
          expect(before.reason).toBe('rate-limit')
          const untilBefore = before.until

          // Consecutive auth rejections arrive while still within the rate-limit window.
          const t1 = t0 + stepMs
          let prevUntil = untilBefore
          for (let i = 0; i < AUTH_FAILURES_BEFORE_UNHEALTHY + extraStrikes; i++) {
            const ti = t1 + i * 100
            const cooling = recordAuthFailure(provider, '401 invalid api key', ti)
            expect(cooling).toBe(true)

            const snap = unhealthyProviders(ti).find((u) => u.provider === provider)!
            expect(snap.until).toBeGreaterThanOrEqual(prevUntil)
            prevUntil = snap.until

            if (i + 1 >= AUTH_FAILURES_BEFORE_UNHEALTHY) {
              expect(snap.reason).toBe('auth')
              expect(snap.until).toBeGreaterThanOrEqual(
                Math.max(untilBefore, t1 + (AUTH_FAILURES_BEFORE_UNHEALTHY - 1) * 100 + COOLDOWN_MS)
              )
            }
          }

          // A subsequent success clears the escalated breaker immediately.
          recordSuccess(provider)
          expect(isCoolingDown(provider, t1)).toBe(false)
        }
      ),
      { seed: SEED + 10, numRuns: RUNS }
    )
  })

  it('repeated rate-limit signals at non-decreasing timestamps with non-decreasing Retry-After never shrink cooldown expiry', () => {
    const providerArb = fc.constantFrom(...CLOUD_PROVIDERS)
    const t0Arb = fc.integer({ min: 1_000_000, max: 1_800_000_000_000 })
    const deltasArb = fc.array(
      fc.tuple(fc.integer({ min: 0, max: 5_000 }), fc.integer({ min: 15_000, max: 600_000 })),
      { minLength: 2, maxLength: 6 }
    )

    fc.assert(
      fc.property(providerArb, t0Arb, deltasArb, (provider, t0, events) => {
        resetAllProviderHealth()
        let now = t0
        let lastRetry = 0
        let prevUntil = 0

        for (const [dt, retryRaw] of events) {
          now += dt
          const retryMs = Math.max(lastRetry, retryRaw)
          lastRetry = retryMs
          recordRateLimited(provider, retryMs, now)
          const snap = unhealthyProviders(now).find((u) => u.provider === provider)!
          expect(snap.until).toBeGreaterThanOrEqual(prevUntil)
          prevUntil = snap.until
        }
      }),
      { seed: SEED + 11, numRuns: RUNS }
    )
  })
})
