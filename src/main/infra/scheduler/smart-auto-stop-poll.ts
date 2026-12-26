/**
 * Owned scheduler poll for active-meeting Smart Auto-Stop monitoring (FF-14 compliant).
 *
 * Lives under `src/main/infra/scheduler/` and intentionally depends on zero
 * feature modules (FF-01). Runs on a conservative cadence ONLY while
 * `smartAutoStop` is enabled and a meeting recording is actively listening,
 * disarming cleanly when recording stops, when the setting is turned off,
 * or on shutdown.
 */

export interface SmartAutoStopPoll {
  /** Re-checks enabled/listening predicates and arms or disarms the interval accordingly. */
  sync(): void
  /** Alias for sync() matching sibling scheduler controllers. */
  wake(): void
  /** Permanently disarms the poll on shutdown. */
  stop(): void
  /** True when the underlying interval is currently armed. */
  isArmed(): boolean
}

export interface SmartAutoStopPollOptions {
  /** Conservative default cadence: 10 seconds. Minimum clamped to 1 second. */
  intervalMs?: number
  isEnabled: () => boolean
  isListening: () => boolean
  poll: () => void | Promise<void>
  onError?: (err: unknown) => void
}

const DEFAULT_POLL_INTERVAL_MS = 10_000
const MIN_POLL_INTERVAL_MS = 1_000

export function startSmartAutoStopPoll(options: SmartAutoStopPollOptions): SmartAutoStopPoll {
  const intervalMs = Math.max(MIN_POLL_INTERVAL_MS, options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  let inFlight = false

  const shouldRun = (): boolean => !stopped && options.isEnabled() && options.isListening()

  const disarm = (): void => {
    if (timer) clearInterval(timer)
    timer = null
  }

  const tick = (): void => {
    if (!shouldRun()) {
      disarm()
      return
    }
    if (inFlight) return
    inFlight = true
    Promise.resolve()
      .then(() => options.poll())
      .catch((err) => options.onError?.(err))
      .finally(() => {
        inFlight = false
        if (!shouldRun()) disarm()
      })
  }

  const sync = (): void => {
    if (!shouldRun()) {
      disarm()
      return
    }
    if (timer) return
    timer = setInterval(tick, intervalMs)
    timer.unref?.()
  }

  sync()

  return {
    sync,
    wake: sync,
    stop: () => {
      stopped = true
      disarm()
    },
    isArmed: () => timer !== null
  }
}
