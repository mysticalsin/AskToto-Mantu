/**
 * CAP-41 seat-side actions over the claim protocol (design section 4.6 and 4.5): withdraw an intent and the user's own
 * "stop and delete" request. Both are keyed by the claim and bound to the calling device, so one seat can never act on
 * another seat's claim. Audit rows are content-free (`safeAuditDetail`). Pure over a D1 handle: no routes, no clock.
 */
import type { D1DatabaseLike } from './d1'
import {
  OBJECTION_COOLDOWN_MS,
  auditStmt,
  getSession,
  runBatch,
  type ClaimStatus,
  type SessionState
} from './meeting-claims-core'

export interface OwnedClaim {
  claim_id: string
  meeting_key: string
  user_id: string
  status: ClaimStatus
}

/**
 * The claim, only if it belongs to the verified identity `userId` (lower-cased address). A claim belongs to a person,
 * not to a device: the same person on a second Mac reaches the same claim, nobody else can. Anything else is
 * indistinguishable from "no such claim".
 */
export async function ownedClaim(db: D1DatabaseLike, claimId: string, userId: string): Promise<OwnedClaim | null> {
  const row = await db
    .prepare('SELECT claim_id, meeting_key, user_id, status FROM meeting_claims WHERE claim_id = ?')
    .bind(claimId)
    .first<OwnedClaim>()
  return row && userId !== '' && row.user_id === userId ? row : null
}

export type WithdrawResult = { ok: true; wasHolder: boolean } | { ok: false; error: 'unknown_claim' | 'not_live' }

/**
 * The user no longer wants notes for this meeting. A standby claim is released. If the claim holds the lease, the lease
 * is cleared too (a gap opens when the bot was already in the meeting), so the holder's next fenced write answers
 * `409 fenced`, the bot leaves, and a standby can take over.
 */
export async function withdrawClaim(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; userId: string }
): Promise<WithdrawResult> {
  const claim = await ownedClaim(db, input.claimId, input.userId)
  if (!claim) return { ok: false, error: 'unknown_claim' }
  if (claim.status !== 'standby' && claim.status !== 'active') return { ok: false, error: 'not_live' }
  const session = await getSession(db, claim.meeting_key)
  const wasHolder = session?.active_claim_id === claim.claim_id && session.state === 'active'
  const heldBy = `meeting_key = ? AND active_claim_id = ? AND state = 'active'`
  await runBatch(db, [
    db
      .prepare(
        `INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason)
           SELECT meeting_key, ?, NULL, 'withdrawn' FROM meeting_sessions s
            WHERE ${heldBy} AND in_meeting_at IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM meeting_gaps g WHERE g.meeting_key = s.meeting_key AND g.to_at IS NULL)`
      )
      .bind(input.now, claim.meeting_key, claim.claim_id),
    db
      .prepare(`UPDATE meeting_sessions SET active_claim_id = NULL, in_meeting_at = NULL WHERE ${heldBy}`)
      .bind(claim.meeting_key, claim.claim_id),
    db
      .prepare(
        `UPDATE meeting_claims SET status = 'released', withdrawn_at = ? WHERE claim_id = ? AND status IN ('standby','active')`
      )
      .bind(input.now, claim.claim_id),
    auditStmt(db, claim.meeting_key, input.now, `user:${claim.claim_id}`, 'leave', {
      reason: 'withdrawn',
      holder: wasHolder
    })
  ])
  return { ok: true, wasHolder }
}

export type SeatObjectionResult =
  | { ok: true; state: SessionState; alreadyDeleted: boolean }
  | { ok: false; error: 'unknown_claim' }

/**
 * An enrolled participant's own stop-and-delete (section 4.6 applied to a desktop request). The objection applies to
 * the meeting: transcript chunks, delivery packages, gaps and the sealed join URL are deleted in one batch, the session
 * becomes `deleted`, every claim `revoked`, and no standby takes over. The holder's next fenced write answers 409.
 * Idempotent: a repeated request on a deleted session changes nothing.
 */
export async function seatObjection(
  db: D1DatabaseLike,
  input: { now: number; claimId: string; userId: string }
): Promise<SeatObjectionResult> {
  const claim = await ownedClaim(db, input.claimId, input.userId)
  if (!claim) return { ok: false, error: 'unknown_claim' }
  const session = await getSession(db, claim.meeting_key)
  if (!session) return { ok: false, error: 'unknown_claim' }
  if (session.state === 'deleted') return { ok: true, state: 'deleted', alreadyDeleted: true }
  const key = claim.meeting_key
  const actor = `user:${claim.claim_id}`
  const now = input.now
  await runBatch(db, [
    auditStmt(db, key, now, actor, 'objection', { kind: 'seat' }),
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
  return { ok: true, state: 'deleted', alreadyDeleted: false }
}

const UTC_MONTH_START = (now: number): number => {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

/** Bot minutes used this UTC month by one organisation (all when `orgId` is omitted), derived from retained sessions (started in the month; open ones count to `now`). */
export async function botMinutesUsedThisMonth(db: D1DatabaseLike, now: number, orgId?: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(ended_at, ?) - started_at), 0) AS ms FROM meeting_sessions
        WHERE started_at IS NOT NULL AND started_at >= ? AND state <> 'deleted' AND (? IS NULL OR org_id = ?)`
    )
    .bind(now, UTC_MONTH_START(now), orgId ?? null, orgId ?? null)
    .first<{ ms: number }>()
  return Math.floor((row?.ms ?? 0) / 60_000)
}

/** The region a claim's meeting is processed in (shown in the desktop status), or null for an unknown claim. */
export async function claimRegion(db: D1DatabaseLike, claimId: string): Promise<'eu' | 'us' | null> {
  const row = await db
    .prepare(
      'SELECT s.region AS region FROM meeting_claims c JOIN meeting_sessions s ON s.meeting_key = c.meeting_key WHERE c.claim_id = ?'
    )
    .bind(claimId)
    .first<{ region: 'eu' | 'us' }>()
  return row?.region ?? null
}
