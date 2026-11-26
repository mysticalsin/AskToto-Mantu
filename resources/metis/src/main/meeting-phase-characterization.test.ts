import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InputSessionStopReason } from '@shared/input-session'
import { noteRecording, recordingStartedAt } from './features/live-coach/recording-session'
import { InputSessionAuthority } from './input-session-authority'
import { createListeningStateHandler } from './listening-state-ipc'
import { MeetingMicCaptureAuthority } from './meeting-mic-capture-authority'
import { MeetingStartActivationAuthority } from './meeting-start-activation-authority'
import { InputSessionLifecycleController } from './lifecycle/input-session-lifecycle-controller'
import { captureActiveForDownloads, captureActiveForWindowRestart } from './lifecycle/window-restart'

afterEach(() => {
  noteRecording(false)
})

describe('meeting reservation behavior that main already exposes', () => {
  it('an accepted start reserves the meeting clock and a matching stop clears it', () => {
    const sessions = new InputSessionAuthority()
    expect(sessions.reserveMeeting(1_700)).toBe(true)
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(sessions.meetingStartedAt).toBe(1_700)
    expect(sessions.releaseMeeting(1_700)).toBe(true)
    expect(sessions.hasMeetingReservation).toBe(false)
    expect(sessions.meetingStartedAt).toBeNull()
  })

  it('a stale stop and a non-positive start do nothing', () => {
    const sessions = new InputSessionAuthority()
    expect(sessions.reserveMeeting(0)).toBe(false)
    expect(sessions.reserveMeeting(-1)).toBe(false)
    expect(sessions.hasMeetingReservation).toBe(false)
    expect(sessions.reserveMeeting(40)).toBe(true)
    expect(sessions.releaseMeeting(39)).toBe(false)
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(sessions.meetingStartedAt).toBe(40)
  })

  it('interactive hard stop leaves the meeting reservation for the meeting teardown', () => {
    const sessions = new InputSessionAuthority()
    sessions.reserveMeeting(80)
    sessions.hardStop('screen-locked')
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(sessions.meetingStartedAt).toBe(80)
  })

  it('quit keeps the reservation until shutdown, then the clock is gone', () => {
    const sessions = new InputSessionAuthority()
    sessions.reserveMeeting(90)
    sessions.beginShutdown()
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(sessions.meetingStartedAt).toBe(90)
    sessions.shutdown()
    expect(sessions.meetingStartedAt).toBeNull()
    expect(sessions.hasMeetingReservation).toBe(false)
  })
})

