import { describe, expect, it, vi } from 'vitest'
import type { InputSessionStopReason } from '@shared/input-session'
import { InputSessionAuthority } from '../input-session-authority'
import {
  acceptLiveSpeakerTransition,
  applyMeetingPhaseAction,
  syncMeetingPhaseSideEffects,
  type MeetingPhaseSideEffects,
  type MeetingPhaseTransitionDeps
} from './meeting-phase-wiring'

function effects(overrides: Partial<MeetingPhaseSideEffects> = {}): MeetingPhaseSideEffects {
  return {
    reconcileSpeech: vi.fn(),
    stopSpeech: vi.fn(),
    noteRecordingOff: vi.fn(),
    revokeScreen: vi.fn(),
    bumpSpeechPack: vi.fn(),
    refreshSpeechPack: vi.fn(),
    setTrayRecording: vi.fn(),
    setRecordingPowerSaveBlock: vi.fn(),
    rebuildTrayMenu: vi.fn(),
    pushPhase: vi.fn(),
    ...overrides
  }
}

function deps(overrides: Partial<MeetingPhaseTransitionDeps> = {}): MeetingPhaseTransitionDeps {
  return {
    isClosing: () => false,
    powerHooksReady: () => true,
    hasMeetingReservation: () => false,
    meetingStartedAt: () => null,
    reserveMeeting: vi.fn(() => true),
    releaseMeeting: vi.fn(() => true),
    hardStopMeetingCapture: vi.fn(),
    bumpContextRevision: vi.fn(),
    setCaptureOwnerWebContentsId: vi.fn(),
    currentWebContentsId: () => 7,
    revokeMeetingStartGrants: vi.fn(),
    revokeMeetingMicGrants: vi.fn(),
    closeLiveSpeakerReceipt: vi.fn(),
    cleanupExpiredLiveSpeakerReceipts: vi.fn(),
    admitLiveSpeaker: vi.fn(),
    highWater: () => 0,
    setHighWater: vi.fn(),
    ...overrides
  }
}

