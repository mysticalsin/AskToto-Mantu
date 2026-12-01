import { canTransitionMeetingPhase, type MeetingPhase, type MeetingPhaseSnapshot } from '@shared/meeting-phase'
import type { CaptureDegraded, CaptureHealth } from './listen-capture-state'
import type { RecognizerStatus } from './listen-recognizer-status'

export type ListenCaptureTrack = 'microphone' | 'system'

export interface ListenEndedBy {
  readonly reason: string
  readonly startedAt: number
}

/** Canonical listen session. Async callbacks read this object, not a set of boolean mirrors. */
export interface ListenSessionState {
  readonly phase: MeetingPhase
  readonly epoch: number
  readonly startedAt: number | undefined
  readonly admitted: boolean
  readonly crashed: boolean
  readonly capturedTracks: readonly ListenCaptureTrack[]
  readonly startToken: symbol | null
  readonly ready: boolean
  readonly loading: boolean
  readonly loadingPct: number | null
  readonly error: string | null
  readonly qualityDegraded: boolean
  readonly captureDegraded: CaptureDegraded | null
  readonly captureHealth: CaptureHealth | null
  readonly noSpeechWarning: boolean
  readonly recognizerStatus: RecognizerStatus | null
  readonly endedBy: ListenEndedBy | null
}

export interface ListenTelemetryPatch {
  readonly ready?: boolean
  readonly loading?: boolean
  readonly loadingPct?: number | null
  readonly error?: string | null
  readonly qualityDegraded?: boolean
  readonly captureDegraded?: CaptureDegraded | null
  readonly captureHealth?: CaptureHealth | null
  readonly noSpeechWarning?: boolean
  readonly recognizerStatus?: RecognizerStatus | null
  readonly endedBy?: ListenEndedBy | null
}

export type ListenPhaseAction =
  | {
      type: 'ARM_START'
      startToken: symbol
    }
  | {
      type: 'START_REQUEST'
      epoch: number
      startedAt: number | undefined
      startToken: symbol
      error: string | null
      recognizerStatus: RecognizerStatus | null
    }
  | { type: 'START_CLEAR_TOKEN'; startToken: symbol }
  | { type: 'MAIN_ADMITTED'; epoch: number }
  | { type: 'TRACKS_CHANGED'; epoch: number; tracks: readonly ListenCaptureTrack[] }
  | { type: 'PAUSE'; epoch: number }
  | { type: 'RESUME'; epoch: number; reopen?: boolean }
  | { type: 'STOP_BEGIN'; epoch: number }
  | { type: 'DROP_TRACKS'; epoch: number }
  | { type: 'STOP_DRAINED'; epoch: number; error: string | null }
  | {
      type: 'FAIL_CAPTURE'
      epoch: number
      error: string | null
      endedBy?: ListenEndedBy | null
    }
  | { type: 'WORKER_CRASH'; error: string; epoch?: number }
  | { type: 'MAIN_PHASE_SYNC'; snapshot: MeetingPhaseSnapshot }
  | { type: 'PATCH_TELEMETRY'; patch: ListenTelemetryPatch }

export interface ListenPublicProjection {
  readonly phase: MeetingPhase
  readonly admitted: boolean
  readonly listening: boolean
  readonly capturing: boolean
  readonly paused: boolean
}

const OPEN_PHASES: readonly MeetingPhase[] = ['admitting', 'capturing', 'paused']

export function initialListenSession(): ListenSessionState {
  return {
    phase: 'idle',
    epoch: 0,
    startedAt: undefined,
    admitted: false,
    crashed: false,
    capturedTracks: [],
    startToken: null,
    ready: false,
    loading: false,
    loadingPct: null,
    error: null,
    qualityDegraded: false,
    captureDegraded: null,
    captureHealth: null,
    noSpeechWarning: false,
    recognizerStatus: null,
    endedBy: null
  }
}

/** True from the moment a session is reserved until drain or failure releases it. */
export function isListenSessionLive(session: ListenSessionState): boolean {
  return (
    session.phase === 'admitting' ||
    session.phase === 'capturing' ||
    session.phase === 'paused' ||
    session.phase === 'stopping'
  )
}

export function projectListenPublicState(session: ListenSessionState): ListenPublicProjection {
  const listening =
    (session.phase === 'admitting' && session.admitted) ||
    session.phase === 'capturing' ||
    session.phase === 'paused' ||
    (session.phase === 'stopping' && session.admitted)
  const capturing =
    session.capturedTracks.length > 0 &&
    (session.phase === 'capturing' || session.phase === 'paused' || session.phase === 'stopping')
  return {
    phase: session.phase,
    admitted: session.admitted,
    listening,
    capturing,
    paused: session.phase === 'paused'
  }
}

