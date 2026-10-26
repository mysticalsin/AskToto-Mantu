/**
 * The Worker's nightly cron body (G81): retention first, then the CAP-41 meeting retention sweep, then usage
 * reconciliation for yesterday and today, so a late-ingested Ask (or a restart that missed a run) heals on the next
 * tick. No step may take another down, and no log line carries anything but `{t, ok, day, seats, drift, purged, error}`
 * (the meeting step logs a count, never a meeting key, name or content).
 */
import type { D1DatabaseLike } from './d1'
import { utcMidnight } from './meters'
import { TICK_BATCH_LIMIT, retentionSweep, schedulerTick } from './meeting-claims'
import { pruneRetention } from './retention'
import type { OperatorStore } from './store'
import { reconcileUsageDay } from './usage-reconcile'

const DAY_MS = 24 * 60 * 60 * 1000
/** Each sweep pass handles at most TICK_BATCH_LIMIT sessions; a backlog drains over several passes in one run. */
const MEETING_SWEEP_MAX_PASSES = 25

export interface NightlyResult {
  retention: boolean
  /** CAP-41 meeting retention sweep; `error: 'not migrated'` while the meeting tables do not exist yet. */
  /** CAP-41 lifecycle housekeeping that precedes the sweep (counts only). */
  meetingLifecycle: { ok: boolean; failedOver?: number; ended?: number; error?: string }
  meetingRetention: { ok: boolean; purged?: number; error?: string }
  reconciled: Array<{ day: number; ok: boolean; seats?: number; drift?: number; error?: string }>
}

export async function runNightly(
  store: OperatorStore,
  db: D1DatabaseLike | undefined,
  now: number,
  log: (line: Record<string, unknown>) => void = (line) => console.log(JSON.stringify(line))
): Promise<NightlyResult> {
  let retention = true
  try {
    const result = await pruneRetention(store, now, {}, { db })
    log({ t: 'retention', ...result })
  } catch {
    retention = false
    log({ t: 'retention', ok: false, error: 'retention failed' })
  }
  const meetingLifecycle = await housekeepMeetings(db, now, log)
  const meetingRetention = await sweepMeetingRetention(db, now, log)
  const reconciled: NightlyResult['reconciled'] = []
  for (const day of [utcMidnight(now) - DAY_MS, utcMidnight(now)]) {
    try {
      const res = await reconcileUsageDay(db, day, now)
      if (res.ok) {
        reconciled.push({ day, ok: true, seats: res.seats, drift: res.drift })
        log({ t: 'reconcile', ok: true, day, seats: res.seats, drift: res.drift })
      } else {
        reconciled.push({ day, ok: false, error: res.error })
        log({ t: 'reconcile', ok: false, day, error: res.error })
      }
    } catch {
      reconciled.push({ day, ok: false, error: 'reconcile failed' })
      log({ t: 'reconcile', ok: false, day, error: 'reconcile failed' })
    }
  }
  return { retention, meetingLifecycle, meetingRetention, reconciled }
}

/**
 * Settle expired leases and end no-holder or abandoned sessions (so their retention clock starts) before the sweep.
 * `killSwitch: true` makes `schedulerTick` suggest no dispatch (its only effect); nothing is ever launched here.
 */
async function housekeepMeetings(
  db: D1DatabaseLike | undefined,
  now: number,
  log: (line: Record<string, unknown>) => void
): Promise<NightlyResult['meetingLifecycle']> {
  if (!db) {
    log({ t: 'meeting-lifecycle', ok: false, error: 'meeting lifecycle failed' })
    return { ok: false, error: 'meeting lifecycle failed' }
  }
  let failedOver = 0
  let ended = 0
  try {
    for (let pass = 0; pass < MEETING_SWEEP_MAX_PASSES; pass++) {
      const tick = await schedulerTick(db, { now, killSwitch: true })
      failedOver += tick.failedOver.length
      ended += tick.ended.length
      // Stop when a pass made no progress (it would only re-read the same rows) or when the backlog is drained.
      if (tick.failedOver.length + tick.ended.length === 0) break
      if (tick.failedOver.length < TICK_BATCH_LIMIT && tick.ended.length < TICK_BATCH_LIMIT) break
    }
    log({ t: 'meeting-lifecycle', ok: true, failedOver, ended })
    return { ok: true, failedOver, ended }
  } catch (error) {
    const message = /no such table/i.test(error instanceof Error ? error.message : String(error))
      ? 'not migrated'
      : 'meeting lifecycle failed'
    log({ t: 'meeting-lifecycle', ok: false, error: message })
    return { ok: false, error: message }
  }
}

/**
 * Purge every CAP-41 session past `retention_until` (chunks, packages, sealed join link, claims, aliases, tombstones;
 * audit rows stay). Delivery packages and objection tombstones carry no clock of their own: they go with their session
 * here. Stale-claim and expired-lease reaping stay lazy (acquire and the scheduler tick), which is correct without a
 * schedule. Before the CAP-41 migration is applied the tables are absent: that is logged as `not migrated`, not thrown.
 */
async function sweepMeetingRetention(
  db: D1DatabaseLike | undefined,
  now: number,
  log: (line: Record<string, unknown>) => void
): Promise<NightlyResult['meetingRetention']> {
  if (!db) {
    log({ t: 'meeting-retention', ok: false, error: 'meeting retention failed' })
    return { ok: false, error: 'meeting retention failed' }
  }
  let purged = 0
  try {
    for (let pass = 0; pass < MEETING_SWEEP_MAX_PASSES; pass++) {
      const swept = await retentionSweep(db, { now })
      purged += swept.purged.length
      if (swept.purged.length < TICK_BATCH_LIMIT) break
    }
    log({ t: 'meeting-retention', ok: true, purged })
    return { ok: true, purged }
  } catch (error) {
    const notMigrated = /no such table/i.test(error instanceof Error ? error.message : String(error))
    const message = notMigrated ? 'not migrated' : 'meeting retention failed'
    log({ t: 'meeting-retention', ok: false, error: message })
    return { ok: false, purged, error: message }
  }
}
