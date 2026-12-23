/**
 * consolidate.ts — Wave 3: batch the brain's LLM extraction into a bounded number of passes/day
 * (settings.brainConsolidation, default 2, docs/qa/QUALITY-SCORECARD.md's "Brain LLM consolidations /
 * active day ≤ 2") instead of a network round trip after every single saved meeting.
 *
 * This module owns exactly two things: counting today's passes (durably, so a quit/restart doesn't
 * reset the budget) and deciding whether another pass is due on launch. The actual extraction work is
 * unchanged — `runConsolidationIfDue` reuses `startBackfill` (ingest.ts), the same "queue every
 * not-yet-ingested transcript" scan the "Index meetings" button and boot resume already use. It runs once
 * per launch from the boot brain step; the named Intelligence slots own the recurring pass.
 */
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import { getSettings } from '../store'
import { loadJson, readJson, writeJson } from './store'
import { startBackfill, type BackfillStartResult } from './ingest'
import { auditLog, mainLog } from '../logger'
import { currentPartitionId } from '../memory-partition/memory-access'
import { runCoachDreamingMaintenance } from '../features/live-coach/coach-dreaming'
import { whenUnattendedMayRun } from '../infra/scheduler/meeting-quiet'

const STATE_FILE = 'consolidate-state.json'

// Same "unknown shape degrades to null, never throws into a routing decision" contract as every other
// readJson caller in this file (store.ts's readIndex/readGraph) — a corrupt or hand-edited state file
// must fail closed (treated as absent, see readState below) rather than crash the timer.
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

/** Durable per-day pass counter under `.brain/consolidate-state.json` — same read/write path (and the
 *  same at-rest encryption, when settings.encryptTranscripts is on) every other brain JSON file uses, so
 *  this state lives next to index.json rather than inventing a second storage convention. A stale
 *  `date` (yesterday's counters, or a corrupt/absent file) is never trusted — it degrades to a fresh
 *  empty state for today rather than either crashing or silently carrying over yesterday's budget. */
function readState(s: Settings, now = Date.now()): ConsolidateState {
  const v = readJson<ConsolidateState>(s, STATE_FILE, (raw) => ConsolidateStateSchema.parse(raw))
  if (!v || v.date !== todayKey(now)) return emptyState(now)
  return v
}

async function loadState(s: Settings, now = Date.now()): Promise<ConsolidateState> {
  const loaded = await loadJson<ConsolidateState>(s, STATE_FILE, (raw) => ConsolidateStateSchema.parse(raw))
  const v = loaded.status === 'ok' ? loaded.value : null
  if (!v || v.date !== todayKey(now)) return emptyState(now)
  return v
}

/** Whether `settings.brainConsolidation` currently permits another pass: the feature is on, and today's
 *  count (readState, which itself resets on a day change) hasn't reached the daily cap. Kept synchronous
 *  for existing direct callers; boot's runConsolidationIfDue uses the async gateway-backed loader. */
export function canConsolidateToday(s: Settings, now = Date.now()): boolean {
  if (!s.brainConsolidation.enabled) return false
  return readState(s, now).passes < s.brainConsolidation.maxPassesPerDay
}

async function canConsolidateTodayAsync(s: Settings, now = Date.now()): Promise<boolean> {
  if (!s.brainConsolidation.enabled) return false
  return (await loadState(s, now)).passes < s.brainConsolidation.maxPassesPerDay
}

/** Durably record that one consolidation pass just ran, and audit-log it (metrics.ts's
 *  brainConsolidationPasses counter reads the 'brain.consolidation' event this writes). Callers decide
 *  WHEN to call this — `runConsolidationIfDue` only calls it after `startBackfill` actually found and
 *  queued something, so a launch with nothing pending never spends the daily budget on a no-op. */
export async function recordConsolidationPass(s: Settings, now = Date.now()): Promise<ConsolidateState> {
  const prev = await loadState(s, now)
  const next: ConsolidateState = { date: todayKey(now), passes: prev.passes + 1, lastRunAt: now }
  await writeJson(s, STATE_FILE, next, { bumpWriteGen: false })
  auditLog('brain.consolidation', { passes: next.passes, maxPerDay: s.brainConsolidation.maxPassesPerDay })
  return next
}

export interface ConsolidationRunResult {
  ran: boolean
  queued: number
  /** Present when brainConsolidation.enabled is false, memory is closed (signed-out), or today's pass budget is spent. */
  reason?: 'disabled' | 'budget-spent' | 'in-flight' | 'memory-closed'
}

/** Process-wide single-flight — overlapping hourly ticks (or a manual trigger racing the timer) must
 *  never both call startBackfill + recordConsolidationPass for the same pending set, or today's
 *  budget is spent twice for one logical pass. */
let consolidating = false

/**
 * The one entry point boot calls: if consolidation is enabled and under today's cap, queue every
 * not-yet-ingested meeting via the existing backfill scan. A pass is only durably recorded when
 * `startBackfill` actually found work — a launch landing on an already-fully-indexed vault must not burn
 * the daily budget on nothing. An automatic trigger: exhausted and backed-off sources stay held
 * (infra/scheduler/policy.ts).
 */
export async function runConsolidationIfDue(s: Settings = getSettings()): Promise<ConsolidationRunResult> {
  await whenUnattendedMayRun('consolidate')
  if (!currentPartitionId()) return { ran: false, queued: 0, reason: 'memory-closed' }
  // Piggyback anonymized Live Coach 14-day clue maintenance even when batch LLM consolidation is off.
  await runCoachDreamingMaintenance(s).catch(() => undefined)
  if (!s.brainConsolidation.enabled) return { ran: false, queued: 0, reason: 'disabled' }
  if (!(await canConsolidateTodayAsync(s))) return { ran: false, queued: 0, reason: 'budget-spent' }
  if (consolidating) return { ran: false, queued: 0, reason: 'in-flight' }
  consolidating = true
  try {
    let result: BackfillStartResult
    try {
      result = await startBackfill(undefined, { trigger: 'automatic' })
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