export function projectListenView<T extends Record<string, unknown>>(view: T, session: ListenSessionState): T {
  const pub = projectListenPublicState(session)
  return {
    ...view,
    phase: pub.phase,
    admitted: pub.admitted,
    listening: pub.listening,
    capturing: pub.capturing,
    paused: pub.paused,
    crashed: session.crashed,
    ready: session.ready,
    loading: session.loading,
    loadingPct: session.loadingPct,
    error: session.error,
    qualityDegraded: session.qualityDegraded,
    captureDegraded: session.captureDegraded,
    captureHealth: session.captureHealth,
    noSpeechWarning: session.noSpeechWarning,
    recognizerStatus: session.recognizerStatus,
    endedBy: session.endedBy
  }
}

export function telemetryPatch<T extends ListenTelemetryPatch>(current: T, next: T): ListenTelemetryPatch | null {
  const patch: {
    ready?: boolean
    loading?: boolean
    loadingPct?: number | null
    error?: string | null
    qualityDegraded?: boolean
    captureDegraded?: CaptureDegraded | null
    captureHealth?: CaptureHealth | null
    noSpeechWarning?: boolean
    recognizerStatus?: RecognizerStatus | null
    endedBy?: ListenEndedBy | null
  } = {}
  if (next.ready !== current.ready) patch.ready = next.ready
  if (next.loading !== current.loading) patch.loading = next.loading
  if (next.loadingPct !== current.loadingPct) patch.loadingPct = next.loadingPct
  if (next.error !== current.error) patch.error = next.error
  if (next.qualityDegraded !== current.qualityDegraded) patch.qualityDegraded = next.qualityDegraded
  if (next.captureDegraded !== current.captureDegraded) patch.captureDegraded = next.captureDegraded
  if (next.captureHealth !== current.captureHealth) patch.captureHealth = next.captureHealth
  if (next.noSpeechWarning !== current.noSpeechWarning) patch.noSpeechWarning = next.noSpeechWarning
  if (next.recognizerStatus !== current.recognizerStatus) patch.recognizerStatus = next.recognizerStatus
  if (next.endedBy !== current.endedBy) patch.endedBy = next.endedBy
  return Object.keys(patch).length > 0 ? patch : null
}

function sameEpoch(state: ListenSessionState, epoch: number): boolean {
  return state.epoch === epoch
}

/** Same epoch, or the broker handoff that advances exactly one generation. */
function resumeEpochOk(state: ListenSessionState, epoch: number, reopen: boolean | undefined): boolean {
  if (epoch === state.epoch) return true
  return reopen === true && epoch === state.epoch + 1
}

/**
 * Equal epoch is this meeting's failure. The next epoch is the revoke force bump.
 * A wider jump belongs to a different meeting and must not idle this one.
 */
function failCaptureEpochOk(stateEpoch: number, actionEpoch: number): boolean {
  return actionEpoch === stateEpoch || actionEpoch === stateEpoch + 1
}

function clearCapture(): { admitted: false; capturedTracks: ListenCaptureTrack[]; startToken: null } {
  return { admitted: false, capturedTracks: [], startToken: null }
}

