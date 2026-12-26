import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CloudSpeechEvent,
  CloudSpeechFrame,
  CloudSpeechFrameResult,
  CloudSpeechStartResult
} from '@shared/cloud-speech'
import { createCloudSpeechController, type CloudSpeechControllerBridge } from './cloud-speech-controller'
import { createListenBrokerTransport } from './listen-broker-transport'
import { cloudHold } from './listen-queue-policy'
import {
  noteBrokerFinal,
  noteBrokerFrame,
  releaseBrokerPcm,
  retireBrokerForLocalDecode,
  uncoveredBrokerSamples
} from './broker-uncovered-audio'

const captureId = '9d87dc1a-0a52-4a5e-bbc2-f44320890cd4'
const captureGeneration = 7

function tone(seed: number): Float32Array {
  const audio = new Float32Array(1_600)
  for (let index = 0; index < audio.length; index += 1) audio[index] = ((index + seed) % 17) / 100
  return audio
}

function filled(value: number, length = 1_600): Float32Array {
  const audio = new Float32Array(length)
  audio.fill(value)
  return audio
}

function coveredFinal(
  id: string,
  index: number,
  startMs: number,
  endMs: number,
  track: 'microphone' | 'system' = 'microphone'
): CloudSpeechEvent {
  return {
    type: 'segment',
    captureId: id,
    captureGeneration,
    sequence: index,
    segment: {
      stream: { generation: captureGeneration, track, epoch: 3 },
      engine: 'cloudflare-nova3',
      index,
      revision: 1,
      final: true,
      text: 'word',
      startMs,
      endMs
    }
  }
}

function flatten(parts: ArrayLike<number>[]): number[] {
  const out: number[] = []
  for (const part of parts) for (let index = 0; index < part.length; index += 1) out.push(part[index])
  return out
}

class FakePort {
  private listeners = new Set<(event: MessageEvent) => void>()

  addEventListener(_type: 'message', listener: (event: MessageEvent) => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: (event: MessageEvent) => void): void {
    this.listeners.delete(listener)
  }

  start(): void {}

  close(): void {}

  emit(data: unknown): void {
    const event = { data } as MessageEvent
    for (const listener of [...this.listeners]) listener(event)
  }
}

function ackFor(frame: CloudSpeechFrame): CloudSpeechFrameResult {
  return {
    ok: true,
    captureId,
    captureGeneration,
    track: frame.track,
    sequence: frame.sequence,
    nextSequence: frame.sequence + 1,
    nextSampleOffset: frame.sampleOffset + frame.pcm16le.byteLength / 2
  }
}

function started(): CloudSpeechStartResult {
  return {
    ok: true,
    captureId,
    captureGeneration,
    engine: 'cloudflare-nova3',
    streams: [{ track: 'microphone', streamEpoch: 3 }],
    limits: { frameBytes: 3_200, maxPendingFrames: 20, maxPendingBytes: 65_536, maxPendingAudioMs: 2_000 }
  }
}

