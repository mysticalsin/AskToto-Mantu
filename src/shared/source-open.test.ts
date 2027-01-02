import { describe, expect, it } from 'vitest'
import { findPassage, saidMoreThanOnce } from './source-open'

const lines = [
  { text: 'Hello, thanks for joining the Contoso call.' },
  { text: 'I will send the revised proposal by Friday.' },
  { text: 'Très bien, on attend votre devis' },
  { text: 'avant la fin du mois.' },
  { text: 'Yes.' },
  { text: 'Yes.' }
]

describe('findPassage', () => {
  it('finds a quote whatever its case, punctuation or accents', () => {
    expect(findPassage(lines, '"I will send the revised proposal by friday"')).toBe(1)
    expect(findPassage(lines, 'tres bien, on attend votre devis!')).toBe(2)
  })

  it('finds a quote that runs over two lines at its first line', () => {
    expect(findPassage(lines, 'on attend votre devis avant la fin du mois')).toBe(2)
  })

  it('does not guess: other words, part of a word, an empty quote or a short one said twice', () => {
    expect(findPassage(lines, 'We will sign the contract tomorrow')).toBeNull()
    expect(findPassage(lines, 'vised proposal by Fri')).toBeNull()
    expect(findPassage(lines, '  ')).toBeNull()
    expect(findPassage(lines, 'Yes')).toBeNull()
    expect(findPassage([], 'Yes')).toBeNull()
  })
})

describe('the unconfirmed tag is not something anyone said', () => {
  it('finds the passage without it', () => {
    expect(findPassage([{ text: 'Hello.' }, { text: 'We ship on Monday.' }], 'We ship on Monday (unconfirmed)')).toBe(1)
  })
})

describe('a short quote said twice', () => {
  it('is told apart from one that was never said', () => {
    expect(saidMoreThanOnce(lines, 'Yes')).toBe(true)
    expect(saidMoreThanOnce(lines, 'No thanks')).toBe(false)
    expect(saidMoreThanOnce(lines, 'revised proposal')).toBe(false)
  })
})
