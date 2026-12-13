import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { inspectFactPreservation, verifyFactPreservation } from './fact-guarded-polish'

describe('fact-guarded-polish invariants (fast-check)', () => {
  it('is always reflexive for non-empty strings', () => {
    const tokenArb = fc.constantFrom(
      'Google',
      'Marie',
      'Amaris',
      '-$500',
      '$1,250',
      '-12%',
      '15%',
      '-42',
      '2026-12-08',
      'Q4',
      'https://mantu.com/q4',
      'tony@amaris.com',
      'shipped',
      'today'
    )
    const textArb = fc.array(tokenArb, { minLength: 1, maxLength: 8 }).map((t) => t.join(' '))

    fc.assert(
      fc.property(textArb, (text) => {
        expect(verifyFactPreservation(text, text)).toBe(true)
      }),
      { seed: 20261214, numRuns: 150 }
    )
  })

  it('rejects sign loss on negative numbers, currencies, and percentages', () => {
    const positiveInt = fc.integer({ min: 1, max: 99999 })
    const symArb = fc.constantFrom('$', '€', '£', '¥')
    const codeArb = fc.constantFrom('EUR', 'USD', 'GBP', 'CHF')

    fc.assert(
      fc.property(positiveInt, symArb, codeArb, (n, sym, code) => {
        expect(inspectFactPreservation(`Delta is -${sym}${n} today`, `Delta is ${sym}${n} today`).ok).toBe(false)
        expect(inspectFactPreservation(`Delta is -${n} ${code} today`, `Delta is ${n} ${code} today`).ok).toBe(false)
        expect(inspectFactPreservation(`Margin moved -${n}% today`, `Margin moved ${n}% today`).ok).toBe(false)
        expect(inspectFactPreservation(`Temperature is -${n} degrees`, `Temperature is ${n} degrees`).ok).toBe(false)
      }),
      { seed: 20261215, numRuns: 150 }
    )
  })

  it('rejects sentence-start proper noun swaps and hallucinated new proper nouns while allowing casing fixes', () => {
    const companyA = fc.constantFrom('Google', 'Stripe', 'Nvidia', 'Datadog', 'Snowflake')
    const companyB = fc.constantFrom('Microsoft', 'Amazon', 'Oracle', 'Cloudflare', 'Palantir')
    const personLower = fc.constantFrom('john', 'marie', 'claire', 'lucas')

    fc.assert(
      fc.property(companyA, companyB, personLower, (a, b, lowerName) => {
        // Sentence-start proper noun substitution must fail
        const swap = inspectFactPreservation(`${a} acquired the startup.`, `${b} acquired the startup.`)
        expect(swap).toEqual({ ok: false, reason: 'proper-nouns' })

        // Hallucinated new proper noun must fail
        const hallucinated = inspectFactPreservation('We closed the deal.', `We closed the ${b} deal.`)
        expect(hallucinated).toEqual({ ok: false, reason: 'proper-nouns' })

        // Normal capitalization fix for a word already present must pass
        const capName = lowerName[0].toUpperCase() + lowerName.slice(1)
        const casingFix = inspectFactPreservation(`we called ${lowerName} today`, `We called ${capName} today.`)
        expect(casingFix.ok).toBe(true)
      }),
      { seed: 20261216, numRuns: 150 }
    )
  })

  it('enforces a safe length-drift ceiling even on short strings (< 24 chars)', () => {
    const shortArb = fc
      .string({ minLength: 1, maxLength: 20 })
      .filter((s) => /^[a-z ]+$/.test(s) && s.trim().length > 0)
    const padArb = fc.integer({ min: 60, max: 200 })

    fc.assert(
      fc.property(shortArb, padArb, (orig, padLen) => {
        const bloated = `${orig.trim()} ${'a'.repeat(padLen)}`
        expect(inspectFactPreservation(orig, bloated)).toEqual({ ok: false, reason: 'length-drift' })
      }),
      { seed: 20261217, numRuns: 150 }
    )
  })
})
