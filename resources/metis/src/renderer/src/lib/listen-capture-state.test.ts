import { describe, expect, it } from 'vitest'
import { THEM_LOST_MSG } from './listen-notes'
import {
  audioSourceForTracks,
  createListenCaptureState,
  degradedAfterMicRecovery,
  listenSpeechEngine,
  micRecoveredState,
  systemAudioWanted
} from './listen-capture-state'

describe('Listen capture contract state', () => {
  it.each([
    ['mic', ['microphone']],
    ['system', ['system']],
    ['both', ['microphone', 'system']]
  ] as const)('maps the %s source to its requested tracks without optimistic capture', (source, requestedTracks) => {
    const capture = createListenCaptureState()
    const result = capture.begin({ generation: 1, source, engine: 'whisper' })

    expect(result).toMatchObject({
      ok: true,
      state: { generation: 1, engine: 'whisper', requestedTracks, capturedTracks: [] }
    })
    expect(capture.current(1)?.capturedTracks).toEqual([])
  })

  it('records each channel only after a successful open and supports a degraded single-track capture', () => {
    const capture = createListenCaptureState()
    capture.begin({ generation: 4, source: 'both', engine: 'parakeet' })

    expect(capture.setCaptured(4, 'microphone', true)).toMatchObject({
      ok: true,
      state: { capturedTracks: ['microphone'] }
    })
    expect(capture.setCaptured(4, 'system', false)).toMatchObject({
      ok: true,
      state: { capturedTracks: ['microphone'] }
    })
    expect(capture.setCaptured(4, 'system', true)).toMatchObject({
      ok: true,
      state: { capturedTracks: ['microphone', 'system'] }
    })
    expect(capture.setCaptured(4, 'microphone', false)).toMatchObject({
      ok: true,
      state: { capturedTracks: ['system'] }
    })
  })

  it('ignores stale-generation updates without changing the current generation', () => {
    const capture = createListenCaptureState()
    capture.begin({ generation: 1, source: 'both', engine: 'whisper' })
    capture.begin({ generation: 2, source: 'mic', engine: 'apple' })

    expect(capture.setCaptured(1, 'system', true)).toEqual({ ok: false, reason: 'stale-generation' })
    expect(capture.current(2)).toMatchObject({ generation: 2, engine: 'apple', capturedTracks: [] })
  })

  it('maps actual cloud providers distinctly and refuses unknown or unconfigured engines', () => {
    expect(listenSpeechEngine('cloud', 'cloudflare-nova3')).toBe('cloudflare-nova3')
    expect(listenSpeechEngine('cloud', 'soniox')).toBe('soniox')
    expect(listenSpeechEngine('cloud', 'deepgram-nova3')).toBe('deepgram-nova3')
    expect(listenSpeechEngine('cloud', 'unconfigured')).toBeNull()
    expect(listenSpeechEngine('cloud', 'future-provider')).toBeNull()
    expect(listenSpeechEngine('parakeet')).toBe('parakeet')
    expect(listenSpeechEngine('future-local-engine')).toBeNull()
  })

  it('rejects invalid generation, source, engine, and current-generation track updates', () => {
    const invalid = createListenCaptureState()
    expect(invalid.begin({ generation: 0, source: 'mic', engine: 'whisper' })).toEqual({
      ok: false,
      reason: 'invalid-state'
    })
    expect(invalid.begin({ generation: 1, source: 'camera' as never, engine: 'whisper' })).toEqual({
      ok: false,
      reason: 'invalid-state'
    })
    expect(invalid.begin({ generation: 1, source: 'mic', engine: 'not-an-engine' })).toEqual({
      ok: false,
      reason: 'invalid-state'
    })

    const capture = createListenCaptureState()
    capture.begin({ generation: 1, source: 'mic', engine: 'whisper' })
    expect(capture.setCaptured(1, 'system', true)).toEqual({ ok: false, reason: 'invalid-state' })
    expect(capture.current(1)?.capturedTracks).toEqual([])
  })

  it('updates the engine to the actual supported fallback without inventing a fallback for unknown ids', () => {
    const capture = createListenCaptureState()
    capture.begin({ generation: 1, source: 'mic', engine: 'parakeet' })

    expect(capture.setEngine(1, 'whisper')).toMatchObject({
      ok: true,
      state: { engine: 'whisper' }
    })
    expect(capture.setEngine(1, 'future-engine')).toEqual({ ok: false, reason: 'invalid-state' })
    expect(capture.current(1)?.engine).toBe('whisper')
  })
})

describe('a mic recovery while the far side is lost too', () => {
  const MIC_LOST = 'Microphone input stopped'
  const mic = { side: 'you', note: MIC_LOST, permission: false } as const
  const slots = { error: MIC_LOST, captureDegraded: mic }

  it('records the far side as lost when the mic comes back and system audio is wanted but not captured', () => {
    // The failed system retry was a no-op while the mic note held the slot, so no them cause was remembered.
    expect(degradedAfterMicRecovery(mic, null, true, false)).toMatchObject({ side: 'them', permission: false })
    expect(micRecoveredState(slots, [MIC_LOST], null, true, false).captureDegraded).toMatchObject({ side: 'them' })
  })

  it('keeps the more specific remembered cause, and clears when nothing is lost', () => {
    const remembered = { side: 'them', note: 'Needs Screen Recording permission', permission: true } as const
    expect(degradedAfterMicRecovery(mic, remembered, true, false)).toEqual(remembered)
    expect(degradedAfterMicRecovery(mic, null, true, true)).toBeNull()
    expect(degradedAfterMicRecovery(mic, null, false, false)).toBeNull()
  })
})

describe('audioSourceForTracks', () => {
  it('maps requested tracks back to the source, assuming both when unknown', () => {
    expect(audioSourceForTracks(['microphone', 'system'])).toBe('both')
    expect(audioSourceForTracks(['microphone'])).toBe('mic')
    expect(audioSourceForTracks(['system'])).toBe('system')
    expect(audioSourceForTracks([])).toBe('both')
  })
})

describe('systemAudioWanted: mic-only never reconnects system audio', () => {
  const missing = { side: 'them', note: 'Screen Recording is off. Listening to your microphone only.', permission: true } as const
  it('is false when the far side never opened (the mic-only note holds the slot)', () => {
    expect(systemAudioWanted(true, missing)).toBe(false)
  })
  it('is true when the far side was captured and then lost, or nothing is wrong', () => {
    expect(systemAudioWanted(true, { side: 'them', note: THEM_LOST_MSG, permission: false })).toBe(true)
    expect(systemAudioWanted(true, null)).toBe(true)
  })
  it('is false when system audio was never asked for', () => {
    expect(systemAudioWanted(false, null)).toBe(false)
  })
})