describe('listening-state IPC outcomes', () => {
  function handler(accept: (change: { on: boolean; startedAt?: number }) => boolean) {
    const deps = {
      assertMainWindow: vi.fn(),
      requireAuth: vi.fn(() => true),
      acceptTransition: vi.fn((change: { on: boolean; startedAt?: number }) => accept(change)),
      consumeMeetingStartActivation: vi.fn(() => true),
      setListeningActive: vi.fn(),
      setTrayRecording: vi.fn(),
      setRecordingPowerSaveBlock: vi.fn(),
      onMeetingStart: vi.fn(),
      releaseParakeet: vi.fn(async () => undefined),
      releaseSpeakerEmbedding: vi.fn(async () => undefined)
    }
    return { run: createListeningStateHandler(deps), deps }
  }

  it('an accepted start records the coach session, arms tray and power, and resets the meeting boundary', async () => {
    const { run, deps } = handler(() => true)
    expect(recordingStartedAt()).toBeNull()
    await expect(run({}, { on: true, startedAt: 5 })).resolves.toBe(true)
    expect(recordingStartedAt()).not.toBeNull()
    expect(deps.setTrayRecording).toHaveBeenCalledWith(true)
    expect(deps.setRecordingPowerSaveBlock).toHaveBeenCalledWith(true)
    expect(deps.onMeetingStart).toHaveBeenCalledTimes(1)
    expect(deps.releaseParakeet).not.toHaveBeenCalled()
    expect(deps.releaseSpeakerEmbedding).not.toHaveBeenCalled()
  })

  it('a matching stop clears the coach session and waits for both native releases', async () => {
    const { run, deps } = handler(() => true)
    await run({}, { on: true, startedAt: 5 })
    await expect(run({}, { on: false, startedAt: 5 })).resolves.toBe(true)
    expect(recordingStartedAt()).toBeNull()
    expect(deps.setTrayRecording).toHaveBeenLastCalledWith(false)
    expect(deps.setRecordingPowerSaveBlock).toHaveBeenLastCalledWith(false)
    expect(deps.releaseParakeet).toHaveBeenCalledTimes(1)
    expect(deps.releaseSpeakerEmbedding).toHaveBeenCalledTimes(1)
    expect(deps.onMeetingStart).toHaveBeenCalledTimes(1)
  })

  it('a rejected start or stop has no tray, power, coach, or native side effects', async () => {
    const { run, deps } = handler(() => false)
    await expect(run({}, { on: true, startedAt: 5 })).resolves.toBe(false)
    await expect(run({}, { on: false, startedAt: 5 })).resolves.toBe(false)
    expect(recordingStartedAt()).toBeNull()
    expect(deps.setListeningActive).not.toHaveBeenCalled()
    expect(deps.setTrayRecording).not.toHaveBeenCalled()
    expect(deps.setRecordingPowerSaveBlock).not.toHaveBeenCalled()
    expect(deps.onMeetingStart).not.toHaveBeenCalled()
    expect(deps.releaseParakeet).not.toHaveBeenCalled()
    expect(deps.releaseSpeakerEmbedding).not.toHaveBeenCalled()
  })
})

function captureState(input: {
  meeting?: boolean
  phase?: string
  loopback?: boolean
  selfTest?: boolean
  cloud?: boolean
  legacy?: boolean
}) {
  const phaseMeansLive =
    input.phase !== undefined && input.phase !== 'idle' && input.phase !== 'drained'
  const meeting = input.meeting ?? (phaseMeansLive || input.legacy === true)
  const loopback = input.loopback ?? false
  return {
    listeningActive: meeting,
    audioArmed: loopback,
    legacyListeningActive: input.legacy ?? false,
    cloudSttActive: input.cloud ?? false,
    audioSelfTest: input.selfTest ?? false,
    meetingPhase: input.phase ?? (meeting ? 'capturing' : 'idle'),
    loopbackArmed: loopback
  }
}

describe('download pause versus window-restart capture', () => {
  it('a live meeting pauses downloads and blocks a window restart', () => {
    const live = captureState({ phase: 'capturing', meeting: true }) as never
    expect(captureActiveForDownloads(live)).toBe(true)
    expect(captureActiveForWindowRestart(live)).toBe(true)
  })

  it('a setup self-test loopback does not pause downloads, and a real loopback does', () => {
    const selfTest = captureState({ phase: 'idle', loopback: true, selfTest: true }) as never
    const loopback = captureState({ phase: 'idle', loopback: true }) as never
    expect(captureActiveForDownloads(selfTest)).toBe(false)
    expect(captureActiveForWindowRestart(selfTest)).toBe(true)
    expect(captureActiveForDownloads(loopback)).toBe(true)
  })

  it('a self-test does not hide a live meeting, and legacy listening still counts', () => {
    const both = captureState({ phase: 'paused', meeting: true, loopback: true, selfTest: true }) as never
    const legacy = captureState({ legacy: true, phase: 'admitting' }) as never
    expect(captureActiveForDownloads(both)).toBe(true)
    expect(captureActiveForDownloads(legacy)).toBe(true)
    expect(captureActiveForWindowRestart(legacy)).toBe(true)
  })
})

