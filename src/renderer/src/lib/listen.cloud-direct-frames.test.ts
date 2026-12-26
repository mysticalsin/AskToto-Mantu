/**
 * Direct cloud key path: each captured sample is pushed once. A partial window is a prefix of the
 * final, and a startup burst must survive until the socket is ready.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_SPEECH_FULL_FRAME_BYTES,
  CLOUD_SPEECH_MAX_PENDING_AUDIO_MS,
  CLOUD_SPEECH_MAX_PENDING_BYTES,
  CLOUD_SPEECH_MAX_PENDING_FRAMES
} from '@shared/cloud-speech'
import type { BrokerSpeechSettingsLoaded } from '@shared/broker-speech-settings'
import { THEM_SILENT_MSG } from './listen-notes'

type Slot = { current: unknown }

const host = vi.hoisted(() => {
  let slots: Slot[] = []
  let cursor = 0
  const slot = <T>(initial: T): { current: T } => {
    const i = cursor++
    if (!slots[i]) slots[i] = { current: initial }
    return slots[i] as { current: T }
  }
  return {
    useRef: slot,
    useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void] {
      const state = slot(initial)
      return [
        state.current,
        (value) => {
          state.current = typeof value === 'function' ? (value as (previous: T) => T)(state.current) : value
        }
      ]
    },
    beginRender(): void {
      cursor = 0
    },
    reset(): void {
      slots = []
      cursor = 0
    }
  }
})

vi.mock('react', () => ({
  useRef: <T>(initial: T) => host.useRef(initial),
  useState: <T>(initial: T) => host.useState(initial),
  useEffect: () => {},
  useCallback: <T>(fn: T) => fn,
  useMemo: <T>(fn: () => T) => fn()
}))

type WorkletMessage = {
  type?: string
  requestId?: string
  sequence?: number
  sampleOffset?: number
  sampleRate?: number
  audio?: Float32Array
  partial?: boolean
  finalSequence?: number
  finalSampleOffset?: number
}

let worklets: FakeAudioWorkletNode[] = []

class FakeAudioWorkletNode {
  readonly processorName: string
  port = {
    onmessage: null as ((event: MessageEvent<WorkletMessage>) => void) | null,
    postMessage: vi.fn(),
    close: vi.fn()
  }

  constructor(_context?: unknown, processorName?: string) {
    this.processorName = processorName ?? ''
    worklets.push(this)
  }

  connect(): void {}
  disconnect(): void {}
}

class FakeAudioContext {
  sampleRate = 16_000
  state = 'running'
  destination = {}
  onstatechange: (() => void) | null = null
  audioWorklet = { addModule: async (): Promise<void> => {} }

  createMediaStreamSource(): { connect: () => void; disconnect: () => void } {
    return { connect: () => {}, disconnect: () => {} }
  }

  createGain(): { gain: { value: number }; connect: () => void; disconnect: () => void } {
    return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} }
  }

  createDynamicsCompressor(): {
    threshold: { value: number }
    knee: { value: number }
    ratio: { value: number }
    attack: { value: number }
    release: { value: number }
    connect: () => void
    disconnect: () => void
  } {
    return {
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: () => {},
      disconnect: () => {}
    }
  }

  async close(): Promise<void> {}
  async suspend(): Promise<void> {}
  async resume(): Promise<void> {}
}

const { useListen } = await import('./listen')
type ListenApi = ReturnType<typeof useListen>
type CloudFinal = { speaker: 'you' | 'them'; text: string; name: string; id: string }
type Pushed = { audio: Float32Array; speaker: 'you' | 'them' }

const cloudProfile = { managed: true, inferenceMode: 'cloud-only' as const, summaryOnly: false }
const brokerSpeech: BrokerSpeechSettingsLoaded = { transport: 'broker-v1', engine: 'deepgram-nova3' }
const brokerConsent = {
  engine: 'deepgram-nova3' as const,
  requestedTracks: ['microphone'] as ['microphone'],
  disclosureVersion: 'cloud-speech-v1' as const
}
const pushed: Pushed[] = []
const spool: Int16Array[] = []
const embeds: Float32Array[] = []
let releaseCloudStart: ((value: { ok: true; provider: 'cloudflare-nova3' }) => void) | null = null
let holdCloudStart = false
let cloudFinal: ((line: CloudFinal) => void) | null = null
let cloudError: ((message: string, info?: { channel: 'you' | 'them'; recovering: boolean }) => void) | null = null
let cloudRecovered: ((channel: 'you' | 'them') => void) | null = null

function render(): ListenApi {
  host.beginRender()
  return useListen(undefined, undefined, undefined, '', undefined, 'cloud', 'fast', cloudProfile, 'cloudflare-nova3')
}

function renderBroker(): ListenApi {
  host.beginRender()
  return useListen(
    undefined,
    undefined,
    undefined,
    '',
    undefined,
    'cloud',
    'fast',
    undefined,
    undefined,
    undefined,
    brokerSpeech
  )
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

function emit(worklet: FakeAudioWorkletNode, data: WorkletMessage): void {
  worklet.port.onmessage?.({ data } as MessageEvent<WorkletMessage>)
}

function frame(sequence: number, sampleOffset: number, audio: Float32Array): WorkletMessage {
  return { type: 'pcm-frame', sequence, sampleOffset, sampleRate: 16_000, audio }
}

function pushedLength(): number {
  return pushed.reduce((sum, item) => sum + item.audio.length, 0)
}

function concatPushed(): Float32Array {
  const out = new Float32Array(pushedLength())
  let offset = 0
  for (const item of pushed) {
    out.set(item.audio, offset)
    offset += item.audio.length
  }
  return out
}

function markersOf(speaker: 'you' | 'them', stride: number): number[] {
  const out: number[] = []
  for (const item of pushed) {
    if (item.speaker !== speaker) continue
    for (let index = 0; index < item.audio.length; index += stride) out.push(item.audio[index])
  }
  return out
}

function countPushes(speaker: 'you' | 'them'): number {
  return pushed.filter((item) => item.speaker === speaker).length
}

beforeEach(() => {
  host.reset()
  worklets = []
  pushed.length = 0
  spool.length = 0
  embeds.length = 0
  releaseCloudStart = null
  holdCloudStart = false
  cloudFinal = null
  cloudError = null
  cloudRecovered = null
  vi.useFakeTimers()
  vi.setSystemTime(1_700_000_000_000)
  const track = {
    stop: () => {},
    onended: null as (() => void) | null,
    readyState: 'live',
    applyConstraints: async () => {}
  }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  vi.stubGlobal('window', {
    toto: {
      setListeningState: async () => true,
      armAudio: async () => {},
      cloudSttStart: () =>
        new Promise((resolve) => {
          if (!holdCloudStart) resolve({ ok: true, provider: 'cloudflare-nova3' })
          else releaseCloudStart = resolve
        }),
      cloudSttPush: async (audio: Float32Array, speaker?: string) => {
        pushed.push({ audio, speaker: speaker === 'them' ? 'them' : 'you' })
      },
      cloudSttStop: async () => ({ timedOut: false }),
      cloudSttUpdateLang: async () => {},
      onCloudSttFinal: (listener: (line: CloudFinal) => void) => {
        cloudFinal = listener
        return () => {}
      },
      onCloudSttError: (listener: NonNullable<typeof cloudError>) => {
        cloudError = listener
        return () => {}
      },
      onCloudSttTrackRecovered: (listener: (channel: 'you' | 'them') => void) => {
        cloudRecovered = listener
        return () => {}
      },
      speakerEmbed: async (audio: Float32Array) => {
        embeds.push(audio)
        return {}
      },
      meetingMicAdmission: async () => ({ captureId: 'mic-1' }),
      confirmMeetingMicCapture: async () => true,
      releaseMeetingMicCapture: async () => true,
      onMeetingMicCaptureRevoked: () => () => {},
      cloudSpeechCapability: async () => ({
        disclosureVersion: 'cloud-speech-v1' as const,
        selected: { engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' },
        allowed: [{ engine: 'deepgram-nova3', routeId: 'deepgram-via-gateway', modelId: 'nova-3' }],
        ready: true,
        refusal: null
      }),
      cloudSpeechStart: async (request: {
        captureId: string
        capture: { generation: number; engine: string; capturedTracks: string[] }
      }) => ({
        ok: true as const,
        captureId: request.captureId,
        captureGeneration: request.capture.generation,
        engine: request.capture.engine,
        streams: request.capture.capturedTracks.map((track) => ({ track, streamEpoch: request.capture.generation })),
        limits: {
          frameBytes: CLOUD_SPEECH_FULL_FRAME_BYTES,
          maxPendingFrames: CLOUD_SPEECH_MAX_PENDING_FRAMES,
          maxPendingBytes: CLOUD_SPEECH_MAX_PENDING_BYTES,
          maxPendingAudioMs: CLOUD_SPEECH_MAX_PENDING_AUDIO_MS
        }
      }),
      cloudSpeechFrame: async () => ({ ok: true as const }),
      cloudSpeechFinish: async () => ({ ok: true as const, complete: true, reason: 'normal' as const, tracks: [] }),
      cloudSpeechCancel: async () => ({ ok: true as const, closure: 'confirmed' as const }),
      cloudSpeechStatus: async () => ({ ok: false as const, code: 'CLOSED' as const }),
      cloudSpeechAckCaptureCeiling: async () => ({ ok: true as const }),
      onCloudSpeechEvent: () => () => {},
      meetingAudio: {
        begin: async () => true,
        chunk: async (chunk: { pcm: Int16Array }) => {
          spool.push(chunk.pcm)
          return true
        }
      }
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => stream,
      getDisplayMedia: async () => stream,
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('direct cloud frames', () => {
  it('opens the cloud capture worklet', async () => {
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_000)
    await settle()
    expect(worklets.at(-1)?.processorName).toBe('cloud-capture-worklet')
  })

  it('pushes a partial prefix once, inside the final, and not again as its own window', async () => {
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_000)
    await settle()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('cloud worklet was not opened')
    const partial = new Float32Array([0.1, 0.2, 0.3, 0.4])
    const finalAudio = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6])
    emit(worklet, { audio: partial, sampleRate: 16_000, partial: true })
    emit(worklet, { type: 'not-audio', sampleRate: 48_000 })
    emit(worklet, { audio: finalAudio, sampleRate: 16_000, partial: false })
    await settle()
    expect(pushedLength()).toBe(finalAudio.length)
    expect(Array.from(concatPushed())).toEqual(Array.from(finalAudio))
  })

  it('keeps every sample captured before the socket is ready, then streams later frames once', async () => {
    holdCloudStart = true
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_000)
    const worklet = worklets.at(-1)
    if (!worklet || !releaseCloudStart) throw new Error('capture did not wait for the cloud socket')
    const frames: Float32Array[] = []
    for (let i = 0; i < 40; i++) {
      const audio = new Float32Array(100)
      audio[0] = i + 1
      frames.push(audio)
      emit(worklet, frame(i + 1, i * 100, audio))
    }
    expect(pushedLength()).toBe(0)
    releaseCloudStart({ ok: true, provider: 'cloudflare-nova3' })
    await settle()
    const captured = new Float32Array(4_000)
    frames.forEach((audio, index) => captured.set(audio, index * 100))
    expect(Array.from(concatPushed())).toEqual(Array.from(captured))

    pushed.length = 0
    const live = [0, 1, 2].map((index) => {
      const audio = new Float32Array(1_600)
      audio[0] = index + 1
      emit(worklet, frame(41 + index, 4_000 + index * 1_600, audio))
      return audio
    })
    await settle()
    expect(pushed).toHaveLength(3)
    expect(pushed.map((item) => item.audio[0])).toEqual(live.map((audio) => audio[0]))
    expect(pushedLength()).toBe(4_800)
  })

  it('spools continuous frames, including the sealed tail, without a second cloud push', async () => {
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_001)
    await settle()
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('cloud worklet was not opened')
    for (let i = 0; i < 20; i++) {
      const audio = new Float32Array(1_600)
      audio.fill(0.25)
      emit(worklet, frame(i + 1, i * 1_600, audio))
    }
    const tail = new Float32Array(100)
    tail.fill(0.5)
    emit(worklet, frame(21, 32_000, tail))
    emit(worklet, { type: 'flush-ack', requestId: 'stop:1', finalSequence: 21, finalSampleOffset: 32_100 })
    await settle()
    expect(pushedLength()).toBe(32_100)
    expect(spool.reduce((sum, pcm) => sum + pcm.length, 0)).toBe(32_100)
    expect(spool[0]).toBeInstanceOf(Int16Array)
    // 004-US3-AS4: PCM16 rounds to nearest. 0.25 * 32767 = 8191.75 and 0.5 * 32767 = 16383.5; truncation gave
    // 8191 and 16383.
    expect(spool[0][0]).toBe(8_192)
    expect(spool[spool.length - 1][0]).toBe(16_384)
  })

  it('keeps a silent cloud frame from counting as the other side, then clears on audible audio', async () => {
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_002)
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('cloud worklet was not opened')
    const silent = new Float32Array(1_600)
    emit(worklet, frame(1, 0, silent))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(render().error).toBe(THEM_SILENT_MSG)
    const audible = new Float32Array(1_600)
    audible.fill(0.2)
    emit(worklet, frame(2, 1_600, audible))
    expect(render().error).toBeNull()
  })

  it('drops a cloud partial that arrives after its final instead of sending the prefix twice', async () => {
    const api = render()
    await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_003)
    const worklet = worklets.at(-1)
    if (!worklet) throw new Error('cloud worklet was not opened')
    const finalAudio = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6])
    const partial = finalAudio.subarray(0, 4)
    emit(worklet, { audio: finalAudio, sampleRate: 16_000, partial: false })
    emit(worklet, { audio: partial, sampleRate: 16_000, partial: true })
    await settle()
    expect(pushedLength()).toBe(finalAudio.length)
    expect(Array.from(concatPushed())).toEqual(Array.from(finalAudio))
  })

  it('keeps both speakers while the socket is down, then voiceprints at most six seconds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    holdCloudStart = true
    const api = render()
    await api.start('both', 'fast', 'cloud', 'English', 1_700_000_000_010)
    const you = worklets.at(-2)
    const them = worklets.at(-1)
    if (!you || !them || !releaseCloudStart || !cloudFinal) throw new Error('capture did not wait for the cloud socket')
    for (let index = 0; index < 40; index++) {
      const yours = new Float32Array(1_600)
      yours[0] = index + 1
      const theirs = new Float32Array(1_600)
      theirs[0] = -(index + 1)
      emit(you, frame(index * 2 + 1, index * 3_200, yours))
      emit(them, frame(index * 2 + 2, index * 3_200 + 1_600, theirs))
    }
    expect(pushedLength()).toBe(0)
    expect(warn.mock.calls.join('\n')).not.toContain('audio backpressure')
    releaseCloudStart({ ok: true, provider: 'cloudflare-nova3' })
    await settle()
    expect(markersOf('you', 1_600)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(markersOf('them', 1_600)).toEqual(Array.from({ length: 40 }, (_, index) => -(index + 1)))
    expect(warn.mock.calls.join('\n')).not.toContain('audio backpressure')
    cloudFinal({ speaker: 'them', text: 'hello', name: 'Speaker 1', id: 'final-both' })
    await settle()
    expect(embeds.at(-1)?.length ?? Infinity).toBeLessThanOrEqual(96_000)
    warn.mockRestore()
  })

  it('stores a 4000-sample them hold whole and the newest 96000 of a 100000-sample hold', async () => {
    const stored: Float32Array[] = []
    for (const [samples, mark] of [
      [4_000, 4],
      [100_000, 7]
    ] as const) {
      holdCloudStart = true
      embeds.length = 0
      const api = render()
      await api.start('system', 'fast', 'cloud', 'English', 1_700_000_000_020 + samples)
      const worklet = worklets.at(-1)
      if (!worklet || !releaseCloudStart || !cloudFinal) throw new Error('held them capture did not arm')
      const audio = new Float32Array(samples)
      audio[audio.length - 1] = mark
      emit(worklet, frame(1, 0, audio))
      releaseCloudStart({ ok: true, provider: 'cloudflare-nova3' })
      await settle()
      cloudFinal({ speaker: 'them', text: 'hello', name: 'Speaker 1', id: `final-${samples}` })
      await settle()
      const embed = embeds.at(-1)
      if (!embed) throw new Error('speakerEmbed was not called')
      stored.push(embed)
      expect(embed[embed.length - 1]).toBe(mark)
    }
    expect(stored[0]).toHaveLength(4_000)
    expect(stored[1]).toHaveLength(96_000)
  })

  it('holds a reconnecting channel and keeps streaming the other one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = render()
    await api.start('both', 'fast', 'cloud', 'English', 1_700_000_000_030)
    await settle()
    const you = worklets.at(-2)
    const them = worklets.at(-1)
    if (!you || !them || !cloudError || !cloudRecovered) throw new Error('cloud track listeners were not armed')
    pushed.length = 0
    cloudError('reconnecting', { channel: 'them', recovering: true })
    for (let index = 0; index < 40; index++) {
      const yours = new Float32Array(1_600)
      yours[0] = index + 1
      const theirs = new Float32Array(1_600)
      theirs[0] = -(index + 1)
      emit(you, frame(index * 2 + 1, index * 3_200, yours))
      emit(them, frame(index * 2 + 2, index * 3_200 + 1_600, theirs))
    }
    await settle()
    expect(markersOf('you', 1_600)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(countPushes('you')).toBe(40)
    expect(markersOf('them', 1_600)).toEqual([])
    expect(warn.mock.calls.join('\n')).not.toContain('audio backpressure')
    const youPushes = countPushes('you')
    cloudRecovered('them')
    await settle()
    expect(markersOf('them', 1_600)).toEqual(Array.from({ length: 40 }, (_, index) => -(index + 1)))
    expect(countPushes('you')).toBe(youPushes)
    expect(countPushes('them')).toBe(1)
    cloudRecovered('them')
    await settle()
    expect(countPushes('them')).toBe(1)
    expect(countPushes('you')).toBe(youPushes)
    const later = new Float32Array(1_600)
    later[0] = -99
    emit(them, frame(81, 128_000, later))
    await settle()
    expect(markersOf('them', 1_600).at(-1)).toBe(-99)
    expect(countPushes('them')).toBe(2)
    expect(warn.mock.calls.join('\n')).not.toContain('audio backpressure')
    warn.mockRestore()
  })

  it('drops audio held for a track main has given up on', async () => {
    const api = render()
    await api.start('both', 'fast', 'cloud', 'English', 1_700_000_000_032)
    await settle()
    const you = worklets.at(-2)
    const them = worklets.at(-1)
    if (!you || !them || !cloudError) throw new Error('cloud track listeners were not armed')
    pushed.length = 0
    cloudError('reconnecting', { channel: 'them', recovering: true })
    const held = new Float32Array(1_600)
    held[0] = -8
    emit(them, frame(1, 0, held))
    expect(markersOf('them', 1_600)).toEqual([])
    cloudError('gave up', { channel: 'them', recovering: false })
    const yours = new Float32Array(1_600)
    yours[0] = 8
    emit(you, frame(2, 1_600, yours))
    await settle()
    expect(markersOf('you', 1_600)).toEqual([8])
    expect(markersOf('them', 1_600)).toEqual([])
  })

  it('holds you during reconnect and still streams them', async () => {
    const api = render()
    await api.start('both', 'fast', 'cloud', 'English', 1_700_000_000_031)
    await settle()
    const you = worklets.at(-2)
    const them = worklets.at(-1)
    if (!you || !them || !cloudError || !cloudRecovered) throw new Error('cloud track listeners were not armed')
    pushed.length = 0
    cloudError('reconnecting', { channel: 'you', recovering: true })
    const yours = new Float32Array(1_600)
    yours[0] = 4
    const theirs = new Float32Array(1_600)
    theirs[0] = -4
    emit(you, frame(1, 0, yours))
    emit(them, frame(2, 1_600, theirs))
    await settle()
    expect(markersOf('you', 1_600)).toEqual([])
    expect(markersOf('them', 1_600)).toEqual([-4])
    cloudRecovered('you')
    await settle()
    expect(markersOf('you', 1_600)).toEqual([4])
    expect(countPushes('them')).toBe(1)
  })

  it('finishes Stop while a cloud track is still reconnecting without pushing held audio', async () => {
    const api = render()
    await api.start('both', 'fast', 'cloud', 'English', 1_700_000_000_033)
    await settle()
    const you = worklets.at(-2)
    const them = worklets.at(-1)
    if (!you || !them || !cloudError) throw new Error('cloud track listeners were not armed')
    pushed.length = 0
    cloudError('reconnecting', { channel: 'them', recovering: true })
    const held = new Float32Array(1_600)
    held[0] = -5
    emit(them, frame(1, 0, held))
    expect(markersOf('them', 1_600)).toEqual([])
    const drained = vi.fn()
    api.stop(drained)
    for (const worklet of worklets) {
      const seal = worklet.port.postMessage.mock.calls.find((args) => args[0]?.type === 'seal-and-flush')
      const requestId = seal?.[0]?.requestId
      if (typeof requestId !== 'string') continue
      emit(worklet, { type: 'flush-ack', requestId, finalSequence: 1, finalSampleOffset: 1_600 })
    }
    await settle()
    expect(drained).toHaveBeenCalledWith('drained')
    expect(markersOf('them', 1_600)).toEqual([])
  })

  it('opens the cloud capture worklet for a broker-v1 start', async () => {
    const api = renderBroker()
    await api.start('mic', 'fast', 'cloud', 'English', 1_700_000_000_040, brokerConsent)
    await settle()
    expect(worklets.at(-1)?.processorName).toBe('cloud-capture-worklet')
  })
})