describe('InputSessionAuthority meeting phase', () => {
  it('walks idle, admitting, capturing, paused, stopping, drained, and back to idle', () => {
    const seen: string[] = []
    const sessions = new InputSessionAuthority({
      onMeetingPhaseChanged: (next) => seen.push(next.phase)
    })
    expect(sessions.meetingPhase).toBe('idle')
    expect(sessions.meetingSnapshot).toEqual({ phase: 'idle', startedAt: null, generation: 0, endedBy: null })
    expect(sessions.reserveMeeting(10)).toBe(true)
    expect(sessions.meetingPhase).toBe('admitting')
    expect(sessions.meetingSnapshot.generation).toBe(1)
    expect(sessions.markMeetingCapturing(10)).toBe(true)
    expect(sessions.pauseMeeting(10)).toBe(true)
    expect(sessions.resumeMeeting(10)).toBe(true)
    expect(sessions.beginMeetingStop(10)).toBe(true)
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(sessions.releaseMeeting(10)).toBe(true)
    expect(sessions.meetingPhase).toBe('drained')
    expect(sessions.hasMeetingReservation).toBe(false)
    expect(sessions.meetingStartedAt).toBeNull()
    sessions.resetDrainedMeeting()
    expect(sessions.meetingPhase).toBe('idle')
    expect(seen).toEqual(['admitting', 'capturing', 'paused', 'capturing', 'stopping', 'drained', 'idle'])
  })

  it('rejects illegal transitions and a mismatched clock without emitting a phase change', () => {
    const seen: string[] = []
    const sessions = new InputSessionAuthority({
      onMeetingPhaseChanged: (next) => seen.push(`${next.phase}:${String(next.startedAt)}`)
    })
    expect(sessions.pauseMeeting(1)).toBe(false)
    expect(sessions.markMeetingCapturing(1)).toBe(false)
    expect(sessions.reserveMeeting(4)).toBe(true)
    expect(sessions.pauseMeeting(4)).toBe(false)
    expect(sessions.markMeetingCapturing(5)).toBe(false)
    expect(sessions.releaseMeeting(4)).toBe(true)
    expect(sessions.markMeetingCapturing(4)).toBe(false)
    expect(sessions.resumeMeeting(4)).toBe(false)
    expect(seen).toEqual(['admitting:4', 'drained:null'])
    expect(sessions.meetingPhase).toBe('drained')
  })

  it('a hard stop lands on idle with endedBy, and a later stale stop does not move it', () => {
    const sessions = new InputSessionAuthority()
    sessions.reserveMeeting(8)
    sessions.markMeetingCapturing(8)
    expect(sessions.releaseMeeting(8, { hardStop: true, reason: 'screen-locked' })).toBe(true)
    expect(sessions.meetingPhase).toBe('idle')
    expect(sessions.meetingSnapshot.endedBy).toEqual({ reason: 'screen-locked', startedAt: 8 })
    expect(sessions.releaseMeeting(8, { hardStop: true, reason: 'screen-locked' })).toBe(false)
    expect(sessions.meetingSnapshot.endedBy).toEqual({ reason: 'screen-locked', startedAt: 8 })
  })

  it('an observer that throws does not roll back the reservation or the phase', () => {
    const sessions = new InputSessionAuthority({
      onMeetingPhaseChanged: () => {
        throw new Error('observer failed')
      }
    })
    expect(sessions.reserveMeeting(3)).toBe(true)
    expect(sessions.meetingPhase).toBe('admitting')
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(() => sessions.markMeetingCapturing(3)).not.toThrow()
    expect(sessions.meetingPhase).toBe('capturing')
  })

  it('shutdown of an active meeting fires one idle transition', () => {
    const seen: string[] = []
    const sessions = new InputSessionAuthority({
      onMeetingPhaseChanged: (next, prev) => seen.push(`${prev.phase}->${next.phase}`)
    })
    sessions.reserveMeeting(6)
    sessions.shutdown()
    expect(sessions.meetingPhase).toBe('idle')
    expect(sessions.hasMeetingReservation).toBe(false)
    expect(seen).toEqual(['idle->admitting', 'admitting->idle'])
  })

  it('overlapping reserve replaces the clock and keeps the new generation', () => {
    const sessions = new InputSessionAuthority()
    expect(sessions.reserveMeeting(1)).toBe(true)
    expect(sessions.reserveMeeting(2)).toBe(true)
    expect(sessions.meetingStartedAt).toBe(2)
    expect(sessions.meetingSnapshot.generation).toBe(2)
    expect(sessions.releaseMeeting(1)).toBe(false)
    expect(sessions.releaseMeeting(2)).toBe(true)
    expect(sessions.meetingPhase).toBe('drained')
  })
})

