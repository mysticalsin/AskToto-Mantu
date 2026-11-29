import fc from 'fast-check'
import { describe, it } from 'vitest'
import { cutAtCodePoint } from './research-gate'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

describe('cutAtCodePoint properties (P1, REVIEW-S1419-P3-5)', () => {
  it('is a prefix, stays inside the budget, and never ends on a high surrogate', () => {
    console.log(`fast-check cutAtCodePoint seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 64 }), fc.integer({ min: 0, max: 64 }), (text, max) => {
        const out = cutAtCodePoint(text, max)
        if (!text.startsWith(out)) return false
        if (out.length > max) return false
        if (text.length <= max && out !== text) return false
        // A budget that already fits may keep a lone high surrogate. A cut may not leave the high half of a pair.
        if (/[\uD800-\uDBFF]$/.test(out)) {
          const next = text.charCodeAt(out.length)
          if (next >= 0xdc00 && next <= 0xdfff) return false
        }
        return true
      }),
      { numRuns: 1000, seed: SEED }
    )
  })
})
