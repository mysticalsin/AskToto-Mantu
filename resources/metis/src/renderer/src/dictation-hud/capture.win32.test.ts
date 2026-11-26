import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudEvent } from '@shared/dictation-hud'
import { DICTATION_DEVICE_SETTLE_MS, HudCapture, captureDeviceRoleStale } from './capture'

/**
 * Windows dictation capture with a mocked platform. No real device is opened.
 * Exact processing constraints are what a stereo headset rejects; a warm graph must follow the OS default.
 */

interface FakeTrack {
  readyState: 'live' | 'ended'
  stopped: boolean
  settings: { deviceId?: string; groupId?: string }
  stop(): void
  addEventListener(): void
  getSettings(): { deviceId?: string; groupId?: string }
}

interface FakeContext {
  state: string
  closed: boolean
  destination: Record<string, never>
  audioWorklet: { addModule(): Promise<void> }
  resume(): Promise<void>
  close(): Promise<void>
  createMediaStreamSource(): { connect(): void; disconnect(): void }
  createGain(): { gain: { value: number }; connect(): void; disconnect(): void }
}

function exactProcessing(audio: boolean | MediaTrackConstraints | undefined): boolean {
  return (
    typeof audio === 'object' &&
    (audio.channelCount === 1 || audio.echoCancellation === true || audio.noiseSuppression === true)
  )
}

function install(options: {
  platform: string
  rejectExact?: boolean
  devices?: () => Promise<Array<{ kind: string; deviceId: string; groupId: string }>>
}) {
  const tracks: FakeTrack[] = []
  const contexts: FakeContext[] = []
  const calls: MediaStreamConstraints[] = []
  const deviceListeners = new Set<() => void>()
  const devices = options.devices ?? (async () => [])
  const track = (settings: { deviceId?: string; groupId?: string }): FakeTrack => {
    const row: FakeTrack = {
      readyState: 'live',
      stopped: false,
      settings,
      stop() {
        this.stopped = true
        this.readyState = 'ended'
      },
      addEventListener() {},
      getSettings() {
        return this.settings
      }
    }
    tracks.push(row)
    return row
  }
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:dictation-worklet' }))
  vi.stubGlobal('Blob', class {})
  vi.stubGlobal('navigator', {
    platform: options.platform,
    mediaDevices: {
      getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
        calls.push(constraints)
        const audio = constraints.audio
        if (options.rejectExact && exactProcessing(audio === true ? undefined : audio)) {
          throw new DOMException('stereo headset', 'OverconstrainedError')
        }
        const live = track({ deviceId: 'mic-built-in', groupId: 'g-built-in' })
        return { getAudioTracks: () => [live], getTracks: () => [live] }
      }),
      enumerateDevices: vi.fn(() => devices()),
      addEventListener: (_type: string, listener: EventListener) => {
        deviceListeners.add(listener as () => void)
      },
      removeEventListener: (_type: string, listener: EventListener) => {
        deviceListeners.delete(listener as () => void)
      }
    }
  })
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running'
      closed = false
      destination = {}
      audioWorklet = { addModule: async () => undefined }
      resume = async () => undefined
      close = async () => {
        this.closed = true
        this.state = 'closed'
      }
      createMediaStreamSource = () => ({ connect: () => undefined, disconnect: () => undefined })
      createGain = () => ({ gain: { value: 1 }, connect: () => undefined, disconnect: () => undefined })
      constructor() {
        contexts.push(this)
      }
    }
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      port = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        postMessage(data: unknown) {
          if (data === 'flush') this.onmessage?.({ data: { type: 'flushed' } } as MessageEvent)
        }
      }
      connect() {}
      disconnect() {}
    }
  )
  const events: DictationHudEvent[] = []
  const capture = new HudCapture({ send: (event) => events.push(event), onLevel: () => undefined })
  return {
    tracks,
    contexts,
    calls,
    events,
    capture,
    fireDeviceChange() {
      for (const listener of deviceListeners) listener()
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Windows dictation microphone', () => {
  it('opens when a stereo hands-free device rejects exact processing constraints', async () => {
    const world = install({ platform: 'Win32', rejectExact: true })
    await world.capture.open('turn-1', 10_000, 0)

    expect(world.events).toContainEqual({ type: 'opened', turnId: 'turn-1', warm: false })
    expect(world.calls).toEqual([
      {
        audio: {
          autoGainControl: { ideal: true },
          channelCount: { ideal: 1 },
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true }
        }
      }
    ])
    world.capture.release()
  })

  it('keeps exact processing constraints on macOS', async () => {
    const world = install({ platform: 'MacIntel' })
    await world.capture.open('turn-1', 10_000, 0)

    expect(world.calls[0]).toEqual({
      audio: { autoGainControl: true, channelCount: 1, echoCancellation: true, noiseSuppression: true }
    })
    world.capture.release()
  })

  it('drops a suspended warm graph before opening the microphone again', async () => {
    vi.useFakeTimers()
    const world = install({ platform: 'Win32' })
    await world.capture.open('turn-1', 10_000, 60_000)
    const sealing = world.capture.seal('turn-1')
    await sealing
    world.contexts[0]!.state = 'suspended'

    await world.capture.open('turn-2', 10_000, 0)

    expect(world.tracks[0]!.stopped).toBe(true)
    expect(world.contexts[0]!.closed).toBe(true)
    expect(world.calls).toHaveLength(2)
    world.capture.release()
  })

  it('releases a warm microphone after the OS default moves to another device', async () => {
    vi.useFakeTimers()
    let inputs = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'g-built-in' },
      { kind: 'audioinput', deviceId: 'communications', groupId: 'g-built-in' },
      { kind: 'audioinput', deviceId: 'mic-built-in', groupId: 'g-built-in' }
    ]
    const world = install({ platform: 'Win32', devices: async () => inputs })
    await world.capture.open('turn-1', 10_000, 60_000)
    await world.capture.seal('turn-1')
    world.fireDeviceChange()
    await vi.advanceTimersByTimeAsync(DICTATION_DEVICE_SETTLE_MS)

    expect(world.tracks[0]!.stopped).toBe(false)

    inputs = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'communications', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'mic-built-in', groupId: 'g-built-in' },
      { kind: 'audioinput', deviceId: 'mic-headset', groupId: 'g-headset' }
    ]
    world.fireDeviceChange()
    await vi.advanceTimersByTimeAsync(DICTATION_DEVICE_SETTLE_MS)

    expect(world.tracks[0]!.stopped).toBe(true)
    await world.capture.open('turn-2', 10_000, 0)
    expect(world.calls).toHaveLength(2)
    world.capture.release()
  })

  it('keeps the open turn when a device change arrives while dictation is live', async () => {
    vi.useFakeTimers()
    const inputs = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'communications', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'mic-headset', groupId: 'g-headset' }
    ]
    const world = install({ platform: 'Win32', devices: async () => inputs })
    await world.capture.open('turn-1', 10_000, 0)
    world.fireDeviceChange()
    await vi.advanceTimersByTimeAsync(DICTATION_DEVICE_SETTLE_MS)

    expect(world.tracks[0]!.stopped).toBe(false)
    expect(world.events.some((event) => event.type === 'failed')).toBe(false)
    world.capture.release()
  })

  it('drops the parked microphone after a device change that arrived during the turn', async () => {
    vi.useFakeTimers()
    const inputs = [
      { kind: 'audioinput', deviceId: 'default', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'communications', groupId: 'g-headset' },
      { kind: 'audioinput', deviceId: 'mic-built-in', groupId: 'g-built-in' },
      { kind: 'audioinput', deviceId: 'mic-headset', groupId: 'g-headset' }
    ]
    const world = install({ platform: 'Win32', devices: async () => inputs })
    await world.capture.open('turn-1', 10_000, 60_000)
    world.fireDeviceChange()
    await vi.advanceTimersByTimeAsync(DICTATION_DEVICE_SETTLE_MS)

    expect(world.tracks[0]!.stopped).toBe(false)

    await world.capture.seal('turn-1')
    await vi.advanceTimersByTimeAsync(0)

    expect(world.tracks[0]!.stopped).toBe(true)
    expect(world.events.some((event) => event.type === 'failed')).toBe(false)
    world.capture.release()
  })

  it('keeps the warm microphone when device enumeration fails', async () => {
    vi.useFakeTimers()
    const world = install({
      platform: 'Win32',
      devices: async () => {
        throw new Error('devices unavailable')
      }
    })
    await world.capture.open('turn-1', 10_000, 60_000)
    await world.capture.seal('turn-1')
    world.fireDeviceChange()
    await vi.advanceTimersByTimeAsync(DICTATION_DEVICE_SETTLE_MS)

    expect(world.tracks[0]!.stopped).toBe(false)
    world.capture.release()
  })
})