export function listenPhaseReducer(state: ListenSessionState, action: ListenPhaseAction): ListenSessionState {
  switch (action.type) {
    case 'ARM_START':
      return state.startToken ? state : { ...state, startToken: action.startToken }
    case 'START_REQUEST':
      return {
        ...state,
        phase: 'admitting',
        epoch: action.epoch,
        startedAt: action.startedAt,
        admitted: false,
        crashed: false,
        capturedTracks: [],
        startToken: action.startToken,
        endedBy: null,
        error: action.error,
        recognizerStatus: action.recognizerStatus,
        captureDegraded: null,
        captureHealth: null,
        noSpeechWarning: false
      }
    case 'START_CLEAR_TOKEN':
      return state.startToken === action.startToken ? { ...state, startToken: null } : state
    case 'MAIN_ADMITTED':
      if (!sameEpoch(state, action.epoch) || state.phase !== 'admitting') return state
      return { ...state, admitted: true }
    case 'TRACKS_CHANGED': {
      if (!sameEpoch(state, action.epoch) || !state.admitted) return state
      if (!OPEN_PHASES.includes(state.phase)) return state
      const phase = state.phase === 'admitting' && action.tracks.length > 0 ? 'capturing' : state.phase
      return { ...state, phase, capturedTracks: action.tracks }
    }
    case 'PAUSE':
      if (!sameEpoch(state, action.epoch) || !state.admitted || state.phase !== 'capturing') return state
      return { ...state, phase: 'paused', noSpeechWarning: false }
    case 'RESUME': {
      if (state.phase !== 'paused' || !resumeEpochOk(state, action.epoch, action.reopen)) return state
      return {
        ...state,
        epoch: action.epoch,
        phase: action.reopen ? 'admitting' : 'capturing',
        admitted: true
      }
    }
    case 'STOP_BEGIN':
      if (!sameEpoch(state, action.epoch) || !OPEN_PHASES.includes(state.phase)) return state
      return { ...state, phase: 'stopping', startToken: null }
    case 'DROP_TRACKS':
      if (!sameEpoch(state, action.epoch)) return state
      if (state.phase !== 'paused' && state.phase !== 'stopping' && state.phase !== 'capturing') return state
      return { ...state, capturedTracks: [] }
    case 'STOP_DRAINED':
      if (!sameEpoch(state, action.epoch) || state.phase !== 'stopping') return state
      return {
        ...state,
        phase: 'drained',
        ...clearCapture(),
        loading: false,
        captureDegraded: null,
        captureHealth: null,
        error: action.error,
        noSpeechWarning: false
      }
    case 'FAIL_CAPTURE':
      if (!failCaptureEpochOk(state.epoch, action.epoch)) return state
      return {
        ...state,
        phase: 'idle',
        epoch: action.epoch,
        ...clearCapture(),
        crashed: false,
        ready: false,
        loading: false,
        error: action.error,
        endedBy: action.endedBy === undefined ? state.endedBy : action.endedBy,
        noSpeechWarning: false
      }
    case 'WORKER_CRASH':
      if (action.epoch !== undefined && !sameEpoch(state, action.epoch)) return state
      return {
        ...state,
        phase: 'idle',
        epoch: state.epoch + 1,
        ...clearCapture(),
        crashed: true,
        ready: false,
        loading: false,
        error: action.error,
        noSpeechWarning: false
      }
    case 'MAIN_PHASE_SYNC':
      return syncMainPhase(state, action.snapshot)
    case 'PATCH_TELEMETRY':
      return { ...state, ...action.patch }
    default:
      return state
  }
}

function clocksConflict(state: ListenSessionState, snapshot: MeetingPhaseSnapshot): boolean {
  return snapshot.startedAt !== null && state.startedAt !== undefined && snapshot.startedAt !== state.startedAt
}

function clocksMatch(state: ListenSessionState, snapshot: MeetingPhaseSnapshot): boolean {
  return snapshot.startedAt !== null && state.startedAt !== undefined && snapshot.startedAt === state.startedAt
}

/** Main's meeting generation and the renderer epoch are different counters. Match the meeting clock only. */
function syncMainPhase(state: ListenSessionState, snapshot: MeetingPhaseSnapshot): ListenSessionState {
  if (clocksConflict(state, snapshot)) return state
  const terminal = snapshot.phase === 'idle' || snapshot.phase === 'drained'
  if (terminal) {
    if (state.phase === 'admitting' && !clocksMatch(state, snapshot)) return state
    if (state.phase === snapshot.phase) return state
    if (!canTransitionMeetingPhase(state.phase, snapshot.phase)) return state
    return {
      ...state,
      phase: snapshot.phase,
      ...clearCapture(),
      endedBy: endedByFromSnapshot(state, snapshot)
    }
  }
  if (state.startedAt !== undefined && snapshot.startedAt !== state.startedAt) return state
  // Admission publishes capturing when the mic opens. That snapshot must not undo a committed pause.
  if (state.phase === 'paused' && snapshot.phase === 'capturing') return state
  if (snapshot.phase !== state.phase && !canTransitionMeetingPhase(state.phase, snapshot.phase)) return state
  const endedBy = endedByFromSnapshot(state, snapshot)
  if (snapshot.phase === state.phase && endedBy === state.endedBy) return state
  return { ...state, phase: snapshot.phase, endedBy }
}

function endedByFromSnapshot(state: ListenSessionState, snapshot: MeetingPhaseSnapshot): ListenEndedBy | null {
  if (!snapshot.endedBy) return state.endedBy
  return {
    reason: snapshot.endedBy.reason,
    startedAt: snapshot.endedBy.startedAt ?? state.startedAt ?? 0
  }
}
