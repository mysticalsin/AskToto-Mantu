import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ListenMicCapture } from './listen-audio-channels'
import { createListenAudioChannels, type ListenAudioChannelsHost } from './listen-audio-channels'
import {
  createListenAudioRecovery,
  DEVICE_CHANGE_DEBOUNCE_MS,
  pausedMicNeedsRecovery,
  themDeviceChangeAction,
  type ListenAudioRecoveryHost
} from './listen-audio-recovery'
import { MUTE_GRACE_MS } from './track-mute-watch'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('pausedMicNeedsRecovery', () => {
  it('treats a missing, ended, blank, or muted track as needing recovery and keeps a live unmuted track', () => {
    expect(pausedMicNeedsRecovery(null)).toBe(true)
    expect(pausedMicNeedsRecovery([])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'ended' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: '' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'LIVE' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'interrupted' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'live', muted: true }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'ended', muted: true }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'live', muted: true }, { readyState: 'ended' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'live' }])).toBe(false)
    expect(pausedMicNeedsRecovery([{ readyState: 'live', muted: false }])).toBe(false)
    expect(
      pausedMicNeedsRecovery([
        { readyState: 'live', muted: true },
        { readyState: 'live', muted: false }
      ])
    ).toBe(false)
  })
})

function recoveryHost(overrides: Partial<ListenAudioRecoveryHost> = {}): ListenAudioRecoveryHost {
  return {
    currentEpoch: () => 3,
    admissionOpen: (epoch) => epoch === 3,
    wantsSystemAudio: () => false,
    wantsMic: () => true,
    micDeviceId: () => '',
    meetingStartedAt: () => 1_700_000_000_000,
    acquireMic: vi.fn(async () => {
      throw new Error('NotFoundError')
    }),
    acquireLoopback: vi.fn(async () => {
      throw new Error('unused')
    }),
    armAudio: vi.fn(async () => false),
    openChannel: vi.fn(async () => true),
    hasChannel: () => false,
    stopStream: vi.fn(),
    publishMicRecoveryFailure: vi.fn(),
    micRecoverySucceeded: vi.fn(),
    micRecoveryFailed: vi.fn(),
    micRecoveryExhausted: vi.fn(),
    systemRecoverySucceeded: vi.fn(),
    systemRecoveryFailed: vi.fn(),
    isLive: () => true,
    isStopping: () => false,
    isPaused: () => false,
    isListening: () => true,
    scheduleThemProbation: vi.fn(),
    themChannel: () => undefined,
    themHeard: () => false,
    themWindowSeen: () => false,
    setThemWindowSeen: vi.fn(),
    onThemProbationRecycle: vi.fn(),
    themProbationDuration: () => 20_000,
    themDeviceChangeAction,
    retireMicForRecovery: vi.fn(async () => true),
    recoverMicNow: vi.fn(),
    recoverSystemNow: vi.fn(),
    setSystemPermissionNote: vi.fn(),
    getPermissions: vi.fn(async () => ({ screenRecording: 'granted' })),
    deviceChangeTarget: () => new EventTarget(),
    isWindows: () => false,
    ...overrides
  }
}

