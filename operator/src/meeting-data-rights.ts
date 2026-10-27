/**
 * CAP-41 server-side data rights for ONE person (CAP41-H1 G4): export (Article 15) and erasure (Article 17) of what
 * the Operator holds about a verified identity in the meeting tables: their claims, their deliveries (sealed packages)
 * and the audit rows attributed to them. Transcript chunks belong to the meeting and to everyone in it, not to one
 * person, so they are governed by retention and by the objection path, not by this call. Pure over a D1 handle.
 */
import type { D1DatabaseLike } from './d1'
import { auditStmt, publicMeetingKey, runBatch } from './meeting-claims-core'
import { withdrawClaim } from './meeting-claims-seat'

interface ClaimRow {
  claim_id: string
  meeting_key: string
  status: string
  delivery: string
  intent_at: number
  withdrawn_at: number | null
}

async function claimsOf(db: D1DatabaseLike, userId: string): Promise<ClaimRow[]> {
  const r = await db
    .prepare(
      'SELECT claim_id, meeting_key, status, delivery, intent_at, withdrawn_at FROM meeting_claims WHERE user_id = ?'
    )
    .bind(userId)
    .all<ClaimRow>()
  return r.results ?? []
}

function actorsOf(claims: ClaimRow[], auditActor?: string): string[] {
  return [...claims.map((c) => `user:${c.claim_id}`), ...(auditActor ? [auditActor] : [])]
}

const placeholders = (n: number): string => Array.from({ length: n }, () => '?').join(',')

export interface PersonalExport {
  claims: Array<{ meetingKey: string; status: string; delivery: string; intentAt: number; withdrawnAt: number | null }>
  deliveries: Array<{ meetingKey: string; channel: string; status: string; updatedAt: number }>
  audit: Array<{ at: number; event: string; detail: string | null }>
}

export async function exportPersonalData(
  db: D1DatabaseLike,
  input: { userId: string; auditActor?: string }
): Promise<PersonalExport> {
  const claims = await claimsOf(db, input.userId)
  const actors = actorsOf(claims, input.auditActor)
  const deliveries = await db
    .prepare(
      'SELECT meeting_key, channel, status, updated_at FROM meeting_deliveries WHERE user_id = ? ORDER BY updated_at'
    )
    .bind(input.userId)
    .all<{ meeting_key: string; channel: string; status: string; updated_at: number }>()
  const audit =
    actors.length === 0
      ? { results: [] as Array<{ at: number; event: string; detail: string | null }> }
      : await db
          .prepare(
            `SELECT at, event, detail FROM meeting_audit WHERE actor IN (${placeholders(actors.length)}) ORDER BY id`
          )
          .bind(...actors)
          .all<{ at: number; event: string; detail: string | null }>()
  return {
    claims: claims.map((c) => ({
      meetingKey: publicMeetingKey(c.meeting_key),
      status: c.status,
      delivery: c.delivery,
      intentAt: c.intent_at,
      withdrawnAt: c.withdrawn_at
    })),
    deliveries: (deliveries.results ?? []).map((d) => ({
      meetingKey: publicMeetingKey(d.meeting_key),
      channel: d.channel,
      status: d.status,
      updatedAt: d.updated_at
    })),
    audit: audit.results ?? []
  }
}

export interface ErasureCounts {
  claims: number
  deliveries: number
  audit: number
}

/**
 * Withdraws any live claim first (a holder's lease is cleared so the bot is told to leave), then deletes the person's
 * deliveries, claims and attributed audit rows, and records one content-free `delete` row per affected meeting.
 * Idempotent: a second call finds nothing and changes nothing.
 */
export async function erasePersonalData(
  db: D1DatabaseLike,
  input: { now: number; userId: string; auditActor?: string }
): Promise<ErasureCounts> {
  const claims = await claimsOf(db, input.userId)
  if (claims.length === 0 && !input.auditActor) return { claims: 0, deliveries: 0, audit: 0 }
  for (const c of claims) {
    if (c.status === 'standby' || c.status === 'active') {
      await withdrawClaim(db, { now: input.now, claimId: c.claim_id, userId: input.userId })
    }
  }
  const actors = actorsOf(claims, input.auditActor)
  const count = async (sql: string, ...params: unknown[]): Promise<number> =>
    (
      await db
        .prepare(sql)
        .bind(...params)
        .first<{ n: number }>()
    )?.n ?? 0
  const deliveries = await count('SELECT COUNT(*) AS n FROM meeting_deliveries WHERE user_id = ?', input.userId)
  const audit = actors.length
    ? await count(`SELECT COUNT(*) AS n FROM meeting_audit WHERE actor IN (${placeholders(actors.length)})`, ...actors)
    : 0
  if (claims.length === 0 && deliveries === 0 && audit === 0) return { claims: 0, deliveries: 0, audit: 0 }
  const keys = [...new Set(claims.map((c) => c.meeting_key))]
  await runBatch(db, [
    db.prepare('DELETE FROM meeting_deliveries WHERE user_id = ?').bind(input.userId),
    ...(actors.length
      ? [db.prepare(`DELETE FROM meeting_audit WHERE actor IN (${placeholders(actors.length)})`).bind(...actors)]
      : []),
    db.prepare('DELETE FROM meeting_claims WHERE user_id = ?').bind(input.userId),
    ...keys.map((k) => auditStmt(db, k, input.now, 'operator', 'delete', { reason: 'data_rights' }))
  ])
  return { claims: claims.length, deliveries, audit }
}