function harness(frameAck?: (frame: CloudSpeechFrame) => Promise<CloudSpeechFrameResult>) {
  const events = new Set<(event: CloudSpeechEvent) => void>()
  const frame = vi.fn<(value: CloudSpeechFrame) => Promise<CloudSpeechFrameResult>>(
    frameAck ?? ((value) => Promise.resolve(ackFor(value)))
  )
  const bridge: CloudSpeechControllerBridge = {
    cloudSpeechCapability: vi.fn(async () => ({
      disclosureVersion: 'cloud-speech-v1',
      selected: { engine: 'cloudflare-nova3', routeId: 'workers-ai-nova3', modelId: '@cf/deepgram/nova-3' },
      allowed: [{ engine: 'cloudflare-nova3', routeId: 'workers-ai-nova3', modelId: '@cf/deepgram/nova-3' }],
      ready: true,
      refusal: null
    })),
    cloudSpeechStart: vi.fn(async () => started()),
    cloudSpeechFrame: frame,
    cloudSpeechFinish: vi.fn(async () => ({ ok: false, code: 'CLOSED', captureId, captureGeneration })),
    cloudSpeechCancel: vi.fn(async () => ({ ok: true, captureId, captureGeneration, closure: 'confirmed' as const })),
    cloudSpeechStatus: vi.fn(async () => ({
      ok: true as const,
      captureId,
      captureGeneration,
      state: 'active' as const,
      tracks: []
    })),
    cloudSpeechAckEpochTransition: vi.fn(async () => ({ ok: false as const, code: 'CLOSED' as const })),
    cloudSpeechAckCaptureCeiling: vi.fn(async () => ({ ok: false as const, code: 'CLOSED' as const })),
    onCloudSpeechEvent: vi.fn((_id: string, _generation: number, listener: (event: CloudSpeechEvent) => void) => {
      events.add(listener)
      return () => events.delete(listener)
    })
  }
  const applied: CloudSpeechEvent[] = []
  const controller = createCloudSpeechController({
    bridge,
    request: {
      captureId,
      capture: {
        generation: captureGeneration,
        engine: 'cloudflare-nova3',
        requestedTracks: ['microphone'],
        capturedTracks: ['microphone']
      },
      language: 'auto',
      consent: { accepted: true, disclosureVersion: 'cloud-speech-v1' }
    },
    applyEvent: (event) => {
      applied.push(event)
    },
    onFailure: () => undefined
  })
  return { bridge, frame, events, applied, controller }
}

function pcm(sequence: number, sampleOffset: number, audio: Float32Array) {
  return { type: 'pcm-frame' as const, sequence, sampleOffset, sampleRate: 16_000, audio }
}

function segment(sequence: number, revision: number, final: boolean, endMs: number): CloudSpeechEvent {
  return {
    type: 'segment',
    captureId,
    captureGeneration,
    sequence,
    segment: {
      stream: { generation: captureGeneration, track: 'microphone', epoch: 3 },
      engine: 'cloudflare-nova3',
      index: 1,
      revision,
      final,
      text: 'word',
      startMs: 0,
      endMs
    }
  }
}