describe('microphone recovery requested while a paused release is still in flight', () => {
  it.each([
    ['macOS', false],
    ['Windows', true]
  ] as const)('acquires again on %s once Resume lands during that release', async (_platform, windows) => {
    let paused = false
    let finishAcquire!: (mic: ListenMicCapture) => void
    let finishRelease!: () => void
    let releaseEntered!: () => void
    const releaseEnteredPromise = new Promise<void>((resolve) => {
      releaseEntered = resolve
    })
    const release = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRelease = resolve
          releaseEntered()
        })
    )
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    let acquires = 0
    const acquireMic = vi.fn(() => {
      acquires += 1
      if (acquires === 1)
        return new Promise<ListenMicCapture>((done) => {
          finishAcquire = done
        })
      return Promise.resolve({
        stream,
        track: {} as MediaStreamTrack,
        health: {} as ListenMicCapture['health'],
        release: vi.fn(async () => {})
      })
    })
    const host = recoveryHost({
      isPaused: () => paused,
      isWindows: () => windows,
      wantsMic: () => !paused,
      hasChannel: () => false,
      acquireMic: acquireMic as unknown as ListenAudioRecoveryHost['acquireMic']
    })
    const recovery = createListenAudioRecovery(() => host)
    const first = recovery.recoverMic()
    await Promise.resolve()
    expect(acquireMic).toHaveBeenCalledTimes(1)
    paused = true
    finishAcquire({
      stream,
      track: {} as MediaStreamTrack,
      health: {} as ListenMicCapture['health'],
      release
    })
    await releaseEnteredPromise
    expect(acquireMic).toHaveBeenCalledTimes(1)
    paused = false
    const second = recovery.recoverMic()
    finishRelease()
    await first
    await second
    expect(release).toHaveBeenCalledTimes(1)
    expect(acquireMic).toHaveBeenCalledTimes(2)
    expect(host.openChannel).toHaveBeenCalledTimes(1)
    expect(host.micRecoveryFailed).not.toHaveBeenCalled()
    expect(release.mock.invocationCallOrder[0]).toBeLessThan(acquireMic.mock.invocationCallOrder[1] ?? 0)
  })

  it('does not acquire again when Resume never arrives and the release finishes while paused', async () => {
    let paused = false
    let finishAcquire!: (mic: ListenMicCapture) => void
    const release = vi.fn(async () => {})
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    const acquireMic = vi.fn(
      () =>
        new Promise<ListenMicCapture>((done) => {
          finishAcquire = done
        })
    )
    const host = recoveryHost({
      isPaused: () => paused,
      wantsMic: () => !paused,
      acquireMic: acquireMic as unknown as ListenAudioRecoveryHost['acquireMic']
    })
    const recovery = createListenAudioRecovery(() => host)
    const first = recovery.recoverMic()
    await Promise.resolve()
    paused = true
    const mic = {
      stream,
      track: {} as MediaStreamTrack,
      health: {} as ListenMicCapture['health'],
      release
    }
    finishAcquire(mic)
    const second = recovery.recoverMic()
    await first
    await second
    expect(acquireMic).toHaveBeenCalledTimes(1)
    expect(host.openChannel).not.toHaveBeenCalled()
    expect(host.micRecoveryFailed).not.toHaveBeenCalled()
  })

  it('does not replace a microphone the in-flight attempt already opened', async () => {
    let finishAcquire!: (mic: ListenMicCapture) => void
    let open = false
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    const mic = {
      stream,
      track: {} as MediaStreamTrack,
      health: {} as ListenMicCapture['health'],
      release: vi.fn(async () => {})
    }
    let acquires = 0
    const acquireMic = vi.fn(() => {
      acquires += 1
      if (acquires === 1)
        return new Promise<ListenMicCapture>((done) => {
          finishAcquire = done
        })
      return Promise.resolve(mic)
    })
    const host = recoveryHost({
      hasChannel: () => open,
      acquireMic: acquireMic as unknown as ListenAudioRecoveryHost['acquireMic'],
      openChannel: vi.fn(async () => {
        open = true
        return true
      })
    })
    const recovery = createListenAudioRecovery(() => host)
    const first = recovery.recoverMic()
    await Promise.resolve()
    const second = recovery.recoverMic()
    finishAcquire(mic)
    await first
    await second
    expect(acquireMic).toHaveBeenCalledTimes(1)
    expect(host.openChannel).toHaveBeenCalledTimes(1)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
  })

  it('does not report a microphone failure when the refused release rejects after Resume', async () => {
    let paused = false
    let finishAcquire!: (mic: ListenMicCapture) => void
    const release = vi.fn(async () => {
      paused = false
      throw new Error('release failed')
    })
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    let acquires = 0
    const acquireMic = vi.fn(() => {
      acquires += 1
      if (acquires === 1)
        return new Promise<ListenMicCapture>((done) => {
          finishAcquire = done
        })
      return Promise.resolve({
        stream,
        track: {} as MediaStreamTrack,
        health: {} as ListenMicCapture['health'],
        release: vi.fn(async () => {})
      })
    })
    const host = recoveryHost({
      isPaused: () => paused,
      wantsMic: () => !paused,
      acquireMic: acquireMic as unknown as ListenAudioRecoveryHost['acquireMic']
    })
    const recovery = createListenAudioRecovery(() => host)
    const first = recovery.recoverMic()
    await Promise.resolve()
    paused = true
    const followUp = recovery.recoverMic()
    finishAcquire({
      stream,
      track: {} as MediaStreamTrack,
      health: {} as ListenMicCapture['health'],
      release
    })
    await first
    await followUp
    expect(host.micRecoveryFailed).not.toHaveBeenCalled()
    expect(host.publishMicRecoveryFailure).not.toHaveBeenCalled()
    expect(acquireMic).toHaveBeenCalledTimes(2)
    expect(host.openChannel).toHaveBeenCalledTimes(1)
  })
})

type MuteTrack = {
  readyState: string
  kind: 'audio'
  muted: boolean
  stop: ReturnType<typeof vi.fn>
  onended: ((event?: Event) => void) | null
  onmute: (() => void) | null
  onunmute: (() => void) | null
}

