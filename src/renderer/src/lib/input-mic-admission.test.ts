import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InputSessionRevoked, MeetingMicCaptureRevoked } from '@shared/ipc'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function mediaStream(track: MediaStreamTrack): MediaStream {
  return { getTracks: () => [track] } as unknown as MediaStream
}

const context = { authSessionGeneration: 8, contextRevision: 13 }
const lease = {
  sessionId: 'a'.repeat(48),
  source: 'deliberate-talk' as const,
  purpose: 'conversation' as const,
  activation: 'explicit' as const,
  authSessionGeneration: context.authSessionGeneration,
  contextRevision: context.contextRevision,
  revision: 3,
  startedAt: 1234,
  actionAuthority: false
}

function setup() {
  const capture = deferred<MediaStream>()
  let inputRevoked: ((event: InputSessionRevoked) => void) | undefined
  let meetingRevoked: ((event: MeetingMicCaptureRevoked) => void) | undefined
  let deviceChange: (() => void) | undefined
  const track = { stop: vi.fn() } as unknown as MediaStreamTrack
  const getUserMedia = vi.fn(() => capture.promise)
  const stopInputSession = vi.fn(async () => ({ ok: true as const }))
  const releaseMeetingMicCapture = vi.fn(async () => true)
  const mediaDevices = {
    getUserMedia,
    addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === 'devicechange') deviceChange = listener as () => void
    }),
    removeEventListener: vi.fn()
  }
  vi.stubGlobal('navigator', { mediaDevices })
  vi.stubGlobal('window', {
    toto: {
      getInputSessionContext: vi.fn(async () => context),
      startInputSession: vi.fn(async () => ({ ok: true as const, lease })),
      confirmInputSession: vi.fn(async () => true),
      stopInputSession,
      onInputSessionRevoked: vi.fn((listener: (event: InputSessionRevoked) => void) => {
        inputRevoked = listener
        return vi.fn()
      }),
      meetingMicAdmission: vi.fn(async (startedAt: number) => ({
        captureId: '00000000-0000-4000-8000-000000000001',
        startedAt
      })),
      confirmMeetingMicCapture: vi.fn(async () => true),
      releaseMeetingMicCapture,
      onMeetingMicCaptureRevoked: vi.fn((listener: (event: MeetingMicCaptureRevoked) => void) => {
        meetingRevoked = listener
        return vi.fn()
      })
    }
  })
  return {
    capture,
    track,
    getUserMedia,
    stopInputSession,
    releaseMeetingMicCapture,
    mediaDevices,
    revokeInput(event: InputSessionRevoked) {
      inputRevoked?.(event)
    },
    revokeMeeting(event: MeetingMicCaptureRevoked) {
      meetingRevoked?.(event)
    },
    changeDevice() {
      deviceChange?.()
    }
  }
}

