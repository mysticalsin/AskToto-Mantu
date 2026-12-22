/**
 * 5-reason Smart Auto-Stop evaluator for active meeting recordings.
 *
 * Reasons:
 *  1. `call_window_closed`          - Tracked call app/window closed beyond rejoin grace window.
 *  2. `weak_inactivity`             - Low audio activity + unfocused/idle call beyond inactivity window.
 *  3. `calendar_ended_quiet`        - Linked calendar event ended and audio stayed quiet past grace.
 *  4. `tracked_audio_ended`         - Tracked remote/system call audio ended beyond rejoin grace window.
 *  5. `continuous_silence_failsafe` - Continuous silence reached configured failsafe (default 15 min).
 */
import type { AutoStopReason, MeetingDetectionConfig } from '@shared/meeting-workflows'

export interface AutoStopSnapshot {
  now: number
  /** Whether a tracked call window was observed during this meeting. */
  hadCallWindow: boolean
  /** Whether the tracked call window is currently open. */
  callWindowOpen: boolean
  /** Whether remote/system call audio was observed during this meeting. */
  hadTrackedAudio: boolean
  /** Whether remote/system call audio is currently active. */
  trackedAudioActive: boolean
  /** Timestamp (ms) of last detected speech or non-silent audio activity. */
  lastSpeechAt: number
  /** Whether current audio energy is weak / near noise floor. */
  weakAudio?: boolean
  /** Whether the call window is inactive / backgrounded while audio is weak. */
  callWindowInactive?: boolean
  /** Optional scheduled end timestamp (ms) of the linked calendar event. */
  calendarEndsAt?: number | null
}

export interface AutoStopEvaluation {
  shouldStop: boolean
  reason: AutoStopReason | null
  pendingReason: AutoStopReason | null
  graceRemainingSec: number | null
}

export interface AutoStopThresholds {
  /** Weak-inactivity window in seconds (default 5 minutes). */
  weakInactivitySeconds?: number
  /** Post-calendar-end quiet window in seconds (default 2 minutes). */
  calendarQuietSeconds?: number
}

const DEFAULT_WEAK_INACTIVITY_SEC = 300
const DEFAULT_CALENDAR_QUIET_SEC = 120
/** A closed window is not the end of a call while someone was just speaking (the window guess can be wrong). */
const CALL_CLOSED_QUIET_MS = 30_000

export interface AutoStopTimers {
  windowClosedSince: number | null
  trackedAudioEndedSince: number | null
  weakInactivitySince: number | null
  calendarQuietSince: number | null
}

export type AutoStopState =
  | { kind: 'disabled'; lastNow: number | null }
  | { kind: 'monitoring'; lastNow: number | null }
  | {
      kind: 'grace'
      lastNow: number
      timers: AutoStopTimers
      pendingReason: AutoStopReason
      graceRemainingSec: number
    }
  | { kind: 'stopped'; lastNow: number; reason: AutoStopReason }

function emptyTimers(): AutoStopTimers {
  return {
    windowClosedSince: null,
    trackedAudioEndedSince: null,
    weakInactivitySince: null,
    calendarQuietSince: null
  }
}

export function createInitialAutoStopState(): AutoStopState {
  return { kind: 'monitoring', lastNow: null }
}

export interface AutoStopStepResult {
  state: AutoStopState
  evaluation: AutoStopEvaluation
}

const NO_STOP: AutoStopEvaluation = {
  shouldStop: false,
  reason: null,
  pendingReason: null,
  graceRemainingSec: null
}

/**
 * Pure state-transition step for Smart Auto-Stop.
 * Returns the updated FSM state and whether the meeting should stop now,
 * or if a rejoin grace countdown is currently active.
 */