describe('forced meeting teardown', () => {
  function teardown(reason: InputSessionStopReason, disposition: 'close' | 'discard' = 'close') {
    const events: string[] = []
    const authority = new InputSessionAuthority()
    authority.reserveMeeting(654)
    const activation = new MeetingStartActivationAuthority({
      state: () => ({
        mainWebContentsId: 1,
        mainFrameId: '11:22',
        isWindowVisible: true,
        isAuthenticated: true,
        isStartAllowed: true,
        currentUrl: 'file:///renderer/index.html',
        context: { authSessionGeneration: 1, contextRevision: 0 }
      })
    })
    const mic = new MeetingMicCaptureAuthority({
      currentState: () => ({
        mainWebContentsId: 1,
        isWindowVisible: true,
        isAuthenticated: true,
        currentUrl: 'file:///renderer/index.html',
        context: { authSessionGeneration: 1, contextRevision: 0 },
        meetingStartedAt: authority.hasMeetingReservation ? authority.meetingStartedAt : null
      }),
      createCaptureId: () => '00000000-0000-4000-8000-000000000654',
      onRevoked: () => undefined
    })
    const send = vi.fn()
    const discard = vi.fn(() => {
      events.push('discard')
      authority.releaseMeeting(authority.meetingStartedAt)
    })
    const deps = {
      inputSessionAuthority: authority,
      meetingStartActivationAuthority: activation,
      meetingMicCaptureAuthority: mic,
      meetingMicCaptureRevokedChannel: 'meeting:mic-capture-revoked',
      incrementInputSessionContextRevision: () => undefined,
      getWindow: () => ({ isDestroyed: () => false, webContents: { id: 1, send } }),
      getMeetingCaptureOwnerWebContentsId: () => 1,
      setMeetingCaptureOwnerWebContentsId: () => undefined,
      getActiveLiveSpeakerStartedAt: () => 654,
      setActiveLiveSpeakerStartedAt: () => undefined,
      discardActiveLiveSpeakerSession: discard,
      closeLiveSpeakerReceipt: (startedAt: number) => events.push(`close:${startedAt}`),
      setLegacyListeningActive: () => undefined,
      setListeningActive: () => undefined,
      setTrayRecording: (on: boolean) => events.push(`tray:${on}`),
      setRecordingPowerSaveBlock: (on: boolean) => events.push(`power:${on}`),
      parakeetRelease: vi.fn(async () => undefined),
      releaseSpeakerEmbedding: vi.fn(async () => undefined)
    }
    const controller = new InputSessionLifecycleController(deps)
    controller.hardStopMeetingCapture(reason, disposition)
    return { authority, send, discard, events, deps }
  }

  it.each(['screen-locked', 'system-suspend', 'sign-out', 'auth-revoked', 'owner-replaced', 'shutdown'] as const)(
    'force revoke %s clears the reservation, tells the renderer, and drops tray, power, and native engines',
    (reason) => {
      const { authority, send, events, deps } = teardown(reason)
      expect(authority.hasMeetingReservation).toBe(false)
      expect(send).toHaveBeenCalledWith('meeting:mic-capture-revoked', { startedAt: 654, reason })
      expect(events).toContain('tray:false')
      expect(events).toContain('power:false')
      expect(deps.parakeetRelease).toHaveBeenCalledTimes(1)
      expect(deps.releaseSpeakerEmbedding).toHaveBeenCalledTimes(1)
    }
  )

  it('a renderer crash discards the live speaker session without closing a snapshot receipt', () => {
    const { authority, discard, events, deps } = teardown('owner-replaced', 'discard')
    expect(discard).toHaveBeenCalledTimes(1)
    expect(events.some((event) => event.startsWith('close:'))).toBe(false)
    expect(authority.hasMeetingReservation).toBe(false)
    expect(events).toContain('tray:false')
    expect(events).toContain('power:false')
    expect(deps.parakeetRelease).toHaveBeenCalledTimes(1)
    expect(deps.releaseSpeakerEmbedding).toHaveBeenCalledTimes(1)
  })
})
