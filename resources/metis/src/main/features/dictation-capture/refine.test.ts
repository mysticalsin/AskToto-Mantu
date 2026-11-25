import { describe, expect, it } from 'vitest'
import { createDictationRefiner } from './refine'

describe('createDictationRefiner', () => {
  it('repairs a near-miss of a built-in term and keeps ordinary words', () => {
    const refine = createDictationRefiner(() => [])
    expect(refine('send it to Mantue tomorrow')).toBe('send it to Mantu tomorrow')
    expect(refine('hello there')).toBe('hello there')
  })

  it('uses the personal terms the person has, read fresh on every call', () => {
    let terms: string[] = []
    const refine = createDictationRefiner(() => terms)
    expect(refine('ask Zerbiniak about it')).toBe('ask Zerbiniak about it')
    terms = ['Zerbinsky']
    expect(refine('ask Zerbinski about it')).toBe('ask Zerbinsky about it')
  })

  it('writes spoken numbers and times the way the transcript view does', () => {
    const refine = createDictationRefiner(() => [])
    expect(refine('it is at 3 pm sharp')).toBe(formatted('it is at 3 pm sharp'))
  })

  it('never throws: a failing term source leaves the text as it was', () => {
    const refine = createDictationRefiner(() => {
      throw new Error('no terms')
    })
    expect(refine('plain text')).toBe('plain text')
  })
})

import { formatSpokenNumbers } from '@shared/inverse-text-normalisation'
function formatted(text: string): string {
  return formatSpokenNumbers(text)
}
