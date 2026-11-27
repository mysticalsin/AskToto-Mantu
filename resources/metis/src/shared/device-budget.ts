/** RAM class and the budgets that follow from it. Pure: callers pass the readings. */

const GIB = 1024 ** 3

/** Advertised RAM class. 7.6 GiB and an 8 GB (decimal) label both count as 8. */
export function marketedRamGB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil(bytes / GIB)
}

/** Decode threads from the core count alone: three quarters, at least 1, at most 2. Four changed the Spanish fixture. */
export function asrThreadsForCpu(cpuCount: number): number {
  const cores = Number.isFinite(cpuCount) ? Math.max(0, cpuCount) : 0
  return Math.min(2, Math.max(1, Math.floor(0.75 * cores)))
}

/**
 * Listening ASR threads. Stop at 2.
 * Four threads changed words on the Spanish fixture. Two threads kept that line, and a few
 * seconds of audio still finished in under 300 ms. RAM does not raise this cap.
 */
export function listeningAsrThreads(cpuCount: number, _ramGB: number): number {
  return Math.min(asrThreadsForCpu(cpuCount), 2)
}

/**
 * How long an unchanged description stays fresh after a matching frame hash.
 * The wait doubles, and every machine stops at 30s. A changed frame is hashed on the
 * 6s tick, so this wait does not hide it. `ramGB` is the class the caller measured;
 * it does not raise the cap, including when the figure is missing.
 */
export function staticScreenHoldMs(passes: number, ramGB: number): number {
  const count = Number.isFinite(passes) ? Math.max(0, Math.floor(passes)) : 0
  const cap = ramGB > 8 ? 30_000 : 30_000
  return Math.min(cap, 6_000 * 2 ** Math.min(count, 6))
}
