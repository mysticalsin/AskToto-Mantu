import { describe, expect, it } from 'vitest'
import {
  advanceLanguageProbe,
  confidenceForLanguageProbe,
  effectiveSherpaLanguage,
  shouldProbeLanguageWindow,
  shouldReplaceTentativeLanguage,
  stepStickyDecodedLanguage,
  tentativeLanguageMessage,
  TENTATIVE_CONFIDENCE_MARGIN,
  type SwitchRun
} from './listen-language-probe'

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

describe('tentative language confidence — a clearly stronger probe can replace a wrong first guess', () => {
  it('maps a plain probe below a strong one by more than the replace margin', () => {
    const plain = confidenceForLanguageProbe({ strong: false, mixed: false })
    const strong = confidenceForLanguageProbe({ strong: true, mixed: false })
    const mixed = confidenceForLanguageProbe({ strong: false, mixed: true })
    expect(strong - plain).toBeGreaterThanOrEqual(TENTATIVE_CONFIDENCE_MARGIN)
    expect(plain - mixed).toBeGreaterThan(0)
    expect(strong - plain).toBeLessThan(TENTATIVE_CONFIDENCE_MARGIN * 2)
  })

  it('keeps a stable guess and replaces one that loses by the margin', () => {
    const current = { language: 'Portuguese', confidence: 0.55 }
    expect(shouldReplaceTentativeLanguage(current, { language: 'Portuguese', confidence: 0.9 })).toBe(false)
    expect(shouldReplaceTentativeLanguage(current, { language: 'Galician', confidence: 0.55 })).toBe(false)
    expect(
      shouldReplaceTentativeLanguage(current, {
        language: 'Galician',
        confidence: current.confidence + TENTATIVE_CONFIDENCE_MARGIN - 0.01
      })
    ).toBe(false)
    expect(
      shouldReplaceTentativeLanguage(current, {
        language: 'French',
        confidence: current.confidence + TENTATIVE_CONFIDENCE_MARGIN
      })
    ).toBe(true)
    expect(shouldReplaceTentativeLanguage(current, { language: 'French', confidence: Number.NaN })).toBe(false)
  })

  it('puts that score on the tentative pin so a stable guess stays and a clearly stronger one replaces it', () => {
    const plain = tentativeLanguageMessage('Portuguese', { strong: false, mixed: false })
    const same = tentativeLanguageMessage('Portuguese', { strong: true, mixed: false })
    const tied = tentativeLanguageMessage('Galician', { strong: false, mixed: false })
    const stronger = tentativeLanguageMessage('French', { strong: true, mixed: false })
    expect(plain).toEqual({ type: 'pinLanguage', language: 'Portuguese', tentative: true, confidence: 0.55 })
    expect(shouldReplaceTentativeLanguage(plain, same)).toBe(false)
    expect(shouldReplaceTentativeLanguage(plain, tied)).toBe(false)
    expect(shouldReplaceTentativeLanguage(plain, stronger)).toBe(true)
    const alsoStrong = tentativeLanguageMessage('Spanish', { strong: true, mixed: false })
    expect(shouldReplaceTentativeLanguage(stronger, alsoStrong)).toBe(false)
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

describe('stepStickyDecodedLanguage — Sherpa Whisper/Cohere French meeting stability', () => {
  it('pins to French after two confirming windows and stays locked across short utterances and Franglais', () => {
    let state = {
      windowCount: 0,
      pinned: false,
      pinnedLang: null as string | null,
      switchRun: null as SwitchRun | null
    }
    expect(effectiveSherpaLanguage('auto', state.pinnedLang)).toBe('auto')

    const w1 = stepStickyDecodedLanguage({
      ...state,
      text: 'Bonjour à tous, on va voir si il est en réunion demain matin.',
      partial: false,
      asrLanguage: 'auto'
    })
    expect(w1.changed).toBe(false)
    expect(w1.pinned).toBe(false)
    state = w1

    const w2 = stepStickyDecodedLanguage({
      ...state,
      text: 'On a dit qu on lançait le projet lundi et on envoie le devis.',
      partial: false,
      asrLanguage: 'auto'
    })
    expect(w2.changed).toBe(true)
    expect(w2.pinned).toBe(true)
    expect(w2.pinnedLang).toBe('French')
    expect(effectiveSherpaLanguage('auto', w2.pinnedLang)).toBe('French')
    state = w2

    for (const line of [
      'Oui, parfait.',
      'Okay thanks pour le suivi, on se parle demain matin.',
      'On partage la roadmap et le pricing sur Teams vendredi.',
      'Il faut qu il vienne en réunion demain, non, bien sûr.'
    ]) {
      const next = stepStickyDecodedLanguage({ ...state, text: line, partial: false, asrLanguage: 'auto' })
      expect(next.pinnedLang, line).toBe('French')
      expect(next.changed, line).toBe(false)
      state = next
    }
  })

  it('never overrides an explicit Settings language', () => {
    expect(effectiveSherpaLanguage('French', 'English')).toBe('French')
    const out = stepStickyDecodedLanguage({
      text: 'So we are going to review the proposal before Monday morning.',
      partial: false,
      asrLanguage: 'French',
      pinned: false,
      pinnedLang: null,
      windowCount: 0,
      switchRun: null
    })
    expect(out.changed).toBe(false)
    expect(out.pinnedLang).toBeNull()
  })
})
