import { describe, expect, it } from 'vitest'
import { namedLines } from './useReviewLines'

const live = [{ speaker: 'them' as const, text: 'hello', t: 1 }]

describe('names that reach a saved meeting after Stop reach the Review', () => {
  it('shows the saved lines once they name a speaker the screen does not', () => {
    const saved = [{ speaker: 'them' as const, name: 'Dana', text: 'hello', t: 1 }]
    expect(namedLines(live, saved)).toBe(saved)
  })

  it('keeps the lines on screen when the file adds no name', () => {
    expect(namedLines(live, [{ speaker: 'them', text: 'hello', t: 1 }])).toBe(live)
    expect(namedLines(live, undefined)).toBe(live)
    expect(namedLines(live, [])).toBe(live)
  })
})
