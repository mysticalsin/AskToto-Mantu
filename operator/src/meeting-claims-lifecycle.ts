/**
 * CAP-41 lifecycle half of the claim protocol: the scheduler tick (section 4.4), leave/end, objection (4.6) and the
 * retention sweep (section 7). Pure functions over a D1 handle; `now` is always injected. Every multi-row change is
 * one D1 batch, and every bot-originated write is fenced by (claim, epoch).
 */
import type { D1DatabaseLike } from './d1'
import {
  ABANDONED_SESSION_MS,
  AUDIT_RETENTION_MS,
  DAY_MS,
  NO_HOLDER_END_GRACE_MS,
  OBJECTION_COOLDOWN_MS,
  TICK_BATCH_LIMIT,
  auditStmt,
  endStatements,
  fenceGuard,
  getSession,
  guardedAuditStmt,
  isFenced,
  purgeStatements,
  reapExpired,
  runBatch,
  topLiveClaim,
  type ReapedHolder
} from './meeting-claims-core'

export interface TickResult {
  /** Holders whose lease expired this tick: marked lost, gap opened, holder cleared. */
  failedOver: ReapedHolder[]
  /** Claims whose bot should be launched now. Empty while the kill switch is on. */
  dispatch: Array<{ meetingKey: string; claimId: string }>
  /** Sessions closed because no bot held them past the scheduled end plus the grace. */
  ended: Array<{ meetingKey: string; summaryReady: boolean }>
}

/**
 * Run every 10 s. Settles expired leases, closes abandoned sessions, and says which claim to dispatch next for each
 * active session without a holder (this also re-offers a dispatch that was lost). The new bot still has to win
 * `acquire`, so a duplicate dispatch is harmless.
 */
export async function schedulerTick(
  db: D1DatabaseLike,
  input: { now: number; killSwitch?: boolean }
): Promise<TickResult> {
  const { now } = input
  const result: TickResult = { failedOver: [], dispatch: [], ended: [] }

  const expired = await db
    .prepare(
      `SELECT meeting_key FROM meeting_sessions WHERE state = 'active' AND active_claim_id IS NOT NULL AND lease_expires_at < ?
        ORDER BY lease_expires_at LIMIT ?`
    )
    .bind(now, TICK_BATCH_LIMIT)
    .all<{ meeting_key: string }>()
  for (const row of expired.results ?? []) {
    const reaped = await reapExpired(db, row.meeting_key, now)
    if (reaped) result.failedOver.push(reaped)
  }

  result.ended.push(...(await endAbandonedSessions(db, { now })))

  // Only actionable rows are read, so sessions scheduled for the future (calendar auto-arm can create hundreds) can
  // never crowd out the ones that need ending. Ending candidates come first, oldest scheduled end first.
  const due = await db
    .prepare(
      `SELECT meeting_key, state, scheduled_end_at FROM meeting_sessions
        WHERE state IN ('scheduled','active') AND active_claim_id IS NULL
          AND scheduled_end_at IS NOT NULL AND scheduled_end_at + ? <= ?
        ORDER BY scheduled_end_at, meeting_key LIMIT ?`
    )
    .bind(NO_HOLDER_END_GRACE_MS, now, TICK_BATCH_LIMIT)
    .all<{ meeting_key: string; state: string; scheduled_end_at: number | null }>()
  // Dispatch needs an `active` session without a holder (a `scheduled` one is never dispatched).
  const waiting = input.killSwitch
    ? { results: [] as Array<{ meeting_key: string; state: string; scheduled_end_at: number | null }> }
    : await db
        .prepare(
          `SELECT meeting_key, state, scheduled_end_at FROM meeting_sessions
            WHERE state = 'active' AND active_claim_id IS NULL ORDER BY created_at, meeting_key LIMIT ?`
        )
        .bind(TICK_BATCH_LIMIT)
        .all<{ meeting_key: string; state: string; scheduled_end_at: number | null }>()
  const seen = new Set<string>()
  for (const row of [...(due.results ?? []), ...(waiting.results ?? [])]) {
    if (seen.has(row.meeting_key)) continue
    seen.add(row.meeting_key)
    if (row.scheduled_end_at != null && now >= row.scheduled_end_at + NO_HOLDER_END_GRACE_MS) {
      const guard = {
        sql: `SELECT meeting_key FROM meeting_sessions WHERE meeting_key = ? AND state IN ('scheduled','active')
                AND active_claim_id IS NULL AND scheduled_end_at IS NOT NULL AND scheduled_end_at + ? <= ?`,
        params: [row.meeting_key, NO_HOLDER_END_GRACE_MS, now]
      }
      await runBatch(db, endStatements(db, guard, now, 'operator', 'no_holder_timeout'))
      const after = await getSession(db, row.meeting_key)
      if (after?.state === 'ended')
        result.ended.push({ meetingKey: row.meeting_key, summaryReady: after.summary_ready_at != null })
      continue
    }
    if (row.state === 'active' && !input.killSwitch) {
      const top = await topLiveClaim(db, row.meeting_key, now)
      if (top) result.dispatch.push({ meetingKey: row.meeting_key, claimId: top.claim_id })
    }
  }
  return result
}

