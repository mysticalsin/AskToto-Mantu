import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
vi.mock('./keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./keys')>()),
  get isWindows() {
    return typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('win')
  }
}))

import {
  acquireLoopback,
  createListenAudioRecovery,
  DEVICE_CHANGE_DEBOUNCE_MS,
  LOOPBACK_ACQUIRE_TIMEOUT_MS,
  themDeviceChangeAction,
  type ListenAudioRecovery,
  type ListenAudioRecoveryHost
} from './listen-audio-recovery'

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
    armAudio: vi.fn(async () => {}),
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

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function loopbackTrack(readyState: 'live' | 'ended', muted = false) {
  return {
    kind: 'audio' as const,
    readyState,
    muted,
    applyConstraints: vi.fn(async () => {}),
    stop: vi.fn(),
    getSettings: () => ({})
  }
}

function loopbackStream(readyState: 'live' | 'ended', muted = false): {
  stream: MediaStream
  track: ReturnType<typeof loopbackTrack>
} {
  const track = loopbackTrack(readyState, muted)
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  } as unknown as MediaStream
  return { stream, track }
}

function deferredStream(): { promise: Promise<MediaStream>; resolve(stream: MediaStream): void } {
  let resolve!: (stream: MediaStream) => void
  const promise = new Promise<MediaStream>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  for (let step = 0; step < 12; step += 1) await Promise.resolve()
}

function watchPromise(work: Promise<unknown>): { settled: boolean; detail: string } {
  const box = { settled: false, detail: '' }
  void work.then(
    () => {
      box.settled = true
      box.detail = 'resolved'
    },
    (error: unknown) => {
      box.settled = true
      box.detail = error instanceof Error ? `${error.name}:${error.message}` : 'rejected'
    }
  )
  return box
}

function stubDisplayMedia(getDisplayMedia: ReturnType<typeof vi.fn>): void {
  vi.stubGlobal('navigator', { platform: 'MacIntel', mediaDevices: { getDisplayMedia } })
}

async function finishing(
  pending: { resolve(stream: MediaStream): void } | Array<{ resolve(stream: MediaStream): void }>,
  run: () => Promise<void>
): Promise<void> {
  try {
    await run()
  } finally {
    for (const item of Array.isArray(pending) ? pending : [pending]) {
      item.resolve(loopbackStream('live').stream)
    }
    await flushMicrotasks()
  }
}

