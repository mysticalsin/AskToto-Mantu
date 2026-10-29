/**
 * The only timer the automatic speech backup owns (LS-2, FF-14). One one-shot timer at a time, never a
 * `setInterval`, never unref-less: a pending backup attempt must not hold the process open at quit.
 */
export const BACKUP_MIN_FIRST_ATTEMPT_MS = 60_000

/** The failure kinds the backup schedule distinguishes (the engine's error kinds). Owned here so infra never imports features. */
export const BACKUP_ERROR_KINDS = ['offline', 'disk', 'tamper', 'captive', 'http', 'cancelled', 'policy'] as const
export type SpeechBackupErrorKind = (typeof BACKUP_ERROR_KINDS)[number]

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SCHEDULE_MS = [MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, 4 * HOUR] as const
const STEADY_MS = 12 * HOUR
const TAMPER_FLOOR_MS = 4 * HOUR
const JITTER = 0.2
const TAMPER_FAILED_AFTER = 3

/** Runs `fn` once after `ms`. The returned function cancels it and may be called any number of times. */
export function armOnce(ms: number, fn: () => void): () => void {
  const delay = Number.isFinite(ms) && ms > 0 ? ms : 0
  const timer = setTimeout(fn, delay)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export interface BackupBackoffInput {
  /** Consecutive failed outer attempts, counting the one that just failed (1-based). */
  attempt: number
  kind: SpeechBackupErrorKind
  consecutiveTamper: number
  random: () => number
}

/**
 * Delay until the next attempt. `delayMs` is null when nothing should be scheduled (policy, cancel); `terminal`
 * marks the failed status after repeated tampering. Outer level only: download.ts keeps its own inner attempts.
 */
export function backupBackoff(input: BackupBackoffInput): { delayMs: number | null; terminal: boolean } {
  const { kind } = input
  if (kind === 'policy' || kind === 'cancelled') return { delayMs: null, terminal: false }
  if (kind === 'disk') return { delayMs: HOUR, terminal: false }
  const step = Math.max(1, Math.floor(input.attempt))
  const base = step <= SCHEDULE_MS.length ? SCHEDULE_MS[step - 1] : STEADY_MS
  const factor = 1 + (Math.min(1, Math.max(0, input.random())) * 2 - 1) * JITTER
  if (kind === 'tamper') {
    if (input.consecutiveTamper >= TAMPER_FAILED_AFTER)
      return { delayMs: Math.round(STEADY_MS * factor), terminal: true }
    return { delayMs: Math.max(TAMPER_FLOOR_MS, Math.round(base * factor)), terminal: false }
  }
  return { delayMs: Math.round(base * factor), terminal: false }
}