/**
 * Ends sessions that have no scheduled end, no holder, and no claim seen within ABANDONED_SESSION_MS (reason
 * `abandoned_timeout`). Same end statements as every other end, so the join URL is erased and the retention clock
 * starts. Race-safe: the guard is re-checked inside the batch.
 */
export async function endAbandonedSessions(
  db: D1DatabaseLike,
  input: { now: number }
): Promise<Array<{ meetingKey: string; summaryReady: boolean }>> {
  const { now } = input
  const cutoff = now - ABANDONED_SESSION_MS
  const condition = `state IN ('scheduled','active') AND active_claim_id IS NULL AND scheduled_end_at IS NULL
        AND created_at <= ? AND NOT EXISTS (SELECT 1 FROM meeting_claims c
              WHERE c.meeting_key = meeting_sessions.meeting_key AND c.last_seen_at > ?)`
  const candidates = await db
    .prepare(`SELECT meeting_key FROM meeting_sessions WHERE ${condition} ORDER BY created_at LIMIT ?`)
    .bind(cutoff, cutoff, TICK_BATCH_LIMIT)
    .all<{ meeting_key: string }>()
  const ended: Array<{ meetingKey: string; summaryReady: boolean }> = []
  for (const row of candidates.results ?? []) {
    const guard = {
      sql: `SELECT meeting_key FROM meeting_sessions WHERE meeting_key = ? AND ${condition}`,
      params: [row.meeting_key, cutoff, cutoff]
    }
    await runBatch(db, endStatements(db, guard, now, 'operator', 'abandoned_timeout'))
    const after = await getSession(db, row.meeting_key)
    if (after?.state === 'ended')
      ended.push({ meetingKey: row.meeting_key, summaryReady: after.summary_ready_at != null })
  }
  return ended
}

export type LeaveReason = 'meeting_ended' | 'kill_switch' | 'org_disabled' | 'bot_error'

export type LeaveResult =
  | { ok: true; ended: boolean; summaryReady: boolean }
  | { ok: false; error: 'fenced' | 'invalid_reason' }

const LEAVE_REASONS = new Set<LeaveReason>(['meeting_ended', 'kill_switch', 'org_disabled', 'bot_error'])

/**
 * Fenced leave. `meeting_ended` ends the session: claims released, join URL erased, retention clock started, and the
 * summary-ready signal set when there is transcript to summarise. Any other reason only releases this holder, opens a
 * gap and clears the lease so a standby can take over (unless the kill switch or the org switch forbids it).
 */
