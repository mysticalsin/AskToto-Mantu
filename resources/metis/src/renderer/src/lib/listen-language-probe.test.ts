import { describe, expect, it } from 'vitest'
import { advanceLanguageProbe, shouldProbeLanguageWindow, type SwitchRun } from './listen-language-probe'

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

describe('advanceLanguageProbe — strong mid-conversation switch lands in one window', () => {
  it('re-pins immediately when a mid-meeting probe is strongly confident in a new language', () => {
    const next = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: 'English',
      switchRun: null,
      strong: true
    })
    expect(next).toEqual({ pinnedLang: 'French', switchRun: null, shouldPin: true })
  })

  it('still requires SWITCH_AFTER confirmations for the first pin even when strong is true', () => {
    const first = advanceLanguageProbe({
      detected: 'French',
      pinnedLang: null,
      switchRun: null,
      strong: true
    })
    expect(first.shouldPin).toBe(false)
    expect(first.pinnedLang).toBeNull()
  })
})
