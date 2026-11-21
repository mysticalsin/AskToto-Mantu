import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Source contract for two re-audit findings in askStart's stream handlers (MQA-101, MQA-102). askStart is
 * a single large closure with no injectable seam, so — like pinned-agent-boundary.contract.test.ts and
 * provider-health-ux.contract.test.ts beside it — the wiring is asserted against the source text. The
 * behaviour each fix relies on (isDustAuthError's phrasing coverage; the local no-output path) is unit-
 * tested in dust.test.ts and exercised physically; this pins that index.ts actually uses it.
 */
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')

describe('MQA-101 — a dead Dust session trips the circuit breaker and shows the reconnect prompt', () => {
  it('routes Dust credential-rejection detection through dust.ts isDustAuthError, not the generic matcher', () => {
    // The generic isAuthFailure has no pattern for Dust's current "authenticated credential" wording
    // (no 401 digits), so it never records the failure — the cooldown never trips. dust.ts maintains the
    // broadened matcher for exactly this drift.
    expect(indexSrc).toMatch(/provider === 'dust' \? isDustAuthError\(\{ message \}\) : isAuthFailure\(message\)/)
  })

  it('surfaces the Dust reconnect message via isDustAuthError, not a second inline phrasing regex', () => {
    // The old inline regex `authentication credential` never matched the current `authenticated
    // credential`, so a dead session leaked its raw 401 instead of the friendly reconnect prompt.
    expect(indexSrc).toMatch(/provider === 'dust' && isDustAuthError\(\{ message \}\)/)
    // …and the stale inline phrasing regex is gone.
    expect(indexSrc).not.toMatch(/oauth\|unauthor\|expired\|authentication credential/)
  })
})

describe('MQA-113: a healthy provider is picked before a COOLING one in pickFailover', () => {
  it('picks a healthy provider first, and a cooling provider only as the absolute last resort', () => {
    const pf = indexSrc.slice(
      indexSrc.indexOf('const healthy = order.find'),
      indexSrc.indexOf('const healthy = order.find') + 2400
    )
    // 1) healthy non-cooling, in-budget provider first.
    expect(pf).toMatch(
      /const healthy = order\.find\(\(p\) => eligible\(p\) && !isCoolingDown\(p\) && !budgetBlocked\(p\)\)/
    )
    expect(pf).toMatch(/if \(healthy\) return healthy/)
    // 2) a cooling provider is demoted, never removed: it is the last resort, never an on-device hop.
    const lastResortIdx = pf.indexOf('return order.find(eligible) ?? null')
    expect(lastResortIdx).toBeGreaterThan(pf.indexOf('if (healthy) return healthy'))
    expect(pf).not.toMatch(/return 'local'/)
  })
})

describe('MQA-102: a completion with zero content surfaces as an error, never a blank bubble', () => {
  it('sends a streamError for a pre-token onDone instead of falling through to streamDone', () => {
    const start = indexSrc.indexOf('onDone: (u, completion) => {')
    const onDone = indexSrc.slice(start, indexSrc.indexOf('onError: failAttempt', start))
    expect(onDone).toMatch(/if \(!gotToken\) \{[\s\S]*?IPC\.streamError/)
    expect(onDone).not.toMatch(/provider === 'local'/)
  })
})
