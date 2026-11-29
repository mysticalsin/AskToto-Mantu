import { describe, expect, it } from 'vitest'
import { carefulFrenchRequest, importParakeetLanguage, majorityTranscriptLanguage } from './french-decode-hint'

describe('French decode hint', () => {
  it('passes a French import language through and drops every other tag', () => {
    expect(importParakeetLanguage('French')).toEqual({ language: 'fr' })
    expect(importParakeetLanguage('fr')).toEqual({ language: 'fr' })
    expect(importParakeetLanguage('fr-FR')).toEqual({ language: 'fr' })
    expect(importParakeetLanguage('français')).toEqual({ language: 'fr' })
    expect(importParakeetLanguage('English')).toBeUndefined()
    expect(importParakeetLanguage('auto')).toBeUndefined()
    expect(importParakeetLanguage('fr\nfr')).toBeUndefined()
    expect(importParakeetLanguage(undefined)).toBeUndefined()
    expect(importParakeetLanguage(null)).toBeUndefined()
  })

  it('asks for fr when the meeting is French, the session is auto, and the OS is English', () => {
    expect(
      carefulFrenchRequest({ meetingLanguage: 'French', session: 'auto', osLocale: 'en-US' })
    ).toEqual({ language: 'fr' })
    expect(carefulFrenchRequest({ meetingLanguage: 'fr-CA', session: 'auto', osLocale: 'en' })).toEqual({
      language: 'fr'
    })
    expect(
      carefulFrenchRequest({ meetingLanguage: 'English', session: 'auto', osLocale: 'en-US' })
    ).toBeUndefined()
    expect(carefulFrenchRequest({ meetingLanguage: null, session: 'auto', osLocale: 'en-GB' })).toBeUndefined()
    expect(carefulFrenchRequest({ meetingLanguage: 'French', session: 'en', osLocale: 'en-US' })).toEqual({
      language: 'fr'
    })
  })

  it('uses the unique majority language and leaves a tie unhinted', () => {
    expect(
      majorityTranscriptLanguage([
        { lang: 'French' },
        { lang: 'French' },
        { lang: 'English' }
      ])
    ).toBe('French')
    expect(majorityTranscriptLanguage([{ lang: 'French' }, { lang: 'English' }])).toBeNull()
    expect(majorityTranscriptLanguage([{ lang: '  ' }, {}])).toBeNull()
    expect(majorityTranscriptLanguage([])).toBeNull()
  })
})
