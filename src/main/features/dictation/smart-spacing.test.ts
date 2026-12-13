import { describe, expect, it } from 'vitest'
import { applySmartInsertionSpacing } from './smart-spacing'

describe('applySmartInsertionSpacing (R11)', () => {
  it('adds leading space after word or closing punctuation when text starts with a word', () => {
    expect(applySmartInsertionSpacing('world', { before: 'Hello', after: '' })).toBe(' world')
    expect(applySmartInsertionSpacing('next', { before: 'Done.', after: '' })).toBe(' next')
    expect(applySmartInsertionSpacing('details', { before: '(see above)', after: '' })).toBe(' details')
    // Does not double-space if before already ends with space or text starts with punctuation
    expect(applySmartInsertionSpacing('world', { before: 'Hello ', after: '' })).toBe('world')
    expect(applySmartInsertionSpacing(', please', { before: 'Hello', after: '' })).toBe(', please')
    expect(applySmartInsertionSpacing('\nNew line', { before: 'Hello', after: '' })).toBe('\nNew line')
  })

  it('adds trailing space when after starts with an alphanumeric word', () => {
    expect(applySmartInsertionSpacing('hello', { before: '', after: 'world' })).toBe('hello ')
    expect(applySmartInsertionSpacing('item 1', { before: '', after: '2nd item' })).toBe('item 1 ')
    // No trailing space before punctuation or existing whitespace
    expect(applySmartInsertionSpacing('hello', { before: '', after: '. Next' })).toBe('hello')
    expect(applySmartInsertionSpacing('hello', { before: '', after: ' world' })).toBe('hello')
    expect(applySmartInsertionSpacing('(', { before: 'see ', after: 'details)' })).toBe('(')
  })

  it('lowercases first word mid-sentence while preserving acronyms, proper nouns, pronoun I, and URLs', () => {
    expect(applySmartInsertionSpacing('Tomorrow morning', { before: 'We will meet,', after: '' })).toBe(
      ' tomorrow morning'
    )
    expect(applySmartInsertionSpacing('Quick update', { before: 'Note:', after: '' })).toBe(' quick update')
    expect(applySmartInsertionSpacing('With the client', { before: 'Spoke ', after: '' })).toBe('with the client')

    // Preservations:
    expect(applySmartInsertionSpacing('API gateway', { before: 'Connect to the', after: '' })).toBe(' API gateway')
    expect(applySmartInsertionSpacing('EUR 50k', { before: 'Budget is', after: '' })).toBe(' EUR 50k')
    expect(applySmartInsertionSpacing('Mantu Group', { before: 'Partnering with', after: '' })).toBe(' Mantu Group')
    expect(applySmartInsertionSpacing("I'll send it", { before: 'After lunch,', after: '' })).toBe(" I'll send it")
    expect(applySmartInsertionSpacing('I agree', { before: 'Honestly,', after: '' })).toBe(' I agree')
    expect(applySmartInsertionSpacing('https://mantu.com', { before: 'See', after: '' })).toBe(' https://mantu.com')
  })

  it('keeps initial capital after terminal punctuation or newline', () => {
    expect(applySmartInsertionSpacing('Next step is review.', { before: 'Done.', after: '' })).toBe(
      ' Next step is review.'
    )
    expect(applySmartInsertionSpacing('First item', { before: 'Title\n', after: '' })).toBe('First item')
  })

  it('restores terminal period cleanly between consecutive sentences', () => {
    // Inserting a sentence directly before an existing capitalized sentence
    expect(applySmartInsertionSpacing('We shipped the update', { before: '', after: 'Next we review metrics.' })).toBe(
      'We shipped the update. '
    )
    // Explicit newSentence after an unpunctuated sentence
    expect(
      applySmartInsertionSpacing(
        'Next we review metrics',
        { before: 'We shipped the update', after: '' },
        { newSentence: true }
      )
    ).toBe('. Next we review metrics')
  })
})
