import { describe, expect, it } from 'vitest'
import {
  advanceLanguageProbe,
  detectProbeLanguages,
  shouldProbeLanguageWindow,
  type SwitchRun
} from './listen-language-probe'

const FRENCH = "alors nous allons voir ça avec vous, mais pas pour aujourd'hui"
const GERMAN = 'wir haben das nicht mit der neuen Version gemacht, aber das ist gut'
const ENGLISH = 'so we are going to look at this with you, but not for today'

describe('advanceLanguageProbe — a misread language does not reset a confirming run', () => {
  it('keeps the confirming run when one stray detection interrupts it (first pin)', () => {
    const first = advanceLanguageProbe({ detected: 'Portuguese', pinnedLang: null, switchRun: null })
    const stray = advanceLanguageProbe({ detected: 'Galician', pinnedLang: null, switchRun: first.switchRun })
    expect(stray.shouldPin).toBe(false)
    expect(stray.switchRun).toMatchObject({ lang: 'Portuguese', count: 1 })
    const second = advanceLanguageProbe({ detected: 'Portuguese', pinnedLang: null, switchRun: stray.switchRun })
    expect(second).toEqual({ pinnedLang: 'Portuguese', switchRun: null, shouldPin: true })
  })

  it('keeps a mid-meeting switch run through one stray detection', () => {
    const first = advanceLanguageProbe({ detected: 'Portuguese', pinnedLang: 'French', switchRun: null })
    const stray = advanceLanguageProbe({ detected: 'Galician', pinnedLang: 'French', switchRun: first.switchRun })
    expect(stray.pinnedLang).toBe('French')
    const second = advanceLanguageProbe({ detected: 'Portuguese', pinnedLang: 'French', switchRun: stray.switchRun })
    expect(second).toEqual({ pinnedLang: 'Portuguese', switchRun: null, shouldPin: true })
  })

  it('lets a repeated different language take over: two Spanish readings beat one English reading', () => {
    const first = advanceLanguageProbe({ detected: 'English', pinnedLang: null, switchRun: null })
    const stray1 = advanceLanguageProbe({ detected: 'Spanish', pinnedLang: null, switchRun: first.switchRun })
    const stray2 = advanceLanguageProbe({ detected: 'Spanish', pinnedLang: null, switchRun: stray1.switchRun })
    expect(stray2).toEqual({ pinnedLang: 'Spanish', switchRun: null, shouldPin: true })
  })

  it('restarts on a new language when the strays disagree with each other', () => {
    const first = advanceLanguageProbe({ detected: 'English', pinnedLang: null, switchRun: null })
    const stray1 = advanceLanguageProbe({ detected: 'Spanish', pinnedLang: null, switchRun: first.switchRun })
    const stray2 = advanceLanguageProbe({ detected: 'French', pinnedLang: null, switchRun: stray1.switchRun })
    expect(stray2).toEqual({ pinnedLang: null, switchRun: { lang: 'French', count: 1 }, shouldPin: false })
  })

  it('never lets strays alone pin anything', () => {
    let run: SwitchRun | null = null
    const seq = ['English', 'Spanish', 'French', 'German', 'Italian']
    for (const detected of seq) {
      const next = advanceLanguageProbe({ detected, pinnedLang: null, switchRun: run })
      expect(next.shouldPin).toBe(false)
      run = next.switchRun
    }
  })
})

describe('asrSpokenLanguages restricts probe detection', () => {
  it('prefers the spoken set and ignores an unrelated language flip', () => {
    expect(detectProbeLanguages(FRENCH, ['English', 'French']).primary).toBe('French')
    expect(detectProbeLanguages(GERMAN, ['English', 'French']).primary).toBeNull()
    expect(detectProbeLanguages(ENGLISH, []).primary).toBe('English')
    const ignored = advanceLanguageProbe({
      detected: 'German',
      pinnedLang: 'English',
      switchRun: null,
      spokenLanguages: ['English', 'French']
    })
    expect(ignored).toEqual({ pinnedLang: 'English', switchRun: null, shouldPin: false })
    const allowed = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: 'English',
      switchRun: null,
      spokenLanguages: ['English', 'French']
    })
    expect(allowed.shouldPin).toBe(false)
    expect(allowed.switchRun).toMatchObject({ lang: 'French', count: 1 })
  })
})

describe('shouldProbeLanguageWindow — an open switch run is confirmed on the very next window', () => {
  it('keeps the steady cadence while pinned with no suspicion', () => {
    expect([1, 2, 3, 4].map((i) => shouldProbeLanguageWindow(i, true))).toEqual([false, true, false, true])
  })

  it('probes every window once a window has disagreed with the pin', () => {
    expect([1, 2, 3, 4].map((i) => shouldProbeLanguageWindow(i, true, true))).toEqual([true, true, true, true])
  })

  it('still probes every opening window while un-pinned', () => {
    expect([1, 2, 3, 4, 5].map((i) => shouldProbeLanguageWindow(i, false))).toEqual([true, true, true, true, true])
  })
})

describe('advanceLanguageProbe — a held pin needs two consecutive probes', () => {
  it('re-pins a mixed window in one probe and keeps a single probe from flipping the pin', () => {
    const mixed = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: 'English',
      switchRun: null,
      mixed: true
    })
    expect(mixed).toEqual({ pinnedLang: 'French', switchRun: null, shouldPin: true })
    const once = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: 'English',
      switchRun: null
    })
    expect(once.shouldPin).toBe(false)
    expect(once.pinnedLang).toBe('English')
  })

  it('requires two consecutive probes before flipping a pinned language', () => {
    const once = advanceLanguageProbe({
      detected: 'Spanish',
      pinnedLang: 'Portuguese',
      switchRun: null
    })
    expect(once.shouldPin).toBe(false)
    expect(once.pinnedLang).toBe('Portuguese')
    const twice = advanceLanguageProbe({
      detected: 'Spanish',
      pinnedLang: 'Portuguese',
      switchRun: once.switchRun
    })
    expect(twice.shouldPin).toBe(true)
    expect(twice.pinnedLang).toBe('Spanish')
  })

  it('still requires SWITCH_AFTER confirmations for the first pin', () => {
    const first = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: null,
      switchRun: null
    })
    expect(first.shouldPin).toBe(false)
    expect(first.pinnedLang).toBeNull()
  })
})
