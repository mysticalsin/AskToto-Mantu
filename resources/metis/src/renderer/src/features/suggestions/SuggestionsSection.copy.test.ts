import { describe, expect, it } from 'vitest'
import { suggestionsDesc } from './SuggestionsSection'

describe('suggestions description', () => {
  it('waits for Microsoft sign-in before promising a calendar read', () => {
    expect(suggestionsDesc(false)).toBe(
      'Off by default. It can use what you have asked Métis to remember. Calendar suggestions wait until Microsoft sign-in can read your calendar.'
    )
    expect(suggestionsDesc(false)).not.toMatch(/reads your calendar/)
  })

  it('keeps the ordinary sentence when sign-in is ready or still unknown', () => {
    const ordinary = 'Off by default. When on, Métis reads your calendar and memory to suggest what to prepare.'
    expect(suggestionsDesc(true)).toBe(ordinary)
    expect(suggestionsDesc(null)).toBe(ordinary)
  })
})
