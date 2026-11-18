import { describe, expect, it } from 'vitest'
import { recognizerFailed, transcriptHealth, type TranscriptHealthInput } from './transcript-health'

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

describe('recognizerFailed', () => {
  const open = { capturing: true, live: false, listeningForMs: 16_000 }

  it('is failed when audio is open and the recognizer is neither ready nor loading after the grace period', () => {
    expect(recognizerFailed(open)).toBe(true)
  })

  it('is not failed while the recognizer is ready or loading', () => {
    expect(recognizerFailed({ ...open, live: true })).toBe(false)
  })

  it('is not failed during the grace period', () => {
    expect(recognizerFailed({ ...open, listeningForMs: 5_000 })).toBe(false)
  })

  it('is not failed when no audio channel is open, which the capture check already covers', () => {
    expect(recognizerFailed({ ...open, capturing: false })).toBe(false)
  })
})
