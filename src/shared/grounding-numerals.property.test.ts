import fc from 'fast-check'
import { describe, it } from 'vitest'
import { alignQuote, extractNumerals, numeralDerivable, verifyNumericFact } from './grounding'

/** Fixed so a CI failure reprints the same counterexample. Logged once per property. */
const SEED = 20261129

const FRACTION_SUP_GLYPHS = ['½', '¼', '¾', '⅓', '²', '³'] as const
const ENCLOSED_UNIT_GLYPHS = ['㎡', '㎢', '㎥', '①', '⑴', '㊿', '\u{1f100}'] as const
const AREA_UNITS = ['m²', 'km²', 'Mm³', 'km³'] as const

const enclosedCp = fc.oneof(
  fc.integer({ min: 0x2460, max: 0x24ff }),
  fc.integer({ min: 0x3200, max: 0x32ff }),
  fc.integer({ min: 0x1f100, max: 0x1f10a })
)

const artifactGlyph = fc
  .constantFrom(...FRACTION_SUP_GLYPHS, ...ENCLOSED_UNIT_GLYPHS, ...AREA_UNITS, ' ')
  .map((glyph): string => glyph)
const artifactAtom = fc.oneof(
  artifactGlyph,
  enclosedCp.map((cp) => String.fromCodePoint(cp))
)

const artifactOnly = fc.array(artifactAtom, { minLength: 1, maxLength: 12 }).map((p) => p.join(''))

const netZeroAffixes = fc
  .tuple(
    fc.constantFrom('', 'note ', 'total ', 'row '),
    fc.integer({ min: 1, max: 2 }),
    fc.constantFrom('', ' ', 'le '),
    fc.constantFrom('', ' ', ' sum', ' net'),
    fc.boolean()
  )
  .map(([lead, count, midSep, tailSep, exactCancel]) => {
    const accCount = exactCancel ? count : count === 1 ? 2 : 1
    return {
      prefix: `${lead}${'\ufb01'.repeat(count)}${midSep}`,
      suffix: `${tailSep}${'e\u0301'.repeat(accCount)}`
    }
  })

const NUM_DIGITS = ['15%', '300k EUR', '1.5 million USD', '50km²', '12\u202f500'] as const
const NUM_WORDS = ['vingt-cinq', 'soixante et onze'] as const
const numPhrase = fc.constantFrom(...NUM_DIGITS, ...NUM_WORDS)

const FILLER_WORDS = ['revenue', 'grew', 'budget', 'reached', 'target', 'uh', 'this', 'quarter'] as const
const fillerWord = fc.constantFrom(...FILLER_WORDS)
const fillerChunk = (min: number, max: number) => fc.array(fillerWord, { minLength: min, maxLength: max })

const quoteParts = fc.tuple(fillerChunk(2, 4), numPhrase, fillerChunk(1, 3))
const transcriptParts = fc.tuple(
  fillerChunk(1, 3),
  numPhrase,
  numPhrase,
  fillerChunk(1, 3),
  fc.integer({ min: 0, max: 2 })
)

const CLAIMED_VALUES = [15, 25, 50, 50_000, 60, 11, 71, 12_500, 300_000, 1_500_000] as const
const knownValueAsNumber = fc.constantFrom(...CLAIMED_VALUES).map((v): number => v)
const claimedValue = fc.oneof(knownValueAsNumber, fc.integer({ min: 0, max: 1_000_000 }))

const UNIT_CODES = ['%', 'EUR', 'USD', 'GBP'] as const
const claimedUnit = fc.tuple(fc.constantFrom(...UNIT_CODES), fc.boolean()).map(([u, ok]) => (ok ? u : undefined))

describe('grounding numeral properties (I-GROUND)', () => {
  it('neutralizeNumericArtifacts prevents fabricated digits from vulgar fractions, superscripts, area units, and enclosed alphanumerics', () => {
    console.log(`fast-check neutralizeNumericArtifacts seed=${SEED} numRuns=500`)
    fc.assert(
      fc.property(
        artifactOnly,
        fc.integer({ min: 1, max: 999 }),
        fc.constantFrom(...AREA_UNITS),
        fc.constantFrom(...ENCLOSED_UNIT_GLYPHS),
        (artifacts, n, unit, glyph) => {
          if (extractNumerals(artifacts).length !== 0) return false

          const km2Hits = extractNumerals(`${n}km²`)
          if (km2Hits.length !== 1) return false
          if (km2Hits[0].value !== n || km2Hits[0].unit !== null) return false

          const glyphHits = extractNumerals(`${n}${glyph}`)
          if (glyphHits.length !== 1) return false
          if (glyphHits[0].value !== n || glyphHits[0].unit !== null) return false

          const unitHits = extractNumerals(`${n}${unit}`)
          if (unitHits.length !== 1) return false
          return unitHits[0].value === n && unitHits[0].unit === null
        }
      ),
      { numRuns: 500, seed: SEED }
    )
  })

  it('foldForNumerals never fabricates a splintered numeral under net-zero-shift NFKC ligature + combining-accent cancellation', () => {
    console.log(`fast-check foldForNumerals seed=${SEED} numRuns=500`)
    fc.assert(
      fc.property(
        netZeroAffixes,
        fc.integer({ min: 1, max: 999 }),
        fc.integer({ min: 100, max: 999 }),
        ({ prefix, suffix }, a, b) => {
          const span = `${prefix}${a}\u202f${b}${suffix}`
          const hits = extractNumerals(span)
          if (hits.length === 0) return false
          const allowed = new Set([a, b, a * 1000 + b])
          return hits.every((h) => allowed.has(h.value) && h.unit === null)
        }
      ),
      { numRuns: 500, seed: SEED }
    )
  })

  it('verifyNumericFact is sound: verified always implies alignQuote match and quote-level numeralDerivability', () => {
    console.log(`fast-check verifyNumericFact seed=${SEED} numRuns=500`)
    fc.assert(
      fc.property(quoteParts, transcriptParts, claimedValue, claimedUnit, (qParts, tParts, value, unit) => {
        const [qLead, qNum, qTail] = qParts
        const [tLead, tNum, distractor, tTail, mode] = tParts
        const quote = [...qLead, qNum, ...qTail].join(' ')
        let transcript = [...tLead, tNum, ...tTail, distractor].join(' ')
        if (mode === 0) {
          transcript = [...tLead, distractor, ...qLead, qNum, ...qTail, ...tTail].join(' ')
        } else if (mode === 1) {
          transcript = [...tLead, ...qLead, 'uh', tNum, ...qTail, ...tTail].join(' ')
        }

        const verdict = verifyNumericFact({ value, quote, unit }, transcript)
        if (verdict === 'verified') {
          if (alignQuote(quote, transcript) === null) return false
          if (!numeralDerivable(value, quote, unit)) return false
        }
        return true
      }),
      { numRuns: 500, seed: SEED }
    )
  })
})
