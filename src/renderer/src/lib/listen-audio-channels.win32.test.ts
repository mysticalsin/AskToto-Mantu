import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ListenAudioChannelsHost } from './listen-audio-channels'
import { createListenAudioChannels, openCaptureAudioContext } from './listen-audio-channels'

/**
 * Meeting capture asks for 16 kHz. Windows throws NotSupportedError for that rate on some
 * hands-free devices. The channel must keep the hardware rate and hand it to the resampler.
 */

class WorkletNode {
  readonly port = { onmessage: null as ((event: MessageEvent) => void) | null, close: vi.fn() }
  readonly connect = vi.fn()
  readonly disconnect = vi.fn()
  constructor(
    _context: AudioContext,
    readonly name: string,
    readonly options: AudioWorkletNodeOptions
  ) {}
}

function host(): ListenAudioChannelsHost {
  return {
    isAdmissionOpen: () => true,
    isLive: () => true,
    isStopping: () => false,
    isPaused: () => false,
    isBrokerCapture: () => false,
    currentEpoch: () => 1,
    startedAt: () => 10,
    updateCaptureTrack: vi.fn(() => true),
    publishMicCapture: vi.fn(),
    armNoSpeechWarning: vi.fn(),
    clearNoSpeechWarning: vi.fn(),
    clearThemProbation: vi.fn(),
    onThemChannelOpened: vi.fn(),
    themHeard: () => false,
    themWatchdogDelay: () => 1000,
    onThemWatchdogExpired: vi.fn(),
    onFlushAck: vi.fn(),
    onAudio: vi.fn(),
    onThemWindow: vi.fn(),
    onUnexpectedTrackEnd: vi.fn(),
    onContextState: vi.fn(),
    whisperWorkletUrl: () => 'whisper-worklet.js',
    cloudWorkletUrl: () => 'cloud-worklet.js'
  }
}

function stream(): MediaStream {
  const track = { readyState: 'live', kind: 'audio', stop: vi.fn(), muted: false } as unknown as MediaStreamTrack
  return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Windows capture AudioContext rate', () => {
  it('falls back to the hardware rate when 16 kHz is rejected', async () => {
    const calls: Array<AudioContextOptions | undefined> = []
    class FallbackContext {
      readonly sampleRate = 8000
      readonly destination = {}
      readonly audioWorklet = { addModule: async () => undefined }
      readonly state = 'running'
      onstatechange: (() => void) | null = null
      close = vi.fn(async () => undefined)
      suspend = vi.fn(async () => undefined)
      resume = vi.fn(async () => undefined)
      constructor(options?: AudioContextOptions) {
        calls.push(options)
        if (options?.sampleRate) throw new DOMException('unsupported rate', 'NotSupportedError')
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() }
      }
      createGain() {
        return { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } }
      }
      createDynamicsCompressor() {
        return {
          connect: vi.fn(),
          disconnect: vi.fn(),
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 }
        }
      }
    }
    vi.stubGlobal('AudioContext', FallbackContext)
    vi.stubGlobal('AudioWorkletNode', WorkletNode)
    const channels = createListenAudioChannels(() => host())

    await expect(channels.open('you', stream(), 1)).resolves.toBe(true)

    expect(calls).toEqual([{ sampleRate: 16000 }, undefined])
    const node = channels.current.you?.worklet as unknown as WorkletNode
    expect(node.options.processorOptions).toEqual({ sourceSampleRate: 8000 })
    channels.close('you')
  })

  it('keeps a 16 kHz context when the request is accepted', async () => {
    const calls: Array<AudioContextOptions | undefined> = []
    class PreferredContext {
      readonly destination = {}
      readonly audioWorklet = { addModule: async () => undefined }
      readonly state = 'running'
      onstatechange: (() => void) | null = null
      close = vi.fn(async () => undefined)
      suspend = vi.fn(async () => undefined)
      resume = vi.fn(async () => undefined)
      readonly sampleRate: number
      constructor(options?: AudioContextOptions) {
        calls.push(options)
        this.sampleRate = options?.sampleRate ?? 48000
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() }
      }
      createGain() {
        return { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } }
      }
      createDynamicsCompressor() {
        return {
          connect: vi.fn(),
          disconnect: vi.fn(),
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 }
        }
      }
    }
    vi.stubGlobal('AudioContext', PreferredContext)
    vi.stubGlobal('AudioWorkletNode', WorkletNode)
    const channels = createListenAudioChannels(() => host())

    await expect(channels.open('you', stream(), 1)).resolves.toBe(true)

    expect(calls).toEqual([{ sampleRate: 16000 }])
    const node = channels.current.you?.worklet as unknown as WorkletNode
    expect(node.options.processorOptions).toEqual({ sourceSampleRate: 16000 })
    channels.close('you')
  })

  it.each([
    ['ultra-low-end', true],
    ['low-end', false],
    ['mid-range', false],
    [undefined, false]
  ])('004-US4-AS1: bridged tier %s sets skipPartials=%s on the capture worklet', async (tier, expected) => {
    class TierContext {
      readonly sampleRate = 16000
      readonly destination = {}
      readonly audioWorklet = { addModule: async () => undefined }
      readonly state = 'running'
      onstatechange: (() => void) | null = null
      close = vi.fn(async () => undefined)
      suspend = vi.fn(async () => undefined)
      resume = vi.fn(async () => undefined)
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() }
      }
    }
    vi.stubGlobal('AudioContext', TierContext)
    vi.stubGlobal('AudioWorkletNode', WorkletNode)
    if (tier) vi.stubGlobal('metisPerf', { deviceTier: tier })
    const channels = createListenAudioChannels(() => host())

    await expect(channels.open('you', stream(), 1)).resolves.toBe(true)

    const node = channels.current.you?.worklet as unknown as WorkletNode
    expect(node.options.processorOptions).toEqual(
      expected ? { sourceSampleRate: 16000, skipPartials: true } : { sourceSampleRate: 16000 }
    )
    channels.close('you')
  })

  it('rethrows when the hardware context cannot be created either', () => {
    class Broken {
      constructor(_options?: AudioContextOptions) {
        throw new Error('no audio device')
      }
    }
    expect(() => openCaptureAudioContext(Broken as unknown as typeof AudioContext)).toThrow('no audio device')
  })
})
