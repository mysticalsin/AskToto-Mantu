/**
 * CAP41-O4: content-free operational counters for the note-taker, read by the console.
 *
 * Counts and closed-vocabulary reasons only. Every figure is a `COUNT(*)` grouped by a column the schema constrains
 * (session state, claim status, delivery channel and status) or by a system-written event or gap-reason name. Nothing
 * here selects a join URL, a transcript, a display name, an e-mail address, a device id or a meeting key. Event and
 * reason names are additionally held to a short `[a-z0-9_]` shape, so a free-text value that ever landed in those
 * columns is folded into `other` instead of being echoed. Scoped to this deployment's organisation like the audit read.
 */
import type { D1DatabaseLike } from './d1'

export interface MeetingCounters {
  sessions: Record<'scheduled' | 'active' | 'ended' | 'deleted', number>
  claims: Record<'standby' | 'active' | 'released' | 'lost' | 'revoked', number>
  deliveries: Record<'email' | 'vault', Record<'pending' | 'sent' | 'pulled' | 'failed', number>>
  gaps: Record<string, number>
  events: Record<string, number>
}

const SESSION_STATES = ['scheduled', 'active', 'ended', 'deleted'] as const
const CLAIM_STATUSES = ['standby', 'active', 'released', 'lost', 'revoked'] as const
const CHANNELS = ['email', 'vault'] as const
const DELIVERY_STATUSES = ['pending', 'sent', 'pulled', 'failed'] as const
const NAME = /^[a-z0-9_]{1,40}$/

function zeroed<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>
}

async function groupCounts(db: D1DatabaseLike, sql: string, binds: unknown[]): Promise<{ k: string; n: number }[]> {
  const r = await db
    .prepare(sql)
    .bind(...binds)
    .all<{ k: string; n: number }>()
  return r.results ?? []
}

function foldNames(rows: { k: string; n: number }[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const { k, n } of rows) {
    const name = typeof k === 'string' && NAME.test(k) ? k : 'other'
    out[name] = (out[name] ?? 0) + Number(n)
  }
  return out
}

/** Session keys are stored `<public key>@<org>`; exact suffix comparison (no LIKE wildcards: base64url holds `_`). */
const IN_ORG = `substr(meeting_key, -(length(?) + 1)) = '@' || ?`

export async function readMeetingCounters(db: D1DatabaseLike, orgId: string): Promise<MeetingCounters> {
  const sessions = zeroed(SESSION_STATES)
  for (const { k, n } of await groupCounts(
    db,
    'SELECT state AS k, COUNT(*) AS n FROM meeting_sessions WHERE org_id = ? GROUP BY state',
    [orgId]
  )) {
    if (k in sessions) sessions[k as (typeof SESSION_STATES)[number]] = Number(n)
  }
  const claims = zeroed(CLAIM_STATUSES)
  for (const { k, n } of await groupCounts(
    db,
    'SELECT status AS k, COUNT(*) AS n FROM meeting_claims WHERE org_id = ? GROUP BY status',
    [orgId]
  )) {
    if (k in claims) claims[k as (typeof CLAIM_STATUSES)[number]] = Number(n)
  }
  const deliveries = { email: zeroed(DELIVERY_STATUSES), vault: zeroed(DELIVERY_STATUSES) }
  const delivered = await db
    .prepare(
      'SELECT channel AS channel, status AS status, COUNT(*) AS n FROM meeting_deliveries WHERE org_id = ? GROUP BY channel, status'
    )
    .bind(orgId)
    .all<{ channel: string; status: string; n: number }>()
  for (const r of delivered.results ?? []) {
    if (
      (CHANNELS as readonly string[]).includes(r.channel) &&
      (DELIVERY_STATUSES as readonly string[]).includes(r.status)
    ) {
      deliveries[r.channel as (typeof CHANNELS)[number]][r.status as (typeof DELIVERY_STATUSES)[number]] = Number(r.n)
    }
  }
  const gaps = foldNames(
    await groupCounts(db, `SELECT reason AS k, COUNT(*) AS n FROM meeting_gaps WHERE ${IN_ORG} GROUP BY reason`, [
      orgId,
      orgId
    ])
  )
  const events = foldNames(
    await groupCounts(db, `SELECT event AS k, COUNT(*) AS n FROM meeting_audit WHERE ${IN_ORG} GROUP BY event`, [
      orgId,
      orgId
    ])
  )
  return { sessions, claims, deliveries, gaps, events }
}