describe('broker audio without a final is kept for local decode', () => {
  afterEach(() => releaseBrokerPcm(captureId))

  it('returns the captured frame from the cancel path Listen uses when no final arrived', async () => {
    let releaseSend: (value: CloudSpeechFrameResult) => void = () => undefined
    const next = harness(
      (value) =>
        new Promise<CloudSpeechFrameResult>((resolve) => {
          releaseSend = () => resolve(ackFor(value))
        })
    )
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 0)).toBe(true)
    const audio = tone(3)
    const original = Array.from(audio)
    port.emit(pcm(1, 0, audio))
    audio[0] = 0.9
    const order: string[] = []
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them'; partial?: boolean; startedAt?: number }> = []
    const cancel = next.controller.cancel.bind(next.controller)
    const dispose = next.controller.dispose.bind(next.controller)
    next.controller.cancel = () => {
      order.push('cancel')
      expect(flatten(queue.map((job) => job.audio))).toEqual(original)
      return cancel()
    }
    next.controller.dispose = () => {
      order.push('dispose')
      dispose()
    }
    const kept = retireBrokerForLocalDecode(next.controller, captureId, 50, queue)
    expect(order).toEqual(['cancel', 'dispose'])
    expect(flatten([kept[0] ?? new Float32Array()])).toEqual(original)
    expect(queue.every((job) => job.speaker === 'you' && job.partial === false && job.startedAt === 50)).toBe(true)
    releaseSend(ackFor(next.frame.mock.calls[0]?.[0] ?? ({} as CloudSpeechFrame)))
  })

  it('forgets a frame once a final covers its sample range and ignores a partial', async () => {
    const next = harness()
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 0)).toBe(true)
    const audio = tone(4)
    port.emit(pcm(1, 0, audio))
    for (const listener of next.events) listener(segment(1, 1, false, 100))
    await vi.waitFor(() => expect(next.applied).toHaveLength(1))
    expect(flatten(uncoveredBrokerSamples(captureId))).toEqual(Array.from(audio))
    for (const listener of next.events) listener(segment(2, 2, true, 100))
    await vi.waitFor(() => expect(next.applied).toHaveLength(2))
    expect(uncoveredBrokerSamples(captureId)).toEqual([])
    next.controller.dispose()
  })

  it('keeps a frame that was shifted off the sender queue by a successful send', async () => {
    const next = harness()
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 0)).toBe(true)
    const audio = tone(5)
    port.emit(pcm(1, 0, audio))
    await vi.waitFor(() => expect(next.frame).toHaveBeenCalledTimes(1))
    await next.frame.mock.results[0]?.value
    expect(flatten(uncoveredBrokerSamples(captureId))).toEqual(Array.from(audio))
    next.controller.dispose()
  })

  it('keeps a queued frame clearUnsent would drop and a frame already handed to the sender', async () => {
    let releaseSend: (value: CloudSpeechFrameResult) => void = () => undefined
    const next = harness(
      (value) =>
        new Promise<CloudSpeechFrameResult>((resolve) => {
          releaseSend = () => resolve(ackFor(value))
        })
    )
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 0)).toBe(true)
    const first = tone(6)
    const second = tone(8)
    port.emit(pcm(1, 0, first))
    port.emit(pcm(2, 1_600, second))
    await vi.waitFor(() => expect(next.frame).toHaveBeenCalledTimes(1))
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    const kept = retireBrokerForLocalDecode(next.controller, captureId, undefined, queue)
    expect(next.frame).toHaveBeenCalledTimes(1)
    expect(flatten(kept)).toEqual([...Array.from(first), ...Array.from(second)])
    releaseSend(ackFor(next.frame.mock.calls[0][0]))
  })

  it('covers a frame at the track origin and ignores a final that starts earlier', async () => {
    const next = harness()
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 16_000)).toBe(true)
    const audio = tone(11)
    port.emit(pcm(1, 0, audio))
    const early: CloudSpeechEvent = {
      type: 'segment',
      captureId,
      captureGeneration,
      sequence: 1,
      segment: {
        stream: { generation: captureGeneration, track: 'microphone', epoch: 3 },
        engine: 'cloudflare-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'word',
        startMs: 0,
        endMs: 100
      }
    }
    for (const listener of next.events) listener(early)
    await vi.waitFor(() => expect(next.applied).toHaveLength(1))
    expect(flatten(uncoveredBrokerSamples(captureId))).toEqual(Array.from(audio))
    const covered: CloudSpeechEvent = {
      type: 'segment',
      captureId,
      captureGeneration,
      sequence: 2,
      segment: {
        stream: { generation: captureGeneration, track: 'microphone', epoch: 3 },
        engine: 'cloudflare-nova3',
        index: 2,
        revision: 1,
        final: true,
        text: 'word',
        startMs: 1_000,
        endMs: 1_100
      }
    }
    for (const listener of next.events) listener(covered)
    await vi.waitFor(() => expect(next.applied).toHaveLength(2))
    expect(next.applied[1]).toMatchObject({
      type: 'segment',
      sequence: 2,
      segment: { index: 2, revision: 1, final: true, startMs: 1_000, endMs: 1_100 }
    })
    expect(uncoveredBrokerSamples(captureId)).toEqual([])
    next.controller.dispose()
  })

  it('does not drop a prefix the final does not cover', async () => {
    const next = harness()
    expect((await next.controller.start()).ok).toBe(true)
    const port = new FakePort()
    expect(next.controller.attachTrack('microphone', port as unknown as MessagePort, 0)).toBe(true)
    const audio = tone(9)
    port.emit(pcm(1, 0, audio))
    const later: CloudSpeechEvent = {
      type: 'segment',
      captureId,
      captureGeneration,
      sequence: 1,
      segment: {
        stream: { generation: captureGeneration, track: 'microphone', epoch: 3 },
        engine: 'cloudflare-nova3',
        index: 1,
        revision: 1,
        final: true,
        text: 'word',
        startMs: 100,
        endMs: 200
      }
    }
    for (const listener of next.events) listener(later)
    await vi.waitFor(() => expect(next.applied).toHaveLength(1))
    expect(flatten(uncoveredBrokerSamples(captureId))).toEqual(Array.from(audio))
    next.controller.dispose()
  })

  it('drops the oldest audio once the retained samples pass the local queue budget', () => {
    const capture = '11111111-1111-4111-8111-111111111111'
    const budgetFrames = (32 * 6 * 16_000) / 1_600
    const oldest = new Float32Array(1_600)
    oldest[0] = 0.25
    noteBrokerFrame(capture, 'microphone', 0, oldest, oldest.length)
    for (let index = 1; index <= budgetFrames; index += 1) {
      const next = new Float32Array(1_600)
      next[0] = 0.5
      noteBrokerFrame(capture, 'microphone', index * 1_600, next, next.length)
    }
    const flat = flatten(uncoveredBrokerSamples(capture))
    expect(flat.length).toBeLessThanOrEqual(32 * 6 * 16_000)
    expect(flat[0]).toBe(0.5)
    expect(flat.includes(0.25)).toBe(false)
    releaseBrokerPcm(capture)
  })

  it('drops only the overflow prefix when the oldest chunk is larger than the overflow', () => {
    const capture = '22222222-2222-4222-8222-222222222222'
    const cap = 32 * 6 * 16_000
    const oldest = new Float32Array(80)
    oldest.fill(0.25)
    oldest[40] = 0.5
    noteBrokerFrame(capture, 'microphone', 0, oldest, oldest.length)
    const rest = new Float32Array(cap - 40)
    rest[0] = 0.75
    noteBrokerFrame(capture, 'system', 80, rest, rest.length)
    const flat = flatten(uncoveredBrokerSamples(capture))
    expect(flat.length).toBe(cap)
    expect(flat[0]).toBe(0.5)
    expect(flat[1]).toBe(0.25)
    expect(flat[40]).toBe(0.75)
    expect(flat.filter((sample) => sample === 0.25)).toHaveLength(39)
    releaseBrokerPcm(capture)
  })

  it('keeps one window per speaker when microphone and system audio interleave', () => {
    const capture = '33333333-3333-4333-8333-333333333333'
    noteBrokerFrame(capture, 'microphone', 0, new Float32Array([0.25]), 1)
    noteBrokerFrame(capture, 'system', 0, new Float32Array([0.5]), 1)
    noteBrokerFrame(capture, 'microphone', 1, new Float32Array([0.75]), 1)
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue.map((job) => job.speaker)).toEqual(['you', 'them'])
    expect(Array.from(queue[0]?.audio ?? [])).toEqual([0.25, 0.75])
    expect(Array.from(queue[1]?.audio ?? [])).toEqual([0.5])
    releaseBrokerPcm(capture)
  })

  it('splits one speaker at the local six-second window', () => {
    const capture = '55555555-5555-4555-8555-555555555555'
    const samples = new Float32Array(6 * 16_000 + 1)
    samples[0] = 0.25
    samples[6 * 16_000] = 0.5
    noteBrokerFrame(capture, 'microphone', 0, samples, samples.length)
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue).toHaveLength(2)
    expect(queue[0]?.audio.length).toBe(6 * 16_000)
    expect(queue[0]?.audio[0]).toBe(0.25)
    expect(queue[1]?.audio.length).toBe(1)
    expect(queue[1]?.audio[0]).toBe(0.5)
    expect(queue.every((job) => job.speaker === 'you')).toBe(true)
    releaseBrokerPcm(capture)
  })

  it('drops a covered utterance after a gap and keeps the uncovered frame between the finals', () => {
    const capture = '66666666-6666-4666-8666-666666666666'
    noteBrokerFrame(capture, 'microphone', 0, filled(0.25), 1_600)
    noteBrokerFrame(capture, 'microphone', 1_600, filled(0.5), 1_600)
    noteBrokerFrame(capture, 'microphone', 3_200, filled(0.75), 1_600)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 0, 100))
    noteBrokerFinal(capture, coveredFinal(capture, 2, 200, 300))
    const kept = uncoveredBrokerSamples(capture)
    expect(kept).toHaveLength(1)
    expect(Array.from(kept[0] ?? [])).toEqual(Array.from(filled(0.5)))
    releaseBrokerPcm(capture)
  })

  it('replays the uncovered head and tail when a final covers the middle of one frame', () => {
    const capture = '77777777-7777-4777-8777-777777777777'
    const audio = new Float32Array(4_800)
    audio.fill(0.25, 0, 1_600)
    audio.fill(0.5, 1_600, 3_200)
    audio.fill(0.75, 3_200, 4_800)
    noteBrokerFrame(capture, 'microphone', 0, audio, audio.length)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 100, 200))
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue).toHaveLength(2)
    expect(queue.every((job) => job.speaker === 'you' && job.audio.length === 1_600)).toBe(true)
    expect(Array.from(queue[0]?.audio ?? [])).toEqual(Array.from(filled(0.25)))
    expect(Array.from(queue[1]?.audio ?? [])).toEqual(Array.from(filled(0.75)))
    releaseBrokerPcm(capture)
  })

  it('joins an adjacent tail to the next chunk and keeps the uncovered head apart', () => {
    const capture = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const audio = new Float32Array(4_800)
    audio.fill(0.25, 0, 1_600)
    audio.fill(0.5, 1_600, 3_200)
    audio.fill(0.75, 3_200, 4_800)
    noteBrokerFrame(capture, 'microphone', 0, audio, audio.length)
    noteBrokerFrame(capture, 'microphone', 4_800, filled(0.75, 2), 2)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 100, 200))
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue).toHaveLength(2)
    expect(Array.from(queue[0]?.audio ?? [])).toEqual(Array.from(filled(0.25)))
    expect(queue[1]?.audio.length).toBe(1_602)
    expect(queue[1]?.audio[0]).toBe(0.75)
    expect(queue[1]?.audio[1_601]).toBe(0.75)
    releaseBrokerPcm(capture)
  })

  it('keeps only the uncovered middle when two finals cover the head and tail of one frame', () => {
    const capture = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const audio = new Float32Array(4_800)
    audio.fill(0.25, 0, 1_600)
    audio.fill(0.5, 1_600, 3_200)
    audio.fill(0.75, 3_200, 4_800)
    noteBrokerFrame(capture, 'microphone', 0, audio, audio.length)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 0, 100))
    noteBrokerFinal(capture, coveredFinal(capture, 2, 200, 300))
    const kept = uncoveredBrokerSamples(capture)
    expect(kept).toHaveLength(1)
    expect(Array.from(kept[0] ?? [])).toEqual(Array.from(filled(0.5)))
    releaseBrokerPcm(capture)
  })

  it('starts a new window when the next same-speaker chunk leaves a gap in sample offset', () => {
    const capture = '88888888-8888-4888-8888-888888888888'
    noteBrokerFrame(capture, 'microphone', 0, new Float32Array([0.25]), 1)
    noteBrokerFrame(capture, 'microphone', 100, new Float32Array([0.75]), 1)
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue).toHaveLength(2)
    expect(queue.map((job) => job.speaker)).toEqual(['you', 'you'])
    expect(Array.from(queue[0]?.audio ?? [])).toEqual([0.25])
    expect(Array.from(queue[1]?.audio ?? [])).toEqual([0.75])
    releaseBrokerPcm(capture)
  })

  it('starts a new window when system audio leaves a gap in sample offset', () => {
    const capture = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    noteBrokerFrame(capture, 'system', 0, new Float32Array([0.25]), 1)
    noteBrokerFrame(capture, 'system', 100, new Float32Array([0.75]), 1)
    const queue: Array<{ audio: Float32Array; speaker: 'you' | 'them' }> = []
    retireBrokerForLocalDecode(null, capture, 50, queue)
    expect(queue).toHaveLength(2)
    expect(queue.map((job) => job.speaker)).toEqual(['them', 'them'])
    expect(Array.from(queue[0]?.audio ?? [])).toEqual([0.25])
    expect(Array.from(queue[1]?.audio ?? [])).toEqual([0.75])
    releaseBrokerPcm(capture)
  })

  it('drops a covered system utterance after a gap and keeps the other track', () => {
    const capture = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    noteBrokerFrame(capture, 'system', 0, filled(0.25), 1_600)
    noteBrokerFrame(capture, 'system', 1_600, filled(0.5), 1_600)
    noteBrokerFrame(capture, 'system', 3_200, filled(0.75), 1_600)
    noteBrokerFrame(capture, 'microphone', 3_200, filled(0.125), 1_600)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 0, 100, 'system'))
    noteBrokerFinal(capture, coveredFinal(capture, 2, 200, 300, 'system'))
    const kept = uncoveredBrokerSamples(capture)
    expect(kept).toHaveLength(2)
    expect(Array.from(kept[0] ?? [])).toEqual(Array.from(filled(0.5)))
    expect(Array.from(kept[1] ?? [])).toEqual(Array.from(filled(0.125)))
    releaseBrokerPcm(capture)
  })

  it('drops a covered tail when the final starts after the chunk begins', () => {
    const capture = '99999999-9999-4999-8999-999999999999'
    const audio = new Float32Array(4_800)
    audio.fill(0.25, 0, 3_200)
    audio.fill(0.75, 3_200, 4_800)
    noteBrokerFrame(capture, 'microphone', 0, audio, audio.length)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 200, 300))
    const kept = uncoveredBrokerSamples(capture)
    expect(kept).toHaveLength(1)
    expect(kept[0]?.length).toBe(3_200)
    expect(kept[0]?.[0]).toBe(0.25)
    expect(kept[0]?.[3_199]).toBe(0.25)
    releaseBrokerPcm(capture)
  })

  it('drops covered samples from a frame that arrives after the final', () => {
    const capture = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    noteBrokerFinal(capture, coveredFinal(capture, 1, 100, 200))
    const audio = new Float32Array(4_800)
    audio.fill(0.25, 0, 1_600)
    audio.fill(0.5, 1_600, 3_200)
    audio.fill(0.75, 3_200, 4_800)
    noteBrokerFrame(capture, 'microphone', 0, audio, audio.length)
    const kept = uncoveredBrokerSamples(capture)
    expect(kept.map((part) => part.length)).toEqual([1_600, 1_600])
    expect(kept[0]?.[0]).toBe(0.25)
    expect(kept[1]?.[0]).toBe(0.75)
    expect(kept[1]?.[1_599]).toBe(0.75)
    releaseBrokerPcm(capture)
  })

  it('clears two abutting finals that together cover one buffer', () => {
    const capture = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    noteBrokerFrame(capture, 'microphone', 0, filled(0.25), 1_600)
    noteBrokerFrame(capture, 'microphone', 1_600, filled(0.5), 1_600)
    noteBrokerFinal(capture, coveredFinal(capture, 1, 0, 100))
    noteBrokerFinal(capture, coveredFinal(capture, 2, 100, 200))
    expect(uncoveredBrokerSamples(capture)).toEqual([])
    releaseBrokerPcm(capture)
  })

  it('ignores a frame that is not a safe sample range', () => {
    const capture = '44444444-4444-4444-8444-444444444444'
    const one = new Float32Array([0.25])
    noteBrokerFrame('', 'microphone', 0, one, 1)
    noteBrokerFrame(capture, 'microphone', -1, one, 1)
    noteBrokerFrame(capture, 'microphone', 0, one, 0)
    noteBrokerFrame(capture, 'microphone', 1.5, one, 1)
    noteBrokerFrame(capture, 'microphone', 0, one, 2)
    expect(uncoveredBrokerSamples('')).toEqual([])
    expect(uncoveredBrokerSamples(capture)).toEqual([])
    releaseBrokerPcm(capture)
  })
})