export async function leave(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; epoch: number; reason: LeaveReason }
): Promise<LeaveResult> {
  if (!LEAVE_REASONS.has(input.reason)) return { ok: false, error: 'invalid_reason' }
  const { now, claimId, epoch, reason } = input
  const guard = fenceGuard(claimId, epoch)
  const actor = `bot:${claimId}`
  if (reason === 'meeting_ended') {
    const before = await db
      .prepare(
        `SELECT meeting_key FROM meeting_sessions WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'`
      )
      .bind(claimId, epoch)
      .first<{ meeting_key: string }>()
    if (!before) return { ok: false, error: 'fenced' }
    await runBatch(db, endStatements(db, guard, now, actor, reason))
    const after = await getSession(db, before.meeting_key)
    if (after?.state !== 'ended') return { ok: false, error: 'fenced' }
    return { ok: true, ended: true, summaryReady: after.summary_ready_at != null }
  }
  if (await isFenced(db, claimId, epoch)) return { ok: false, error: 'fenced' }
  await runBatch(db, [
    db
      .prepare(`UPDATE meeting_claims SET status = 'released' WHERE claim_id = ? AND meeting_key = (${guard.sql})`)
      .bind(claimId, ...guard.params),
    db
      .prepare(
        `INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason)
           SELECT meeting_key, ?, NULL, ? FROM (${guard.sql}) g
            WHERE NOT EXISTS (SELECT 1 FROM meeting_gaps x WHERE x.meeting_key = g.meeting_key AND x.to_at IS NULL)`
      )
      .bind(now, reason, ...guard.params),
    guardedAuditStmt(db, guard, now, actor, 'leave', { reason }),
    db
      .prepare(
        `UPDATE meeting_sessions SET active_claim_id = NULL, in_meeting_at = NULL WHERE meeting_key = (${guard.sql})`
      )
      .bind(...guard.params)
  ])
  return (await isFenced(db, claimId, epoch))
    ? { ok: true, ended: false, summaryReady: false }
    : { ok: false, error: 'fenced' }
}

export type ObjectionKind = 'chat' | 'host_removed'

export type ObjectionResult = { ok: true } | { ok: false; error: 'fenced' | 'invalid_kind' }

/**
 * An objection applies to the meeting, not to one bot (section 4.6). In one batch: transcript chunks, delivery
 * packages (sealed payloads) and the sealed join URL are deleted, the session becomes `deleted`, every claim becomes
 * `revoked` (no standby takes over), and content-free audit rows are written. The tombstone is kept until the
 * re-intent window closes (scheduled end + 1 h), when the retention sweep removes it.
 */
export async function objection(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; epoch: number; kind: ObjectionKind }
): Promise<ObjectionResult> {
  if (input.kind !== 'chat' && input.kind !== 'host_removed') return { ok: false, error: 'invalid_kind' }
  const { now, claimId, epoch, kind } = input
  if (await isFenced(db, claimId, epoch)) return { ok: false, error: 'fenced' }
  const guard = fenceGuard(claimId, epoch)
  const actor = `bot:${claimId}`
  const byKey = `meeting_key = (${guard.sql})`
  await runBatch(db, [
    db.prepare(`DELETE FROM meeting_transcript_chunks WHERE ${byKey}`).bind(...guard.params),
    db.prepare(`DELETE FROM meeting_deliveries WHERE ${byKey}`).bind(...guard.params),
    db.prepare(`DELETE FROM meeting_gaps WHERE ${byKey}`).bind(...guard.params),
    db.prepare(`UPDATE meeting_claims SET status = 'revoked' WHERE ${byKey}`).bind(...guard.params),
    guardedAuditStmt(db, guard, now, actor, 'objection', { kind }),
    guardedAuditStmt(db, guard, now, actor, 'delete', { reason: 'objection' }),
    db
      .prepare(
        `UPDATE meeting_sessions
            SET state = 'deleted', active_claim_id = NULL, in_meeting_at = NULL, join_url_sealed = NULL, objected_at = ?,
                ended_at = COALESCE(ended_at, ?), summary_ready_at = NULL,
                retention_until = MAX(COALESCE(scheduled_end_at, 0), ?) + ${OBJECTION_COOLDOWN_MS}
          WHERE ${byKey}`
      )
      .bind(now, now, now, ...guard.params)
  ])
  return (await isFenced(db, claimId, epoch)) ? { ok: true } : { ok: false, error: 'fenced' }
}

export type ObjectionByClaimResult =
  | { ok: true; alreadyDeleted: boolean; gone: boolean }
  | { ok: false; error: 'invalid_kind' }

