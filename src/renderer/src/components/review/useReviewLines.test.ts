import { afterEach, describe, expect, it, vi } from 'vitest'
import { draftWithFileOwners, freshSavedRecap, namedLines } from './useReviewLines'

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

describe('marked moments the person never saw in the editor', () => {
  const marks = '## Marked moments\n\n- 10:00: keep this'
  const save = (held: string, draft: string, opened: string): Promise<string> => {
    vi.stubGlobal('window', { toto: { recallRead: async () => ({ ok: true, recap: held }) } })
    return draftWithFileOwners('a.md', draft, opened, opened)
  }
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stay in the file when they edit a summary written again, which shows none', async () => {
    expect(await save(`Again.\n\n${marks}`, 'Again, edited.', 'Again.')).toBe(`Again, edited.\n\n${marks}`)
  })

  it('go when they remove them from the text they edit', async () => {
    expect(await save(`Again.\n\n${marks}`, 'Again.', `Again.\n\n${marks}`)).toBe('Again.')
  })
})
