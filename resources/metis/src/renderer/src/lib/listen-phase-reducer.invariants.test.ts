import { describe, expect, it } from 'vitest'
import {
  canTransitionMeetingPhase,
  MEETING_PHASES,
  type MeetingPhase,
  type MeetingPhaseSnapshot
} from '@shared/meeting-phase'
import {
  initialListenSession,
  listenPhaseReducer,
  projectListenPublicState,
  type ListenPhaseAction,
  type ListenSessionState
} from './listen-phase-reducer'

function session(overrides: Partial<ListenSessionState> = {}): ListenSessionState {
  return { ...initialListenSession(), ...overrides }
}

function acceptsResume(epoch: number, actionEpoch: number, reopen: boolean): boolean {
  if (actionEpoch === epoch) return true
  return reopen && actionEpoch === epoch + 1
}

function acceptsFail(epoch: number, actionEpoch: number): boolean {
  return actionEpoch === epoch || actionEpoch === epoch + 1
}

/** INV-10 model. A null snapshot clock is not a conflict; a different number is. */
function syncExpected(state: ListenSessionState, snapshot: MeetingPhaseSnapshot): ListenSessionState {
  const named = state.startedAt !== undefined
  const snapshotNamed = snapshot.startedAt !== null
  const clocksEqual = snapshotNamed && named && snapshot.startedAt === state.startedAt
  const clocksDisagree = snapshotNamed && named && snapshot.startedAt !== state.startedAt
  if (clocksDisagree) return state
  const terminal = snapshot.phase === 'idle' || snapshot.phase === 'drained'
  if (terminal) {
    if (state.phase === 'admitting' && !clocksEqual) return state
    if (state.phase === snapshot.phase) return state
    if (!canTransitionMeetingPhase(state.phase, snapshot.phase)) return state
    return { ...state, phase: snapshot.phase, admitted: false, capturedTracks: [], startToken: null }
  }
  if (named && snapshot.startedAt !== state.startedAt) return state
  if (state.phase === 'paused' && snapshot.phase === 'capturing') return state
  if (snapshot.phase !== state.phase && !canTransitionMeetingPhase(state.phase, snapshot.phase)) return state
  if (snapshot.phase === state.phase) return state
  return { ...state, phase: snapshot.phase }
}

