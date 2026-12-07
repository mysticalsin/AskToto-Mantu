import { describe, expect, it, vi } from 'vitest'
import { gateStartEngine } from './listen-engine-fallback'
import { createListenAudioChannels, type ListenAudioChannelsHost } from './listen-audio-channels'

describe('live meeting audio reliability fixes', () => {
  it('gateStartEngine keeps whisper on lean installs when sherpa-onnx whisper boot is available', async () => {
    const originalToto = (globalThis as Record<string, unknown>).window
    ;(globalThis as Record<string, unknown>).window = {
      toto: {
        whisperSherpaFeed: vi.fn(),
        whisperTierState: vi.fn(),
        whisperTierInstall: vi.fn(),
        parakeetStatus: vi.fn(async () => ({ ready: true }))
      }
    }
    try {
      const res = await gateStartEngine('whisper', undefined, undefined)
      expect(res).toEqual({ ok: true, engine: 'whisper', note: null })
    } finally {
      if (originalToto === undefined) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = originalToto
    }
  })

  it('openChannel resumes a suspended AudioContext when capture is live and unpaused', async () => {
    const resume = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const connect = vi.fn()
    const disconnect = vi.fn()
    class FakeAudioContext {
      state: AudioContextState = 'suspended'
      sampleRate = 16_000
      destination = {}
      onstatechange: (() => void) | null = null
      audioWorklet = { addModule: vi.fn(async () => {}) }
      createMediaStreamSource = vi.fn(() => ({ connect, disconnect }))
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect, disconnect }))
      createDynamicsCompressor = vi.fn(() => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect,
        disconnect
      }))
      resume = resume
      suspend = vi.fn(async () => {})
      close = close
    }
    class FakeWorkletNode {
      port = { onmessage: null, close: vi.fn(), postMessage: vi.fn() }
      connect = connect
      disconnect = disconnect
    }
    const origCtx = globalThis.AudioContext
    const origWorklet = globalThis.AudioWorkletNode
    ;(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext
    ;(globalThis as Record<string, unknown>).AudioWorkletNode = FakeWorkletNode
    try {
      const host: ListenAudioChannelsHost = {
        isAdmissionOpen: () => true,
        isLive: () => true,
        isStopping: () => false,
        isPaused: () => false,
        isBrokerCapture: () => false,
        currentEpoch: () => 1,
        startedAt: () => undefined,
        updateCaptureTrack: () => true,
        publishMicCapture: () => {},
        armNoSpeechWarning: () => {},
        clearNoSpeechWarning: () => {},
        clearThemProbation: () => {},
        onThemChannelOpened: () => {},
        themHeard: () => false,
        themWatchdogDelay: () => 5000,
        onThemWatchdogExpired: () => {},
        onFlushAck: () => {},
        onAudio: () => {},
        onThemWindow: () => {},
        onUnexpectedTrackEnd: () => {},
        onContextState: () => {},
        whisperWorkletUrl: () => 'blob:whisper',
        cloudWorkletUrl: () => 'blob:cloud'
      }
      const channels = createListenAudioChannels(() => host)
      const fakeTrack = { readyState: 'live', muted: false, stop: vi.fn(), onended: null, onmute: null, onunmute: null }
      const fakeStream = { getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] } as unknown as MediaStream
      const opened = await channels.open('them', fakeStream, 1)
      expect(opened).toBe(true)
      expect(resume).toHaveBeenCalledOnce()
      channels.close('them')
    } finally {
      ;(globalThis as Record<string, unknown>).AudioContext = origCtx
      ;(globalThis as Record<string, unknown>).AudioWorkletNode = origWorklet
    }
  })
})