describe('Q03 mic recovery resilience (D2-3)', () => {
  it('device change re-arms mic recovery when the mic channel was lost', async () => {
    vi.useFakeTimers()
    const target = new EventTarget()
    const host = recoveryHost({ hasChannel: () => false, wantsMic: () => true, deviceChangeTarget: () => target })
    const recovery = createListenAudioRecovery(() => host)
    const dispose = recovery.watchDeviceChanges()

    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(800)

    expect(host.recoverMicNow).toHaveBeenCalledTimes(1)
    expect(host.retireMicForRecovery).not.toHaveBeenCalled()
    dispose()
  })

  it('does not re-arm the mic when the session does not want one', async () => {
    vi.useFakeTimers()
    const target = new EventTarget()
    const host = recoveryHost({ wantsMic: () => false, deviceChangeTarget: () => target })
    const dispose = createListenAudioRecovery(() => host).watchDeviceChanges()

    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(800)

    expect(host.recoverMicNow).not.toHaveBeenCalled()
    dispose()
  })

  it('failed recovery retries with backoff, then reports exhaustion', async () => {
    vi.useFakeTimers()
    const host = recoveryHost()
    const recovery = createListenAudioRecovery(() => host)

    await recovery.recoverMic()
    expect(host.acquireMic).toHaveBeenCalledTimes(1)
    expect(host.micRecoveryExhausted).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(3_000)
    expect(host.acquireMic).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(host.acquireMic).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(host.acquireMic).toHaveBeenCalledTimes(4)

    expect(host.micRecoveryExhausted).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(host.acquireMic).toHaveBeenCalledTimes(4)
    expect(host.micRecoveryExhausted).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops retrying once the admission epoch changes or the mic is no longer wanted', async () => {
    vi.useFakeTimers()
    let epoch = 3
    const host = recoveryHost({ currentEpoch: () => epoch, admissionOpen: (candidate) => candidate === epoch })
    const recovery = createListenAudioRecovery(() => host)

    await recovery.recoverMic()
    epoch = 4
    await vi.advanceTimersByTimeAsync(60_000)

    expect(host.acquireMic).toHaveBeenCalledTimes(1)
    expect(host.micRecoveryExhausted).not.toHaveBeenCalled()
  })

  it('a successful retry opens the channel, resets the budget and never reports exhaustion', async () => {
    vi.useFakeTimers()
    const stream = { getAudioTracks: () => [], getTracks: () => [] } as unknown as MediaStream
    const acquireMic = vi
      .fn()
      .mockRejectedValueOnce(new Error('NotFoundError'))
      .mockResolvedValue({ stream, track: {}, health: {} })
    const host = recoveryHost({ acquireMic: acquireMic as never })
    const recovery = createListenAudioRecovery(() => host)

    await recovery.recoverMic()
    await vi.advanceTimersByTimeAsync(3_000)

    expect(host.openChannel).toHaveBeenCalledTimes(1)
    expect(host.micRecoverySucceeded).toHaveBeenCalledTimes(1)
    expect(host.micRecoveryExhausted).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('disposing the device-change watcher cancels a pending retry', async () => {
    vi.useFakeTimers()
    const host = recoveryHost()
    const recovery = createListenAudioRecovery(() => host)
    const dispose = recovery.watchDeviceChanges()

    await recovery.recoverMic()
    expect(vi.getTimerCount()).toBe(1)
    dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('debounces a burst of device changes to one recovery 250 ms after the last event', async () => {
    vi.useFakeTimers()
    const target = new EventTarget()
    const host = recoveryHost({ hasChannel: () => false, wantsMic: () => true, deviceChangeTarget: () => target })
    const dispose = createListenAudioRecovery(() => host).watchDeviceChanges()

    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(200)
    target.dispatchEvent(new Event('devicechange'))
    await vi.advanceTimersByTimeAsync(249)
    expect(host.recoverMicNow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(host.recoverMicNow).toHaveBeenCalledTimes(1)
    dispose()
  })
})

describe('MF-18 one in-flight loopback acquire per listen epoch', () => {
  it('listen start joins its epoch and a no-epoch self-test stays on its own call', () => {
    const listen = readModuleSource(__dirname, './listen-decode-pump').text
    const recovery = readModuleSource(__dirname, './listen-audio-recovery').text
    const selfTest = readModuleSource(__dirname, './loopback-self-test').text
    const meetingCheck = readModuleSource(__dirname, './meeting-audio-test').text
    expect(listen).toMatch(/sys = await acquireLoopback\(myEpoch\)/)
    expect(listen).toContain('do NOT call t.stop() on the returned video track')
    expect(recovery).toContain('host().acquireLoopback(epoch)')
    expect(selfTest).toContain('sys = await acquireLoopback()')
    expect(meetingCheck).toContain('deps.acquireLoopback()')
  })

  it('a second acquire for the same epoch joins the first grant', async () => {
    const firstGrant = loopbackStream('live')
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    const epoch = 11
    await finishing(pending, async () => {
      const first = acquireLoopback(epoch)
      const second = acquireLoopback(epoch)
      const third = acquireLoopback(epoch)
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(second).toBe(first)
      expect(third).toBe(first)
      expect(getDisplayMedia.mock.calls[0]?.[0]).toMatchObject({ video: { frameRate: 1 } })
      pending.resolve(firstGrant.stream)
      await expect(first).resolves.toBe(firstGrant.stream)
      await expect(second).resolves.toBe(firstGrant.stream)
      await expect(third).resolves.toBe(firstGrant.stream)
      expect(firstGrant.track.stop).not.toHaveBeenCalled()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    })
  })

  it('a no-epoch acquire does not join the meeting grant', async () => {
    const meetingGrant = loopbackStream('live')
    const selfGrant = loopbackStream('live')
    const meetingPending = deferredStream()
    const selfPending = deferredStream()
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      return calls === 1 ? meetingPending.promise : selfPending.promise
    })
    stubDisplayMedia(getDisplayMedia)
    const epoch = 40
    await finishing([meetingPending, selfPending], async () => {
      const meeting = acquireLoopback(epoch)
      const selfTest = acquireLoopback()
      const joined = acquireLoopback(epoch)
      expect(joined).toBe(meeting)
      expect(selfTest).not.toBe(meeting)
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      meetingPending.resolve(meetingGrant.stream)
      selfPending.resolve(selfGrant.stream)
      await expect(meeting).resolves.toBe(meetingGrant.stream)
      await expect(joined).resolves.toBe(meetingGrant.stream)
      await expect(selfTest).resolves.toBe(selfGrant.stream)
      expect(meetingGrant.track.stop).not.toHaveBeenCalled()
      expect(selfGrant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('a different listen epoch does not join the in-flight grant', async () => {
    const pending = deferredStream()
    const other = loopbackStream('live')
    const getDisplayMedia = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValueOnce(other.stream)
    stubDisplayMedia(getDisplayMedia)
    await finishing(pending, async () => {
      const first = acquireLoopback(4)
      const second = acquireLoopback(5)
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      pending.resolve(loopbackStream('live').stream)
      await first
      await expect(second).resolves.toBe(other.stream)
    })
  })

  it('a device change during the first acquire waits and uses that grant', async () => {
    vi.useFakeTimers()
    const epoch = 11
    const firstGrant = loopbackStream('live')
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    await finishing(pending, async () => {
      const initial = acquireLoopback(epoch)
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)

      const target = new EventTarget()
      const openChannel = vi.fn(async () => true)
      const stopStream = vi.fn()
      const armAudio = vi.fn(async () => true)
      let recoveryTask: Promise<void> | null = null
      let recovery: ListenAudioRecovery | undefined
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        wantsMic: () => false,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        armAudio,
        openChannel,
        stopStream,
        isLive: () => true,
        isStopping: () => false,
        deviceChangeTarget: () => target,
        recoverSystemNow: () => {
          recoveryTask = recovery?.recoverSystemAudio() ?? null
        }
      })
      recovery = createListenAudioRecovery(() => host)
      const dispose = recovery.watchDeviceChanges()
      try {
        target.dispatchEvent(new Event('devicechange'))
        await vi.advanceTimersByTimeAsync(DEVICE_CHANGE_DEBOUNCE_MS)
        await flushMicrotasks()

        expect(recoveryTask).not.toBeNull()
        expect(getDisplayMedia).toHaveBeenCalledTimes(1)
        expect(armAudio).not.toHaveBeenCalled()
        expect(openChannel).not.toHaveBeenCalled()
        expect(stopStream).not.toHaveBeenCalled()

        pending.resolve(firstGrant.stream)
        await initial
        await recoveryTask
        expect(getDisplayMedia).toHaveBeenCalledTimes(1)
        expect(openChannel).not.toHaveBeenCalled()
        expect(stopStream).not.toHaveBeenCalled()
        expect(firstGrant.track.stop).not.toHaveBeenCalled()
        expect(firstGrant.track.readyState).toBe('live')
      } finally {
        dispose()
      }
    })
  })

  it('a muted live first grant is reused and not acquired again', async () => {
    const epoch = 19
    const grant = loopbackStream('live', true)
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    const openChannel = vi.fn(async () => true)
    const stopStream = vi.fn()
    await finishing(pending, async () => {
      const initial = acquireLoopback(epoch)
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        openChannel,
        stopStream
      })
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      pending.resolve(grant.stream)
      await initial
      await recoveryTask
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(openChannel).not.toHaveBeenCalled()
      expect(stopStream).not.toHaveBeenCalled()
      expect(grant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('a device change after a failed first grant acquires again and opens that stream', async () => {
    vi.useFakeTimers()
    const epoch = 12
    const failed = deferredStream()
    const ended = loopbackStream('ended')
    const replacement = loopbackStream('live')
    const getDisplayMedia = vi
      .fn()
      .mockImplementationOnce(() => failed.promise)
      .mockResolvedValueOnce(replacement.stream)
    stubDisplayMedia(getDisplayMedia)
    const openChannel = vi.fn(async () => true)
    const stopStream = vi.fn()
    await finishing(failed, async () => {
      const initial = acquireLoopback(epoch)
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        openChannel,
        stopStream
      })
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      failed.resolve(ended.stream)
      await initial
      await recoveryTask
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      expect(openChannel).toHaveBeenCalledTimes(1)
      expect(openChannel).toHaveBeenCalledWith('them', replacement.stream, epoch)
      expect(stopStream).not.toHaveBeenCalled()
      expect(ended.track.stop).not.toHaveBeenCalled()
    })
  })

  it('a video-only first grant is not usable, so recovery acquires again', async () => {
    const epoch = 23
    const pending = deferredStream()
    const video = { kind: 'video' as const, readyState: 'live', stop: vi.fn(), applyConstraints: vi.fn(async () => {}) }
    const videoOnly = {
      getTracks: () => [video],
      getAudioTracks: () => []
    } as unknown as MediaStream
    const replacement = loopbackStream('live')
    const getDisplayMedia = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(replacement.stream)
    stubDisplayMedia(getDisplayMedia)
    const openChannel = vi.fn(async () => true)
    await finishing(pending, async () => {
      const initial = acquireLoopback(epoch)
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        openChannel
      })
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      pending.resolve(videoOnly)
      await initial
      await recoveryTask
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      expect(openChannel).toHaveBeenCalledWith('them', replacement.stream, epoch)
      expect(video.stop).not.toHaveBeenCalled()
    })
  })

  it('a device change after the first acquire rejects starts one later acquire', async () => {
    vi.useFakeTimers()
    const epoch = 13
    let rejectDisplay!: (error: Error) => void
    const rejected = new Promise<MediaStream>((_resolve, reject) => {
      rejectDisplay = reject
    })
    const replacement = loopbackStream('live')
    const getDisplayMedia = vi.fn().mockImplementationOnce(() => rejected).mockResolvedValueOnce(replacement.stream)
    stubDisplayMedia(getDisplayMedia)
    const initial = acquireLoopback(epoch)
    const host = recoveryHost({
      currentEpoch: () => epoch,
      admissionOpen: () => true,
      wantsSystemAudio: () => true,
      hasChannel: () => false,
      acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
      openChannel: vi.fn(async () => true)
    })
    const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
    await flushMicrotasks()
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    rejectDisplay(new Error('display media failed'))
    await expect(initial).rejects.toThrow('display media failed')
    await recoveryTask
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(host.openChannel).toHaveBeenCalledWith('them', replacement.stream, epoch)
  })

  it('a synchronous getDisplayMedia failure is shared by the epoch and does not stick', async () => {
    const grant = loopbackStream('live')
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      if (calls === 1) throw new Error('display media unavailable')
      return Promise.resolve(grant.stream)
    })
    stubDisplayMedia(getDisplayMedia)
    const epoch = 33
    const first = acquireLoopback(epoch)
    const second = acquireLoopback(epoch)
    await expect(first).rejects.toThrow('display media unavailable')
    await expect(second).rejects.toThrow('display media unavailable')
    expect(calls).toBe(1)
    await expect(acquireLoopback(epoch)).resolves.toBe(grant.stream)
    expect(calls).toBe(2)
    expect(grant.track.stop).not.toHaveBeenCalled()
  })

  it('an empty getDisplayMedia result rejects the shared epoch once and can be retried', async () => {
    const grant = loopbackStream('live')
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(undefined)
      return Promise.resolve(grant.stream)
    })
    stubDisplayMedia(getDisplayMedia)
    const epoch = 34
    const first = acquireLoopback(epoch)
    const second = acquireLoopback(epoch)
    await expect(first).rejects.toThrow()
    await expect(second).rejects.toThrow()
    expect(calls).toBe(1)
    await expect(acquireLoopback(epoch)).resolves.toBe(grant.stream)
    expect(calls).toBe(2)
  })

  it('a recovery that already holds the grant does not open it when listen joins', async () => {
    const epoch = 14
    const pending = deferredStream()
    const grant = loopbackStream('live')
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    const openChannel = vi.fn(async () => true)
    const stopStream = vi.fn()
    await finishing(pending, async () => {
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        openChannel,
        stopStream
      })
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      const joined = acquireLoopback(epoch)
      expect(joined).not.toBe(recoveryTask)
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      pending.resolve(grant.stream)
      await expect(joined).resolves.toBe(grant.stream)
      await recoveryTask
      expect(openChannel).not.toHaveBeenCalled()
      expect(stopStream).not.toHaveBeenCalled()
      expect(grant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('a settled epoch can acquire again on the next device change', async () => {
    const epoch = 15
    const first = loopbackStream('live')
    const second = loopbackStream('live')
    const getDisplayMedia = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream)
    stubDisplayMedia(getDisplayMedia)
    await acquireLoopback(epoch)
    const openChannel = vi.fn(async () => true)
    const host = recoveryHost({
      currentEpoch: () => epoch,
      admissionOpen: () => true,
      wantsSystemAudio: () => true,
      hasChannel: () => false,
      acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
      openChannel
    })
    await createListenAudioRecovery(() => host).recoverSystemAudio()
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(openChannel).toHaveBeenCalledWith('them', second.stream, epoch)
    expect(first.track.stop).not.toHaveBeenCalled()
    expect(second.track.stop).not.toHaveBeenCalled()
  })

  it('a closed admission during the first acquire does not replace or stop that grant', async () => {
    const epoch = 16
    const grant = loopbackStream('live')
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    let open = true
    const stopStream = vi.fn()
    await finishing(pending, async () => {
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => open,
        wantsSystemAudio: () => true,
        hasChannel: () => false,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        stopStream
      })
      const initial = acquireLoopback(epoch)
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      open = false
      pending.resolve(grant.stream)
      await initial
      await recoveryTask
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(stopStream).not.toHaveBeenCalled()
      expect(grant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('a them channel that opens during the wait is left on the first grant', async () => {
    const epoch = 17
    const grant = loopbackStream('live')
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    let themOpen = false
    const stopStream = vi.fn()
    await finishing(pending, async () => {
      const host = recoveryHost({
        currentEpoch: () => epoch,
        admissionOpen: () => true,
        wantsSystemAudio: () => true,
        hasChannel: (speaker) => speaker === 'them' && themOpen,
        acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
        stopStream
      })
      const initial = acquireLoopback(epoch)
      const recoveryTask = createListenAudioRecovery(() => host).recoverSystemAudio()
      await flushMicrotasks()
      themOpen = true
      pending.resolve(grant.stream)
      await initial
      await recoveryTask
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(stopStream).not.toHaveBeenCalled()
      expect(host.openChannel).not.toHaveBeenCalled()
    })
  })

  it('a screen-permission retry during the first acquire does not start a second grant', async () => {
    vi.useFakeTimers()
    const epoch = 18
    const grant = loopbackStream('live')
    const pending = deferredStream()
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    const armAudio = vi.fn(async () => true)
    let recoveryTask: Promise<void> | null = null
    let recovery: ListenAudioRecovery | undefined
    const host = recoveryHost({
      currentEpoch: () => epoch,
      admissionOpen: () => true,
      wantsSystemAudio: () => true,
      wantsMic: () => false,
      hasChannel: () => false,
      isListening: () => true,
      isWindows: () => false,
      acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
      armAudio,
      getPermissions: vi.fn(async () => ({ screenRecording: 'granted' })),
      recoverSystemNow: () => {
        recoveryTask = recovery?.recoverSystemAudio() ?? null
      }
    })
    await finishing(pending, async () => {
      const initial = acquireLoopback(epoch)
      recovery = createListenAudioRecovery(() => host)
      const dispose = recovery.watchSystemPermission()
      try {
        await vi.advanceTimersByTimeAsync(3_000)
        await flushMicrotasks()
        expect(recoveryTask).not.toBeNull()
        expect(getDisplayMedia).toHaveBeenCalledTimes(1)
        expect(armAudio).not.toHaveBeenCalled()
        pending.resolve(grant.stream)
        await initial
        await recoveryTask
        expect(getDisplayMedia).toHaveBeenCalledTimes(1)
        expect(grant.track.stop).not.toHaveBeenCalled()
      } finally {
        dispose()
      }
    })
  })

  it('a getDisplayMedia that never settles times out without looking like a permission denial', async () => {
    vi.useFakeTimers()
    const epoch = 31
    const late = loopbackStream('live')
    const pending = deferredStream()
    const next = loopbackStream('live')
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      return calls === 1 ? pending.promise : Promise.resolve(next.stream)
    })
    stubDisplayMedia(getDisplayMedia)
    const hung = acquireLoopback(epoch)
    const watched = watchPromise(hung)
    await vi.advanceTimersByTimeAsync(LOOPBACK_ACQUIRE_TIMEOUT_MS)
    await flushMicrotasks()
    expect(watched.settled).toBe(true)
    expect(watched.detail).toBe('Error:system audio capture timed out')
    expect(watched.detail.toLowerCase()).not.toContain('abort')
    pending.resolve(late.stream)
    await flushMicrotasks()
    expect(late.track.stop).toHaveBeenCalled()
    const retried = await acquireLoopback(epoch)
    expect(retried).toBe(next.stream)
    expect(calls).toBe(2)
    expect(next.track.stop).not.toHaveBeenCalled()
  })

  it('a grant that arrives before the hung-capture bound is kept and not stopped', async () => {
    vi.useFakeTimers()
    const epoch = 32
    const pending = deferredStream()
    const grant = loopbackStream('live')
    const getDisplayMedia = vi.fn(() => pending.promise)
    stubDisplayMedia(getDisplayMedia)
    await finishing(pending, async () => {
      const flight = acquireLoopback(epoch)
      await vi.advanceTimersByTimeAsync(LOOPBACK_ACQUIRE_TIMEOUT_MS - 1)
      pending.resolve(grant.stream)
      await expect(flight).resolves.toBe(grant.stream)
      expect(grant.track.stop).not.toHaveBeenCalled()
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    })
  })

  it('recovery unblocks when its own getDisplayMedia never settles and can acquire again', async () => {
    vi.useFakeTimers()
    const epoch = 35
    const late = loopbackStream('live')
    const grant = loopbackStream('live')
    const pending = deferredStream()
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      return calls === 1 ? pending.promise : Promise.resolve(grant.stream)
    })
    stubDisplayMedia(getDisplayMedia)
    const armAudio = vi.fn(async () => true)
    const openChannel = vi.fn(async () => true)
    const host = recoveryHost({
      currentEpoch: () => epoch,
      admissionOpen: () => true,
      wantsSystemAudio: () => true,
      hasChannel: () => false,
      acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
      armAudio,
      openChannel
    })
    const recovery = createListenAudioRecovery(() => host)
    const first = watchPromise(recovery.recoverSystemAudio())
    await flushMicrotasks()
    expect(calls).toBe(1)
    expect(armAudio).toHaveBeenCalledWith(true)
    expect(armAudio).not.toHaveBeenCalledWith(false)
    await vi.advanceTimersByTimeAsync(LOOPBACK_ACQUIRE_TIMEOUT_MS)
    await flushMicrotasks()
    expect(first.settled).toBe(true)
    expect(first.detail).toBe('resolved')
    expect(host.systemRecoveryFailed).toHaveBeenCalledTimes(1)
    expect(armAudio).toHaveBeenCalledWith(false)
    expect(openChannel).not.toHaveBeenCalled()
    await recovery.recoverSystemAudio()
    expect(calls).toBe(2)
    expect(openChannel).toHaveBeenCalledWith('them', grant.stream, epoch)
    expect(grant.track.stop).not.toHaveBeenCalled()
    pending.resolve(late.stream)
    await flushMicrotasks()
    expect(late.track.stop).toHaveBeenCalled()
  })

  it('recovery waiting on a hung listen grant times out and then acquires for itself', async () => {
    vi.useFakeTimers()
    const epoch = 36
    const late = loopbackStream('live')
    const grant = loopbackStream('live')
    const pending = deferredStream()
    let calls = 0
    const getDisplayMedia = vi.fn(() => {
      calls += 1
      return calls === 1 ? pending.promise : Promise.resolve(grant.stream)
    })
    stubDisplayMedia(getDisplayMedia)
    const armAudio = vi.fn(async () => true)
    const openChannel = vi.fn(async () => true)
    const initial = acquireLoopback(epoch)
    const initialWatch = watchPromise(initial)
    const host = recoveryHost({
      currentEpoch: () => epoch,
      admissionOpen: () => true,
      wantsSystemAudio: () => true,
      hasChannel: () => false,
      acquireLoopback: (listenEpoch?: number) => acquireLoopback(listenEpoch),
      armAudio,
      openChannel
    })
    const recoveryWatch = watchPromise(createListenAudioRecovery(() => host).recoverSystemAudio())
    await flushMicrotasks()
    expect(calls).toBe(1)
    expect(armAudio).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(LOOPBACK_ACQUIRE_TIMEOUT_MS)
    await flushMicrotasks()
    expect(initialWatch.settled).toBe(true)
    expect(initialWatch.detail).toBe('Error:system audio capture timed out')
    expect(recoveryWatch.settled).toBe(true)
    expect(calls).toBe(2)
    expect(openChannel).toHaveBeenCalledWith('them', grant.stream, epoch)
    expect(grant.track.stop).not.toHaveBeenCalled()
    pending.resolve(late.stream)
    await flushMicrotasks()
    expect(late.track.stop).toHaveBeenCalled()
  })

  it('keeps the Windows audio-only fallback inside the one in-flight acquire', async () => {
    vi.resetModules()
    const pending = deferredStream()
    const grant = loopbackStream('live')
    const getDisplayMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('audio-only unavailable'))
      .mockImplementation(() => pending.promise)
    vi.stubGlobal('navigator', { platform: 'Win32', mediaDevices: { getDisplayMedia } })
    const fresh = await import('./listen-audio-recovery')
    const epoch = 21
    await finishing(pending, async () => {
      const first = fresh.acquireLoopback(epoch)
      await flushMicrotasks()
      const second = fresh.acquireLoopback(epoch)
      expect(second).toBe(first)
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      expect(getDisplayMedia.mock.calls[0]?.[0]).not.toHaveProperty('video')
      expect(getDisplayMedia.mock.calls[1]?.[0]).toMatchObject({ video: { frameRate: 1 } })
      pending.resolve(grant.stream)
      await expect(first).resolves.toBe(grant.stream)
      await expect(second).resolves.toBe(grant.stream)
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      expect(grant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('keeps the Windows empty-audio fallback inside the one in-flight acquire', async () => {
    vi.resetModules()
    const pending = deferredStream()
    const dead = loopbackTrack('ended')
    const empty = {
      getTracks: () => [dead],
      getAudioTracks: () => [dead]
    } as unknown as MediaStream
    const grant = loopbackStream('live')
    const getDisplayMedia = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValueOnce(grant.stream)
    vi.stubGlobal('navigator', { platform: 'Win32', mediaDevices: { getDisplayMedia } })
    const fresh = await import('./listen-audio-recovery')
    const epoch = 22
    await finishing(pending, async () => {
      const first = fresh.acquireLoopback(epoch)
      await flushMicrotasks()
      const second = fresh.acquireLoopback(epoch)
      expect(getDisplayMedia).toHaveBeenCalledTimes(1)
      expect(second).toBe(first)
      pending.resolve(empty)
      await flushMicrotasks()
      expect(getDisplayMedia).toHaveBeenCalledTimes(2)
      expect(getDisplayMedia.mock.calls[0]?.[0]).not.toHaveProperty('video')
      expect(getDisplayMedia.mock.calls[1]?.[0]).toMatchObject({ video: { frameRate: 1 } })
      expect(dead.stop).toHaveBeenCalled()
      await expect(first).resolves.toBe(grant.stream)
      await expect(second).resolves.toBe(grant.stream)
      expect(grant.track.stop).not.toHaveBeenCalled()
    })
  })

  it('acquireMic retries once on transient startup devicechange and falls back to { audio: true } on OverconstrainedError', async () => {
    vi.resetModules()
    const liveTrack = {
      readyState: 'live',
      muted: false,
      label: 'USB Audio',
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb-1' })
    } as unknown as MediaStreamTrack
    const fakeStream = {
      getTracks: () => [liveTrack],
      getAudioTracks: () => [liveTrack]
    } as unknown as MediaStream

    let calls = 0
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      calls += 1
      if (calls === 1) throw new DOMException('Constraint not satisfied', 'OverconstrainedError')
      expect(constraints).toEqual({ audio: true })
      return fakeStream
    })
    vi.stubGlobal('navigator', {
      platform: 'MacIntel',
      mediaDevices: {
        getUserMedia,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }
    })
    vi.stubGlobal('window', {
      toto: {
        meetingMicAdmission: vi.fn(async (startedAt: number) => ({ captureId: 'cap-1', startedAt })),
        confirmMeetingMicCapture: vi.fn(async () => true),
        releaseMeetingMicCapture: vi.fn(async () => true),
        onMeetingMicCaptureRevoked: vi.fn(() => vi.fn())
      }
    })

    const fresh = await import('./listen-audio-recovery')
    const captured = await fresh.acquireMic('', 123456)
    expect(calls).toBe(2)
    expect(captured.track).toBe(liveTrack)
    await captured.release()
  })
})
