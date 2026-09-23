/**
 * consolidate.ts — Wave 3: batch the brain's LLM extraction into a bounded number of passes/day
 * (settings.brainConsolidation, default 2, docs/qa/QUALITY-SCORECARD.md's "Brain LLM consolidations /
 * active day ≤ 2") instead of a network round trip after every single saved meeting.
 *
 * This module owns exactly two things: counting today's passes (durably, so a quit/restart doesn't
 * reset the budget) and deciding whether another pass is due right now. The actual extraction work is
 * unchanged — `runConsolidationIfDue` reuses `startBackfill` (ingest.ts), the same "queue every
 * not-yet-ingested transcript" scan the "Index meetings" button and boot resume already use, so a
 * consolidation pass and a manual rebuild can never disagree about what counts as pending work.
 */
import { z } from 'zod'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { getSettings } from '../store'
import { brainDir } from './store'
import { startBackfill, type BackfillStartResult } from './ingest'
import { auditLog, mainLog } from '../logger'
import { decodeSavedResult, writeSaved } from '../transcripts'

const STATE_FILE = 'consolidate-state.json'

// Invalid or unavailable state is not an empty budget: replacing it could exceed the daily cap.
const ConsolidateStateSchema = z.object({
  /** Local calendar day the counters below apply to, 'YYYY-MM-DD'. A day change resets the budget. */
  date: z.string(),
  passes: z.number().int().nonnegative(),
  lastRunAt: z.number().nonnegative()
})
type ConsolidateState = z.infer<typeof ConsolidateStateSchema>

function todayKey(now = Date.now()): string {
  // Local calendar day — UTC midnight would roll the budget early for every timezone west of UTC
  // (comment on ConsolidateState.date promises local; toISOString lied).
  return new Date(now).toLocaleDateString('en-CA')
}

function emptyState(now: number): ConsolidateState {
  return { date: todayKey(now), passes: 0, lastRunAt: 0 }
}

const STATE_READ_TIMEOUT_MS = 2_000
const pendingOsWork = new Map<string, Promise<unknown>>()

function statePath(s: Settings): string {
  // Explicit paths need no legacy copy-forward filesystem work on the startup status path.
  return join(s.meetingsFolder ? join(s.meetingsFolder, '.brain') : brainDir(s), STATE_FILE)
}

/** A deadline releases the event loop; the underlying OS request remains guarded until it settles. */
async function boundedStateFs<T>(key: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (pendingOsWork.has(key)) throw new Error('consolidation state filesystem work is still pending')
  const controller = new AbortController()
  const work = run(controller.signal)
  pendingOsWork.set(key, work)
  void work.then(
    () => { if (pendingOsWork.get(key) === work) pendingOsWork.delete(key) },
    () => { if (pendingOsWork.get(key) === work) pendingOsWork.delete(key) }
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('consolidation state filesystem operation timed out'))
        }, STATE_READ_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

type StateRead = { kind: 'available'; value: ConsolidateState } | { kind: 'unavailable' }

/** Read encrypted/plain state off the main thread. Only genuine absence in an available meetings
 *  folder resets the counter; placeholders, malformed bytes and offline folders fail closed. */
async function readState(s: Settings, now = Date.now()): Promise<StateRead> {
  const path = statePath(s)
  try {
    const bytes = await boundedStateFs(path, (signal) => readFile(path, { signal }))
    const decoded = decodeSavedResult(bytes)
    if (!decoded.ok) return { kind: 'unavailable' }
    const parsed = ConsolidateStateSchema.safeParse(JSON.parse(decoded.text))
    if (!parsed.success) return { kind: 'unavailable' }
    return { kind: 'available', value: parsed.data.date === todayKey(now) ? parsed.data : emptyState(now) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        const folder = dirname(dirname(path))
        if ((await boundedStateFs(folder, () => stat(folder))).isDirectory()) {
          return { kind: 'available', value: emptyState(now) }
        }
      } catch {
        // An offline meetings folder is not a fresh budget.
      }
    }
    return { kind: 'unavailable' }
  }
}

/** Whether another pass is permitted; an unavailable budget always denies the pass. */
export async function canConsolidateToday(s: Settings, now = Date.now()): Promise<boolean> {
  if (!s.brainConsolidation.enabled) return false
  const state = await readState(s, now)
  return state.kind === 'available' && state.value.passes < s.brainConsolidation.maxPassesPerDay
}