function muteTrack(): MuteTrack {
  return {
    readyState: 'live',
    kind: 'audio',
    muted: false,
    stop: vi.fn(),
    onended: null,
    onmute: null,
    onunmute: null
  }
}

function installAudioStubs(): void {
  class Context {
    readonly sampleRate = 16_000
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
  class WorkletNode {
    readonly port = { onmessage: null as ((event: MessageEvent) => void) | null, close: vi.fn(), postMessage: vi.fn() }
    readonly connect = vi.fn()
    readonly disconnect = vi.fn()
  }
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('AudioWorkletNode', WorkletNode)
}

function channelHost(
  paused: () => boolean,
  onUnexpectedTrackEnd: ListenAudioChannelsHost['onUnexpectedTrackEnd']
): ListenAudioChannelsHost {
  return {
    isAdmissionOpen: () => true,
    isLive: () => true,
    isStopping: () => false,
    isPaused: paused,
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
    themWatchdogDelay: () => 1_000,
    onThemWatchdogExpired: vi.fn(),
    onFlushAck: vi.fn(),
    onAudio: vi.fn(),
    onThemWindow: vi.fn(),
    onUnexpectedTrackEnd,
    onContextState: vi.fn(),
    whisperWorkletUrl: () => 'whisper-worklet.js',
    cloudWorkletUrl: () => 'cloud-worklet.js'
  }
}

describe('a microphone opened during a pause', () => {
  it.each([true, false])('is told to take in nothing until Resume only while paused (%s)', async (paused) => {
    installAudioStubs()
    const channels = createListenAudioChannels(() => channelHost(() => paused, vi.fn()))
    const track = muteTrack()
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
    await channels.open('you', stream, 1)
    expect(vi.mocked(channels.current.you!.worklet.port.postMessage).mock.calls).toEqual(paused ? [['pause']] : [])
    channels.close('you')
  })
})

describe('paused microphone mute grace', () => {
  it('leaves the channel registered while paused and still reports an end after Resume', async () => {
    installAudioStubs()
    let paused = true
    const onUnexpectedTrackEnd = vi.fn()
    const channels = createListenAudioChannels(() => channelHost(() => paused, onUnexpectedTrackEnd))
    const track = muteTrack()
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track]
    } as unknown as MediaStream
    await expect(channels.open('you', stream, 1)).resolves.toBe(true)
    expect(track.onmute).toEqual(expect.any(Function))

    vi.useFakeTimers()
    track.muted = true
    track.onmute?.()
    await vi.advanceTimersByTimeAsync(MUTE_GRACE_MS)

    expect(onUnexpectedTrackEnd).not.toHaveBeenCalled()
    expect(channels.current.you).toBeDefined()
    expect(track.stop).not.toHaveBeenCalled()

    paused = false
    track.readyState = 'ended'
    track.onended?.(new Event('ended'))
    expect(onUnexpectedTrackEnd).toHaveBeenCalledTimes(1)
    channels.close('you')
  })
})

async function flushMicrotasks(): Promise<void> {
  for (let step = 0; step < 12; step += 1) await Promise.resolve()
}

