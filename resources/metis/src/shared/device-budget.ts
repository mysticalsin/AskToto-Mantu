/** RAM class and the budgets that follow from it. Pure: callers pass the readings. */

const GIB = 1024 ** 3

/** Advertised RAM class. 7.6 GiB and an 8 GB (decimal) label both count as 8. */
export function marketedRamGB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil(bytes / GIB)
}

/** Decode threads from the core count alone: three quarters, at least 1, at most 4. */
export function asrThreadsForCpu(cpuCount: number): number {
  const cores = Number.isFinite(cpuCount) ? Math.max(0, cpuCount) : 0
  return Math.min(4, Math.max(1, Math.floor(0.75 * cores)))
}

/**
 * Listening ASR threads. An 8 GB machine (and any unreadable RAM figure) stays at 2 so the
 * rest of the process keeps a core. A roomier machine keeps the core formula.
 */
export function listeningAsrThreads(cpuCount: number, ramGB: number): number {
  const byCpu = asrThreadsForCpu(cpuCount)
  if (!(ramGB > 8)) return Math.min(byCpu, 2)
  return byCpu
}

export interface AdaptiveDeviceBudget {
  tier: 'low-end' | 'mid-range' | 'high-end'
  asrThreads: number
  ocrCpuPausePercent: number
  ocrIdleIntervalMs: number
  ocrInteractiveEdge: number
}

/**
 * Hardware-adaptive runtime budget so Métis stays fluid on 4-core/8GB laptops (without dropping
 * features or UX) while scaling to peak responsiveness on 10+ core / 24GB+ workstations.
 */
export function adaptiveDeviceBudget(cpuCount: number, ramGB: number): AdaptiveDeviceBudget {
  const cores = Number.isFinite(cpuCount) ? Math.max(1, Math.floor(cpuCount)) : 4
  const ram = Number.isFinite(ramGB) ? Math.max(0, ramGB) : 8
  const asrThreads = listeningAsrThreads(cores, ram)
  if (cores <= 4 || ram <= 8) {
    return {
      tier: 'low-end',
      asrThreads,
      ocrCpuPausePercent: 55,
      ocrIdleIntervalMs: 10_000,
      ocrInteractiveEdge: 1920
    }
  }
  if (cores >= 10 && ram >= 24) {
    return {
      tier: 'high-end',
      asrThreads,
      ocrCpuPausePercent: 80,
      ocrIdleIntervalMs: 6_000,
      ocrInteractiveEdge: 1920
    }
  }
  return {
    tier: 'mid-range',
    asrThreads,
    ocrCpuPausePercent: 70,
    ocrIdleIntervalMs: 8_000,
    ocrInteractiveEdge: 1920
  }
}

/**
 * How long an unchanged description stays fresh after a matching frame hash.
 * The wait doubles, and every machine stops at 30s. A changed frame is hashed
 * within 6s, so this wait does not hide it.
 */
export function staticScreenHoldMs(passes: number): number {
  const count = Number.isFinite(passes) ? Math.max(0, Math.floor(passes)) : 0
  return Math.min(30_000, 6_000 * 2 ** Math.min(count, 6))
}