export function evaluateMeetingAutoStopStep(
  prevState: AutoStopState,
  snapshot: AutoStopSnapshot,
  config: MeetingDetectionConfig,
  thresholds: AutoStopThresholds = {}
): AutoStopStepResult {
  const rawNow = Number.isFinite(snapshot.now) ? snapshot.now : (prevState.lastNow ?? 0)
  const effNow = prevState.lastNow !== null ? Math.max(prevState.lastNow, rawNow) : rawNow

  // Once stopped, stay latched on the original stop reason until explicit reset().
  if (prevState.kind === 'stopped') {
    const latched: AutoStopState = { kind: 'stopped', lastNow: effNow, reason: prevState.reason }
    return {
      state: latched,
      evaluation: {
        shouldStop: true,
        reason: prevState.reason,
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  if (!config.smartAutoStop) {
    return { state: { kind: 'disabled', lastNow: effNow }, evaluation: NO_STOP }
  }

  const rejoinGraceSec = Number.isFinite(config.rejoinGraceSeconds) ? config.rejoinGraceSeconds : 60
  const silenceStopMin = Number.isFinite(config.silenceStopMinutes) ? config.silenceStopMinutes : 15
  const weakSec = Number.isFinite(thresholds.weakInactivitySeconds)
    ? (thresholds.weakInactivitySeconds as number)
    : DEFAULT_WEAK_INACTIVITY_SEC
  const calSec = Number.isFinite(thresholds.calendarQuietSeconds)
    ? (thresholds.calendarQuietSeconds as number)
    : DEFAULT_CALENDAR_QUIET_SEC
  const rejoinGraceMs = Math.max(10, rejoinGraceSec) * 1000
  const failsafeMs = Math.max(1, silenceStopMin) * 60_000
  const weakInactivityMs = Math.max(30, weakSec) * 1000
  const calendarQuietMs = Math.max(15, calSec) * 1000

  const prevTimers: AutoStopTimers = prevState.kind === 'grace' ? prevState.timers : emptyTimers()
  const timers: AutoStopTimers = { ...prevTimers }

  // 1. Track call window closed (cancels cleanly if user rejoins within grace window)
  if (snapshot.hadCallWindow && !snapshot.callWindowOpen) {
    timers.windowClosedSince = timers.windowClosedSince ?? effNow
  } else {
    timers.windowClosedSince = null
  }

  // 2. Track remote/system audio ended (cancels cleanly if audio resumes within grace window)
  if (snapshot.hadTrackedAudio && !snapshot.trackedAudioActive) {
    timers.trackedAudioEndedSince = timers.trackedAudioEndedSince ?? effNow
  } else {
    timers.trackedAudioEndedSince = null
  }

  // 3. Track weak audio + inactive window
  const lastSpeechAt = Number.isFinite(snapshot.lastSpeechAt) ? snapshot.lastSpeechAt : effNow
  const silenceElapsedMs = Math.max(0, effNow - lastSpeechAt)
  const isWeakInactive = Boolean(snapshot.weakAudio) && Boolean(snapshot.callWindowInactive) && silenceElapsedMs > 0
  if (isWeakInactive) {
    timers.weakInactivitySince = timers.weakInactivitySince ?? effNow
  } else {
    timers.weakInactivitySince = null
  }

  // 4. Track calendar ended + quiet
  const calendarEnded =
    typeof snapshot.calendarEndsAt === 'number' &&
    Number.isFinite(snapshot.calendarEndsAt) &&
    effNow >= snapshot.calendarEndsAt
  const isQuietAfterCalendar = calendarEnded && silenceElapsedMs >= 10_000
  if (isQuietAfterCalendar) {
    timers.calendarQuietSince = timers.calendarQuietSince ?? effNow
  } else {
    timers.calendarQuietSince = null
  }

  const stopWith = (reason: AutoStopReason): AutoStopStepResult => ({
    state: { kind: 'stopped', lastNow: effNow, reason },
    evaluation: {
      shouldStop: true,
      reason,
      pendingReason: null,
      graceRemainingSec: 0
    }
  })

  // Evaluate hard stops in priority order
  if (silenceElapsedMs >= failsafeMs) return stopWith('continuous_silence_failsafe')
  const windowGone = timers.windowClosedSince !== null && effNow - timers.windowClosedSince >= rejoinGraceMs
  if (windowGone && silenceElapsedMs >= CALL_CLOSED_QUIET_MS) {
    return stopWith('call_window_closed')
  }
  if (timers.trackedAudioEndedSince !== null && effNow - timers.trackedAudioEndedSince >= rejoinGraceMs) {
    return stopWith('tracked_audio_ended')
  }
  if (timers.calendarQuietSince !== null && effNow - timers.calendarQuietSince >= calendarQuietMs) {
    return stopWith('calendar_ended_quiet')
  }
  if (timers.weakInactivitySince !== null && effNow - timers.weakInactivitySince >= weakInactivityMs) {
    return stopWith('weak_inactivity')
  }

  // Surface the closest pending grace countdown (including continuous_silence_failsafe)
  const pendingCandidates: Array<{ reason: AutoStopReason; remainingMs: number }> = []
  if (timers.windowClosedSince !== null) {
    pendingCandidates.push({
      reason: 'call_window_closed',
      remainingMs: Math.max(
        0,
        rejoinGraceMs - (effNow - timers.windowClosedSince),
        CALL_CLOSED_QUIET_MS - silenceElapsedMs
      )
    })
  }
  if (timers.trackedAudioEndedSince !== null) {
    pendingCandidates.push({
      reason: 'tracked_audio_ended',
      remainingMs: Math.max(0, rejoinGraceMs - (effNow - timers.trackedAudioEndedSince))
    })
  }
  if (timers.calendarQuietSince !== null) {
    pendingCandidates.push({
      reason: 'calendar_ended_quiet',
      remainingMs: Math.max(0, calendarQuietMs - (effNow - timers.calendarQuietSince))
    })
  }
  if (timers.weakInactivitySince !== null) {
    pendingCandidates.push({
      reason: 'weak_inactivity',
      remainingMs: Math.max(0, weakInactivityMs - (effNow - timers.weakInactivitySince))
    })
  }
  if (silenceElapsedMs > 0) {
    pendingCandidates.push({
      reason: 'continuous_silence_failsafe',
      remainingMs: Math.max(0, failsafeMs - silenceElapsedMs)
    })
  }

  if (pendingCandidates.length > 0) {
    pendingCandidates.sort((a, b) => a.remainingMs - b.remainingMs)
    const soonest = pendingCandidates[0]
    const graceRemainingSec = Math.ceil(soonest.remainingMs / 1000)
    return {
      state: {
        kind: 'grace',
        lastNow: effNow,
        timers,
        pendingReason: soonest.reason,
        graceRemainingSec
      },
      evaluation: {
        shouldStop: false,
        reason: null,
        pendingReason: soonest.reason,
        graceRemainingSec
      }
    }
  }

  return { state: { kind: 'monitoring', lastNow: effNow }, evaluation: NO_STOP }
}

export interface MeetingAutoStopEvaluator {
  step(snapshot: AutoStopSnapshot, config: MeetingDetectionConfig): AutoStopEvaluation
  reset(): void
  getState(): AutoStopState
}

function cloneState(state: AutoStopState): AutoStopState {
  if (state.kind === 'grace') {
    return { ...state, timers: { ...state.timers } }
  }
  return { ...state }
}

export function createMeetingAutoStopEvaluator(thresholds: AutoStopThresholds = {}): MeetingAutoStopEvaluator {
  let state = createInitialAutoStopState()
  return {
    step(snapshot, config): AutoStopEvaluation {
      const result = evaluateMeetingAutoStopStep(state, snapshot, config, thresholds)
      state = result.state
      return result.evaluation
    },
    reset(): void {
      state = createInitialAutoStopState()
    },
    getState(): AutoStopState {
      return cloneState(state)
    }
  }
}
