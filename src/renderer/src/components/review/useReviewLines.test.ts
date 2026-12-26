import { describe, expect, it } from 'vitest'
import { freshSavedRecap, namedLines } from './useReviewLines'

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

describe('owners read from the file are used only while they are still current', () => {
  const read = { file: 'a.md', changed: 1, summary: 'Old notes.', recap: 'Old notes with owners.' }

  it('gives them for the summary and the save they were read after', () => {
    expect(freshSavedRecap(read, 'a.md', 1, 'Old notes.')).toBe('Old notes with owners.')
  })

  it.each([
    ['another meeting', 'b.md', 1, 'Old notes.'],
    ['a save or a rename since', 'a.md', 2, 'Old notes.'],
    ['a new summary since', 'a.md', 1, 'New notes.'],
    ['a summary being written', 'a.md', 1, undefined]
  ])('drops them after %s', (_, file, changed, summary) => {
    expect(freshSavedRecap(read, file, changed, summary)).toBeUndefined()
  })
})
