/**
 * Adaptive capture scheduler tuned for 4-core / 8 GB RAM hardware.
 * Targets: idle 0.2 FPS (5000 ms), normal 1 FPS (1000 ms), active 2 FPS max (500 ms),
 * with immediate event-triggered capture on meaningful window/user events and strict
 * single-flight backpressure (drop obsolete frames, never accumulate a backlog).
 */

export const ADAPTIVE_IDLE_MS = 5_000 // 0.2 FPS
export const ADAPTIVE_NORMAL_MS = 1_000 // 1.0 FPS
export const ADAPTIVE_ACTIVE_MS = 500 // 2.0 FPS max
export const ADAPTIVE_CPU_THROTTLE_PCT = 50
export const ADAPTIVE_CPU_PAUSE_PCT = 70
export const ADAPTIVE_LOW_MEM_RATIO = 0.12

export type CaptureTier = 'paused' | 'idle' | 'normal' | 'active'

export interface AdaptiveSchedulerSignals {
  enabled: boolean
  pausedByUser: boolean
  permissionGranted: boolean
  locked: boolean
  displayAsleep: boolean
  excludedTarget: boolean
  batterySaver: boolean
  listenHeadroomLow: boolean
  cpuPercent: number
  /** Free system memory ratio (0..1). Defaults to 0.5 when unavailable. */
  freeMemoryRatio?: number
  /** True when user is interacting or a recent screen change occurred within the active window. */
  activeChange: boolean
  /** True when screen has changed moderately recently (normal tier vs idle tier). */
  recentActivity: boolean
  /** True when a meaningful event (window switch, user Ask/Summarize) requests immediate capture. */
  eventTriggered?: boolean
  /** True when an inference/OCR frame is already in flight (single-flight drop-oldest gate). */
  inFlight?: boolean
}

export interface AdaptiveScheduleDecision {
  shouldCaptureNow: boolean
  dropStaleFrame: boolean
  tier: CaptureTier
  nextIntervalMs: number
  pauseReason: string | null
}

export function decideAdaptiveCapture(signals: AdaptiveSchedulerSignals): AdaptiveScheduleDecision {
  if (!signals.enabled) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'disabled' }
  }
  if (signals.pausedByUser) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'user-paused' }
  }
  if (!signals.permissionGranted) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'permission-revoked' }
  }
  if (signals.locked) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'locked' }
  }
  if (signals.displayAsleep) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'display-asleep' }
  }
  if (signals.excludedTarget) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'excluded-target' }
  }
  if (signals.batterySaver) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'battery-saver' }
  }
  if (signals.listenHeadroomLow) {
    return { shouldCaptureNow: false, dropStaleFrame: false, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'listen-headroom' }
  }

  const cpu = Number.isFinite(signals.cpuPercent) ? signals.cpuPercent : 0
  if (cpu >= ADAPTIVE_CPU_PAUSE_PCT) {
    return { shouldCaptureNow: false, dropStaleFrame: true, tier: 'paused', nextIntervalMs: ADAPTIVE_IDLE_MS, pauseReason: 'cpu-pressure' }
  }

  const freeMem = Number.isFinite(signals.freeMemoryRatio) ? (signals.freeMemoryRatio as number) : 0.5
  const constrained = cpu >= ADAPTIVE_CPU_THROTTLE_PCT || freeMem < ADAPTIVE_LOW_MEM_RATIO

  if (signals.inFlight) {
    // Bounded queue of size 1: never accumulate obsolete frames behind an active read.
    return {
      shouldCaptureNow: false,
      dropStaleFrame: true,
      tier: constrained ? 'idle' : signals.activeChange ? 'active' : signals.recentActivity ? 'normal' : 'idle',
      nextIntervalMs: constrained ? ADAPTIVE_IDLE_MS : ADAPTIVE_NORMAL_MS,
      pauseReason: 'in-flight-backpressure'
    }
  }

  if (constrained) {
    return {
      shouldCaptureNow: Boolean(signals.eventTriggered),
      dropStaleFrame: false,
      tier: 'idle',
      nextIntervalMs: ADAPTIVE_IDLE_MS,
      pauseReason: null
    }
  }

  if (signals.eventTriggered) {
    return {
      shouldCaptureNow: true,
      dropStaleFrame: false,
      tier: 'active',
      nextIntervalMs: ADAPTIVE_ACTIVE_MS,
      pauseReason: null
    }
  }

  if (signals.activeChange) {
    return {
      shouldCaptureNow: true,
      dropStaleFrame: false,
      tier: 'active',
      nextIntervalMs: ADAPTIVE_ACTIVE_MS,
      pauseReason: null
    }
  }

  if (signals.recentActivity) {
    return {
      shouldCaptureNow: true,
      dropStaleFrame: false,
      tier: 'normal',
      nextIntervalMs: ADAPTIVE_NORMAL_MS,
      pauseReason: null
    }
  }

  return {
    shouldCaptureNow: true,
    dropStaleFrame: false,
    tier: 'idle',
    nextIntervalMs: ADAPTIVE_IDLE_MS,
    pauseReason: null
  }
}
