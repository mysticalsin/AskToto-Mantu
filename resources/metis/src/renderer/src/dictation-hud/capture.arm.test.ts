import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudEvent } from '@shared/dictation-hud'
import { HudCapture } from './capture'

/**
 * The early arm: the HUD starts opening the microphone when the dictation key goes down, so the hold's confirmation
 * delay overlaps the driver's own. Each way the arm can end (released early, a turn taking it over, the safety expiry)
 * must close the microphone exactly once, including when the microphone is still opening at that moment.
 */
interface FakeTrack {
  readyState: 'live' | 'ended'
  stopped: boolean
  stop(): void
  addEventListener(): void
}

function world() {
  const tracks: FakeTrack[] = []
  const gum: Array<() => void> = []
  const closed: number[] = []
  const track = (): FakeTrack => {
    const t: FakeTrack = {
      readyState: 'live',
      stopped: false,
      stop() {
        this.stopped = true
        this.readyState = 'ended'
      },
      addEventListener: () => undefined
    }
    tracks.push(t)
    return t
  }
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:worklet' }))
  vi.stubGlobal('Blob', class {})
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () =>
        new Promise((resolve) => {
          gum.push(() => {
            const t = track()
            resolve({ getAudioTracks: () => [t], getTracks: () => [t] })
          })
        })
    }
  })
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running'
      destination = {}
      audioWorklet = { addModule: async () => undefined }
      resume = async () => undefined
      createMediaStreamSource = () => ({ connect: () => undefined, disconnect: () => undefined })
      createGain = () => ({ gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined })
      close = async () => void closed.push(1)
    }
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = { onmessage: null as unknown, postMessage: () => undefined }
      connect = () => undefined
      disconnect = () => undefined
    }
  )
  return { tracks, gum, closed }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

describe('HudCapture early arm', () => {
  let w: ReturnType<typeof world>
  let events: DictationHudEvent[]
  let capture: HudCapture
  beforeEach(() => {
    vi.useFakeTimers()
    w = world()
    events = []
    capture = new HudCapture({ send: (e) => void events.push(e), onLevel: () => undefined })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('arm opens the microphone with no turn and no event', async () => {
    capture.arm()
    expect(w.gum).toHaveLength(1)
    w.gum[0]()
    await settle()
    expect(w.tracks[0].stopped).toBe(false)
    expect(events).toEqual([])
  })

  it('the turn that follows finds the microphone already open and does not open it again', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    const opened = capture.open('t1', 15_000, 0)
    await settle()
    await opened
    expect(w.gum).toHaveLength(1)
    expect(events).toEqual([{ type: 'opened', turnId: 't1', warm: true }])
  })

  it('a turn that arrives while the arm is still opening shares that one open', async () => {
    capture.arm()
    const opened = capture.open('t1', 15_000, 0)
    expect(w.gum).toHaveLength(1)
    w.gum[0]()
    await settle()
    await opened
    expect(w.tracks[0].stopped).toBe(false)
    expect(events).toEqual([{ type: 'opened', turnId: 't1', warm: false }])
  })

  it('disarm after the microphone is live closes it', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    capture.disarm()
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('disarm while the microphone is still opening closes it as soon as it is live (no stranded open microphone)', async () => {
    capture.arm()
    capture.disarm()
    w.gum[0]()
    await settle()
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('arm then disarm then a new arm: the late first open does not close the second arm', async () => {
    capture.arm()
    capture.disarm()
    capture.arm()
    expect(w.gum).toHaveLength(1)
    w.gum[0]()
    await settle()
    expect(w.tracks[0].stopped).toBe(false)
    capture.disarm()
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('disarm keeps a warm microphone warm instead of closing it', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    // a prior turn left the warm hold on
    const opened = capture.open('t1', 15_000, 8_000)
    await settle()
    await opened
    const sealed = capture.seal('t1')
    await vi.advanceTimersByTimeAsync(300)
    await sealed
    capture.arm()
    capture.disarm()
    expect(w.tracks[0].stopped).toBe(false)
    vi.advanceTimersByTime(8_001)
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('a second arm while armed renews the expiry: a press still pending is not dropped at two seconds', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    vi.advanceTimersByTime(1_500)
    capture.arm()
    vi.advanceTimersByTime(1_500)
    expect(w.tracks[0].stopped).toBe(false)
    expect(w.gum).toHaveLength(1)
    vi.advanceTimersByTime(1_000)
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('an arm no turn ever claims closes itself', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    vi.advanceTimersByTime(2_500)
    expect(w.tracks[0].stopped).toBe(true)
  })

  it('a failed open during the arm is silent, and the turn then reports its own failure', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: () => Promise.reject(Object.assign(new Error('x'), { name: 'NotAllowedError' })) }
    })
    capture = new HudCapture({ send: (e) => void events.push(e), onLevel: () => undefined })
    capture.arm()
    await settle()
    expect(events).toEqual([])
    await capture.open('t2', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 't2', reason: 'denied' }])
  })

  it('release closes an arm and ends its expiry', async () => {
    capture.arm()
    w.gum[0]()
    await settle()
    capture.release()
    expect(w.tracks[0].stopped).toBe(true)
  })
})
