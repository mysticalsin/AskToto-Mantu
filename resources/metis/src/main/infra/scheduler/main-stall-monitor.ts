/**
 * 500ms main-process event-loop stall watchdog.
 * Logs structured warnings when main-thread stalls exceed 1,000ms (warn) or 5,000ms (error)
 * and tracks max stall duration and counts for diagnostics.
 */
import { performance } from 'node:perf_hooks'
import { mainLog } from '../../logger'

export type StallSeverity = 'warn' | 'error'

export interface MainStallEvent {
  severity: StallSeverity
  lagMs: number
  elapsedMs: number
  thresholdMs: number
  stallCount: number
  maxStallMs: number
  timestampMs: number
}

export interface MainStallDiagnostics {
  running: boolean
  paused: boolean
  intervalMs: number
  warnThresholdMs: number
  errorThresholdMs: number
  stallCount: number
  warnStallCount: number
  severeStallCount: number
  maxStallMs: number
  lastStallMs: number | null
  lastStallAt: number | null
}

export interface StallLogger {
  warn(message: string, detail: Record<string, unknown>): void
  error(message: string, detail: Record<string, unknown>): void
}

type TimerHandle = ReturnType<typeof setInterval>

export interface MainStallMonitorOptions {
  intervalMs?: number
  warnThresholdMs?: number
  errorThresholdMs?: number
  logger?: StallLogger
  onStall?: (event: MainStallEvent) => void
  now?: () => number
  wallNow?: () => number
  setIntervalFn?: (fn: () => void, ms: number) => TimerHandle
  clearIntervalFn?: (handle: TimerHandle) => void
}

export interface MainStallMonitor {
  start(): void
  stop(): void
  pause(): void
  resume(): void
  getDiagnostics(): MainStallDiagnostics
  resetDiagnostics(): void
}

export const DEFAULT_STALL_INTERVAL_MS = 500
export const DEFAULT_STALL_WARN_MS = 1_000
export const DEFAULT_STALL_ERROR_MS = 5_000

const defaultLogger: StallLogger = {
  warn: (message, detail) => {
    try {
      mainLog.warn(message, detail)
    } catch {
      /* logging is best-effort */
    }
  },
  error: (message, detail) => {
    try {
      mainLog.error(message, detail)
    } catch {
      /* logging is best-effort */
    }
  }
}

export function createMainStallMonitor(options: MainStallMonitorOptions = {}): MainStallMonitor {
  const intervalMs = Math.max(50, Math.round(options.intervalMs ?? DEFAULT_STALL_INTERVAL_MS))
  const warnThresholdMs = Math.max(100, Math.round(options.warnThresholdMs ?? DEFAULT_STALL_WARN_MS))
  const errorThresholdMs = Math.max(warnThresholdMs, Math.round(options.errorThresholdMs ?? DEFAULT_STALL_ERROR_MS))
  const logger = options.logger ?? defaultLogger
  const now = options.now ?? (() => performance.now())
  const wallNow = options.wallNow ?? Date.now
  const setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms))
  const clearIntervalFn = options.clearIntervalFn ?? ((handle) => clearInterval(handle))

  let handle: TimerHandle | null = null
  let paused = false
  let lastTickAt = 0
  let stallCount = 0
  let warnStallCount = 0
  let severeStallCount = 0
  let maxStallMs = 0
  let lastStallMs: number | null = null
  let lastStallAt: number | null = null

  const onTick = (): void => {
    const current = now()
    const elapsedMs = Math.max(0, current - lastTickAt)
    lastTickAt = current
    if (paused) return

    const lagMs = Math.max(0, Math.round(elapsedMs - intervalMs))
    if (lagMs < warnThresholdMs) return

    const severity: StallSeverity = lagMs >= errorThresholdMs ? 'error' : 'warn'
    const thresholdMs = severity === 'error' ? errorThresholdMs : warnThresholdMs
    stallCount += 1
    if (severity === 'error') severeStallCount += 1
    else warnStallCount += 1
    if (lagMs > maxStallMs) maxStallMs = lagMs
    lastStallMs = lagMs
    lastStallAt = wallNow()

    const event: MainStallEvent = {
      severity,
      lagMs,
      elapsedMs: Math.round(elapsedMs),
      thresholdMs,
      stallCount,
      maxStallMs,
      timestampMs: lastStallAt
    }

    const detail: Record<string, unknown> = {
      severity: event.severity,
      lagMs: event.lagMs,
      elapsedMs: event.elapsedMs,
      thresholdMs: event.thresholdMs,
      stallCount: event.stallCount,
      maxStallMs: event.maxStallMs
    }

    if (severity === 'error') {
      logger.error('[main-stall-monitor] severe main-thread stall detected', detail)
    } else {
      logger.warn('[main-stall-monitor] main-thread stall detected', detail)
    }

    options.onStall?.(event)
  }

  return {
    start(): void {
      if (handle !== null) return
      lastTickAt = now()
      paused = false
      handle = setIntervalFn(onTick, intervalMs)
      if (handle && typeof handle === 'object' && 'unref' in handle && typeof handle.unref === 'function') {
        handle.unref()
      }
    },

    stop(): void {
      if (handle === null) return
      clearIntervalFn(handle)
      handle = null
    },

    pause(): void {
      paused = true
      lastTickAt = now()
    },

    resume(): void {
      paused = false
      lastTickAt = now()
    },

    getDiagnostics(): MainStallDiagnostics {
      return {
        running: handle !== null,
        paused,
        intervalMs,
        warnThresholdMs,
        errorThresholdMs,
        stallCount,
        warnStallCount,
        severeStallCount,
        maxStallMs,
        lastStallMs,
        lastStallAt
      }
    },

    resetDiagnostics(): void {
      stallCount = 0
      warnStallCount = 0
      severeStallCount = 0
      maxStallMs = 0
      lastStallMs = null
      lastStallAt = null
    }
  }
}
