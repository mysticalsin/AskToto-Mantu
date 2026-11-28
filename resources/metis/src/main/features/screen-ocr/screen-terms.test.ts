import { describe, expect, it } from 'vitest'
import { screenTerms } from './screen-terms'

describe('screenTerms', () => {
  it('returns a few distinctive words from recent on-device text', () => {
    const terms = screenTerms(
      [
        {
          text: 'Sample board revenue grew while the team reviewed the sample board notes.',
          capturedAt: 1_000
        }
      ],
      1_500
    )
    expect(terms).toContain('revenue')
    expect(terms).toContain('sample')
    expect(terms.length).toBeLessThanOrEqual(6)
    expect(terms).not.toContain('the')
    expect(terms).not.toContain('while')
  })

  it('drops secrets-shaped tokens, addresses and readings older than a minute', () => {
    const terms = screenTerms(
      [
        { text: 'token sk-abcdefghijklmnopqrstuvwxyz012345 user@example.test', capturedAt: 1_000 },
        { text: 'old revenue figure from a previous window', capturedAt: 0 }
      ],
      70_000
    )
    expect(terms.join(' ')).not.toMatch(/\d/)
    expect(terms).not.toContain('user')
    expect(terms).not.toContain('revenue')
    expect(terms).not.toContain('example')
  })

  it('returns nothing for an empty ring', () => {
    expect(screenTerms([], 0)).toEqual([])
  })
})