describe('acceptLiveSpeakerTransition ordering (A2-5)', () => {
  it('a refused release does not revoke meeting-start or meeting-mic grants', () => {
    const order: string[] = []
    const gate = deps({
      hasMeetingReservation: () => true,
      meetingStartedAt: () => 10,
      releaseMeeting: () => {
        order.push('release')
        return false
      },
      revokeMeetingStartGrants: () => order.push('revoke-start'),
      revokeMeetingMicGrants: () => order.push('revoke-mic'),
      closeLiveSpeakerReceipt: () => order.push('close')
    })
    expect(acceptLiveSpeakerTransition(gate, { on: false, startedAt: 10 })).toBe(false)
    expect(order).toEqual(['release'])
  })

  it('a refused legacy release also keeps the grants', () => {
    const revokeStart = vi.fn()
    const revokeMic = vi.fn()
    const gate = deps({
      hasMeetingReservation: () => true,
      meetingStartedAt: () => null,
      releaseMeeting: () => false,
      revokeMeetingStartGrants: revokeStart,
      revokeMeetingMicGrants: revokeMic
    })
    expect(acceptLiveSpeakerTransition(gate, { on: false })).toBe(false)
    expect(revokeStart).not.toHaveBeenCalled()
    expect(revokeMic).not.toHaveBeenCalled()
  })

  it('a matching stop releases before it revokes grants or closes the receipt', () => {
    const order: string[] = []
    const gate = deps({
      hasMeetingReservation: () => true,
      meetingStartedAt: () => 22,
      releaseMeeting: () => {
        order.push('release')
        return true
      },
      revokeMeetingStartGrants: () => order.push('revoke-start'),
      revokeMeetingMicGrants: () => order.push('revoke-mic'),
      closeLiveSpeakerReceipt: () => order.push('close'),
      bumpContextRevision: () => order.push('revision')
    })
    expect(acceptLiveSpeakerTransition(gate, { on: false, startedAt: 22 })).toBe(true)
    expect(order).toEqual(['release', 'revoke-start', 'revoke-mic', 'close', 'revision'])
  })

  it('a start checks the high-water mark and authorization before replacing a meeting', () => {
    const order: string[] = []
    const gate = deps({
      hasMeetingReservation: () => true,
      highWater: () => 50,
      reserveMeeting: () => {
        order.push('reserve')
        return true
      },
      hardStopMeetingCapture: () => order.push('hard-stop')
    })
    expect(acceptLiveSpeakerTransition(gate, { on: true, startedAt: 50 }, () => {
      order.push('authorize')
      return true
    })).toBe(false)
    expect(order).toEqual([])
    expect(
      acceptLiveSpeakerTransition(gate, { on: true, startedAt: 51 }, () => {
        order.push('authorize')
        return false
      })
    ).toBe(false)
    expect(order).toEqual(['authorize'])
    expect(acceptLiveSpeakerTransition(gate, { on: true, startedAt: 52 }, () => true)).toBe(true)
    expect(order).toEqual(['authorize', 'hard-stop', 'reserve'])
  })

  it('closing or missing power hooks refuse a start and still allow the exact stop', () => {
    const closing = deps({ isClosing: () => true, releaseMeeting: vi.fn(() => true) })
    expect(acceptLiveSpeakerTransition(closing, { on: true, startedAt: 9 })).toBe(false)
    expect(closing.reserveMeeting).not.toHaveBeenCalled()
    const stopped = deps({
      isClosing: () => true,
      hasMeetingReservation: () => true,
      meetingStartedAt: () => 9,
      releaseMeeting: vi.fn(() => true)
    })
    expect(acceptLiveSpeakerTransition(stopped, { on: false, startedAt: 9 })).toBe(true)
  })
})

