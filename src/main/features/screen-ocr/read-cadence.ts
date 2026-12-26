/** How often the background reader looks, and when it must not look at all. */
import { cpus } from 'node:os'

export const CHANGING_INTERVAL_MS = 1_000
export const IDLE_INTERVAL_MS = 8_000
/** A change counts as "still changing" for this long, so the next looks stay on the fast interval. */
export const CHANGING_HOLD_MS = 3_000
/** At or above this busy share of the machine, the reader waits. The live transcript keeps the cores. */
export const CPU_PAUSE_PERCENT = 70

export interface ReaderGateSnapshot {
  batterySaver: boolean
  listenHeadroomLow: boolean
  locked: boolean
  displayAsleep: boolean
}

export interface ReadCadenceInput extends ReaderGateSnapshot {
  screenChanging: boolean
  /** Busy share of the whole machine since the previous sample. */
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

type CoreTimes = { times: { user: number; nice: number; sys: number; idle: number; irq: number } }

/** Shorter than this, one app switch reads as a busy machine. */
const MIN_SAMPLE_MS = 2_000

/**
 * Busy share of all cores since the previous sample, 0 to 100. The whole machine, not this process: speech
 * decoding, the renderer, the GPU process and other apps are what the reader must give way to. The first call
 * reports 0 so a cold sample cannot pause the reader.
 */
export function createCpuSample(
  readCores: () => readonly CoreTimes[] = cpus,
  now: () => number = () => Date.now()
): () => number {
  let prev: { at: number; busy: number; total: number } | null = null
  let share = 0
  return () => {
    const at = now()
    if (prev && at - prev.at < MIN_SAMPLE_MS) return share
    let busy = 0
    let total = 0
    for (const { times } of readCores()) {
      const used = times.user + times.nice + times.sys + times.irq
      busy += used
      total += used + times.idle
    }
    if (prev && total > prev.total) share = (100 * (busy - prev.busy)) / (total - prev.total)
    prev = { at, busy, total }
    return share
  }
}
