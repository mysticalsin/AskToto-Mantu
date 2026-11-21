import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceIndexOf, sourceSnippet } from '../../scripts/lib/source-layout'

/**
 * Source contract for the OmniRoute resilience integration in askStart — the wiring that turns "you ran
 * out of tokens/credit" into a kind-aware cooldown + a guaranteed backup, rather than a re-tried dead
 * provider and a misleading error. The behaviour is unit-tested in llm/exhaustion.test.ts,
 * llm/provider-health.test.ts and llm/usage-headroom.test.ts; askStart is a single large closure with no
 * injectable seam, so — like the other *.contract.test.ts beside it — the WIRING is pinned against source.
 *
 * Ledger rows this file pins (docs/qa/BUG-LEDGER.md):
 *   MQA-117 — a 429/rate-limit never tripped the breaker; the provider was re-tried as primary every ask.
 *   MQA-118 — hard credit/quota ("credit balance is too low") not remembered; re-paid every ask.
 *   MQA-119 — a claude-cli/subscription usage-cap surfaced its raw string and re-hit the cap every ask.
 *   MQA-120 — exhaustion with no backup showed a misleading "Connection issue" instead of the real limit.
 *   MQA-121 — the server Retry-After was ignored in the ask path.
 *   MQA-122 — answer mode had no on-device backup; it dead-ended with an error when the sole provider ran out.
 *   MQA-124: a runtime error matching isAuthFailure wrongly cooled a provider and moved a privacy-pinned vision request to a cloud provider.
 *   MQA-241: a keyless typed question dead-ended instead of being routed through failover() to the answer floor.
 *   MQA-123 — pickFailover routed to the answer floor but attempt() bounced it (found by the physical sim).
 *   MQA-203 — a multi-day reset was phrased as a bare clock time, so a weekly cap read as "later today".
 */
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')

describe('exhaustion is classified first and drives a kind-aware cooldown', () => {
  it('classifies a pre-token failure through exhaustion.ts before the auth path', () => {
    expect(indexSrc).toMatch(
      /const exhaustion: ExhaustionSignal \| null = !gotToken \? classifyExhaustion\(message\) : null/
    )
  })

  it('a rate-limit records a timed back-off, honoring the server Retry-After', () => {
    expect(indexSrc).toMatch(
      /if \(exhaustion\.kind === 'rate-limit'\) recordRateLimited\(provider, exhaustion\.retryAfterMs\)/
    )
  })

  it('credit/usage-cap exhaustion is recorded as exhausted (long / reset-aware cooldown), not as a dead key', () => {
    expect(indexSrc).toMatch(/recordExhausted\(provider, exhaustion\.kind, \{/)
    expect(indexSrc).toMatch(/resetAt: exhaustion\.resetAt/)
  })

  it('a usage-cap does NOT retire the CLI — it is a temporary window, not a dead login', () => {
    expect(indexSrc).toMatch(/if \(!gotToken && !exhaustion\) retireCli\(provider, message\)/)
  })

  it('a credential rejection is classified only when it is not an exhaustion', () => {
    expect(indexSrc).toMatch(/const isCredentialRejection =\s*\n?\s*!exhaustion && \(provider === 'dust'/)
  })
})

describe('the retry vs fail-over decision respects the exhaustion kind', () => {
  it('a hard exhaustion (credit / usage-cap) is never retried in place', () => {
    expect(indexSrc).toMatch(/const hardExhaustion = exhaustion != null && exhaustion\.kind !== 'rate-limit'/)
    expect(indexSrc).toMatch(/!hardExhaustion &&/)
  })

  it('a rate-limit whose window is longer than a live ask can wait fails straight over instead', () => {
    expect(indexSrc).toMatch(
      /rateLimitTooLongToWait = rateLimitWaitMs != null && rateLimitWaitMs > MAX_ASK_RETRY_WAIT_MS/
    )
    expect(indexSrc).toMatch(/!rateLimitTooLongToWait/)
  })

  it('an in-place rate-limit retry honors the Retry-After window as the backoff floor', () => {
    expect(indexSrc).toMatch(/nextBackoff\(retryCount, \{ retryAfterMs: rateLimitWaitMs \?\? undefined \}\)/)
  })
})

describe('the user-facing message names the limit, not a misleading network error', () => {
  it('has a dedicated exhaustion message ladder (rate-limited / usage limit / out of credit)', () => {
    expect(indexSrc).toMatch(/const friendly =\s+exhaustion/)
    expect(indexSrc).toMatch(/is rate-limited right now/)
    expect(indexSrc).toMatch(/hit its usage limit/)
    expect(indexSrc).toMatch(/is out of credit\./)
  })

  it('a usage-cap message shows WHEN it resets, day-aware, when the provider stated one (MQA-203)', () => {
    // Was pinned to a bare toLocaleTimeString, which locked in MQA-203: a weekly cap ~7 days out printed
    // only a clock time, so it read as "later today" and the user retried every morning for a week.
    expect(indexSrc).toMatch(/exhaustion\.resetAt[\s\S]{0,120}?formatResetPhrase\(exhaustion\.resetAt\)/)
  })
})

describe('the backup chain: free-first ordering', () => {
  it('fails over preferring a free-tier backup when the primary ran OUT (not just any failure)', () => {
    expect(indexSrc).toMatch(/const preferFree = exhaustion != null && s\.resilience\.preferFreeOnExhaustion/)
    // F3 hedge: this call now also forwards the optional race context (undefined outside a hedged ask).
    // After a company outage the walk also skips the funded providers that share the same dead route.
    expect(indexSrc).toMatch(/const tried = attempted\.concat\(provider, companyFailureSkips\(/)
    expect(indexSrc).toMatch(/failover\(tried, preferFree, race\)/)
  })

  it('pickFailover floats free-tier providers ahead only when preferFree is set', () => {
    expect(indexSrc).toMatch(
      /if \(preferFree\) return \(PROVIDERS\[a\]\.freeTier \? 0 : 1\) - \(PROVIDERS\[b\]\.freeTier \? 0 : 1\)/
    )
  })

  it('a cooling cloud provider is the DEAD-LAST hop, and the walk then dead-ends', () => {
    const pf = indexSrc.slice(sourceIndexOf(indexSrc, 'if (healthy) return healthy'))
    const lastResortIdx = pf.indexOf('return order.find(eligible) ?? null')
    expect(lastResortIdx).toBeGreaterThan(-1)
    expect(pf.slice(0, lastResortIdx)).not.toMatch(/return 'local'/)
  })

  it('attempt() never accepts the retired local id: it is refused with an actionable message', () => {
    const chain = indexSrc.slice(
      sourceIndexOf(indexSrc, 'const ineligible ='),
      sourceIndexOf(indexSrc, 'const ineligible =') + 300
    )
    expect(chain).toMatch(/provider === 'local'\s*\n?\s*\? 'On-device models are not available\./)
  })
})

describe('budget pre-emption skips a provider before it 429s (fail-open)', () => {
  it('folds isBudgetExhausted into the healthy filter, gated on the setting', () => {
    expect(indexSrc).toMatch(
      /const budgetBlocked = \(p: ProviderId\): boolean => s\.resilience\.budgetPreempt && isBudgetExhausted\(p\)/
    )
    expect(indexSrc).toMatch(/eligible\(p\) && !isCoolingDown\(p\) && !budgetBlocked\(p\)/)
  })

  it('skips a budget-exhausted primary at the entry point too', () => {
    expect(indexSrc).toMatch(
      /isCoolingDown\(primary\) \|\| \(s\.resilience\.budgetPreempt && isBudgetExhausted\(primary\)\)/
    )
  })
})
