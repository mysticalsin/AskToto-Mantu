/**
 * CAP-41 one-active-bot protocol: schema, constants, types and the statement helpers shared by
 * `meeting-claims.ts` (intent, lease, transcript) and `meeting-claims-lifecycle.ts` (tick, end, objection, retention).
 *
 * Same pattern as `usage-reconcile.ts`: raw D1 SQL that owns its tables, with `MEETING_CLAIM_MIGRATIONS` mirrored into
 * `schema-alter.sql`. No clock is read here: every function takes `now`. No crypto is done here: transcript text and the
 * join URL arrive already sealed. Audit rows are content-free by construction (`safeAuditDetail`).
 */
import type { D1DatabaseLike } from './d1'

export const LEASE_TTL_MS = 30_000
export const HEARTBEAT_MS = 10_000
export const SCHEDULER_TICK_MS = 10_000
export const CLAIM_STALE_MS = 120_000
export const NO_HOLDER_END_GRACE_MS = 15 * 60_000
/**
 * A session with no scheduled end (registered from a bare join link) has no end clock, so the no-holder timeout can
 * never fire. It is ended as abandoned once it has no holder and no claim has been seen for this long. 24 h is far
 * beyond any single meeting (claims refresh `last_seen_at` while a bot or app is alive, stale after CLAIM_STALE_MS)
 * yet short enough that chunks and the sealed join link never outlive a day of inactivity before retention starts.
 */
export const ABANDONED_SESSION_MS = 24 * 60 * 60 * 1000
export const OBJECTION_COOLDOWN_MS = 60 * 60_000
export const DEFAULT_RETENTION_DAYS = 30
/** Audit rows (content-free, pseudonymous actors) are kept 13 months, then deleted by the nightly sweep. */
export const AUDIT_RETENTION_MS = 395 * 24 * 60 * 60 * 1000
export const MAX_CHUNK_BYTES = 64 * 1024
export const DAY_MS = 24 * 60 * 60 * 1000
export const TICK_BATCH_LIMIT = 200

/**
 * One bot per (meeting, organisation) (owner decision 2026-10-26 09:05). Every session, claim, chunk, delivery and
 * alias belongs to exactly one organisation, so the stored `meeting_key` of a session is the pair, written
 * `<meeting key>@<org id>` (neither part can contain '@'), and each child row also carries `org_id`. Nothing in the
 * protocol ever joins across two organisations. Callers outside this module see the public meeting key only.
 */
export function sessionKey(meetingKey: string, orgId: string): string {
  return `${meetingKey}@${orgId}`
}

/** The public meeting key of a session key (what a seat or a bot is shown). */
export function publicMeetingKey(sessionKeyValue: string): string {
  const at = sessionKeyValue.indexOf('@')
  return at < 0 ? sessionKeyValue : sessionKeyValue.slice(0, at)
}

