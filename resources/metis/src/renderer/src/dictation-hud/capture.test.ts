import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudEvent } from '@shared/dictation-hud'
import { HudCapture } from './capture'

/**
 * A hold that dies while the audio graph is still being built (resume, the worklet module, wiring) must drop the
 * AudioContext it already constructed. The successful hold is the control: seal still flushes the tail and then
 * closes, and release still closes at once.
 */
interface FakeTrack {
  readyState: 'live' | 'ended'
  stopped: boolean
  stop(): void
  addEventListener(): void
}

interface FakeContext {
  closed: boolean
}

interface Harness {
  tracks: FakeTrack[]
  contexts: FakeContext[]
  order: string[]
  flushes: number
  unhandled: unknown[]
}

const behavior = {
  resume: async (): Promise<void> => undefined,
  addModule: async (): Promise<void> => undefined,
  closeRejects: false,
  closeHangs: false,
  closeThrows: false,
  contextThrows: false,
  sourceThrows: false,
  connectThrows: false,
  listenerThrows: false,
  nodeThrows: false,
  audioTracks: 1,
  extraTracks: 1,
  gumError: null as Error | null
}

function resetBehavior(): void {
  behavior.resume = async () => undefined
  behavior.addModule = async () => undefined
  behavior.closeRejects = false
  behavior.closeHangs = false
  behavior.closeThrows = false
  behavior.contextThrows = false
  behavior.sourceThrows = false
  behavior.connectThrows = false
  behavior.listenerThrows = false
  behavior.nodeThrows = false
  behavior.audioTracks = 1
  behavior.extraTracks = 1
  behavior.gumError = null
}

function install(): Harness {
  const tracks: FakeTrack[] = []
  const contexts: FakeContext[] = []
  const order: string[] = []
  const harness: Harness = { tracks, contexts, order, flushes: 0, unhandled: [] }
  const makeTrack = (): FakeTrack => {
    const track: FakeTrack = {
      readyState: 'live',
      stopped: false,
      stop() {
        this.stopped = true
        this.readyState = 'ended'
        order.push('stop')
      },
      addEventListener() {
        if (behavior.listenerThrows) throw new Error('listener-failed')
      }
    }
    tracks.push(track)
    return track
  }
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:worklet', revokeObjectURL: () => undefined })
  vi.stubGlobal('Blob', class Blob {})
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () => {
        if (behavior.gumError) return Promise.reject(behavior.gumError)
        const audio = Array.from({ length: behavior.audioTracks }, () => makeTrack())
        const extra = Array.from({ length: behavior.extraTracks }, () => makeTrack())
        return Promise.resolve({
          getAudioTracks: () => audio,
          getTracks: () => [...audio, ...extra]
        })
      }
    }
  })
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running'
      destination = {}
      closed = false
      audioWorklet = { addModule: (): Promise<void> => behavior.addModule() }
      resume = (): Promise<void> => behavior.resume()
      createMediaStreamSource = (): { connect(): void; disconnect(): void } => {
        if (behavior.sourceThrows) throw new Error('wire-failed')
        return {
          connect() {
            if (behavior.connectThrows) throw new Error('connect-failed')
          },
          disconnect() {}
        }
      }
      createGain = (): { gain: { value: number }; connect(): void; disconnect(): void } => ({
        gain: { value: 0 },
        connect() {},
        disconnect() {}
      })
      constructor() {
        if (behavior.contextThrows) throw new Error('no-output')
        contexts.push(this)
      }
      close(): Promise<void> {
        if (behavior.closeThrows) throw new Error('close-threw')
        this.closed = true
        order.push('close')
        if (behavior.closeHangs) return new Promise(() => undefined)
        return behavior.closeRejects ? Promise.reject(new Error('close-failed')) : Promise.resolve()
      }
    }
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage: (data: unknown): void => {
          if (data !== 'flush') return
          harness.flushes += 1
          this.port.onmessage?.({ data: { type: 'flushed' } })
        }
      }
      constructor() {
        if (behavior.nodeThrows) throw new Error('worklet-unsupported')
      }
      connect(): void {}
      disconnect(): void {}
    }
  )
  return harness
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

const named = (name: string): Error => Object.assign(new Error(name), { name })

