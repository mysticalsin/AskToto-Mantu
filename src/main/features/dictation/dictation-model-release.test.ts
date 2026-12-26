import { describe, expect, it } from 'vitest'
import {
  DICTATION_MODEL_RELEASE_MS,
  dictationReleaseDelayMs,
  dictationReleaseRetryMs
} from './dictation-model-release'

const warm = { warmed: true, meetingOrImportBusy: false, voiceBusy: false }

describe('dictationReleaseDelayMs', () => {
  it('waits 60s after a finished turn that actually loaded the model', () => {
    expect(DICTATION_MODEL_RELEASE_MS).toBe(60_000)
    for (const state of ['idle', 'done', 'failed', 'off']) {
      expect(dictationReleaseDelayMs({ ...warm, state })).toBe(60_000)
    }
  })

  it('does not release during a turn, before the model was loaded, or while another owner is using it', () => {
    for (const state of ['starting', 'listening', 'thinking', 'inserting']) {
      expect(dictationReleaseDelayMs({ ...warm, state })).toBeNull()
    }
    expect(dictationReleaseDelayMs({ ...warm, warmed: false, state: 'idle' })).toBeNull()
    expect(dictationReleaseDelayMs({ ...warm, meetingOrImportBusy: true, state: 'done' })).toBeNull()
    expect(dictationReleaseDelayMs({ ...warm, voiceBusy: true, state: 'failed' })).toBeNull()
    expect(dictationReleaseDelayMs({ ...warm, state: 'nope' })).toBeNull()
    expect(dictationReleaseDelayMs({ ...warm, state: '' })).toBeNull()
  })

  it('retries only after a finished warm turn while another owner still holds the recognizer', () => {
    expect(dictationReleaseRetryMs({ ...warm, meetingOrImportBusy: true, state: 'done' })).toBe(60_000)
    expect(dictationReleaseRetryMs({ ...warm, voiceBusy: true, state: 'failed' })).toBe(60_000)
    expect(dictationReleaseRetryMs({ ...warm, state: 'idle' })).toBeNull()
    expect(dictationReleaseRetryMs({ ...warm, meetingOrImportBusy: true, state: 'listening' })).toBeNull()
    expect(dictationReleaseRetryMs({ ...warm, warmed: false, voiceBusy: true, state: 'off' })).toBeNull()
    expect(dictationReleaseRetryMs({ ...warm, meetingOrImportBusy: true, state: 'inserting' })).toBeNull()
  })
})