describe('broker hand-off from the extracted listen transport', () => {
  const capture = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

  afterEach(() => {
    releaseBrokerPcm(capture)
    delete (globalThis as { window?: unknown }).window
  })

  it('drops held reconnect audio, then copies uncovered frames before cancel', async () => {
    const queue: Array<{ speaker: string; audio: Float32Array; partial?: boolean }> = [
      { speaker: 'you', audio: Float32Array.from([0.5]), partial: false }
    ]
    const themDegradedRef = { current: null as { note?: string } | null }
    cloudHold(themDegradedRef).add('you')
    noteBrokerFrame(capture, 'microphone', 0, Float32Array.from([0.25]), 1)
    let copiedBeforeCancel = false
    const cancel = vi.fn(() => {
      copiedBeforeCancel = queue.some((job) => job.audio[0] === 0.25)
    })
    const dispose = vi.fn()
    const host: Record<string, unknown> = {
      queue: { current: queue },
      themDegradedRef,
      cloudSpeechControllerRef: { current: { cancel, dispose } },
      cloudCaptureIdRef: { current: capture },
      activeBrokerSpeechRef: { current: { transport: 'broker-v1' } },
      brokerConsentRef: { current: { disclosureVersion: 'cloud-speech-v1' } },
      engineRef: { current: 'cloud' as const },
      enterpriseLiveRef: { current: undefined },
      sessionStartedAtRef: { current: 50 },
      captureMonotonicStartRef: { current: 0 },
      cloudSttUnsubRef: { current: null },
      cloudSttFinalizingRef: { current: false },
      cloudSttPushesRef: { current: new Map() },
      cloudSegmentLinesRef: { current: new Map() },
      startBrokerSessionRef: { current: null },
      resumeBrokerSessionRef: { current: null },
      captureStateFailureRef: { current: null },
      brokerStopCallbacksRef: { current: [] },
      asrLanguageRef: { current: 'en' },
      channels: { current: {} },
      parakeetFailures: { current: 0 },
      onFallbackRef: { current: vi.fn() },
      setState: vi.fn(),
      setReadyNow: vi.fn(),
      updateCaptureEngine: vi.fn(() => true),
      captureAdmissionIsOpen: () => true,
      failAdmittedCapture: vi.fn()
    }
    ;(globalThis as { window?: unknown }).window = {
      toto: {
        speechPackState: async () => ({
          packageProfile: { profile: 'full', status: 'verified' }
        }),
        getSettings: async () => ({ localSpeechPack: 'offered' }),
        speechRouteSwitched: async () => true,
        parakeetStatus: async () => {
          throw new Error('model check is not this test')
        },
        cloudSttStop: async () => undefined
      }
    }
    const transport = createListenBrokerTransport(() => host)
    transport.onDevice.begin()
    transport.onDevice.established()
    transport.onDevice.attempt('TRANSPORT', 4, () => undefined)
    for (let i = 0; i < 40; i += 1) await Promise.resolve()
    expect(queue.some((job) => job.audio[0] === 0.5)).toBe(false)
    expect(queue.map((job) => job.audio[0])).toEqual([0.25])
    expect(copiedBeforeCancel).toBe(true)
    expect(dispose).toHaveBeenCalled()
    expect(host.engineRef).toMatchObject({ current: 'parakeet' })
  })
})
