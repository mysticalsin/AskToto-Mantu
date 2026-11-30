import { describe, expect, it } from 'vitest'
import { advanceLanguageProbe } from './listen-language-probe'

describe('bilingual language probe', () => {
  it('a single bilingual turn does not abandon the current language', () => {
    const next = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: 'French',
      switchRun: null,
      switchAfter: 2,
      mixed: true
    })
    expect(next).toEqual({
      pinnedLang: 'French',
      switchRun: { lang: 'English', count: 1 },
      shouldPin: false
    })
  })

  it('a second bilingual turn adapts off the first language', () => {
    const first = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: 'French',
      switchRun: null,
      switchAfter: 2,
      mixed: true
    })
    const second = advanceLanguageProbe({
      detected: 'English',
      pinnedLang: first.pinnedLang,
      switchRun: first.switchRun,
      switchAfter: 2,
      mixed: true
    })
    expect(second).toEqual({ pinnedLang: 'English', switchRun: null, shouldPin: true })
  })
})
