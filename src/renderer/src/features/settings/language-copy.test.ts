import { describe, expect, it } from 'vitest'
import { summaryLanguageLine } from './language-copy'

describe('Settings focus: which language summaries use (SETFOCUS AC-10)', () => {
  it('both selects on their defaults: summaries follow the language spoken in the meeting', () => {
    expect(summaryLanguageLine('auto', 'auto')).toBe('Summaries are written in the language spoken in the meeting.')
  })

  it('a summary language wins over the answers language', () => {
    expect(summaryLanguageLine('French', 'English')).toBe('Summaries are written in French.')
    expect(summaryLanguageLine('French', 'auto')).toBe('Summaries are written in French.')
  })

  it('"Same as answers" follows the answers language when one is set', () => {
    expect(summaryLanguageLine('auto', 'Spanish')).toBe('Summaries are written in Spanish, like your answers.')
  })

  it('treats empty, "same" and case variants of auto as the default', () => {
    expect(summaryLanguageLine('', '')).toBe('Summaries are written in the language spoken in the meeting.')
    expect(summaryLanguageLine('same', 'AUTO')).toBe('Summaries are written in the language spoken in the meeting.')
    expect(summaryLanguageLine(undefined, undefined)).toBe(
      'Summaries are written in the language spoken in the meeting.'
    )
  })
})