/** Durably record that one consolidation pass just ran, and audit-log it (metrics.ts's
 *  brainConsolidationPasses counter reads the 'brain.consolidation' event this writes). Callers decide
 *  WHEN to call this — `runConsolidationIfDue` only calls it after `startBackfill` actually found and
 *  queued something, so an hourly tick with nothing pending never spends the daily budget on a no-op. */
export async function recordConsolidationPass(s: Settings, now = Date.now()): Promise<ConsolidateState> {
  const path = statePath(s)
  const first = await readState(s, now)
  if (first.kind === 'unavailable') throw new Error('consolidation state is unavailable; pass not recorded')
  await mkdir(dirname(path), { recursive: true })
  // Re-read immediately before replacement: a cloud placeholder may have appeared while mkdir ran.
  const current = await readState(s, now)
  if (current.kind === 'unavailable') throw new Error('consolidation state is unavailable; pass not recorded')
  const next: ConsolidateState = { date: todayKey(now), passes: current.value.passes + 1, lastRunAt: now }
  await writeSaved(path, JSON.stringify(next, null, 2), !!s.encryptTranscripts)
  auditLog('brain.consolidation', { passes: next.passes, maxPerDay: s.brainConsolidation.maxPassesPerDay })
  return next
}

export interface ConsolidationRunResult {
  ran: boolean
  queued: number
  /** Why no work ran, including an unreadable saved budget. */
  reason?: 'disabled' | 'budget-spent' | 'in-flight' | 'state-unavailable'
}

/** Process-wide single-flight — overlapping hourly ticks (or a manual trigger racing the timer) must
 *  never both call startBackfill + recordConsolidationPass for the same pending set, or today's
 *  budget is spent twice for one logical pass. */
let consolidating = false

/**
 * The one entry point the timer below (and any manual "consolidate now" trigger) calls: if consolidation
 * is enabled and under today's cap, queue every not-yet-ingested meeting via the existing backfill scan.
 * A pass is only durably recorded when `startBackfill` actually found work — an hourly tick landing on
 * an already-fully-indexed vault must not burn the daily budget on nothing.
 */
export async function runConsolidationIfDue(s: Settings = getSettings()): Promise<ConsolidationRunResult> {
  if (!s.brainConsolidation.enabled) return { ran: false, queued: 0, reason: 'disabled' }
  if (consolidating) return { ran: false, queued: 0, reason: 'in-flight' }
  consolidating = true
  try {
    const state = await readState(s)
    if (state.kind === 'unavailable') {
      mainLog.warn('[brain] consolidation state unavailable; pass skipped without resetting its budget')
      return { ran: false, queued: 0, reason: 'state-unavailable' }
    }
    if (state.value.passes >= s.brainConsolidation.maxPassesPerDay) {
      return { ran: false, queued: 0, reason: 'budget-spent' }
    }
    let result: BackfillStartResult
    try {
      result = startBackfill()
    } catch (e) {
      // Never let a scan failure (a locked index file, a missing meetings folder) throw out of the timer
      // — the next hourly tick gets another try, same as every other best-effort background pass in main.
      mainLog.warn('[brain] consolidation pass could not scan for pending meetings:', e)
      return { ran: false, queued: 0 }
    }
    if (result.queued > 0) await recordConsolidationPass(s)
    return { ran: result.queued > 0, queued: result.queued }
  } finally {
    consolidating = false
  }
}

/** Test-only: clear the in-flight lock between suites. */
export function resetConsolidationLockForTests(): void {
  consolidating = false
}

/**
 * Starts the hourly check that drives twice-daily (by default) consolidation. Deliberately simple: an
 * hourly tick against a small per-day counter, not a scheduled-for-exact-noon-and-midnight cron — the
 * the saved daily budget is what actually caps the count; its read is asynchronous so cloud placeholders
 * cannot freeze the main process on a timer tick.
 *
 * `registerTimer` lets index.ts fold this into its own `trackTimer` shutdown-safety list (every other
 * long-lived interval in main is tracked there so will-quit can cancel them all before teardown) without
 * this module importing anything from index.ts. Defaults to a no-op passthrough for tests. Returns a
 * disposer either way.
 */
export function scheduleConsolidation(
  intervalMs = 60 * 60 * 1000,
  registerTimer: (t: ReturnType<typeof setInterval>) => ReturnType<typeof setInterval> = (t) => t
): () => void {
  const timer = registerTimer(
    setInterval(() => {
      void runConsolidationIfDue().catch((e) => mainLog.warn('[brain] consolidation tick failed:', e))
    }, intervalMs)
  )
  return () => clearInterval(timer)
}