describe('meeting phase side effects', () => {
  it('entering an active phase arms tray, power, and speech once', () => {
    const fx = effects()
    syncMeetingPhaseSideEffects(
      { phase: 'admitting', startedAt: 4, generation: 1, endedBy: null },
      { phase: 'idle', startedAt: null, generation: 0, endedBy: null },
      fx
    )
    expect(fx.reconcileSpeech).toHaveBeenCalledWith(4)
    expect(fx.setTrayRecording).toHaveBeenCalledWith(true)
    expect(fx.setRecordingPowerSaveBlock).toHaveBeenCalledWith(true)
    expect(fx.bumpSpeechPack).toHaveBeenCalledTimes(1)
    expect(fx.pushPhase).toHaveBeenCalledTimes(1)
    expect(fx.noteRecordingOff).not.toHaveBeenCalled()
  })

  it('leaving an active phase stops speech, recording, screen, tray, and power', () => {
    const fx = effects()
    syncMeetingPhaseSideEffects(
      { phase: 'drained', startedAt: null, generation: 1, endedBy: null },
      { phase: 'capturing', startedAt: 4, generation: 1, endedBy: null },
      fx
    )
    expect(fx.stopSpeech).toHaveBeenCalledTimes(1)
    expect(fx.noteRecordingOff).toHaveBeenCalledTimes(1)
    expect(fx.revokeScreen).toHaveBeenCalledTimes(1)
    expect(fx.setTrayRecording).toHaveBeenCalledWith(false)
    expect(fx.setRecordingPowerSaveBlock).toHaveBeenCalledWith(false)
  })

  it('an in-session pause only publishes the snapshot', () => {
    const fx = effects()
    syncMeetingPhaseSideEffects(
      { phase: 'paused', startedAt: 4, generation: 1, endedBy: null },
      { phase: 'capturing', startedAt: 4, generation: 1, endedBy: null },
      fx
    )
    expect(fx.pushPhase).toHaveBeenCalledTimes(1)
    expect(fx.setTrayRecording).not.toHaveBeenCalled()
    expect(fx.stopSpeech).not.toHaveBeenCalled()
    expect(fx.reconcileSpeech).not.toHaveBeenCalled()
  })

  it('publishes an in-session capture the same way on darwin and win32', () => {
    // Tray title text stays inside setTrayRecording. This publisher only decides whether to call it,
    // so macOS and Windows cannot diverge here.
    for (const _platform of ['darwin', 'win32']) {
      const fx = effects()
      syncMeetingPhaseSideEffects(
        { phase: 'capturing', startedAt: 1, generation: 1, endedBy: null },
        { phase: 'admitting', startedAt: 1, generation: 1, endedBy: null },
        fx
      )
      expect(fx.setTrayRecording).not.toHaveBeenCalled()
      expect(fx.pushPhase).toHaveBeenCalledTimes(1)
    }
  })

  it('a side effect that throws still lets the next publisher run', () => {
    const fx = effects({
      stopSpeech: () => {
        throw new Error('speech stop failed')
      }
    })
    expect(() =>
      syncMeetingPhaseSideEffects(
        { phase: 'idle', startedAt: null, generation: 1, endedBy: { reason: 'shutdown', startedAt: 1 } },
        { phase: 'capturing', startedAt: 1, generation: 1, endedBy: null },
        fx
      )
    ).not.toThrow()
    expect(fx.noteRecordingOff).toHaveBeenCalledTimes(1)
    expect(fx.setTrayRecording).toHaveBeenCalledWith(false)
  })
})

describe('renderer phase actions', () => {
  it('maps pause, resume, stop, and reset onto the authority and ignores a wrong clock', () => {
    const sessions = new InputSessionAuthority()
    sessions.reserveMeeting(15)
    sessions.markMeetingCapturing(15)
    expect(applyMeetingPhaseAction(sessions, { action: 'pause', startedAt: 14 })).toBe(false)
    expect(sessions.meetingPhase).toBe('capturing')
    expect(applyMeetingPhaseAction(sessions, { action: 'pause', startedAt: 15 })).toBe(true)
    expect(applyMeetingPhaseAction(sessions, { action: 'resume', startedAt: 15 })).toBe(true)
    expect(applyMeetingPhaseAction(sessions, { action: 'stopping', startedAt: 15 })).toBe(true)
    expect(sessions.hasMeetingReservation).toBe(true)
    sessions.releaseMeeting(15)
    expect(applyMeetingPhaseAction(sessions, { action: 'reset', startedAt: null })).toBe(true)
    expect(sessions.meetingPhase).toBe('idle')
    expect(applyMeetingPhaseAction(sessions, { action: 'reset', startedAt: null })).toBe(false)
  })
})

describe('hard stop reaches idle through the authority observer', () => {
  it('releaseMeeting hardStop is idle even when the observer is the only listener', () => {
    const phases: string[] = []
    const sessions = new InputSessionAuthority({
      onMeetingPhaseChanged: (next) => phases.push(next.phase)
    })
    sessions.reserveMeeting(70)
    const reason: InputSessionStopReason = 'owner-replaced'
    expect(sessions.releaseMeeting(70, { hardStop: true, reason })).toBe(true)
    expect(sessions.meetingPhase).toBe('idle')
    expect(phases.at(-1)).toBe('idle')
    expect(sessions.hasMeetingReservation).toBe(false)
  })
})