describe('HudCapture graph lifetime', () => {
  let h: Harness
  let events: DictationHudEvent[]
  let capture: HudCapture
  const onUnhandled = (reason: unknown): void => {
    h.unhandled.push(reason)
  }

  beforeEach(() => {
    resetBehavior()
    h = install()
    events = []
    capture = new HudCapture({ send: (event) => void events.push(event), onLevel: () => undefined })
    process.on('unhandledRejection', onUnhandled)
  })

  afterEach(() => {
    capture.release()
    process.off('unhandledRejection', onUnhandled)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a Windows addModule rejection closes the context before every track stops', async () => {
    ;(navigator as { platform: string }).platform = 'Win32'
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    await capture.open('turn-win', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-win', reason: 'denied' }])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('addModule rejects: the context is closed before every track is stopped', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    await expect(capture.open('turn-1', 15_000, 0)).resolves.toBeUndefined()
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'denied' }])
    expect(h.contexts).toHaveLength(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.length).toBeGreaterThan(1)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('a macOS addModule rejection closes the context before every track stops', async () => {
    ;(navigator as { platform: string }).platform = 'MacIntel'
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    await capture.open('turn-mac', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-mac', reason: 'denied' }])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('resume rejects: the context is closed and the worklet is never added', async () => {
    let added = 0
    behavior.addModule = async () => {
      added += 1
    }
    behavior.resume = () => Promise.reject(named('NotReadableError'))
    await capture.open('turn-1', 15_000, 0)
    expect(added).toBe(0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'busy' }])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
  })

  it('a close() rejection still stops every track and keeps the original failure', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    behavior.closeRejects = true
    await capture.open('turn-1', 15_000, 0)
    await settle()
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'denied' }])
    expect(h.unhandled).toEqual([])
  })

  it('a failed arm stays silent to main and still closes the context', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    capture.arm()
    await settle()
    expect(events).toEqual([])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order[0]).toBe('close')
  })

  it('a non-Error rejection from addModule still closes the context', async () => {
    behavior.addModule = () => Promise.reject('worklet-down')
    await capture.open('turn-1', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'unavailable' }])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
  })

  it('the next hold after a failed build uses a new context and leaves the first one closed', async () => {
    let attempt = 0
    behavior.addModule = () => {
      attempt += 1
      return attempt === 1 ? Promise.reject(named('NotAllowedError')) : Promise.resolve()
    }
    await capture.open('turn-1', 15_000, 0)
    await capture.open('turn-2', 15_000, 0)
    expect(h.contexts).toHaveLength(2)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.contexts[1]?.closed).toBe(false)
    expect(h.tracks.filter((track) => track.stopped)).toHaveLength(2)
    expect(h.tracks.filter((track) => !track.stopped)).toHaveLength(2)
    expect(events).toEqual([
      { type: 'failed', turnId: 'turn-1', reason: 'denied' },
      { type: 'opened', turnId: 'turn-2', warm: false }
    ])
  })

  it('a successful hold is unchanged: seal flushes the tail and then closes', async () => {
    await capture.open('turn-1', 15_000, 0)
    expect(events).toEqual([{ type: 'opened', turnId: 'turn-1', warm: false }])
    expect(h.contexts[0]?.closed).toBe(false)
    expect(h.tracks.every((track) => track.stopped)).toBe(false)
    await capture.seal('turn-1')
    expect(h.flushes).toBe(1)
    expect(events).toEqual([
      { type: 'opened', turnId: 'turn-1', warm: false },
      { type: 'sealed', turnId: 'turn-1', frameCount: 0 }
    ])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['stop', 'stop', 'close'])
  })

  it('a warm hold stays open after seal until the warm time, then closes', async () => {
    vi.useFakeTimers()
    await capture.open('turn-1', 15_000, 8_000)
    await capture.seal('turn-1')
    expect(h.flushes).toBe(1)
    expect(h.contexts[0]?.closed).toBe(false)
    expect(h.tracks.every((track) => track.stopped)).toBe(false)
    await vi.advanceTimersByTimeAsync(7_999)
    expect(h.contexts[0]?.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
  })

  it('release closes at once and does not wait for a flush', async () => {
    await capture.open('turn-1', 15_000, 8_000)
    capture.release()
    expect(h.flushes).toBe(0)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(events).toEqual([{ type: 'opened', turnId: 'turn-1', warm: false }])
  })

  it('a getUserMedia rejection never constructs a context', async () => {
    behavior.gumError = named('NotAllowedError')
    await expect(capture.open('turn-1', 15_000, 0)).resolves.toBeUndefined()
    expect(h.contexts).toHaveLength(0)
    expect(h.tracks).toHaveLength(0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'denied' }])
  })

  it('no audio track stops the stream tracks and does not construct a context', async () => {
    behavior.audioTracks = 0
    behavior.extraTracks = 2
    await capture.open('turn-1', 15_000, 0)
    expect(h.contexts).toHaveLength(0)
    expect(h.tracks).toHaveLength(2)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'missing' }])
    expect(h.order).toEqual(['stop', 'stop'])
  })

  it('a throwing AudioContext constructor still stops the tracks', async () => {
    behavior.contextThrows = true
    await capture.open('turn-1', 15_000, 0)
    expect(h.contexts).toHaveLength(0)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'unavailable' }])
  })

  it('a thrown source connect closes the context and stops every track', async () => {
    behavior.connectThrows = true
    await capture.open('turn-1', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'unavailable' }])
    expect(h.contexts).toHaveLength(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('a thrown ended-listener still closes the context before the graph is stored', async () => {
    behavior.listenerThrows = true
    await capture.open('turn-1', 15_000, 0)
    behavior.listenerThrows = false
    await capture.open('turn-2', 15_000, 0)
    expect(events).toEqual([
      { type: 'failed', turnId: 'turn-1', reason: 'unavailable' },
      { type: 'opened', turnId: 'turn-2', warm: false }
    ])
    expect(h.contexts).toHaveLength(2)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.contexts[1]?.closed).toBe(false)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('a thrown source wiring closes the context and stops every track', async () => {
    behavior.sourceThrows = true
    await capture.open('turn-1', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'unavailable' }])
    expect(h.contexts).toHaveLength(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('a cancel during a failing build still closes that context and stays quiet', async () => {
    let rejectModule: ((error: unknown) => void) | null = null
    behavior.addModule = () =>
      new Promise((_resolve, reject) => {
        rejectModule = reject
      })
    const pending = capture.open('turn-1', 15_000, 0)
    for (let i = 0; i < 30 && rejectModule === null; i++) await Promise.resolve()
    expect(h.contexts).toHaveLength(1)
    expect(rejectModule).not.toBeNull()
    capture.cancel('turn-1')
    rejectModule?.(named('NotAllowedError'))
    await pending
    await settle()
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(events).toEqual([])
    expect(h.unhandled).toEqual([])
  })

  it('two opens that share one failing build close that single context', async () => {
    let rejectModule: ((error: unknown) => void) | null = null
    behavior.addModule = () =>
      new Promise((_resolve, reject) => {
        rejectModule = reject
      })
    const first = capture.open('turn-1', 15_000, 0)
    const second = capture.open('turn-2', 15_000, 0)
    for (let i = 0; i < 30 && rejectModule === null; i++) await Promise.resolve()
    expect(rejectModule).not.toBeNull()
    rejectModule?.(named('NotAllowedError'))
    await first
    await second
    await settle()
    expect(h.contexts).toHaveLength(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-2', reason: 'denied' }])
    expect(h.unhandled).toEqual([])
  })

  it('a throwing worklet node closes the context and stops every track', async () => {
    behavior.nodeThrows = true
    await capture.open('turn-1', 15_000, 0)
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'unavailable' }])
    expect(h.contexts).toHaveLength(1)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })

  it('a synchronous close() throw still stops every track and keeps the build failure', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    behavior.closeThrows = true
    await capture.open('turn-1', 15_000, 0)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['stop', 'stop'])
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'denied' }])
    expect(h.unhandled).toEqual([])
  })

  it('a close that never settles still stops every track and keeps the build failure', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    behavior.closeHangs = true
    await capture.open('turn-1', 15_000, 0)
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(events).toEqual([{ type: 'failed', turnId: 'turn-1', reason: 'denied' }])
    expect(h.unhandled).toEqual([])
  })

  it('release after a failed build does not close the context a second time', async () => {
    behavior.addModule = () => Promise.reject(named('NotAllowedError'))
    await capture.open('turn-1', 15_000, 0)
    capture.release()
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.contexts).toHaveLength(1)
    expect(h.unhandled).toEqual([])
  })

  it('release during a failing build still closes that context and stays quiet', async () => {
    let rejectModule: ((error: unknown) => void) | null = null
    behavior.addModule = () =>
      new Promise((_resolve, reject) => {
        rejectModule = reject
      })
    const pending = capture.open('turn-1', 15_000, 0)
    for (let i = 0; i < 30 && rejectModule === null; i++) await Promise.resolve()
    expect(h.contexts).toHaveLength(1)
    capture.release()
    expect(h.contexts[0]?.closed).toBe(false)
    rejectModule?.(named('NotAllowedError'))
    await pending
    await settle()
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(events).toEqual([])
    expect(h.unhandled).toEqual([])
  })

  it('disarm during a failing arm still closes the context and stays silent', async () => {
    let rejectModule: ((error: unknown) => void) | null = null
    behavior.addModule = () =>
      new Promise((_resolve, reject) => {
        rejectModule = reject
      })
    capture.arm()
    for (let i = 0; i < 30 && rejectModule === null; i++) await Promise.resolve()
    expect(h.contexts).toHaveLength(1)
    capture.disarm()
    rejectModule?.(named('NotAllowedError'))
    await settle()
    expect(events).toEqual([])
    expect(h.contexts[0]?.closed).toBe(true)
    expect(h.tracks.every((track) => track.stopped)).toBe(true)
    expect(h.order).toEqual(['close', 'stop', 'stop'])
    expect(h.unhandled).toEqual([])
  })
})
