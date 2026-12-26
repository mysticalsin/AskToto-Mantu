import { describe, expect, it } from 'vitest'
import {
  DECODE_BIAS_TERMS,
  bpeVocabBody,
  encodeHotwordPhrase,
  hotwordFileBody,
  parseTokenPieces,
  resolveFrenchLanguageHint
} from './asr-decode-bias'

const PIECES = parseTokenPieces(
  ['▁Man 4', 'tu 5', '▁M 1', 'ét 2', 'is 3', '▁L 6', 'A 7', 'T 8', 'M 9', '▁Te 10', 'ams 11'].join('\n')
)

describe('French language hint', () => {
  it('uses French from the session pin, the OS locale, or a detection', () => {
    expect(resolveFrenchLanguageHint({ session: 'French' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ session: 'fr-CA' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ session: 'auto', osLocale: 'fr_FR.UTF-8' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ session: 'English', detected: 'fr' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ session: 'français' })).toBe('fr')
  })

  it('does not treat an explicit non-French pin, junk, or an empty value as French', () => {
    expect(resolveFrenchLanguageHint({ session: 'English', osLocale: 'fr-FR' })).toBeNull()
    expect(resolveFrenchLanguageHint({ session: 'auto', osLocale: 'en-US', detected: 'en' })).toBeNull()
    expect(resolveFrenchLanguageHint({ session: 'fr\nfr' })).toBeNull()
    expect(resolveFrenchLanguageHint({ session: 'french;drop' })).toBeNull()
    expect(resolveFrenchLanguageHint({ session: '', osLocale: '', detected: null })).toBeNull()
    expect(resolveFrenchLanguageHint({ session: 'auto' })).toBeNull()
    expect(resolveFrenchLanguageHint({})).toBeNull()
  })

  it('accepts Windows and macOS locale spellings and ignores a timeout-sized tag', () => {
    expect(resolveFrenchLanguageHint({ osLocale: 'fr-FR' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ osLocale: 'fr_CA' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ osLocale: 'French' })).toBe('fr')
    expect(resolveFrenchLanguageHint({ osLocale: 'f'.repeat(40) })).toBeNull()
  })
})

describe('Parakeet hotword lines', () => {
  it('keeps the product names that the post-pass list does not already cover', () => {
    expect(DECODE_BIAS_TERMS).toEqual(['Métis', 'Mantu', 'Dust', 'Azure DevOps', 'Teams'])
  })

  it('encodes a name as token pieces and skips a line that would split into letters', () => {
    expect(encodeHotwordPhrase('Mantu', PIECES)).toBe('▁Man tu')
    expect(encodeHotwordPhrase('Métis', PIECES)).toBe('▁M ét is')
    expect(encodeHotwordPhrase('LATAM', PIECES)).toBeNull()
    expect(encodeHotwordPhrase('fr\nMantu', PIECES)).toBeNull()
    expect(encodeHotwordPhrase('', PIECES)).toBeNull()
  })

  it('writes bias terms plus the caller list as plain phrases, without the rejected term', () => {
    const body = hotwordFileBody(['Northwind'], PIECES)
    expect(encodeHotwordPhrase('Mantu', PIECES)).toBe('▁Man tu')
    expect(body.split('\n')).toContain('Mantu')
    expect(body.split('\n')).toContain('Métis')
    expect(body).not.toContain('▁')
    expect(body).not.toContain('LATAM')
    expect(body).not.toContain('/')
  })

  it('scores every safe token and skips a piece the vocab parser would split', () => {
    const body = bpeVocabBody(PIECES)
    expect(body.split('\n')).toContain('tu 4')
    expect(body.split('\n')).toContain(`▁Man ${Buffer.byteLength('▁Man', 'utf8') ** 2}`)
    const spaced = parseTokenPieces('bad piece 9\n▁Man 4\n')
    expect(bpeVocabBody(spaced).split('\n')).toEqual([`▁Man ${Buffer.byteLength('▁Man', 'utf8') ** 2}`])
    expect(bpeVocabBody(new Set([':score', 'ok']))).not.toMatch(/^:score /m)
  })

  it('returns an empty file when the token table is missing or the list is empty of encodable terms', () => {
    expect(hotwordFileBody(['Mantu'], new Set())).toBe('')
    expect(parseTokenPieces('')).toEqual(new Set())
    expect(parseTokenPieces('   \n\r\n')).toEqual(new Set(['   ']))
    expect(hotwordFileBody([], parseTokenPieces('not a token'))).toBe('')
    expect(encodeHotwordPhrase('Mantu/today', PIECES)).toBeNull()
    expect(encodeHotwordPhrase('C:Mantu', PIECES)).toBeNull()
    expect(encodeHotwordPhrase('n'.repeat(65), PIECES)).toBeNull()
  })

  it('keeps a multi-word name when each word segments inside the token limit', () => {
    const pieces = parseTokenPieces(['▁Az 1', 'ure 2', '▁De 3', 'v 4', 'O 5', 'ps 6'].join('\n'))
    expect(encodeHotwordPhrase('Azure DevOps', pieces)).toBe('▁Az ure ▁De v O ps')
    expect(hotwordFileBody([], pieces).split('\n')).toContain('Azure DevOps')
  })

  it('stops at 64 lines and does not repeat a phrase', () => {
    const pieces = new Set<string>()
    const terms: string[] = []
    for (let i = 0; i < 80; i += 1) {
      const word = `Name${i}`
      pieces.add(`▁${word}`)
      terms.push(word, word)
    }
    expect(hotwordFileBody(terms, pieces).split('\n')).toHaveLength(64)
  })
})