export const MEETING_CLAIM_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS meeting_sessions (
  meeting_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('meet','teams','zoom')),
  org_id TEXT NOT NULL,
  region TEXT NOT NULL CHECK (region IN ('eu','us')),
  state TEXT NOT NULL CHECK (state IN ('scheduled','active','ended','deleted')),
  active_claim_id TEXT,
  last_claim_id TEXT,
  lease_epoch INTEGER NOT NULL DEFAULT 0,
  lease_expires_at INTEGER NOT NULL DEFAULT 0,
  scheduled_start_at INTEGER,
  scheduled_end_at INTEGER,
  started_at INTEGER,
  in_meeting_at INTEGER,
  ended_at INTEGER,
  objected_at INTEGER,
  summary_ready_at INTEGER,
  retention_days INTEGER NOT NULL DEFAULT 30,
  retention_until INTEGER,
  join_url_sealed BLOB,
  created_at INTEGER NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS meeting_sessions_lease ON meeting_sessions (state, lease_expires_at);`,
  `CREATE INDEX IF NOT EXISTS meeting_sessions_ending ON meeting_sessions (state, active_claim_id, scheduled_end_at);`,
  `CREATE INDEX IF NOT EXISTS meeting_sessions_retention ON meeting_sessions (retention_until);`,
  `CREATE INDEX IF NOT EXISTS meeting_sessions_org ON meeting_sessions (org_id, active_claim_id);`,
  `CREATE TABLE IF NOT EXISTS meeting_claims (
  claim_id TEXT PRIMARY KEY,
  meeting_key TEXT NOT NULL REFERENCES meeting_sessions(meeting_key),
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_organizer INTEGER NOT NULL DEFAULT 0,
  intent_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('standby','active','released','lost','revoked')),
  delivery TEXT NOT NULL CHECK (delivery IN ('email','vault','both','none')),
  withdrawn_at INTEGER,
  UNIQUE (meeting_key, org_id, user_id)
);`,
  `CREATE INDEX IF NOT EXISTS meeting_claims_rank ON meeting_claims (meeting_key, status, is_organizer DESC, intent_at, user_id);`,
  `CREATE TABLE IF NOT EXISTS meeting_aliases (
  alias_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  meeting_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (alias_key, org_id)
);`,
  `CREATE TABLE IF NOT EXISTS meeting_gaps (
  meeting_key TEXT NOT NULL,
  from_at INTEGER NOT NULL,
  to_at INTEGER,
  reason TEXT NOT NULL
);`,
  `CREATE INDEX IF NOT EXISTS meeting_gaps_key ON meeting_gaps (meeting_key, to_at);`,
  `CREATE TABLE IF NOT EXISTS meeting_transcript_chunks (
  meeting_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  speaker TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  text_sealed BLOB NOT NULL,
  PRIMARY KEY (meeting_key, org_id, lease_epoch, seq)
);`,
  `CREATE TABLE IF NOT EXISTS meeting_deliveries (
  meeting_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','vault')),
  status TEXT NOT NULL CHECK (status IN ('pending','sent','pulled','failed')),
  package_sealed BLOB,
  package_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (meeting_key, org_id, user_id, channel)
);`,
  `CREATE TABLE IF NOT EXISTS meeting_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_key TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT
);`,
  `CREATE INDEX IF NOT EXISTS meeting_audit_key ON meeting_audit (meeting_key, at);`,
  `CREATE INDEX IF NOT EXISTS meeting_audit_at ON meeting_audit (at);`,
  `CREATE INDEX IF NOT EXISTS meeting_deliveries_pkg ON meeting_deliveries (package_id);`
]

/** The spec section 4.7 enum, plus the refusal and alias events this module records. */
export const MEETING_AUDIT_EVENTS = [
  'intent',
  'intent_refused',
  'alias',
  'alias_conflict',
  'acquire',
  'heartbeat_lost',
  'failover',
  'join',
  'announce',
  'objection',
  'delete',
  'leave',
  'retention_delete',
  'deliver'
] as const
export type MeetingAuditEvent = (typeof MEETING_AUDIT_EVENTS)[number]

export type MeetingProviderName = 'meet' | 'teams' | 'zoom'
export type Region = 'eu' | 'us'
export type SessionState = 'scheduled' | 'active' | 'ended' | 'deleted'
export type ClaimStatus = 'standby' | 'active' | 'released' | 'lost' | 'revoked'
export type DeliveryPreference = 'email' | 'vault' | 'both' | 'none'

/** What the Operator knows about the org when it asks the protocol to act. Resolved by the caller (Sol wires it). */
export interface OrgPolicy {
  orgId: string
  region: Region
  /** Admin switch `meetingBot.enabled` (default off). */
  meetingBotEnabled: boolean
  maxConcurrentBots?: number | null
  monthlyBotMinutes?: number | null
  botMinutesUsed?: number | null
  retentionDays?: number | null
}

export interface SessionRow {
  meeting_key: string
  provider: MeetingProviderName
  org_id: string
  region: Region
  state: SessionState
  active_claim_id: string | null
  /** The claim that took the most recent lease (never cleared); with `lease_epoch` it is the final holder once ended. */
  last_claim_id: string | null
  lease_epoch: number
  lease_expires_at: number
  scheduled_start_at: number | null
  scheduled_end_at: number | null
  started_at: number | null
  in_meeting_at: number | null
  ended_at: number | null
  objected_at: number | null
  summary_ready_at: number | null
  retention_days: number
  retention_until: number | null
  join_url_sealed: Uint8Array | null
  created_at: number
}

export interface LiveClaim {
  claim_id: string
  user_id: string
  display_name: string
  is_organizer: number
  intent_at: number
}

export type Stmt = ReturnType<D1DatabaseLike['prepare']>

/** Fence guard: matches the session only while `claim` still holds `epoch`. Params: [claimId, epoch]. */
export const FENCE_GUARD = `SELECT meeting_key FROM meeting_sessions WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'`

export const RANK_ORDER = 'ORDER BY is_organizer DESC, intent_at ASC, user_id ASC'

export async function runBatch(db: D1DatabaseLike, statements: Stmt[]): Promise<void> {
  if (!db.batch) throw new Error('meeting claims need a D1 database with batch support')
  await db.batch(statements)
}

