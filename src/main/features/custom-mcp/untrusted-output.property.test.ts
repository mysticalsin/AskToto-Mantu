import fc from 'fast-check'
import { describe, it } from 'vitest'
import { sanitizeToolOutput, TOOL_OUTPUT_TOTAL_MAX } from './untrusted-output'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

// The sanitiser keeps tab and newline and turns the other line breaks into `\n`. Everything else in Cc/Cf,
// plus the invisible carriers the production regex names, must be gone. This is the same class the removed
// C0/C1/bidi example asserted for one string.
const LEFT = new RegExp(
  String.raw`(?![\t\n])[\p{Cc}\p{Cf}\u{34F}\u{115F}\u{1160}\u{3164}\u{FFA0}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{180B}-\u{180F}\u{E0000}-\u{E007F}\u{2800}]`,
  'u'
)

const hostile = fc.constantFrom(
  0x0, 0x1b, 0x85, 0x9f, 0x202a, 0x202e, 0x2066, 0x2069, 0x200b, 0x200d, 0x2060, 0xfeff, 0x2028, 0x2029
)
const input = fc
  .array(
    fc.oneof(
      fc.string({ maxLength: 24 }),
      hostile.map((cp) => String.fromCodePoint(cp))
    ),
    { maxLength: 8 }
  )
  .map((parts) => parts.join(''))

describe('sanitizeToolOutput properties (P2)', () => {
  it('drops hostile characters, stays capped, and is idempotent', () => {
    console.log(`fast-check sanitizeToolOutput seed=${SEED} numRuns=1000`)
    fc.assert(
      fc.property(input, (raw) => {
        const once = sanitizeToolOutput([raw]).text
        const twice = sanitizeToolOutput([once]).text
        if (once !== twice) return false
        if (once.length > TOOL_OUTPUT_TOTAL_MAX) return false
        return !LEFT.test(once)
      }),
      { numRuns: 1000, seed: SEED }
    )
  })
})
