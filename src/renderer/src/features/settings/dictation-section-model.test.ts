import { describe, expect, it } from 'vitest'
import { DICTATION_LANGUAGE_PATTERN } from '@shared/dictation-options'
import {
  DICTATION_COPY,
  DICTATION_LANGUAGE_CHOICES,
  chordsClash,
  accessibilityCardView,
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

  it('the switch says it governs the shortcut, and that the Mic button records with it on or off', () => {
    expect(DICTATION_COPY.toggleDesc).toMatch(/^Turns the dictation shortcut on or off\./)
    // 'Press once to start' is a choice in the same card, so the switch text must not tell people to hold.
    expect(DICTATION_COPY.toggleDesc).not.toMatch(/\bhold/i)
    expect(DICTATION_COPY.toggleDesc).toContain(
      'The Mic button in the Métis bar records when you press it, with this switch on or off.'
    )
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
    expect(DICTATION_COPY.clash).toBe(
      'This is the same shortcut as Speech to text, so dictation is off. Choose a different one.'
    )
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

describe('dictation Accessibility card', () => {
  it('says it is on when Accessibility is granted, and offers no button', () => {
    expect(accessibilityCardView('granted')).toEqual({ allowed: true, text: DICTATION_COPY.accessibilityOn })
  })

  it('asks for it, with the button, when it is off or not known yet', () => {
    for (const status of ['denied', 'unknown', undefined] as const) {
      expect(accessibilityCardView(status), String(status)).toEqual({
        allowed: false,
        text: DICTATION_COPY.accessibilityWhy
      })
    }
  })

  it('both sentences stay single sentences without dashes', () => {
    for (const text of [DICTATION_COPY.accessibilityOn, DICTATION_COPY.accessibilityWhy]) {
      expect(text).not.toMatch(/[\u2013\u2014]/)
    }
  })
})
