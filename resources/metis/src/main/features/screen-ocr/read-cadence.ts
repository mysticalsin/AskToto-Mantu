/** How often the background reader looks, and when it must not look at all. */

export const CHANGING_INTERVAL_MS = 1_000
export const IDLE_INTERVAL_MS = 8_000
/** A change counts as "still changing" for this long, so the next looks stay on the fast interval. */
export const CHANGING_HOLD_MS = 3_000
/** At or above this share of one core, the reader waits. The live transcript keeps the core. */
export const CPU_PAUSE_PERCENT = 70

export interface ReaderGateSnapshot {
  batterySaver: boolean
  listenHeadroomLow: boolean
  locked: boolean
  displayAsleep: boolean
}

export interface ReadCadenceInput extends ReaderGateSnapshot {
  screenChanging: boolean
  /** Percent of one core used since the previous sample. */
  cpuPercent: number
  /** Optional hardware-adaptive CPU ceiling (default CPU_PAUSE_PERCENT). */
  cpuPausePercent?: number
  /** Optional hardware-adaptive idle interval (default IDLE_INTERVAL_MS). */
  idleIntervalMs?: number
}

export type ReadCadenceDecision =
  | { paused: false; intervalMs: number; readPixels: true }
  | { paused: true; reason: 'locked' | 'display-sleep' | 'battery-saver' | 'listen-headroom' | 'cpu' }

export function nextReadCadence(input: ReadCadenceInput): ReadCadenceDecision {
  if (input.locked) return { paused: true, reason: 'locked' }
  if (input.displayAsleep) return { paused: true, reason: 'display-sleep' }
  if (input.batterySaver) return { paused: true, reason: 'battery-saver' }
  if (input.listenHeadroomLow) return { paused: true, reason: 'listen-headroom' }
  const cpuPause = input.cpuPausePercent ?? CPU_PAUSE_PERCENT
  if (input.cpuPercent >= cpuPause) return { paused: true, reason: 'cpu' }
  const idleMs = input.idleIntervalMs ?? IDLE_INTERVAL_MS
  return {
    paused: false,
    intervalMs: input.screenChanging ? CHANGING_INTERVAL_MS : idleMs,
    readPixels: true
  }
}

/**
 * Percent of one core this process used since the previous call. The first call, and any window shorter
 * than 200 ms, reports 0 so a cold sample cannot pause the reader.
 */
export function createCpuSample(): () => number {
  let prev = process.cpuUsage()
  let prevAt = Date.now()
  let primed = false
  return () => {
    const at = Date.now()
    const elapsed = at - prevAt
    const cpu = process.cpuUsage(prev)
    prev = process.cpuUsage()
    prevAt = at
    if (!primed || elapsed < 200) {
      primed = true
      return 0
    }
    return ((cpu.user + cpu.system) / 1000 / elapsed) * 100
  }
}
