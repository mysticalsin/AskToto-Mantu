/**
 * Constant screen-text cache. The Rust reader fills it. Capture serves it.
 * The loop is timer-driven: it pauses, backs off, or waits. It never spins.
 */
import { CHANGING_INTERVAL_MS, CPU_PAUSE_PERCENT, IDLE_INTERVAL_MS } from './read-cadence'

/** A cached line this old is still the instant capture answer. */
export const CACHE_FRESH_MS = 12_000
/** Unchanged frames are hashed on this wait. A busy loop is not used. */
export const HASH_INTERVAL_MS = 6_000
export const RESTART_BASE_MS = 250
export const RESTART_MAX_MS = 8_000

/** Our own windows are not the user's screen. Callers may add more ids. */
export const DEFAULT_EXCLUDED_APP_IDS = ['com.mantu.asktoto', 'com.mantu.asktoto.qa'] as const

export type ReaderPause =
  | 'locked'
  | 'asleep'
  | 'hidden'
  | 'screen-off'
  | 'excluded-app'
  | 'private-window'
  | 'permission-revoked'
  | 'battery-saver'
  | 'listen-headroom'
  | 'cpu'

export type RegionPlan = 'reuse' | 'crop' | 'full'

export interface ReaderSignals {
  locked: boolean
  asleep: boolean
  hidden: boolean
  screenContextOn: boolean
  permission: 'granted' | 'revoked' | 'unknown'
  excluded: boolean
  privateWindow: boolean
  batterySaver: boolean
  listenHeadroomLow: boolean
  cpuPercent: number
  screenChanging: boolean
  /** Optional hardware-adaptive CPU pause threshold (defaults to CPU_PAUSE_PERCENT). */
  cpuPausePercent?: number
  /** Optional hardware-adaptive idle wait interval (defaults to IDLE_INTERVAL_MS). */
  idleIntervalMs?: number
}

export interface CachedText {
  text: string
  capturedAt: number
  engine: 'rust' | 'system'
}

export type ReaderSettingsState = 'off' | 'running' | 'paused' | 'permission-revoked' | 'restarting'

export interface ServedText {
  text: string
  capturedAt: number
  fresh: boolean
  ageMs: number
  engine: 'rust' | 'system'
}

export function appExcluded(windowId: string, extra: readonly string[] = []): boolean {
  if (!windowId) return false
  if ((DEFAULT_EXCLUDED_APP_IDS as readonly string[]).includes(windowId)) return true
  return extra.includes(windowId)
}

/** Empty dirty rects reuse the cache. A handful of rects re-reads those tiles. A wide change is a full read. */
export function regionPlan(dirtyRects: number): RegionPlan {
  if (!Number.isFinite(dirtyRects) || dirtyRects < 0) return 'full'
  if (dirtyRects === 0) return 'reuse'
  if (dirtyRects <= 8) return 'crop'
  return 'full'
}

export function shouldReadRegion(plan: RegionPlan, hasCache: boolean): boolean {
  return !(plan === 'reuse' && hasCache)
}

export function pauseReason(signals: ReaderSignals): ReaderPause | null {
  if (signals.permission === 'revoked') return 'permission-revoked'
  if (!signals.screenContextOn) return 'screen-off'
  if (signals.privateWindow) return 'private-window'
  if (signals.excluded) return 'excluded-app'
  if (signals.hidden) return 'hidden'
  if (signals.locked) return 'locked'
  if (signals.asleep) return 'asleep'
  if (signals.batterySaver) return 'battery-saver'
  if (signals.listenHeadroomLow) return 'listen-headroom'
  const cpu = Number.isFinite(signals.cpuPercent) ? signals.cpuPercent : 0
  if (cpu >= (signals.cpuPausePercent ?? CPU_PAUSE_PERCENT)) return 'cpu'
  return null
}

export function readIntervalMs(signals: ReaderSignals): number {
  const idleMs = signals.idleIntervalMs ?? IDLE_INTERVAL_MS
  if (pauseReason(signals)) return idleMs
  return signals.screenChanging ? CHANGING_INTERVAL_MS : Math.max(HASH_INTERVAL_MS, signals.idleIntervalMs ?? HASH_INTERVAL_MS)
}

export function createConstantReader(opts: { now?: () => number } = {}): {
  remember(entry: CachedText): void
  serve(at: number): ServedText | null
  noteCrash(at: number): { retryInMs: number; attempt: number }
  noteHang(at: number): { retryInMs: number; attempt: number }
  canAttempt(at: number): boolean
  noteRecovered(): void
  notePermissionRevoked(): void
  notePermissionRestored(): void
  markRunning(on: boolean): void
  settingsState(signals?: ReaderSignals): ReaderSettingsState
  clear(): void
} {
  const now = opts.now ?? (() => Date.now())
  let cache: CachedText | null = null
  let crashes = 0
  let retryAt = 0
  let revoked = false
  let running = false

  const penalize = (at: number): { retryInMs: number; attempt: number } => {
    crashes += 1
    const retryInMs = Math.min(RESTART_MAX_MS, RESTART_BASE_MS * 2 ** Math.min(crashes - 1, 5))
    retryAt = at + retryInMs
    return { retryInMs, attempt: crashes }
  }

  return {
    remember(entry) {
      cache = {
        text: typeof entry.text === 'string' ? entry.text : '',
        capturedAt: entry.capturedAt,
        engine: entry.engine === 'system' ? 'system' : 'rust'
      }
    },
    serve(at) {
      if (!cache) return null
      const ageMs = at - cache.capturedAt
      return {
        text: cache.text,
        capturedAt: cache.capturedAt,
        fresh: ageMs >= 0 && ageMs <= CACHE_FRESH_MS,
        ageMs,
        engine: cache.engine
      }
    },
    noteCrash: penalize,
    noteHang: penalize,
    canAttempt: (at) => at >= retryAt,
    noteRecovered() {
      crashes = 0
      retryAt = 0
    },
    notePermissionRevoked() {
      revoked = true
    },
    notePermissionRestored() {
      revoked = false
    },
    markRunning(on) {
      running = on
    },
    settingsState(signals) {
      if (revoked) return 'permission-revoked'
      if (now() < retryAt) return 'restarting'
      if (!running) return 'off'
      if (signals && pauseReason(signals)) return 'paused'
      return 'running'
    },
    clear() {
      cache = null
    }
  }
}
