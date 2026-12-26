import { describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import type { DictationCaptureSink } from '../dictation'
import { createDictationCaptureHost, type HudPort } from './capture-host'

const RATE = 16_000
const FRAME = 1_600
const TURN = 'turn-1'

function setup(preDecode: boolean, transcribe: (pcm: Float32Array) => Promise<string>) {
  const sent: DictationHudCommand[] = []
  let listener: ((event: DictationHudEvent) => void) | null = null
  const hud: HudPort = {
    ready: () => true,
    send: (command) => void sent.push(command),
    show: () => undefined,
    hide: () => undefined,
    onEvent: (cb) => {
      listener = cb
      return () => {
        listener = null
      }
    },
    dispose: () => undefined
  }
  const sink: DictationCaptureSink = {
    capturing: vi.fn(),
    failed: vi.fn(),
    transcript: vi.fn(),
    nothing: vi.fn(),
    abandon: vi.fn()
  }
  const transcribeMock = vi.fn(transcribe)
  const deps = {
    hud,
    transcribe: transcribeMock,
    micAccess: async (): Promise<'granted' | 'denied'> => 'granted',
    micGranted: () => true,
    escape: { register: () => true, unregister: () => undefined },
    focus: { current: () => 'editor', onChange: () => () => undefined },
    now: () => Date.now(),
    preDecode
  }
  const host = createDictationCaptureHost(deps)
  host.attach(sink)
  return {
    host,
    sink,
    transcribe: transcribeMock,
    emit: (event: DictationHudEvent) => listener?.(event)
  }
}

async function open(t: ReturnType<typeof setup>, turnId = TURN): Promise<void> {
  t.host.begin({ turnId, maxMs: 15_000 })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  t.emit({ type: 'opened', turnId, warm: false })
}

function feed(t: ReturnType<typeof setup>, samples: number, value: number, seq: number, turnId = TURN): number {
  let left = samples
  let next = seq
  while (left > 0) {
    const n = Math.min(FRAME, left)
    t.emit({ type: 'frame', turnId, sequence: next, samples: new Float32Array(n).fill(value) })
    left -= n
    next += 1
  }
  return next
}

/** 2.5s speech, 0.8s quiet, 2.5s speech, 0.8s quiet, then speech through 12s. */
function feedTwoPauses(t: ReturnType<typeof setup>): number {
  let seq = 0
  let used = 0
  const blocks: Array<[number, number]> = [
    [Math.round(2.5 * RATE), 0.05],
    [Math.round(0.8 * RATE), 0],
    [Math.round(2.5 * RATE), 0.05],
    [Math.round(0.8 * RATE), 0]
  ]
  for (const [samples, value] of blocks) {
    seq = feed(t, samples, value, seq)
    used += samples
  }
  return feed(t, 12 * RATE - used, 0.05, seq)
}

function counted(seq: number): number {
  return seq * FRAME
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

describe('dictation pre-decode while the key is held', () => {
  it('sends two segment requests during a 12s hold and only the tail at key-up', async () => {
    const lengths: number[] = []
    const words = ['alpha', 'beta', 'gamma']
    const t = setup(true, async (pcm) => {
      lengths.push(pcm.length)
      return words[lengths.length - 1] ?? 'extra'
    })
    await open(t)
    const seq = feedTwoPauses(t)
    const total = counted(seq)
    expect(total).toBe(12 * RATE)
    expect(lengths).toHaveLength(2)
    t.host.end({ turnId: TURN, cancelled: false })
    t.emit({ type: 'sealed', turnId: TURN, frameCount: seq })
    await flush()
    expect(lengths).toHaveLength(3)
    expect(lengths.reduce((sum, n) => sum + n, 0)).toBe(total)
    expect(lengths[2]).toBeLessThan(total)
    expect(t.sink.transcript).toHaveBeenCalledWith(TURN, 'alpha beta gamma')
  })

  it('discards pre-decoded segments when the turn is cancelled or replaced', async () => {
    const pending: Array<(text: string) => void> = []
    const lengths: number[] = []
    let label = 'old'
    const t = setup(true, (pcm) => {
      lengths.push(pcm.length)
      if (label === 'old') {
        return new Promise<string>((resolve) => {
          pending.push(resolve)
        })
      }
      return Promise.resolve('fresh words')
    })
    await open(t)
    feedTwoPauses(t)
    expect(lengths).toHaveLength(2)
    t.host.end({ turnId: TURN, cancelled: true })
    for (const resolve of pending) resolve('stale words')
    await flush()
    expect(t.sink.transcript).not.toHaveBeenCalled()

    label = 'new'
    await open(t, 'turn-2')
    t.emit({ type: 'frame', turnId: 'turn-2', sequence: 0, samples: new Float32Array(4096).fill(0.2) })
    t.host.end({ turnId: 'turn-2', cancelled: false })
    t.emit({ type: 'sealed', turnId: 'turn-2', frameCount: 1 })
    await flush()
    expect(t.sink.transcript).toHaveBeenCalledTimes(1)
    expect(t.sink.transcript).toHaveBeenCalledWith('turn-2', 'fresh words')
  })

  it('keeps one whole-utterance decode when pre-decode is off, even if the audio has pauses', async () => {
    const lengths: number[] = []
    const t = setup(false, async (pcm) => {
      lengths.push(pcm.length)
      return 'whole'
    })
    await open(t)
    const seq = feedTwoPauses(t)
    expect(lengths).toHaveLength(0)
    t.host.end({ turnId: TURN, cancelled: false })
    t.emit({ type: 'sealed', turnId: TURN, frameCount: seq })
    await flush()
    expect(lengths).toEqual([12 * RATE])
    expect(t.sink.transcript).toHaveBeenCalledWith(TURN, 'whole')
  })

  it('fails the turn when a background segment rejects and does not deliver a later tail', async () => {
    let calls = 0
    const t = setup(true, async () => {
      calls += 1
      if (calls <= 2) throw new Error('segment failed')
      return 'should not deliver'
    })
    await open(t)
    const seq = feedTwoPauses(t)
    expect(calls).toBe(2)
    t.host.end({ turnId: TURN, cancelled: false })
    t.emit({ type: 'sealed', turnId: TURN, frameCount: seq })
    await flush()
    expect(t.sink.transcript).not.toHaveBeenCalled()
    expect(t.sink.nothing).toHaveBeenCalledWith(TURN, 'recognition_unavailable')
    expect(calls).toBe(2)
  })
})
