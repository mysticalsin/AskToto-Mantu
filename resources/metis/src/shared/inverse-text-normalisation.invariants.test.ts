import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyCustomSpokenRules, formatSpokenNumbers } from './inverse-text-normalisation'

const LANGUAGES = ['English', 'French', 'Portuguese', 'Spanish'] as const

describe('inverse-text-normalisation invariants (fast-check)', () => {
  it('built-in formatSpokenNumbers is strictly idempotent across all supported languages', () => {
    const tokenArb = fc.constantFrom(
      'at',
      'ten',
      'thirty',
      'nine',
      'fifteen',
      'half past ten',
      'quarter to nine',
      '10h30',
      '10:30',
      '50 percent',
      'three quarters',
      'twenty first',
      'five kilometers',
      'à',
      'dix heures trente',
      '50 pour cent',
      'às',
      'dez e meia',
      '50 por cento',
      'a las',
      'diez y media',
      '50 por ciento',
      'https://example.com/10h30',
      'mailto:user@example.com',
      '/var/log/10h30/report.txt',
      'hello',
      'world',
      '.',
      ','
    )
    const sentenceArb = fc.array(tokenArb, { minLength: 1, maxLength: 10 }).map((parts) => parts.join(' '))
    const langArb = fc.constantFrom(...LANGUAGES)

    fc.assert(
      fc.property(sentenceArb, langArb, (text, lang) => {
        const once = formatSpokenNumbers(text, lang)
        const twice = formatSpokenNumbers(once, lang)
        expect(twice).toBe(once)
      }),
      { seed: 20261210, numRuns: 200 }
    )
  })

  it('never mutates protected URLs, emails, or file paths during built-in ITN passes', () => {
    const protectedArb = fc.constantFrom(
      'https://example.com/10h30',
      'https://example.com/10:30/50percent',
      'http://localhost:8080/at/10h30',
      'mailto:team10h30@example.com',
      'alice.10h30@example.com',
      '/usr/local/10h30/bin',
      '~/notes/10h30/meeting.md',
      'C:\\Users\\alice\\10h30\\notes.txt'
    )
    const prefixArb = fc.constantFrom('Check', 'Meet at ten thirty and open', 'See', 'À dix heures trente voir')
    const langArb = fc.constantFrom(...LANGUAGES)

    fc.assert(
      fc.property(prefixArb, protectedArb, langArb, (prefix, token, lang) => {
        const input = `${prefix} ${token} done`
        const out = formatSpokenNumbers(input, lang)
        expect(out).toContain(token)
      }),
      { seed: 20261211, numRuns: 150 }
    )
  })

  it('applyCustomSpokenRules runs in a single pass without re-scanning replacements and is idempotent on disjoint rules', () => {
    const wordArb = fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'omega')
    const sentenceArb = fc.array(wordArb, { minLength: 1, maxLength: 8 }).map((w) => w.join(' '))

    // Chained rules must NOT cascade in a single call
    const chainedRules = [
      { id: 'r1', spoken: 'alpha', written: 'beta', enabled: true },
      { id: 'r2', spoken: 'beta', written: 'gamma', enabled: true },
      { id: 'r3', spoken: 'gamma', written: 'alpha', enabled: true }
    ]

    fc.assert(
      fc.property(sentenceArb, (text) => {
        const out = applyCustomSpokenRules(text, chainedRules)
        const expected = text
          .split(' ')
          .map((w) => (w === 'alpha' ? 'beta' : w === 'beta' ? 'gamma' : w === 'gamma' ? 'alpha' : w))
          .join(' ')
        expect(out).toBe(expected)
      }),
      { seed: 20261212, numRuns: 150 }
    )

    // Non-overlapping spoken -> written rules are strictly idempotent
    const disjointRules = [
      { id: 'd1', spoken: 'q four', written: 'Q4', enabled: true },
      { id: 'd2', spoken: 'alpha beta', written: 'AB', enabled: true },
      { id: 'd3', spoken: 'alpha', written: 'A1', enabled: true }
    ]
    const mixedArb = fc
      .array(fc.constantFrom('q four', 'alpha', 'beta', 'https://example.com/alpha', 'gamma'), {
        minLength: 1,
        maxLength: 8
      })
      .map((p) => p.join(' '))

    fc.assert(
      fc.property(mixedArb, (text) => {
        const once = applyCustomSpokenRules(text, disjointRules)
        const twice = applyCustomSpokenRules(once, disjointRules)
        expect(twice).toBe(once)
      }),
      { seed: 20261213, numRuns: 150 }
    )
  })
})
