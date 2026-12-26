import { describe, expect, it } from 'vitest'
import type { MeetingPhase, MeetingPhaseSnapshot } from '@shared/meeting-phase'
import {
  initialListenSession,
  isListenSessionLive,
  listenPhaseReducer,
  projectListenPublicState,
  projectListenView,
  telemetryPatch,
  type ListenPhaseAction,
  type ListenSessionState
} from './listen-phase-reducer'

const token = Symbol('start')

function session(overrides: Partial<ListenSessionState> = {}): ListenSessionState {
  return { ...initialListenSession(), ...overrides }
}

function snapshot(overrides: Partial<MeetingPhaseSnapshot> = {}): MeetingPhaseSnapshot {
  return {
    phase: 'idle',
    startedAt: null,
    generation: 1,
    endedBy: null,
    ...overrides
  }
}

describe('listen phase reducer', () => {
  it('starts idle with listening and capturing both false', () => {
    const pub = projectListenPublicState(initialListenSession())
    expect(pub).toEqual({ phase: 'idle', admitted: false, listening: false, capturing: false, paused: false })
    expect(isListenSessionLive(initialListenSession())).toBe(false)
  })

  it('START_REQUEST admits nothing until main says so', () => {
    const next = listenPhaseReducer(initialListenSession(), {
      type: 'START_REQUEST',
      epoch: 4,
      startedAt: 50,
      startToken: token,
      error: null,
      recognizerStatus: null
    })
    expect(next.phase).toBe('admitting')
    expect(next.admitted).toBe(false)
    expect(next.epoch).toBe(4)
    expect(projectListenPublicState(next).listening).toBe(false)
    expect(projectListenPublicState(next).capturing).toBe(false)
  })

  it('keeps listening false until admission, then true before a track opens', () => {
    const admitting = listenPhaseReducer(initialListenSession(), {
      type: 'START_REQUEST',
      epoch: 2,
      startedAt: 9,
      startToken: token,
      error: 'note',
      recognizerStatus: null
    })
    const admitted = listenPhaseReducer(admitting, { type: 'MAIN_ADMITTED', epoch: 2 })
    expect(projectListenPublicState(admitted)).toMatchObject({
      phase: 'admitting',
      admitted: true,
      listening: true,
      capturing: false
    })
    const stale = listenPhaseReducer(admitting, { type: 'MAIN_ADMITTED', epoch: 1 })
    expect(stale.admitted).toBe(false)
  })

  it('moves admitting to capturing only after a track is open', () => {
    const admitted = listenPhaseReducer(session({ phase: 'admitting', epoch: 3, admitted: true, startedAt: 1 }), {
      type: 'TRACKS_CHANGED',
      epoch: 3,
      tracks: ['microphone']
    })
    expect(projectListenPublicState(admitted)).toMatchObject({
      phase: 'capturing',
      listening: true,
      capturing: true
    })
    const ignored = listenPhaseReducer(session({ phase: 'admitting', epoch: 3, admitted: false }), {
      type: 'TRACKS_CHANGED',
      epoch: 3,
      tracks: ['microphone']
    })
    expect(ignored.phase).toBe('admitting')
    expect(ignored.capturedTracks).toEqual([])
  })

  it('keeps capturing true while paused tracks stay open, and listening true while stopping', () => {
    const capturing = session({
      phase: 'capturing',
      epoch: 5,
      admitted: true,
      capturedTracks: ['system'],
      noSpeechWarning: true
    })
    const paused = listenPhaseReducer(capturing, { type: 'PAUSE', epoch: 5 })
    expect(paused.phase).toBe('paused')
    expect(paused.noSpeechWarning).toBe(false)
    expect(projectListenPublicState(paused)).toMatchObject({ paused: true, capturing: true, listening: true })
    const stopping = listenPhaseReducer(paused, { type: 'STOP_BEGIN', epoch: 5 })
    expect(projectListenPublicState(stopping)).toMatchObject({
      phase: 'stopping',
      listening: true,
      capturing: true,
      paused: false
    })
    const drained = listenPhaseReducer(stopping, { type: 'STOP_DRAINED', epoch: 5, error: null })
    expect(projectListenPublicState(drained).listening).toBe(false)
    expect(drained.phase).toBe('drained')
    expect(drained.capturedTracks).toEqual([])
    expect(drained.admitted).toBe(false)
  })

  it('ignores pause while admitting and keeps a user pause across a capturing sync', () => {
    const admitting = session({
      phase: 'admitting',
      epoch: 4,
      admitted: true,
      startedAt: 20,
      noSpeechWarning: true
    })
    expect(listenPhaseReducer(admitting, { type: 'PAUSE', epoch: 4 })).toBe(admitting)
    expect(listenPhaseReducer(admitting, { type: 'PAUSE', epoch: 3 })).toBe(admitting)
    const notAdmitted = session({ phase: 'admitting', epoch: 4, admitted: false, startedAt: 20 })
    expect(listenPhaseReducer(notAdmitted, { type: 'PAUSE', epoch: 4 })).toBe(notAdmitted)
    const capturing = session({
      phase: 'capturing',
      epoch: 4,
      admitted: true,
      startedAt: 20,
      capturedTracks: ['microphone'],
      noSpeechWarning: true
    })
    const paused = listenPhaseReducer(capturing, { type: 'PAUSE', epoch: 4 })
    expect(paused.phase).toBe('paused')
    expect(paused.noSpeechWarning).toBe(false)
    expect(paused.capturedTracks).toEqual(['microphone'])
    const snapshotCapturing = snapshot({ phase: 'capturing', startedAt: 20, generation: 9 })
    expect(listenPhaseReducer(paused, { type: 'MAIN_PHASE_SYNC', snapshot: snapshotCapturing })).toBe(paused)
    expect(
      listenPhaseReducer(paused, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ phase: 'capturing', startedAt: 21, generation: 1 })
      })
    ).toBe(paused)
    expect(
      listenPhaseReducer(paused, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ phase: 'stopping', startedAt: 20, generation: 3 })
      }).phase
    ).toBe('stopping')
    expect(
      listenPhaseReducer(paused, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({
          phase: 'idle',
          startedAt: 20,
          generation: 4,
          endedBy: { reason: 'user-stop', startedAt: 20 }
        })
      }).phase
    ).toBe('idle')
    const stillAdmitting = listenPhaseReducer(admitting, {
      type: 'MAIN_PHASE_SYNC',
      snapshot: snapshotCapturing
    })
    expect(stillAdmitting.phase).toBe('capturing')
    expect(projectListenPublicState(stillAdmitting).paused).toBe(false)
  })

  it('does not claim listening when stop begins before main admits', () => {
    const stopping = listenPhaseReducer(session({ phase: 'admitting', epoch: 1, admitted: false }), {
      type: 'STOP_BEGIN',
      epoch: 1
    })
    expect(stopping.phase).toBe('stopping')
    expect(projectListenPublicState(stopping).listening).toBe(false)
  })

  it('drops open tracks while a stop is still draining so capturing goes false first', () => {
    const stopping = session({
      phase: 'stopping',
      epoch: 5,
      admitted: true,
      capturedTracks: ['microphone']
    })
    const sealed = listenPhaseReducer(stopping, { type: 'DROP_TRACKS', epoch: 5 })
    expect(sealed.phase).toBe('stopping')
    expect(sealed.capturedTracks).toEqual([])
    expect(projectListenPublicState(sealed)).toMatchObject({ listening: true, capturing: false })
    expect(listenPhaseReducer(stopping, { type: 'DROP_TRACKS', epoch: 4 })).toBe(stopping)
  })

  it('ignores a FAIL_CAPTURE from an older epoch', () => {
    const live = session({ phase: 'capturing', epoch: 4, admitted: true, error: 'live' })
    expect(listenPhaseReducer(live, { type: 'FAIL_CAPTURE', epoch: 3, error: 'stale' })).toBe(live)
  })

  it('FAIL_CAPTURE lands on idle and never leaves a stopping latch', () => {
    const stopping = session({ phase: 'stopping', epoch: 8, admitted: true, capturedTracks: ['microphone'] })
    const failed = listenPhaseReducer(stopping, {
      type: 'FAIL_CAPTURE',
      epoch: 9,
      error: 'locked',
      endedBy: { reason: 'screen-locked', startedAt: 8 }
    })
    expect(failed.phase).toBe('idle')
    expect(failed.phase).not.toBe('stopping')
    expect(failed.admitted).toBe(false)
    expect(failed.capturedTracks).toEqual([])
    expect(failed.startToken).toBeNull()
    expect(failed.ready).toBe(false)
    expect(failed.endedBy).toEqual({ reason: 'screen-locked', startedAt: 8 })
    expect(projectListenPublicState(failed)).toMatchObject({ listening: false, capturing: false })
  })

  it('WORKER_CRASH clears the session and keeps the crash error for a later stop', () => {
    const crashed = listenPhaseReducer(session({ phase: 'capturing', admitted: true, ready: true, epoch: 2 }), {
      type: 'WORKER_CRASH',
      error: 'decode worker crashed'
    })
    expect(crashed.crashed).toBe(true)
    expect(crashed.phase).toBe('idle')
    expect(crashed.error).toBe('decode worker crashed')
    expect(crashed.ready).toBe(false)
  })

  it('syncs from startedAt when main generation and the renderer epoch disagree', () => {
    const rendererAhead = session({
      phase: 'capturing',
      epoch: 9,
      admitted: true,
      startedAt: 20,
      capturedTracks: ['microphone']
    })
    const forced = listenPhaseReducer(rendererAhead, {
      type: 'MAIN_PHASE_SYNC',
      snapshot: snapshot({
        generation: 2,
        phase: 'idle',
        startedAt: null,
        endedBy: { reason: 'screen-locked', startedAt: 20 }
      })
    })
    expect(forced.phase).toBe('idle')
    expect(forced.epoch).toBe(9)
    expect(forced.admitted).toBe(false)
    expect(forced.capturedTracks).toEqual([])
    expect(forced.endedBy).toEqual({ reason: 'screen-locked', startedAt: 20 })
    const drained = listenPhaseReducer(rendererAhead, {
      type: 'MAIN_PHASE_SYNC',
      snapshot: snapshot({ generation: 2, phase: 'drained', startedAt: null })
    })
    expect(drained.phase).toBe('drained')
    expect(drained.capturedTracks).toEqual([])
    expect(drained.epoch).toBe(9)
    const mainAhead = session({
      phase: 'capturing',
      epoch: 4,
      admitted: true,
      startedAt: 20,
      capturedTracks: ['system']
    })
    expect(
      listenPhaseReducer(mainAhead, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ generation: 12, phase: 'paused', startedAt: 20 })
      }).phase
    ).toBe('paused')
    expect(
      listenPhaseReducer(rendererAhead, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ generation: 2, phase: 'idle', startedAt: 99 })
      })
    ).toBe(rendererAhead)
    expect(
      listenPhaseReducer(rendererAhead, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ generation: 2, phase: 'paused', startedAt: null })
      })
    ).toBe(rendererAhead)
  })

  it('requires a named clock before idle or drained can land on admitting', () => {
    const admitting = session({ phase: 'admitting', epoch: 9, admitted: false, startedAt: 50 })
    expect(
      listenPhaseReducer(admitting, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ generation: 2, phase: 'idle', startedAt: null })
      })
    ).toBe(admitting)
    const mainAhead = session({ phase: 'admitting', epoch: 4, admitted: false, startedAt: 50 })
    expect(
      listenPhaseReducer(mainAhead, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: snapshot({ generation: 12, phase: 'drained', startedAt: null })
      })
    ).toBe(mainAhead)
    const matched = listenPhaseReducer(admitting, {
      type: 'MAIN_PHASE_SYNC',
      snapshot: snapshot({ generation: 2, phase: 'idle', startedAt: 50 })
    })
    expect(matched.phase).toBe('idle')
    expect(matched.admitted).toBe(false)
  })

  it('returns the same object for every illegal phase and action', () => {
    const phases = ['idle', 'admitting', 'capturing', 'paused', 'stopping', 'drained'] as const
    const open = new Set<MeetingPhase>(['admitting', 'capturing', 'paused'])
    const droppable = new Set<MeetingPhase>(['capturing', 'paused', 'stopping'])
    let seen = 0
    for (const phase of phases) {
      for (const admitted of [true, false]) {
        for (const epoch of [7, 3]) {
          const state = session({
            phase,
            epoch: 7,
            admitted,
            startedAt: 20,
            capturedTracks: phase === 'capturing' || phase === 'paused' || phase === 'stopping' ? ['microphone'] : [],
            startToken: null
          })
          const current = epoch === 7
          const pairs: Array<[ListenPhaseAction, boolean]> = [
            [{ type: 'ARM_START', startToken: token }, true],
            [
              {
                type: 'START_REQUEST',
                epoch,
                startedAt: 21,
                startToken: token,
                error: null,
                recognizerStatus: null
              },
              true
            ],
            [{ type: 'START_CLEAR_TOKEN', startToken: Symbol('other') }, false],
            [{ type: 'MAIN_ADMITTED', epoch }, current && phase === 'admitting'],
            [{ type: 'TRACKS_CHANGED', epoch, tracks: ['system'] }, current && admitted && open.has(phase)],
            [{ type: 'PAUSE', epoch }, current && admitted && phase === 'capturing'],
            [{ type: 'RESUME', epoch }, phase === 'paused' && epoch === state.epoch],
            [{ type: 'STOP_BEGIN', epoch }, current && open.has(phase)],
            [{ type: 'DROP_TRACKS', epoch }, current && droppable.has(phase)],
            [{ type: 'STOP_DRAINED', epoch, error: null }, current && phase === 'stopping'],
            [{ type: 'FAIL_CAPTURE', epoch, error: 'x' }, epoch >= state.epoch],
            [{ type: 'WORKER_CRASH', error: 'boom' }, true],
            [{ type: 'PATCH_TELEMETRY', patch: { ready: true } }, true]
          ]
          for (const [action, applies] of pairs) {
            seen += 1
            const next = listenPhaseReducer(state, action)
            const label = `${phase} admitted=${admitted} epoch=${epoch} ${action.type}`
            if (applies) expect(next, label).not.toBe(state)
            else expect(next, label).toBe(state)
          }
        }
      }
    }
    expect(seen).toBe(phases.length * 2 * 2 * 13)
  })

  it('clears only the matching start token and patches telemetry without moving phase', () => {
    const armed = listenPhaseReducer(session({ phase: 'capturing', epoch: 1 }), {
      type: 'ARM_START',
      startToken: token
    })
    expect(armed.phase).toBe('capturing')
    expect(listenPhaseReducer(armed, { type: 'START_CLEAR_TOKEN', startToken: Symbol('other') }).startToken).toBe(token)
    expect(listenPhaseReducer(armed, { type: 'START_CLEAR_TOKEN', startToken: token }).startToken).toBeNull()
    const patched = listenPhaseReducer(armed, { type: 'PATCH_TELEMETRY', patch: { ready: true, error: 'note' } })
    expect(patched.phase).toBe('capturing')
    expect(patched.ready).toBe(true)
    expect(patched.error).toBe('note')
  })

  it('RESUME reopens admitting for a broker handoff and capturing for a local resume', () => {
    const paused = session({ phase: 'paused', epoch: 2, admitted: true, capturedTracks: ['microphone'] })
    expect(listenPhaseReducer(paused, { type: 'RESUME', epoch: 2 }).phase).toBe('capturing')
    expect(listenPhaseReducer(paused, { type: 'RESUME', epoch: 3, reopen: true })).toMatchObject({
      phase: 'admitting',
      epoch: 3,
      admitted: true
    })
  })

  it('publishes a worker crash on the view and clears that flag on the next start', () => {
    const crashed = listenPhaseReducer(session({ phase: 'capturing', admitted: true, ready: true, epoch: 2 }), {
      type: 'WORKER_CRASH',
      error: 'decode worker crashed'
    })
    const patched = listenPhaseReducer(crashed, {
      type: 'PATCH_TELEMETRY',
      patch: { loading: false, error: 'decode worker crashed' }
    })
    const staleView = { phase: 'capturing' as const, listening: true, crashed: false, error: null }
    expect(projectListenView(staleView, patched).crashed).toBe(true)
    const restarted = listenPhaseReducer(patched, {
      type: 'START_REQUEST',
      epoch: 5,
      startedAt: 50,
      startToken: token,
      error: null,
      recognizerStatus: null
    })
    expect(projectListenView({ ...staleView, crashed: true }, restarted).crashed).toBe(false)
  })

  it('builds a telemetry patch only for fields the view actually changed', () => {
    const current = {
      ready: false,
      loading: true,
      loadingPct: 10,
      error: null,
      qualityDegraded: false,
      captureDegraded: null,
      captureHealth: null,
      noSpeechWarning: false,
      recognizerStatus: null,
      endedBy: null
    }
    expect(telemetryPatch(current, { ...current })).toBeNull()
    expect(telemetryPatch(current, { ...current, ready: true, error: 'x' })).toEqual({ ready: true, error: 'x' })
  })
})
