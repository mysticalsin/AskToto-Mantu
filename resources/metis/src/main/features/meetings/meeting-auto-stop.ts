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

export interface AutoStopState {
  windowClosedSince: number | null
  trackedAudioEndedSince: number | null
  weakInactivitySince: number | null
  calendarQuietSince: number | null
}

export function createInitialAutoStopState(): AutoStopState {
  return {
    windowClosedSince: null,
    trackedAudioEndedSince: null,
    weakInactivitySince: null,
    calendarQuietSince: null
  }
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
 * Returns the updated timer state and whether the meeting should stop now,
 * or if a rejoin grace countdown is currently active.
 */
export function evaluateMeetingAutoStopStep(
  prevState: AutoStopState,
  snapshot: AutoStopSnapshot,
  config: MeetingDetectionConfig,
  thresholds: AutoStopThresholds = {}
): AutoStopStepResult {
  if (!config.smartAutoStop) {
    return { state: createInitialAutoStopState(), evaluation: NO_STOP }
  }

  const now = snapshot.now
  const rejoinGraceMs = Math.max(10, config.rejoinGraceSeconds) * 1000
  const failsafeMs = Math.max(1, config.silenceStopMinutes) * 60_000
  const weakInactivityMs = Math.max(30, thresholds.weakInactivitySeconds ?? DEFAULT_WEAK_INACTIVITY_SEC) * 1000
  const calendarQuietMs = Math.max(15, thresholds.calendarQuietSeconds ?? DEFAULT_CALENDAR_QUIET_SEC) * 1000

  const next: AutoStopState = { ...prevState }

  // 1. Track call window closed (cancels cleanly if user rejoins within grace window)
  if (snapshot.hadCallWindow && !snapshot.callWindowOpen) {
    next.windowClosedSince = next.windowClosedSince ?? now
  } else {
    next.windowClosedSince = null
  }

  // 2. Track remote/system audio ended (cancels cleanly if audio resumes within grace window)
  if (snapshot.hadTrackedAudio && !snapshot.trackedAudioActive) {
    next.trackedAudioEndedSince = next.trackedAudioEndedSince ?? now
  } else {
    next.trackedAudioEndedSince = null
  }

  // 3. Track weak audio + inactive window
  const silenceElapsedMs = Math.max(0, now - snapshot.lastSpeechAt)
  const isWeakInactive = Boolean(snapshot.weakAudio) && Boolean(snapshot.callWindowInactive) && silenceElapsedMs > 0
  if (isWeakInactive) {
    next.weakInactivitySince = next.weakInactivitySince ?? now
  } else {
    next.weakInactivitySince = null
  }

  // 4. Track calendar ended + quiet
  const calendarEnded = typeof snapshot.calendarEndsAt === 'number' && now >= snapshot.calendarEndsAt
  const isQuietAfterCalendar = calendarEnded && silenceElapsedMs >= 10_000
  if (isQuietAfterCalendar) {
    next.calendarQuietSince = next.calendarQuietSince ?? now
  } else {
    next.calendarQuietSince = null
  }

  // Evaluate hard stops in priority order
  if (silenceElapsedMs >= failsafeMs) {
    return {
      state: next,
      evaluation: {
        shouldStop: true,
        reason: 'continuous_silence_failsafe',
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  if (next.windowClosedSince !== null && now - next.windowClosedSince >= rejoinGraceMs) {
    return {
      state: next,
      evaluation: {
        shouldStop: true,
        reason: 'call_window_closed',
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  if (next.trackedAudioEndedSince !== null && now - next.trackedAudioEndedSince >= rejoinGraceMs) {
    return {
      state: next,
      evaluation: {
        shouldStop: true,
        reason: 'tracked_audio_ended',
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  if (next.calendarQuietSince !== null && now - next.calendarQuietSince >= calendarQuietMs) {
    return {
      state: next,
      evaluation: {
        shouldStop: true,
        reason: 'calendar_ended_quiet',
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  if (next.weakInactivitySince !== null && now - next.weakInactivitySince >= weakInactivityMs) {
    return {
      state: next,
      evaluation: {
        shouldStop: true,
        reason: 'weak_inactivity',
        pendingReason: null,
        graceRemainingSec: 0
      }
    }
  }

  // Surface the closest pending grace countdown so UI/diagnostics can show rejoin grace state
  const pendingCandidates: Array<{ reason: AutoStopReason; remainingMs: number }> = []
  if (next.windowClosedSince !== null) {
    pendingCandidates.push({
      reason: 'call_window_closed',
      remainingMs: Math.max(0, rejoinGraceMs - (now - next.windowClosedSince))
    })
  }
  if (next.trackedAudioEndedSince !== null) {
    pendingCandidates.push({
      reason: 'tracked_audio_ended',
      remainingMs: Math.max(0, rejoinGraceMs - (now - next.trackedAudioEndedSince))
    })
  }
  if (next.calendarQuietSince !== null) {
    pendingCandidates.push({
      reason: 'calendar_ended_quiet',
      remainingMs: Math.max(0, calendarQuietMs - (now - next.calendarQuietSince))
    })
  }
  if (next.weakInactivitySince !== null) {
    pendingCandidates.push({
      reason: 'weak_inactivity',
      remainingMs: Math.max(0, weakInactivityMs - (now - next.weakInactivitySince))
    })
  }

  if (pendingCandidates.length > 0) {
    pendingCandidates.sort((a, b) => a.remainingMs - b.remainingMs)
    const soonest = pendingCandidates[0]
    return {
      state: next,
      evaluation: {
        shouldStop: false,
        reason: null,
        pendingReason: soonest.reason,
        graceRemainingSec: Math.ceil(soonest.remainingMs / 1000)
      }
    }
  }

  return { state: next, evaluation: NO_STOP }
}

export interface MeetingAutoStopEvaluator {
  step(snapshot: AutoStopSnapshot, config: MeetingDetectionConfig): AutoStopEvaluation
  reset(): void
  getState(): AutoStopState
}

export function createMeetingAutoStopEvaluator(
  thresholds: AutoStopThresholds = {}
): MeetingAutoStopEvaluator {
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
      return { ...state }
    }
  }
}
