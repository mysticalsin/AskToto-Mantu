import { describe, expect, it } from 'vitest'
import { transcriptHealth, type TranscriptHealthInput } from './transcript-health'

const base: TranscriptHealthInput = {
  listening: true,
  capturing: true,
  paused: false,
  error: null,
  recognizerFailed: false,
  listeningForMs: 60_000
}

describe('transcriptHealth', () => {
  it('is unavailable when the listener reports an error', () => {
    expect(transcriptHealth({ ...base, error: 'Microphone is busy' })).toBe('unavailable')
  })

  it('is unavailable when the recognizer failed', () => {
    expect(transcriptHealth({ ...base, recognizerFailed: true })).toBe('unavailable')
  })

  it('is unavailable when listening but nothing is captured for 11 seconds', () => {
    expect(transcriptHealth({ ...base, capturing: false, listeningForMs: 11_000 })).toBe('unavailable')
  })

  it('is still ok while capture is starting up (5 seconds)', () => {
    expect(transcriptHealth({ ...base, capturing: false, listeningForMs: 5_000 })).toBe('ok')
  })

  it('treats silence alone as ok: capturing with no lines for 5 minutes', () => {
    expect(transcriptHealth({ ...base, capturing: true, listeningForMs: 300_000 })).toBe('ok')
  })

  it('is ok while the user has paused the recording', () => {
    expect(transcriptHealth({ ...base, paused: true })).toBe('ok')
  })
})