describe('listen phase invariants', () => {
  it('INV-4 a non-integer epoch does not resume', () => {
    const paused = session({ phase: 'paused', epoch: 7, admitted: true, capturedTracks: ['microphone'] })
    expect(listenPhaseReducer(paused, { type: 'RESUME', epoch: 7.5 })).toBe(paused)
    expect(listenPhaseReducer(paused, { type: 'RESUME', epoch: Number.NaN })).toBe(paused)
    expect(listenPhaseReducer(paused, { type: 'RESUME', epoch: Number.POSITIVE_INFINITY })).toBe(paused)
  })

  it('INV-4 a stale RESUME does not rewind the epoch, so Stop for the live epoch still matches', () => {
    const paused = session({
      phase: 'paused',
      epoch: 7,
      admitted: true,
      capturedTracks: ['microphone']
    })
    const next = listenPhaseReducer(paused, { type: 'RESUME', epoch: 1 })
    expect(next).toBe(paused)
    expect(listenPhaseReducer(next, { type: 'STOP_BEGIN', epoch: 7 }).phase).toBe('stopping')
  })

  it('INV-4 broker reopen advances one generation and stays admitted, checked to bound 2', () => {
    const paused = session({
      phase: 'paused',
      epoch: 2,
      admitted: true,
      capturedTracks: ['microphone']
    })
    const reopened = listenPhaseReducer(paused, { type: 'RESUME', epoch: 3, reopen: true })
    expect(reopened).toMatchObject({ phase: 'admitting', epoch: 3, admitted: true })
    expect(projectListenPublicState(reopened).listening).toBe(true)
    const local = listenPhaseReducer(paused, { type: 'RESUME', epoch: 2 })
    expect(local).toMatchObject({ phase: 'capturing', epoch: 2, admitted: true })
  })

  it('INV-4 RESUME epoch rule, checked to bound 7', () => {
    for (const phase of MEETING_PHASES) {
      for (const admitted of [true, false]) {
        for (let epoch = 0; epoch <= 7; epoch += 1) {
          for (let actionEpoch = 0; actionEpoch <= 8; actionEpoch += 1) {
            for (const reopen of [false, true]) {
              const state = session({
                phase,
                epoch,
                admitted,
                capturedTracks: phase === 'capturing' || phase === 'paused' ? ['microphone'] : []
              })
              const action: ListenPhaseAction = reopen
                ? { type: 'RESUME', epoch: actionEpoch, reopen: true }
                : { type: 'RESUME', epoch: actionEpoch }
              const next = listenPhaseReducer(state, action)
              const applies = phase === 'paused' && acceptsResume(epoch, actionEpoch, reopen)
              const label = `${phase} epoch ${epoch} resume ${actionEpoch} reopen=${reopen}`
              if (!applies) {
                expect(next, label).toBe(state)
                continue
              }
              expect(next.phase, label).toBe(reopen ? 'admitting' : 'capturing')
              expect(next.epoch, label).toBe(actionEpoch)
              expect(next.admitted, label).toBe(true)
              expect(next.capturedTracks, label).toEqual(state.capturedTracks)
            }
          }
        }
      }
    }
  })

  it('INV-7 a foreign epoch does not clear a stopping latch', () => {
    const stopping = session({
      phase: 'stopping',
      epoch: 8,
      admitted: true,
      capturedTracks: ['microphone']
    })
    expect(listenPhaseReducer(stopping, { type: 'FAIL_CAPTURE', epoch: 12, error: 'x' })).toBe(stopping)
    const forced = listenPhaseReducer(stopping, { type: 'FAIL_CAPTURE', epoch: 9, error: 'locked' })
    expect(forced.phase).toBe('idle')
    expect(forced.epoch).toBe(9)
  })

  it('INV-7 a foreign greater epoch does not idle the live meeting', () => {
    const live = session({
      phase: 'capturing',
      epoch: 4,
      admitted: true,
      capturedTracks: ['microphone'],
      error: 'live'
    })
    const next = listenPhaseReducer(live, { type: 'FAIL_CAPTURE', epoch: 9, error: 'x' })
    expect(next).toBe(live)
    expect(listenPhaseReducer(live, { type: 'STOP_BEGIN', epoch: 4 }).phase).toBe('stopping')
  })

  it('INV-7 force bump is the successor epoch only, checked to bound 7', () => {
    const offsets = [-2, -1, 0, 1, 2, 5]
    for (const phase of MEETING_PHASES) {
      for (let epoch = 0; epoch <= 7; epoch += 1) {
        for (const offset of offsets) {
          const actionEpoch = epoch + offset
          const state = session({
            phase,
            epoch,
            admitted: true,
            capturedTracks: ['microphone'],
            error: 'live',
            endedBy: { reason: 'prior', startedAt: 1 }
          })
          const next = listenPhaseReducer(state, {
            type: 'FAIL_CAPTURE',
            epoch: actionEpoch,
            error: 'x',
            endedBy: { reason: 'screen-locked', startedAt: 2 }
          })
          const label = `${phase} epoch ${epoch} fail ${actionEpoch}`
          if (!acceptsFail(epoch, actionEpoch)) {
            expect(next, label).toBe(state)
            continue
          }
          expect(next.phase, label).toBe('idle')
          expect(next.epoch, label).toBe(actionEpoch)
          expect(next.admitted, label).toBe(false)
          expect(next.capturedTracks, label).toEqual([])
          expect(next.startToken, label).toBeNull()
          expect(next.error, label).toBe('x')
          expect(next.endedBy, label).toEqual({ reason: 'screen-locked', startedAt: 2 })
          expect(projectListenPublicState(next).listening, label).toBe(false)
        }
      }
    }
    const live = session({ phase: 'capturing', epoch: 4, admitted: true })
    expect(listenPhaseReducer(live, { type: 'FAIL_CAPTURE', epoch: Number.NaN, error: 'x' })).toBe(live)
    expect(listenPhaseReducer(live, { type: 'FAIL_CAPTURE', epoch: Number.POSITIVE_INFINITY, error: 'x' })).toBe(live)
  })

  it('INV-8 an empty crash error still retires the epoch, and a second crash retires it again', () => {
    const live = session({ phase: 'capturing', epoch: 6, admitted: true, capturedTracks: ['microphone'] })
    const once = listenPhaseReducer(live, { type: 'WORKER_CRASH', error: '' })
    expect(once.epoch).toBe(7)
    expect(once.error).toBe('')
    expect(once.phase).toBe('idle')
    const twice = listenPhaseReducer(once, { type: 'WORKER_CRASH', error: 'boom' })
    expect(twice.epoch).toBe(8)
    expect(twice.crashed).toBe(true)
    expect(listenPhaseReducer(twice, { type: 'FAIL_CAPTURE', epoch: 6, error: 'late' })).toBe(twice)
    expect(listenPhaseReducer(once, { type: 'WORKER_CRASH', error: 'late', epoch: 6 })).toBe(once)
    expect(listenPhaseReducer(once, { type: 'WORKER_CRASH', error: 'next', epoch: 8 })).toBe(once)
  })

  it('INV-8 WORKER_CRASH retires the epoch, checked to bound 6', () => {
    for (const phase of MEETING_PHASES) {
      for (const mode of ['absent', 'match', 'older', 'newer'] as const) {
        const epoch = 6
        const stamped = mode === 'match' ? epoch : mode === 'older' ? epoch - 1 : epoch + 1
        const state = session({
          phase,
          epoch,
          admitted: true,
          capturedTracks: ['microphone'],
          ready: true,
          error: null
        })
        const action = {
          type: 'WORKER_CRASH' as const,
          error: 'boom',
          ...(mode === 'absent' ? {} : { epoch: stamped })
        }
        const next = listenPhaseReducer(state, action as ListenPhaseAction)
        const label = `${phase} crash ${mode}`
        if (mode === 'older' || mode === 'newer') {
          expect(next, label).toBe(state)
          continue
        }
        expect(next.phase, label).toBe('idle')
        expect(next.crashed, label).toBe(true)
        expect(next.epoch, label).toBe(epoch + 1)
        expect(next.admitted, label).toBe(false)
        expect(next.capturedTracks, label).toEqual([])
        expect(next.ready, label).toBe(false)
        expect(next.error, label).toBe('boom')
        expect(listenPhaseReducer(next, { type: 'FAIL_CAPTURE', epoch, error: 'late' }), label).toBe(next)
        expect(listenPhaseReducer(next, { type: 'STOP_BEGIN', epoch }), label).toBe(next)
      }
    }
  })

  it('INV-10 main sync ignores generation and protects pause and admit clocks, checked to bound 6', () => {
    const stateClocks: Array<number | undefined> = [20, undefined]
    const snapshotClocks: Array<number | null> = [null, 20, 99]
    const token = Symbol('start')
    for (const from of MEETING_PHASES) {
      for (const to of MEETING_PHASES) {
        for (const startedAt of stateClocks) {
          for (const snapshotAt of snapshotClocks) {
            for (const generation of [0, 9]) {
              const state = session({
                phase: from,
                epoch: 4,
                admitted: from !== 'idle',
                startedAt,
                startToken: token,
                capturedTracks: from === 'capturing' || from === 'paused' ? ['microphone'] : []
              })
              const snapshot: MeetingPhaseSnapshot = {
                phase: to,
                startedAt: snapshotAt,
                generation,
                endedBy: null
              }
              const next = listenPhaseReducer(state, { type: 'MAIN_PHASE_SYNC', snapshot })
              const expected = syncExpected(state, snapshot)
              const label = `${from}->${to} state=${String(startedAt)} snap=${String(snapshotAt)} gen=${generation}`
              expect(next, label).toEqual(expected)
              if (expected === state) expect(next, label).toBe(state)
              expect(next.epoch, label).toBe(4)
              const otherGen = listenPhaseReducer(state, {
                type: 'MAIN_PHASE_SYNC',
                snapshot: { ...snapshot, generation: generation + 5 }
              })
              expect(otherGen, label).toEqual(next)
            }
          }
        }
      }
    }
  })

  it('INV-10 idle does not follow a drained snapshot when that edge is missing', () => {
    const idle = session({ phase: 'idle', epoch: 2, startedAt: 20, admitted: false })
    for (const startedAt of [null, 20] as const) {
      const next = listenPhaseReducer(idle, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: { phase: 'drained', startedAt, generation: 1, endedBy: null }
      })
      expect(next, `clock ${String(startedAt)}`).toBe(idle)
    }
  })

  it('bug class stale MAIN_ADMITTED: a late epoch does not admit, checked to bound 7', () => {
    for (const phase of MEETING_PHASES) {
      for (let epoch = 0; epoch <= 7; epoch += 1) {
        for (let actionEpoch = 0; actionEpoch <= 8; actionEpoch += 1) {
          const state = session({ phase, epoch, admitted: false, startedAt: 20 })
          const next = listenPhaseReducer(state, { type: 'MAIN_ADMITTED', epoch: actionEpoch })
          const label = `${phase} epoch ${epoch} admit ${actionEpoch}`
          if (phase === 'admitting' && actionEpoch === epoch) {
            expect(next.admitted, label).toBe(true)
            expect(next.phase, label).toBe('admitting')
            expect(next.epoch, label).toBe(epoch)
          } else {
            expect(next, label).toBe(state)
          }
        }
      }
    }
  })

  it('bug class pause holds across a main capturing snapshot, checked to bound 3', () => {
    const clocks = [null, 20, 99] as const
    for (const startedAt of clocks) {
      const paused = session({
        phase: 'paused',
        epoch: 4,
        admitted: true,
        startedAt: 20,
        capturedTracks: ['microphone']
      })
      const next = listenPhaseReducer(paused, {
        type: 'MAIN_PHASE_SYNC',
        snapshot: { phase: 'capturing', startedAt, generation: 99, endedBy: null }
      })
      expect(next, `clock ${String(startedAt)}`).toBe(paused)
    }
  })

  it('bug class admit clock: idle or drained cancels admitting only on an equal clock, checked to bound 3', () => {
    const terminals: MeetingPhase[] = ['idle', 'drained']
    const clocks = [null, 20, 99] as const
    for (const terminal of terminals) {
      for (const startedAt of clocks) {
        const admitting = session({ phase: 'admitting', epoch: 9, admitted: false, startedAt: 50 })
        const next = listenPhaseReducer(admitting, {
          type: 'MAIN_PHASE_SYNC',
          snapshot: { phase: terminal, startedAt, generation: 2, endedBy: null }
        })
        const label = `${terminal} clock ${String(startedAt)}`
        if (startedAt === 50) {
          expect(next.phase, label).toBe(terminal)
          expect(next.epoch, label).toBe(9)
        } else {
          expect(next, label).toBe(admitting)
        }
      }
    }
  })
})
