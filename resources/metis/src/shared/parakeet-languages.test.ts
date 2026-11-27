import { describe, expect, it } from 'vitest'
import {
  liveEngineForLanguage,
  PARAKEET_LANGUAGES,
  parakeetCoversLanguage,
  spokenLanguageChoices
} from './parakeet-languages'

describe('Parakeet language coverage', () => {
  it('lists its 25 European languages', () => {
    expect(PARAKEET_LANGUAGES.size).toBe(25)
    for (const l of ['English', 'French', 'Portuguese', 'Spanish', 'German', 'Italian', 'Russian', 'Ukrainian']) {
      expect(parakeetCoversLanguage(l), l).toBe(true)
    }
  })

  it('covers auto detection and ignores case', () => {
    expect(parakeetCoversLanguage('auto')).toBe(true)
    expect(parakeetCoversLanguage('')).toBe(true)
    expect(parakeetCoversLanguage('french')).toBe(true)
  })

  it.each(['Japanese', 'Chinese', 'Arabic', 'Hindi', 'Korean', 'Catalan', 'Galician'])('does not cover %s', (l) => {
    expect(parakeetCoversLanguage(l)).toBe(false)
  })
})

describe('spokenLanguageChoices', () => {
  const names = ['English', 'French', 'Japanese', 'Arabic']

  it('hides languages Parakeet already detects, and keeps a saved one', () => {
    expect(spokenLanguageChoices('parakeet', 'auto', names)).toEqual(['Japanese', 'Arabic'])
    expect(spokenLanguageChoices('parakeet', 'English', names)).toEqual(['English', 'Japanese', 'Arabic'])
  })

  it('keeps the full list for Whisper', () => {
    expect(spokenLanguageChoices('whisper', 'auto', names)).toEqual(names)
  })
})

describe('liveEngineForLanguage', () => {
  it('keeps Parakeet for auto and for every covered language', () => {
    expect(liveEngineForLanguage('parakeet', 'auto')).toBe('parakeet')
    expect(liveEngineForLanguage('parakeet', 'Portuguese')).toBe('parakeet')
  })

  it('routes only an explicit uncovered language to Whisper', () => {
    expect(liveEngineForLanguage('parakeet', 'Japanese')).toBe('whisper')
  })

  it('never overrides a deliberate Whisper, Apple or cloud choice', () => {
    expect(liveEngineForLanguage('whisper', 'French')).toBe('whisper')
    expect(liveEngineForLanguage('apple', 'Japanese')).toBe('apple')
    expect(liveEngineForLanguage('cloud', 'Japanese')).toBe('cloud')
  })
})