describe('paused microphone stays warm across device changes', () => {
  function watchMic(options: {
    paused?: () => boolean
    stopping?: () => boolean
    hasYou?: boolean
    wantsMic?: boolean
    windows?: boolean
  }) {
    vi.useFakeTimers()
    const target = new EventTarget()
    const host = recoveryHost({
      isPaused: options.paused ?? (() => true),
      isStopping: options.stopping ?? (() => false),
      hasChannel: (speaker) => (options.hasYou ?? true) && speaker === 'you',
      wantsMic: () => options.wantsMic ?? true,
      isWindows: () => options.windows ?? false,
      deviceChangeTarget: () => target
    })
    const dispose = createListenAudioRecovery(() => host).watchDeviceChanges()
    return { host, target, dispose }
  }

  async function fireDeviceChange(target: EventTarget): Promise<void> {
    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_DEBOUNCE_MS)
  }

  it('does not retire or reopen a live mic while paused', async () => {
    const { host, target, dispose } = watchMic({ hasYou: true })
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('does not retire a paused mic on Windows', async () => {
    const { host, target, dispose } = watchMic({ windows: true, hasYou: true })
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('does not reopen a missing mic while paused', async () => {
    const { host, target, dispose } = watchMic({ hasYou: false, wantsMic: true })
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('does not retire a paused you channel when the session does not want a mic', async () => {
    const { host, target, dispose } = watchMic({ hasYou: true, wantsMic: false })
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    dispose()
  })

  it('collapses a burst of device changes while paused into no mic retirement', async () => {
    const { host, target, dispose } = watchMic({ hasYou: true })
    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(200)
    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_DEBOUNCE_MS)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('does not retire when Pause lands before the device-change debounce', async () => {
    let paused = false
    const { host, target, dispose } = watchMic({ paused: () => paused, hasYou: true })
    target.dispatchEvent(new Event('devicechange'))
    paused = true
    await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_DEBOUNCE_MS)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('does not retire when Stop lands before the device-change debounce', async () => {
    let stopping = false
    const { host, target, dispose } = watchMic({
      paused: () => false,
      stopping: () => stopping,
      hasYou: true
    })
    target.dispatchEvent(new Event('devicechange'))
    stopping = true
    await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_DEBOUNCE_MS)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    dispose()
  })

  it('ignores device changes while paused, then retires once listening again', async () => {
    let paused = true
    const { host, target, dispose } = watchMic({ paused: () => paused, hasYou: true })
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    paused = false
    await fireDeviceChange(target)
    expect(host.retireMicForRecovery).toHaveBeenCalledTimes(1)
    expect(host.recoverMicNow).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('retires an existing mic channel before acquiring its replacement', async () => {
    vi.useFakeTimers()
    const host = recoveryHost({ hasChannel: () => true })
    await createListenAudioRecovery(() => host).recoverMic()
    const retire = vi.mocked(host.retireMicForRecovery)
    const acquire = vi.mocked(host.acquireMic)
    expect(retire).toHaveBeenCalledWith(3)
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(retire.mock.invocationCallOrder[0]).toBeLessThan(acquire.mock.invocationCallOrder[0] ?? 0)
  })

  it('does not acquire a microphone while paused', async () => {
    const host = recoveryHost({ isPaused: () => true, wantsMic: () => true, hasChannel: () => false })
    await createListenAudioRecovery(() => host).recoverMic()
    expect(host.acquireMic).not.toHaveBeenCalled()
    expect(host.openChannel).not.toHaveBeenCalled()
    expect(host.micRecoveryFailed).not.toHaveBeenCalled()
  })

  it('does not retry a failed microphone recovery while paused', async () => {
    vi.useFakeTimers()
    let paused = false
    const host = recoveryHost({
      isPaused: () => paused,
      wantsMic: () => true,
      hasChannel: () => false
    })
    await createListenAudioRecovery(() => host).recoverMic()
    expect(host.acquireMic).toHaveBeenCalledTimes(1)
    paused = true
    await vi.advanceTimersByTimeAsync(120_000)
    expect(host.acquireMic).toHaveBeenCalledTimes(1)
    expect(host.micRecoveryExhausted).not.toHaveBeenCalled()
  })

  it('does not report a microphone failure when Pause wins during acquire', async () => {
    let paused = false
    const acquireMic = vi.fn(
      () =>
        new Promise((_done, reject) => {
          paused = true
          reject(new DOMException('device missing', 'NotFoundError'))
        })
    )
    const host = recoveryHost({ isPaused: () => paused, acquireMic: acquireMic as never })
    await createListenAudioRecovery(() => host).recoverMic()
    expect(host.micRecoveryFailed).not.toHaveBeenCalled()
    expect(host.micRecoveryExhausted).not.toHaveBeenCalled()
    expect(host.openChannel).not.toHaveBeenCalled()
  })

  it('releases a microphone that arrives after Pause instead of opening it', async () => {
    let paused = false
    const release = vi.fn(async () => {})
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    let finish!: (mic: { stream: MediaStream; track: object; health: object; release: () => Promise<void> }) => void
    const acquireMic = vi.fn(
      () =>
        new Promise<{ stream: MediaStream; track: object; health: object; release: () => Promise<void> }>((done) => {
          finish = done
        })
    )
    const host = recoveryHost({ isPaused: () => paused, acquireMic: acquireMic as never })
    const pending = createListenAudioRecovery(() => host).recoverMic()
    await flushMicrotasks()
    expect(acquireMic).toHaveBeenCalledTimes(1)
    paused = true
    finish({ stream, track: {}, health: {}, release })
    await pending
    expect(release).toHaveBeenCalledTimes(1)
    expect(host.openChannel).not.toHaveBeenCalled()
    expect(host.micRecoverySucceeded).not.toHaveBeenCalled()
  })

  it('reopens on resume only when the paused mic is missing or has no live track', () => {
    expect(pausedMicNeedsRecovery(null)).toBe(true)
    expect(pausedMicNeedsRecovery([])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'ended' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'ended' }, { readyState: 'ended' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: '' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'LIVE' }])).toBe(true)
    expect(pausedMicNeedsRecovery([{ readyState: 'live' }])).toBe(false)
    expect(pausedMicNeedsRecovery([{ readyState: 'live' }, { readyState: 'ended' }])).toBe(false)
  })
})