describe('captureDeviceRoleStale', () => {
  const builtIn = { deviceId: 'mic-built-in', groupId: 'g-built-in' }

  it('stays while communications still names the open device', () => {
    expect(
      captureDeviceRoleStale(builtIn, [
        { deviceId: 'default', groupId: 'g-headset' },
        { deviceId: 'communications', groupId: 'g-built-in' },
        builtIn
      ])
    ).toBe(false)
  })

  it('is stale when both roles move and when the opened id disappears', () => {
    expect(
      captureDeviceRoleStale(builtIn, [
        { deviceId: 'default', groupId: 'g-headset' },
        { deviceId: 'communications', groupId: 'g-headset' },
        builtIn
      ])
    ).toBe(true)
    expect(
      captureDeviceRoleStale(builtIn, [
        { deviceId: 'default', groupId: 'g-headset' },
        { deviceId: 'mic-headset', groupId: 'g-headset' }
      ])
    ).toBe(true)
    expect(
      captureDeviceRoleStale(
        { deviceId: 'default', groupId: 'g-built-in' },
        [{ deviceId: 'default', groupId: 'g-headset' }]
      )
    ).toBe(true)
  })

  it('stays when the track, the list, or the role cannot be compared', () => {
    expect(captureDeviceRoleStale({}, [builtIn])).toBe(false)
    expect(captureDeviceRoleStale(builtIn, [])).toBe(false)
    expect(captureDeviceRoleStale(builtIn, [builtIn])).toBe(false)
    expect(
      captureDeviceRoleStale(
        { deviceId: 'default', groupId: 'g-built-in' },
        [{ deviceId: 'default', groupId: 'g-built-in' }]
      )
    ).toBe(false)
    expect(captureDeviceRoleStale({ deviceId: 'mic-built-in' }, [builtIn])).toBe(false)
  })
})
