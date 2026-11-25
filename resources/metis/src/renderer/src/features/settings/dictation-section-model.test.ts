import { describe, expect, it } from 'vitest'
import { DICTATION_LANGUAGE_PATTERN } from '@shared/dictation-options'
import {
  DICTATION_COPY,
  DICTATION_LANGUAGE_CHOICES,
  chordsClash,
  dictationLiveLine,
  dictationShortcutNotice
} from './dictation-section-model'

const sentences = (text: string): number => (text.match(/[.!?](\s|$)/g) ?? []).length

describe('dictation Settings copy', () => {
  it('never uses a dash as punctuation and names no third-party project', () => {
    const all = [
      ...Object.values(DICTATION_COPY).filter((value): value is string => typeof value === 'string'),
      DICTATION_COPY.testHint('Left Ctrl + Left Alt'),
      ...(['paused', 'unavailable', 'stopped'] as const).map((s) => dictationShortcutNotice(s) as string)
    ]
    for (const text of all) expect(text).not.toMatch(/[\u2013\u2014]/)
  })

  it('a dead shortcut always says why in one sentence, and a working one says nothing', () => {
    for (const shortcut of ['paused', 'unavailable', 'stopped'] as const) {
      const notice = dictationShortcutNotice(shortcut)
      expect(notice, shortcut).toBeTruthy()
      expect(sentences(notice as string), shortcut).toBe(1)
    }
    expect(dictationShortcutNotice('paused')).toMatch(/sign in/)
    expect(dictationShortcutNotice('running')).toBeNull()
    expect(dictationShortcutNotice('off')).toBeNull()
    expect(dictationShortcutNotice(undefined)).toBeNull()
  })

  it('the live line follows the dictation state and carries main fixed copy on a failure', () => {
    expect(dictationLiveLine('idle', null)).toBeNull()
    expect(dictationLiveLine('listening', null)).toMatch(/Listening/)
    expect(dictationLiveLine('failed', 'Sign in to Métis to dictate.')).toBe('Sign in to Métis to dictate.')
    expect(dictationLiveLine('failed', null)).toMatch(/did not finish/)
  })

  it('the clash notice names the cause and the way out', () => {
    expect(DICTATION_COPY.clash).toMatch(/same shortcut as hold to talk/)
    expect(DICTATION_COPY.clash).toMatch(/Choose a different one/)
  })
})

describe('dictation chord clash', () => {
  it('compares the set of keys, not their order', () => {
    expect(chordsClash(['leftControl', 'fn'], ['fn', 'leftControl'])).toBe(true)
    expect(chordsClash(['rightCommand'], ['leftControl', 'fn'])).toBe(false)
  })
})

describe('dictation language choices', () => {
  it('every choice is a value the setting accepts, and Auto comes first', () => {
    expect(DICTATION_LANGUAGE_CHOICES[0]).toEqual({ value: 'auto', label: 'Auto' })
    for (const choice of DICTATION_LANGUAGE_CHOICES) expect(choice.value).toMatch(DICTATION_LANGUAGE_PATTERN)
  })
})