beforeEach(() => {
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('interactive microphone admission lifecycle', () => {
  it('does not start a lease when cancellation arrives while context lookup is pending', async () => {
    const contextResult = deferred<typeof context>()
    const env = setup()
    vi.mocked(window.toto.getInputSessionContext).mockReturnValue(contextResult.promise)
    const controller = new AbortController()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    controller.abort()
    contextResult.resolve(context)
    await expect(pending).rejects.toThrow('cancelled')
    expect(window.toto.startInputSession).not.toHaveBeenCalled()
    expect(env.getUserMedia).not.toHaveBeenCalled()
  })

  it('stops the exact returned lease when cancellation arrives during start IPC', async () => {
    const env = setup()
    const startResult = deferred<Awaited<ReturnType<typeof window.toto.startInputSession>>>()
    vi.mocked(window.toto.startInputSession).mockReturnValue(startResult.promise)
    const controller = new AbortController()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    await vi.waitFor(() => expect(window.toto.startInputSession).toHaveBeenCalledOnce())
    controller.abort()
    startResult.resolve({ ok: true, lease })
    await expect(pending).rejects.toThrow('cancelled')
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
    expect(env.getUserMedia).not.toHaveBeenCalled()
  })

  it('does not open the microphone if cancellation lands while capture listeners are installed', async () => {
    const env = setup()
    const controller = new AbortController()
    vi.mocked(env.mediaDevices.addEventListener).mockImplementationOnce(() => controller.abort())
    const { acquireInteractiveMic } = await import('./input-mic-admission')

    await expect(
      acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    ).rejects.toThrow('cancelled')

    expect(env.getUserMedia).not.toHaveBeenCalled()
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
  })

  it('stops a late stream and releases its exact lease after abort during getUserMedia', async () => {
    const env = setup()
    const controller = new AbortController()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    controller.abort()
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledWith({ sessionId: lease.sessionId }, context)
  })

  it('releases and stops a late stream after an input-device change during getUserMedia', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.changeDevice()
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledOnce()
  })

  it('stops a late stream on exact main revocation without releasing a second time', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'auth-revoked' })
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).not.toHaveBeenCalled()
  })

  it('releases an established stream and lease exactly once', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    await Promise.all([admitted.admission.release(), admitted.admission.release()])
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledOnce()
    expect(window.toto.confirmInputSession).toHaveBeenCalledExactlyOnceWith(lease.sessionId, context)
  })

  it('detaches the abort and devicechange listeners when an established interactive capture releases', async () => {
    const env = setup()
    const controller = new AbortController()
    const removeAbort = vi.spyOn(controller.signal, 'removeEventListener')
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    expect(env.mediaDevices.removeEventListener).not.toHaveBeenCalled()
    await admitted.admission.release()
    expect(removeAbort).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(env.mediaDevices.removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function))
    controller.abort()
    env.changeDevice()
    expect(env.stopInputSession).toHaveBeenCalledOnce()
  })

  it('releases the lease and stops the stream on a device change by default', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    await pending

    env.changeDevice()

    await vi.waitFor(() => expect(env.stopInputSession).toHaveBeenCalledOnce())
    expect(env.track.stop).toHaveBeenCalledOnce()
  })

  it('hands a device change to the caller instead of releasing when the caller owns that decision (G18)', async () => {
    const env = setup()
    const onDeviceChange = vi.fn()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'command', 'push-to-talk', undefined, { onDeviceChange })
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending

    env.changeDevice()

    expect(onDeviceChange).toHaveBeenCalledOnce()
    expect(env.stopInputSession).not.toHaveBeenCalled()
    expect(env.track.stop).not.toHaveBeenCalled()
    await admitted.admission.release()
    expect(env.mediaDevices.removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function))
  })

  it('names only an end during startup as transient, busy, unconfirmed, cancellation and refusal as final', async () => {
    const env = setup()
    const { acquireInteractiveMic, isTransientAdmissionFailure } = await import('./input-mic-admission')
    vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason: 'busy' })
    const busy = await acquireInteractiveMic({ audio: true }, 'conversation').catch((error: unknown) => error)
    expect(busy).toBeInstanceOf(Error)
    expect(isTransientAdmissionFailure(busy)).toBe(false)

    const duringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.changeDevice()
    env.capture.resolve(mediaStream(env.track))
    expect(isTransientAdmissionFailure(await duringStartup.catch((error: unknown) => error))).toBe(true)

    const second = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(second.promise)
    vi.mocked(window.toto.confirmInputSession).mockResolvedValueOnce(false)
    const unconfirmed = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(2))
    second.resolve(mediaStream(env.track))
    expect(isTransientAdmissionFailure(await unconfirmed.catch((error: unknown) => error))).toBe(false)

    const controller = new AbortController()
    controller.abort()
    const cancelled = await acquireInteractiveMic(
      { audio: true },
      'conversation',
      'deliberate-talk',
      controller.signal
    ).catch((error: unknown) => error)
    expect(isTransientAdmissionFailure(cancelled)).toBe(false)
    vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason: 'unauthorized' })
    const refused = await acquireInteractiveMic({ audio: true }, 'conversation').catch((error: unknown) => error)
    expect(isTransientAdmissionFailure(refused)).toBe(false)
    expect(isTransientAdmissionFailure(new Error('Microphone admission is unavailable for this window.'))).toBe(false)
  })

  it('hands the revoke reason to the cleanups, and only a preemption or a local end lets a probe come back', async () => {
    const env = setup()
    const { acquireInteractiveMic, isTransientAdmissionFailure, isTransientLeaseEnd } = await import(
      './input-mic-admission'
    )
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    const cleanup = vi.fn()
    admitted.admission.onRevoke(cleanup)
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'screen-locked' })
    expect(cleanup).toHaveBeenCalledExactlyOnceWith('screen-locked')
    const late = vi.fn()
    admitted.admission.onRevoke(late)
    expect(late).toHaveBeenCalledExactlyOnceWith('screen-locked')

    const second = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(second.promise)
    const duringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(2))
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'screen-locked' })
    second.resolve(mediaStream(env.track))
    const lockedDuringStartup = await duringStartup.catch((error: unknown) => error)
    expect(lockedDuringStartup).toBeInstanceOf(Error)
    expect(isTransientAdmissionFailure(lockedDuringStartup)).toBe(false)

    const third = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(third.promise)
    const preemptedDuringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(3))
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'arbitration-preempted' })
    third.resolve(mediaStream(env.track))
    expect(isTransientAdmissionFailure(await preemptedDuringStartup.catch((error: unknown) => error))).toBe(true)

    expect(isTransientLeaseEnd(undefined)).toBe(true)
    expect(isTransientLeaseEnd('arbitration-preempted')).toBe(true)
    for (const reason of [
      'user-stop',
      'cancelled',
      'owner-replaced',
      'window-hidden',
      'auth-revoked',
      'sign-out',
      'device-change',
      'system-suspend',
      'screen-locked',
      'shutdown',
      'renderer-reset'
    ] as const) {
      expect(isTransientLeaseEnd(reason)).toBe(false)
    }
  })

  it('names every refusal made on behalf of main, and tells lease-end listeners once per lease with the reason', async () => {
    const env = setup()
    const { acquireInteractiveMic, isAdmissionRefusal, onInteractiveLeaseEnded } = await import('./input-mic-admission')
    vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason: 'busy' })
    const busy = await acquireInteractiveMic({ audio: true }, 'conversation').catch((error: unknown) => error)
    expect(isAdmissionRefusal(busy)).toBe(true)
    expect(isAdmissionRefusal(new Error('Microphone admission is unavailable for this window.'))).toBe(true)
    expect(isAdmissionRefusal(new DOMException('Microphone admission was cancelled.', 'AbortError'))).toBe(false)
    expect(isAdmissionRefusal(new DOMException('Permission denied', 'NotAllowedError'))).toBe(false)
    expect(isAdmissionRefusal(new Error('boom'))).toBe(false)

    const ended = vi.fn()
    const off = onInteractiveLeaseEnded(ended)
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    await admitted.admission.release()
    expect(ended).toHaveBeenCalledTimes(1)
    expect(ended.mock.calls[0]?.[0]).toBeUndefined()

    const second = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(second.promise)
    const next = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(2))
    second.resolve(mediaStream(env.track))
    const revokable = await next
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'screen-locked' })
    expect(ended).toHaveBeenCalledTimes(2)
    expect(ended.mock.calls[1]?.[0]).toBe('screen-locked')
    await revokable.admission.release()
    expect(ended).toHaveBeenCalledTimes(2)

    const third = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(third.promise)
    const duringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(3))
    env.changeDevice()
    third.resolve(mediaStream(env.track))
    expect(isAdmissionRefusal(await duringStartup.catch((error: unknown) => error))).toBe(true)
    expect(ended).toHaveBeenCalledTimes(3)

    off()
    const fourth = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(fourth.promise)
    vi.mocked(window.toto.confirmInputSession).mockResolvedValueOnce(false)
    const unconfirmed = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(4))
    fourth.resolve(mediaStream(env.track))
    expect(isAdmissionRefusal(await unconfirmed.catch((error: unknown) => error))).toBe(true)
    expect(ended).toHaveBeenCalledTimes(3)
  })

  it('carries the revoke reason on an unconfirmed capture, and only busy or a preempted confirm may wait for the lease end', async () => {
    const env = setup()
    const { acquireInteractiveMic, isAdmissionRefusal, isHeldByAnotherLease } = await import('./input-mic-admission')
    vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason: 'busy' })
    const busy = await acquireInteractiveMic({ audio: true }, 'conversation').catch((error: unknown) => error)
    expect(isHeldByAnotherLease(busy)).toBe(true)

    const confirmation = deferred<boolean>()
    vi.mocked(window.toto.confirmInputSession).mockReturnValueOnce(confirmation.promise)
    const preempted = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    await vi.waitFor(() => expect(window.toto.confirmInputSession).toHaveBeenCalledOnce())
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'arbitration-preempted' })
    confirmation.resolve(true)
    const preemptedDuringConfirm = await preempted.catch((error: unknown) => error)
    expect(preemptedDuringConfirm).toBeInstanceOf(Error)
    expect((preemptedDuringConfirm as Error).cause).toBe('arbitration-preempted')
    expect(isAdmissionRefusal(preemptedDuringConfirm)).toBe(true)
    expect(isHeldByAnotherLease(preemptedDuringConfirm)).toBe(true)

    const second = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(second.promise)
    const lateConfirmation = deferred<boolean>()
    vi.mocked(window.toto.confirmInputSession).mockReturnValueOnce(lateConfirmation.promise)
    const locked = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(2))
    second.resolve(mediaStream(env.track))
    await vi.waitFor(() => expect(window.toto.confirmInputSession).toHaveBeenCalledTimes(2))
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'screen-locked' })
    lateConfirmation.resolve(true)
    const lockedDuringConfirm = await locked.catch((error: unknown) => error)
    expect((lockedDuringConfirm as Error).cause).toBe('screen-locked')
    expect(isAdmissionRefusal(lockedDuringConfirm)).toBe(true)
    expect(isHeldByAnotherLease(lockedDuringConfirm)).toBe(false)

    const third = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(third.promise)
    vi.mocked(window.toto.confirmInputSession).mockResolvedValueOnce(false)
    const hidden = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(3))
    third.resolve(mediaStream(env.track))
    const refusedConfirm = await hidden.catch((error: unknown) => error)
    expect((refusedConfirm as Error).cause).toBeUndefined()
    expect(isHeldByAnotherLease(refusedConfirm)).toBe(false)

    const fourth = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(fourth.promise)
    const lockedDuringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(4))
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'screen-locked' })
    fourth.resolve(mediaStream(env.track))
    expect(isHeldByAnotherLease(await lockedDuringStartup.catch((error: unknown) => error))).toBe(false)

    const fifth = deferred<MediaStream>()
    env.getUserMedia.mockReturnValueOnce(fifth.promise)
    const preemptedDuringStartup = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledTimes(5))
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'arbitration-preempted' })
    fifth.resolve(mediaStream(env.track))
    expect(isHeldByAnotherLease(await preemptedDuringStartup.catch((error: unknown) => error))).toBe(false)

    for (const reason of [
      'window_hidden',
      'screen_locked',
      'system_suspend',
      'meeting_reserved',
      'unauthorized',
      'shutdown',
      'invalid_request',
      'stale_session'
    ] as const) {
      vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason })
      const refused = await acquireInteractiveMic({ audio: true }, 'conversation').catch((error: unknown) => error)
      expect(isAdmissionRefusal(refused)).toBe(true)
      expect(isHeldByAnotherLease(refused)).toBe(false)
    }
    expect(isHeldByAnotherLease(new Error('Microphone admission is unavailable for this window.'))).toBe(false)
    expect(isHeldByAnotherLease(new DOMException('Microphone admission was cancelled.', 'AbortError'))).toBe(false)
    expect(isHeldByAnotherLease(new DOMException('Permission denied', 'NotAllowedError'))).toBe(false)
  })

  it('stops and releases the stream when main refuses post-capture confirmation', async () => {
    const env = setup()
    vi.mocked(window.toto.confirmInputSession).mockResolvedValue(false)
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow('confirmed by main')
    expect(window.toto.confirmInputSession).toHaveBeenCalledExactlyOnceWith(lease.sessionId, context)
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledOnce()
  })

  it('stops only physical media twice without ending the exact lease', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending

    admitted.stopMedia()
    admitted.stopMedia()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).not.toHaveBeenCalled()

    await admitted.admission.release()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
  })

  it('keeps physical stop idempotent while exact session and revision revocation ends the lease', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending

    admitted.stopMedia()
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision + 1, reason: 'auth-revoked' })
    expect(admitted.admission.revoked).toBe(false)
    expect(env.stopInputSession).not.toHaveBeenCalled()
    env.revokeInput({ sessionId: lease.sessionId, revision: lease.revision, reason: 'auth-revoked' })

    expect(admitted.admission.revoked).toBe(true)
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).not.toHaveBeenCalled()
    await admitted.admission.release()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).not.toHaveBeenCalled()
  })

  it('does not stop an already physically stopped stream again on abort release', async () => {
    const env = setup()
    const controller = new AbortController()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending

    admitted.stopMedia()
    controller.abort()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
  })

  it('does not stop an already physically stopped stream again on device change', async () => {
    const env = setup()
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation')
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending

    admitted.stopMedia()
    env.changeDevice()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
  })

  it('keeps late confirmation from reviving media after abort', async () => {
    const env = setup()
    const controller = new AbortController()
    const confirmation = deferred<boolean>()
    vi.mocked(window.toto.confirmInputSession).mockReturnValue(confirmation.promise)
    const { acquireInteractiveMic } = await import('./input-mic-admission')
    const pending = acquireInteractiveMic({ audio: true }, 'conversation', 'deliberate-talk', controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    await vi.waitFor(() => expect(window.toto.confirmInputSession).toHaveBeenCalledOnce())

    controller.abort()
    confirmation.resolve(true)
    await expect(pending).rejects.toThrow('confirmed by main')

    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.stopInputSession).toHaveBeenCalledExactlyOnceWith({ sessionId: lease.sessionId }, context)
    expect(window.toto.confirmInputSession).toHaveBeenCalledExactlyOnceWith(lease.sessionId, context)
  })
})