/**
 * Unfenced objection (CAP41-H1 G1). The bot's claim token is enough: the claim may be any claim of the session, at any
 * epoch, fenced (replaced) or not, even after the lease changed. It deletes exactly what the fenced `objection` deletes
 * and leaves the same tombstone, so no standby rejoins and a re-intent is refused for the window. Idempotent: a repeat
 * on a deleted session (or on a session already purged, where the claim row is gone too) answers ok and changes nothing.
 */
export async function objectionByClaim(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; kind: ObjectionKind }
): Promise<ObjectionByClaimResult> {
  if (input.kind !== 'chat' && input.kind !== 'host_removed') return { ok: false, error: 'invalid_kind' }
  const { now, claimId, kind } = input
  const claim = await db
    .prepare('SELECT meeting_key FROM meeting_claims WHERE claim_id = ?')
    .bind(claimId)
    .first<{ meeting_key: string }>()
  const session = claim ? await getSession(db, claim.meeting_key) : null
  if (!claim || !session) return { ok: true, alreadyDeleted: false, gone: true }
  if (session.state === 'deleted') return { ok: true, alreadyDeleted: true, gone: false }
  const key = claim.meeting_key
  const actor = `bot:${claimId}`
  await runBatch(db, [
    auditStmt(db, key, now, actor, 'objection', { kind }),
    auditStmt(db, key, now, actor, 'delete', { reason: 'objection' }),
    db.prepare('DELETE FROM meeting_transcript_chunks WHERE meeting_key = ?').bind(key),
    db.prepare('DELETE FROM meeting_deliveries WHERE meeting_key = ?').bind(key),
    db.prepare('DELETE FROM meeting_gaps WHERE meeting_key = ?').bind(key),
    db.prepare(`UPDATE meeting_claims SET status = 'revoked' WHERE meeting_key = ?`).bind(key),
    db
      .prepare(
        `UPDATE meeting_sessions
            SET state = 'deleted', active_claim_id = NULL, in_meeting_at = NULL, join_url_sealed = NULL, objected_at = ?,
                ended_at = COALESCE(ended_at, ?), summary_ready_at = NULL,
                retention_until = MAX(COALESCE(scheduled_end_at, 0), ?) + ${OBJECTION_COOLDOWN_MS}
          WHERE meeting_key = ?`
      )
      .bind(now, now, now, key)
  ])
  return { ok: true, alreadyDeleted: false, gone: false }
}

/**
 * Retention (section 7): once `retention_until` has passed, delete the chunks, packages, sealed URL, gaps, claims and
 * aliases, and remove the session row. Only the audit rows remain. Also removes objection tombstones whose window ended.
 */
export async function retentionSweep(db: D1DatabaseLike, input: { now: number }): Promise<{ purged: string[] }> {
  const due = await db
    .prepare(
      `SELECT meeting_key FROM meeting_sessions WHERE state IN ('ended','deleted') AND retention_until IS NOT NULL AND retention_until <= ?
        ORDER BY retention_until LIMIT ?`
    )
    .bind(input.now, TICK_BATCH_LIMIT)
    .all<{ meeting_key: string }>()
  const purged: string[] = []
  for (const row of due.results ?? []) {
    await runBatch(db, purgeStatements(db, row.meeting_key, input.now))
    purged.push(row.meeting_key)
  }
  return { purged }
}

/** Deletes audit rows older than AUDIT_RETENTION_MS (they outlive their session, so they need a clock of their own). Returns the count. */
export async function purgeOldAudit(db: D1DatabaseLike, input: { now: number }): Promise<number> {
  const cutoff = input.now - AUDIT_RETENTION_MS
  const n = await db.prepare('SELECT COUNT(*) AS n FROM meeting_audit WHERE at < ?').bind(cutoff).first<{ n: number }>()
  if (!n?.n) return 0
  await db.prepare('DELETE FROM meeting_audit WHERE at < ?').bind(cutoff).run()
  return n.n
}

/** Retention clock helper for callers that want to show "kept until" (ended_at + retentionDays). */
export function retentionUntil(endedAt: number, retentionDays: number): number {
  return endedAt + retentionDays * DAY_MS
}