const TOKEN = /^[a-z0-9_.:-]{0,64}$/

/**
 * Audit detail is whitelisted by shape: lower-case tokens, numbers, booleans, null. A URL (slash, uppercase, query),
 * a name or a transcript sentence cannot pass, so the rows are content-free by schema as well as by convention.
 */
export function safeAuditDetail(detail: Record<string, number | boolean | string | null> | undefined): string | null {
  if (!detail) return null
  for (const [k, v] of Object.entries(detail)) {
    if (!/^[a-z_]{1,32}$/.test(k)) throw new Error('audit detail key not allowed')
    if (typeof v === 'string' && !TOKEN.test(v)) throw new Error('audit detail value not allowed')
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error('audit detail value not allowed')
  }
  return JSON.stringify(detail)
}

export function auditStmt(
  db: D1DatabaseLike,
  meetingKey: string,
  at: number,
  actor: string,
  event: MeetingAuditEvent,
  detail?: Record<string, number | boolean | string | null>
): Stmt {
  return db
    .prepare('INSERT INTO meeting_audit (meeting_key, at, actor, event, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(meetingKey, at, actor, event, safeAuditDetail(detail))
}

/** Audit row written only if the guard still matches (used inside batches). */
export function guardedAuditStmt(
  db: D1DatabaseLike,
  guard: { sql: string; params: unknown[] },
  at: number,
  actor: string,
  event: MeetingAuditEvent,
  detail?: Record<string, number | boolean | string | null>
): Stmt {
  return db
    .prepare(
      `INSERT INTO meeting_audit (meeting_key, at, actor, event, detail) SELECT meeting_key, ?, ?, ?, ? FROM (${guard.sql})`
    )
    .bind(at, actor, event, safeAuditDetail(detail), ...guard.params)
}

export function fenceGuard(claimId: string, epoch: number): { sql: string; params: unknown[] } {
  return { sql: FENCE_GUARD, params: [claimId, epoch] }
}

export async function getSession(db: D1DatabaseLike, meetingKey: string): Promise<SessionRow | null> {
  return db.prepare('SELECT * FROM meeting_sessions WHERE meeting_key = ?').bind(meetingKey).first<SessionRow>()
}

/** The highest-ranked live claim (section 4.2). */
export async function topLiveClaim(db: D1DatabaseLike, meetingKey: string, now: number): Promise<LiveClaim | null> {
  return db
    .prepare(
      `SELECT claim_id, user_id, display_name, is_organizer, intent_at FROM meeting_claims
        WHERE meeting_key = ? AND status IN ('standby','active') AND last_seen_at >= ? ${RANK_ORDER} LIMIT 1`
    )
    .bind(meetingKey, now - CLAIM_STALE_MS)
    .first<LiveClaim>()
}

/** True if (claim, epoch) no longer holds the lease of an active session. */
export async function isFenced(db: D1DatabaseLike, claimId: string, epoch: number): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM meeting_sessions WHERE active_claim_id = ? AND lease_epoch = ? AND state = 'active'`)
    .bind(claimId, epoch)
    .first<{ ok: number }>()
  return !row
}

export interface ReapedHolder {
  meetingKey: string
  lostClaimId: string
  epoch: number
  gapFromAt: number
}

/**
 * Section 4.4 for one session, in one batch: mark the holder lost, open a gap (unless one is already open), audit, and
 * clear the holder. `lease_epoch` stays, so the old epoch can never be reused. Idempotent and race-safe: every statement
 * re-checks that the lease is still expired inside the transaction. Returns null when there was nothing to reap.
 */
export async function reapExpired(db: D1DatabaseLike, meetingKey: string, now: number): Promise<ReapedHolder | null> {
  const row = await db
    .prepare(
      `SELECT active_claim_id, lease_epoch, lease_expires_at FROM meeting_sessions
        WHERE meeting_key = ? AND state = 'active' AND active_claim_id IS NOT NULL AND lease_expires_at < ?`
    )
    .bind(meetingKey, now)
    .first<{ active_claim_id: string; lease_epoch: number; lease_expires_at: number }>()
  if (!row) return null
  const expired = `meeting_key = ? AND state = 'active' AND active_claim_id IS NOT NULL AND lease_expires_at < ?`
  const gapFromAt = row.lease_expires_at - LEASE_TTL_MS
  await runBatch(db, [
    db
      .prepare(
        `UPDATE meeting_claims SET status = 'lost' WHERE status IN ('active','standby')
           AND claim_id = (SELECT active_claim_id FROM meeting_sessions WHERE ${expired})`
      )
      .bind(meetingKey, now),
    db
      .prepare(
        `INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason)
           SELECT meeting_key, lease_expires_at - ?, NULL, 'failover' FROM meeting_sessions
            WHERE ${expired} AND NOT EXISTS (SELECT 1 FROM meeting_gaps g WHERE g.meeting_key = meeting_sessions.meeting_key AND g.to_at IS NULL)`
      )
      .bind(LEASE_TTL_MS, meetingKey, now),
    db
      .prepare(
        `INSERT INTO meeting_audit (meeting_key, at, actor, event, detail)
           SELECT meeting_key, ?, 'operator', 'heartbeat_lost', json_object('epoch', lease_epoch) FROM meeting_sessions WHERE ${expired}`
      )
      .bind(now, meetingKey, now),
    db
      .prepare(
        `INSERT INTO meeting_audit (meeting_key, at, actor, event, detail)
           SELECT meeting_key, ?, 'operator', 'failover', json_object('epoch', lease_epoch, 'gap_from', lease_expires_at - ?) FROM meeting_sessions WHERE ${expired}`
      )
      .bind(now, LEASE_TTL_MS, meetingKey, now),
    db
      .prepare(`UPDATE meeting_sessions SET active_claim_id = NULL, in_meeting_at = NULL WHERE ${expired}`)
      .bind(meetingKey, now)
  ])
  const after = await getSession(db, meetingKey)
  if (!after || after.active_claim_id !== null) return null
  return { meetingKey, lostClaimId: row.active_claim_id, epoch: row.lease_epoch, gapFromAt }
}

/**
 * Remove everything stored for a session except its audit rows (retention and the post-objection tombstone).
 * Audit row first, while the session row still exists.
 */
export function purgeStatements(db: D1DatabaseLike, meetingKey: string, now: number): Stmt[] {
  return [
    db
      .prepare(
        `INSERT INTO meeting_audit (meeting_key, at, actor, event, detail)
           SELECT meeting_key, ?, 'operator', 'retention_delete', json_object('state', state) FROM meeting_sessions WHERE meeting_key = ?`
      )
      .bind(now, meetingKey),
    db.prepare('DELETE FROM meeting_transcript_chunks WHERE meeting_key = ?').bind(meetingKey),
    db.prepare('DELETE FROM meeting_deliveries WHERE meeting_key = ?').bind(meetingKey),
    db.prepare('DELETE FROM meeting_gaps WHERE meeting_key = ?').bind(meetingKey),
    db.prepare('DELETE FROM meeting_claims WHERE meeting_key = ?').bind(meetingKey),
    db
      .prepare(`DELETE FROM meeting_aliases WHERE meeting_key = ? OR alias_key || '@' || org_id = ?`)
      .bind(meetingKey, meetingKey),
    db.prepare('DELETE FROM meeting_sessions WHERE meeting_key = ?').bind(meetingKey)
  ]
}

/**
 * Session end (normal end, or no-holder timeout): release claims, close open gaps, audit, and set the session `ended`
 * with the retention clock and the summary-ready signal (only when there is something to summarise). The session
 * update is last, so the guard still matches while the earlier statements run.
 */
export function endStatements(
  db: D1DatabaseLike,
  guard: { sql: string; params: unknown[] },
  now: number,
  actor: string,
  reason: string
): Stmt[] {
  return [
    db
      .prepare(
        `UPDATE meeting_claims SET status = 'released' WHERE status IN ('standby','active') AND meeting_key = (${guard.sql})`
      )
      .bind(...guard.params),
    db
      .prepare(`UPDATE meeting_gaps SET to_at = ? WHERE to_at IS NULL AND meeting_key = (${guard.sql})`)
      .bind(now, ...guard.params),
    guardedAuditStmt(db, guard, now, actor, 'leave', { reason }),
    db
      .prepare(
        `UPDATE meeting_sessions
            SET state = 'ended', ended_at = ?, active_claim_id = NULL, in_meeting_at = NULL, join_url_sealed = NULL,
                retention_until = ? + retention_days * ${DAY_MS},
                summary_ready_at = CASE WHEN EXISTS (SELECT 1 FROM meeting_transcript_chunks c WHERE c.meeting_key = meeting_sessions.meeting_key) THEN ? ELSE NULL END
          WHERE meeting_key = (${guard.sql})`
      )
      .bind(now, now, now, ...guard.params)
  ]
}