describe('meeting microphone admission lifecycle', () => {
  it('does not request capture when already cancelled and releases a grant cancelled before getUserMedia', async () => {
    const env = setup()
    const { acquireMeetingMic } = await import('./input-mic-admission')
    const alreadyCancelled = new AbortController()
    alreadyCancelled.abort()
    await expect(acquireMeetingMic({ audio: true }, 654, alreadyCancelled.signal)).rejects.toThrow('cancelled')
    expect(window.toto.meetingMicAdmission).not.toHaveBeenCalled()

    const controller = new AbortController()
    const pending = acquireMeetingMic({ audio: true }, 654, controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    controller.abort()
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.releaseMeetingMicCapture).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000001')
  })

  it('does not open the microphone if cancellation lands while the meeting capture listeners are installed', async () => {
    const env = setup()
    const controller = new AbortController()
    vi.mocked(env.mediaDevices.addEventListener).mockImplementationOnce(() => controller.abort())
    const { acquireMeetingMic } = await import('./input-mic-admission')

    await expect(acquireMeetingMic({ audio: true }, 654, controller.signal)).rejects.toThrow('cancelled')

    expect(env.getUserMedia).not.toHaveBeenCalled()
    expect(env.releaseMeetingMicCapture).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000001')
  })

  it('releases a pending meeting grant and stops its late stream on device change', async () => {
    const env = setup()
    const { acquireMeetingMic } = await import('./input-mic-admission')
    const pending = acquireMeetingMic({ audio: true }, 654)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.changeDevice()
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.releaseMeetingMicCapture).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000001')
  })

  it('stops a late meeting stream after revocation during getUserMedia', async () => {
    const env = setup()
    const { acquireMeetingMic } = await import('./input-mic-admission')
    const pending = acquireMeetingMic({ audio: true }, 654)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.revokeMeeting({ captureId: '00000000-0000-4000-8000-000000000001', startedAt: 654, reason: 'owner-replaced' })
    env.capture.resolve(mediaStream(env.track))
    await expect(pending).rejects.toThrow()
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.releaseMeetingMicCapture).not.toHaveBeenCalled()
  })

  it('releases an established meeting stream and exact grant exactly once', async () => {
    const env = setup()
    const { acquireMeetingMic } = await import('./input-mic-admission')
    const pending = acquireMeetingMic({ audio: true }, 654)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    await Promise.all([admitted.release(), admitted.release()])
    expect(env.track.stop).toHaveBeenCalledOnce()
    expect(env.releaseMeetingMicCapture).toHaveBeenCalledExactlyOnceWith('00000000-0000-4000-8000-000000000001')
  })

  it('detaches the abort and devicechange listeners when an established meeting capture starts and releases', async () => {
    const env = setup()
    const controller = new AbortController()
    const removeAbort = vi.spyOn(controller.signal, 'removeEventListener')
    const { acquireMeetingMic } = await import('./input-mic-admission')
    const pending = acquireMeetingMic({ audio: true }, 654, controller.signal)
    await vi.waitFor(() => expect(env.getUserMedia).toHaveBeenCalledOnce())
    env.capture.resolve(mediaStream(env.track))
    const admitted = await pending
    // An established meeting stream keeps its device; a later device change cannot release it.
    expect(env.mediaDevices.removeEventListener).toHaveBeenCalledWith('devicechange', expect.any(Function))
    await admitted.release()
    expect(removeAbort).toHaveBeenCalledWith('abort', expect.any(Function))
    controller.abort()
    expect(env.releaseMeetingMicCapture).toHaveBeenCalledOnce()
  })

  it('a main-owned slot the renderer never opened ends the meter wait only when that slot is released', async () => {
    const env = setup()
    vi.mocked(window.toto.startInputSession).mockResolvedValueOnce({ ok: false, reason: 'busy' })
    const { acquireInteractiveMic, onInteractiveLeaseEnded } = await import('./input-mic-admission')
    await acquireInteractiveMic({ audio: true }, 'conversation').catch(() => undefined)
    const ended: Array<string | undefined> = []
    onInteractiveLeaseEnded((reason) => ended.push(reason))
    env.revokeInput({ sessionId: 'b'.repeat(48), revision: 1, reason: 'arbitration-preempted' })
    expect(ended).toEqual(['arbitration-preempted'])
    env.revokeInput({ sessionId: 'c'.repeat(48), revision: 1, reason: 'screen-locked' })
    expect(ended).toEqual(['arbitration-preempted'])
  })
})
