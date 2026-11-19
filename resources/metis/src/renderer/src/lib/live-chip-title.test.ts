import { describe, expect, it } from 'vitest'
import { liveChipTitle } from './live-chip-title'

// Feature 003 FR-009: bar tooltips in plain words; no sample rates, channels, engine or model names.
describe('liveChipTitle', () => {
  it('says which microphone is used, in words', () => {
    expect(liveChipTitle({ paused: false, selectionOutcome: 'fallback-default' })).toBe(
      "The microphone you chose isn't available, so Métis uses your default one."
    )
    expect(liveChipTitle({ paused: false, selectionOutcome: 'unavailable' })).toBe('No microphone is available.')
  })

  it('names the transcription language, or says it is detected', () => {
    expect(liveChipTitle({ paused: false, recognizer: { languageMode: 'explicit', language: 'fr' } })).toBe('Transcribing in French.')
    expect(liveChipTitle({ paused: false, recognizer: { languageMode: 'detecting', language: null } })).toBe(
      'Transcribing, language detected automatically.'
    )
  })

  it('keeps the degraded-capture note first and says nothing while paused', () => {
    expect(liveChipTitle({ paused: false, degradedNote: 'Mic only.', selectionOutcome: 'requested-device' })).toBe(
      'Mic only. Listening with the microphone you chose.'
    )
    expect(liveChipTitle({ paused: true, degradedNote: 'Mic only.' })).toBeUndefined()
    expect(liveChipTitle({ paused: false })).toBeUndefined()
  })

  it('never shows technical detail', () => {
    const all = [
      liveChipTitle({ paused: false, selectionOutcome: 'requested-device', recognizer: { languageMode: 'engine-auto', language: null } }),
      liveChipTitle({ paused: false, selectionOutcome: 'system-default', recognizer: { languageMode: 'pinned', language: 'en' } })
    ].join(' ')
    expect(all).not.toMatch(/Hz|channel|whisper|parakeet|engine|model|preflight/i)
  })
})
