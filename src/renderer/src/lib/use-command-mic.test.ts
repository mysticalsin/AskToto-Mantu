import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCommandMicController } from './use-command-mic'

let stopTracks: ReturnType<typeof vi.fn>
let getUserMedia: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  stopTracks = vi.fn()
  getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop: stopTracks }]
  }))
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: (constraints: unknown) => getUserMedia(constraints) }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('bounded command microphone capture', () => {
  it('lets the user cancel while local transcription is pending and ignores its late completion', async () => {
    let finishTranscription: (() => void) | undefined
    const onPcm = vi.fn(() => new Promise<void>((resolve) => { finishTranscription = resolve }))
    let workletPort: { onmessage: ((event: { data: unknown }) => void) | null } | null = null
    vi.stubGlobal('AudioContext', class {
      sampleRate = 16_000
      destination = {}
      audioWorklet = { addModule: async () => undefined }
      createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined } }
      close = async () => undefined
    })
    vi.stubGlobal('AudioWorkletNode', class {
      port = { onmessage: null, postMessage: () => undefined }
      constructor() { workletPort = this.port }
      connect() {}
      disconnect() {}
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:command-worklet' })
    const capture = createCommandMicController({ onPcm })
    await capture.start()
    workletPort?.onmessage?.({ data: { audio: new Float32Array(16_000).fill(0.1), sampleRate: 16_000, partial: false } })
    expect(capture.getSnapshot().status).toBe('finalizing')

    capture.cancel()
    expect(capture.getSnapshot()).toMatchObject({ status: 'finalizing', reason: 'cancelled' })
    finishTranscription?.()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(301)
    expect(capture.getSnapshot().status).toBe('idle')
  })

  it('hands only a final 16 kHz microphone window to the command sink and releases the device', async () => {
    const onPcm = vi.fn(async (_samples: Float32Array) => undefined)
    let workletPort: { onmessage: ((event: { data: unknown }) => void) | null } | null = null
    const close = vi.fn(async () => undefined)
    vi.stubGlobal('AudioContext', class {
      sampleRate = 16_000
      destination = {}
      audioWorklet = { addModule: async () => undefined }
      createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined } }
      close = close
    })
    vi.stubGlobal('AudioWorkletNode', class {
      port = { onmessage: null, postMessage: () => undefined }
      constructor() { workletPort = this.port }
      connect() {}
      disconnect() {}
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:command-worklet' })
    const capture = createCommandMicController({ onPcm })
    await capture.start()
    const samples = new Float32Array(16_000).fill(0.1)

    workletPort?.onmessage?.({ data: { audio: samples, sampleRate: 16_000, partial: true } })
    workletPort?.onmessage?.({ data: { audio: samples, sampleRate: 48_000, partial: false } })
    expect(onPcm).not.toHaveBeenCalled()
    workletPort?.onmessage?.({ data: { audio: samples, sampleRate: 16_000, partial: false } })
    await Promise.resolve()

    expect(onPcm).toHaveBeenCalledExactlyOnceWith(samples)
    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('flushes the last spoken window at the eight-second cap instead of discarding it', async () => {
    const onPcm = vi.fn(async (_samples: Float32Array) => undefined)
    vi.stubGlobal('AudioContext', class {
      sampleRate = 16_000
      destination = {}
      audioWorklet = { addModule: async () => undefined }
      createMediaStreamSource() { return { connect: () => undefined, disconnect: () => undefined } }
      close = async () => undefined
    })
    vi.stubGlobal('AudioWorkletNode', class {
      port = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage: (message: { type?: string; requestId?: string }) => {
          if (message.type !== 'seal-and-flush') return
          this.port.onmessage?.({ data: { audio: new Float32Array(16_000).fill(0.1), sampleRate: 16_000, partial: false } })
          this.port.onmessage?.({ data: { type: 'flush-ack', requestId: message.requestId } })
        }
      }
      connect() {}
      disconnect() {}
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:command-worklet' })
    const capture = createCommandMicController({ onPcm, maxDurationMs: 8_000 })
    await capture.start()

    await vi.advanceTimersByTimeAsync(8_001)

    expect(onPcm).toHaveBeenCalledTimes(1)
    expect(stopTracks).toHaveBeenCalledTimes(1)
  })

  it('stops its microphone track at the command timeout without retaining audio', async () => {
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        autoGainControl: true,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true
      }
    })
    expect(capture.getSnapshot()).toMatchObject({ status: 'listening' })

    await vi.advanceTimersByTimeAsync(8_001)

    expect(capture.getSnapshot()).toMatchObject({ status: 'finalizing', reason: 'timeout' })
    expect(stopTracks).toHaveBeenCalledTimes(1)
  })

  it('stops a late microphone stream after cancellation during permission acquisition', async () => {
    let resolveStream: ((stream: { getTracks: () => Array<{ stop: () => void }> }) => void) | null = null
    getUserMedia = vi.fn(
      () =>
        new Promise<{ getTracks: () => Array<{ stop: () => void }> }>((resolve) => {
          resolveStream = resolve
        })
    )
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    const starting = capture.start()
    capture.cancel()
    resolveStream?.({ getTracks: () => [{ stop: stopTracks }] })
    await starting

    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(capture.getSnapshot()).toMatchObject({ status: 'finalizing', reason: 'cancelled' })
  })

  it('releases an active microphone when the owner unmounts', async () => {
    const capture = createCommandMicController({ maxDurationMs: 8_000 })
    await capture.start()

    capture.dispose()

    expect(stopTracks).toHaveBeenCalledTimes(1)
  })

  it('keeps a microphone permission failure visible until the user retries or cancels', async () => {
    getUserMedia = vi.fn(async () => {
      throw new Error('NotAllowedError')
    })
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
  })

  it('releases an active command microphone immediately when its track ends', async () => {
    let onEnded: (() => void) | undefined
    const track = {
      stop: stopTracks,
      addEventListener: (type: string, callback: () => void): void => {
        if (type === 'ended') onEnded = callback
      },
      removeEventListener: vi.fn()
    }
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getAudioTracks: () => [track]
    }))
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()
    onEnded?.()

    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
  })

  it('releases a microphone stream if setup fails after permission is granted', async () => {
    const track = {
      stop: stopTracks,
      addEventListener: (): never => {
        throw new Error('setup failed')
      },
      removeEventListener: vi.fn()
    }
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getAudioTracks: () => [track]
    }))
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()

    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
  })

  it('rejects a resolved stream with no active audio track', async () => {
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [],
      getAudioTracks: () => []
    }))
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()

    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
  })

  it('does not overwrite a synchronous track-ended error with listening', async () => {
    const track = {
      readyState: 'live',
      stop: stopTracks,
      addEventListener: (type: string, callback: () => void): void => {
        if (type === 'ended') callback()
      },
      removeEventListener: vi.fn()
    }
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getAudioTracks: () => [track]
    }))
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()

    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
  })

  it('does not retain a timeout when audio-track discovery throws after permission is granted', async () => {
    const track = { stop: stopTracks }
    getUserMedia = vi.fn(async () => ({
      getTracks: () => [track],
      getAudioTracks: (): never => {
        throw new Error('track lookup failed')
      }
    }))
    const capture = createCommandMicController({ maxDurationMs: 8_000 })

    await capture.start()

    expect(stopTracks).toHaveBeenCalledTimes(1)
    expect(capture.getSnapshot()).toEqual({ status: 'error', reason: 'microphone_unavailable' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
