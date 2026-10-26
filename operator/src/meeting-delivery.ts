/**
 * CAP-41 delivery (design section 7): once a session has ended and its summary is ready, build ONE package per enrolled
 * recipient and queue it on that person's chosen channel(s). Pure over a D1 handle plus two ports (a sealer key and a
 * `Mailer`); no routes, no clock, no network.
 *
 *  - Recipients are the claims of the session that opted in (`delivery != 'none'`), were not revoked and did not
 *    withdraw. A participant who never enrolled has no claim, so nothing is ever built for them.
 *  - Content: the shared summary (overview, key points, action items), THIS person's action items by name, the
 *    transcript and the metrics (all inside the markdown the summary worker produced). Never another recipient's
 *    address, never anyone's private Métis context.
 *  - Vault channel: the package is sealed under the Operator vault key in `meeting_deliveries.package_sealed` and waits
 *    for the recipient's own Métis to pull it; the pull's ack deletes the sealed copy. Email channel: sent through the
 *    `Mailer` port (no sender is bundled; Sol wires Outlook/Gmail), the sealed copy is deleted once sent.
 *  - Idempotent: a repeated call queues nothing twice (primary key meeting + user + channel).
 *  - Audit rows (`deliver`) are content-free: channel and step tokens only.
 */
import { MeetingPackageSchema, type MeetingPackage } from '../../src/shared/meeting-participant/package'
import { sha256Hex } from './crypto'
import type { D1DatabaseLike } from './d1'
import { auditStmt, getSession, publicMeetingKey, runBatch, type DeliveryPreference } from './meeting-claims-core'
import { sealText, unsealText } from './meeting-seal'

export interface SummaryNotes {
  overview: string
  keyPoints: { topic: string; speaker: string | null; text: string }[]
  actionItems: { text: string; owner: string | null }[]
}

/** What the summary worker hands over: the three-part notes and the full markdown export (transcript and metrics). */
export interface SummaryInput {
  title: string
  notes: SummaryNotes
  markdown: string
}

export interface MailMessage {
  to: string
  subject: string
  text: string
}
export type MailResult = { ok: true } | { ok: false; error: string }
/**
 * Email port. Contract for the real adapter: send exactly one message to exactly `to`; never add cc/bcc or any other
 * roster address; return `{ok:false}` (never throw) on a transient failure so the row stays retryable; do not log `to`,
 * `subject` or `text`. Real Outlook/Gmail sending is not part of this module.
 */
export interface Mailer {
  send(message: MailMessage): Promise<MailResult>
}

export interface RecipientClaim {
  claim_id: string
  user_id: string
  device_id: string
  display_name: string
  delivery: DeliveryPreference
}

/** Resolves a recipient's verified address, or null when the seat has none. */
export type EmailResolver = (claim: Pick<RecipientClaim, 'user_id' | 'device_id'>) => Promise<string | null>

export type Channel = 'vault' | 'email'

/** Stable package id for one recipient of one meeting (the desktop's idempotency key). */
export async function derivePackageId(meetingKey: string, userId: string): Promise<string> {
  return (await sha256Hex(`cap41-pkg|${meetingKey}|${userId}`)).slice(0, 32)
}

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()
const tokens = (s: string): string[] => norm(s).split(' ').filter(Boolean)

/**
 * Assigns each action item to at most one recipient by name. An exact (case-insensitive) match wins; otherwise a
 * single-word name ("Ada") matches a longer one ("Ada Example") only if exactly one recipient fits, so two people who
 * share a first name never both receive the item.
 */
export function assignActionItems(
  items: SummaryNotes['actionItems'],
  names: { claimId: string; name: string }[]
): Map<string, { text: string }[]> {
  const out = new Map<string, { text: string }[]>()
  for (const item of items) {
    if (!item.owner) continue
    const owner = norm(item.owner)
    let hits = names.filter((n) => norm(n.name) === owner)
    if (hits.length === 0) {
      const ot = tokens(item.owner)
      hits = names.filter((n) => {
        const nt = tokens(n.name)
        return (ot.length === 1 && nt.includes(ot[0])) || (nt.length === 1 && ot.includes(nt[0]))
      })
    }
    if (hits.length !== 1) continue
    const list = out.get(hits[0].claimId) ?? []
    // The same task listed twice for one person is one task.
    if (list.some((a) => norm(a.text) === norm(item.text))) continue
    list.push({ text: item.text })
    out.set(hits[0].claimId, list)
  }
  return out
}

/** Puts this recipient's own action items right under the title, ahead of the shared notes. */
export function personalMarkdown(shared: string, mine: { text: string }[]): string {
  const block =
    '## Your action items\n\n' + (mine.length ? mine.map((a) => `- ${a.text}`).join('\n') : '_None assigned to you by name._') + '\n\n'
  const nl = shared.indexOf('\n')
  if (shared.startsWith('# ') && nl > 0) return `${shared.slice(0, nl)}\n\n${block}${shared.slice(nl + 1).replace(/^\n+/, '')}`
  return block + shared
}

/** Which channels a recipient gets. Email without a verified address falls back to the person's own vault inbox. */
export function channelsFor(pref: DeliveryPreference, hasEmail: boolean): { channels: Channel[]; fallback: boolean } {
  if (pref === 'none') return { channels: [], fallback: false }
  if (pref === 'vault') return { channels: ['vault'], fallback: false }
  if (pref === 'email') return hasEmail ? { channels: ['email'], fallback: false } : { channels: ['vault'], fallback: true }
  return hasEmail ? { channels: ['vault', 'email'], fallback: false } : { channels: ['vault'], fallback: true }
}

export type DeliverRefusal = 'unknown_session' | 'not_ready' | 'deleted' | 'expired' | 'invalid_summary'

export interface DeliverResult {
  ok: true
  recipients: number
  queued: number
  alreadyQueued: number
  email: { sent: number; failed: number; pending: number }
}

export interface DeliverInput {
  now: number
  meetingKey: string
  summary: SummaryInput
  vaultKey: string
  /** Absent: email rows stay `pending` until a later `sendQueuedEmails` with a mailer. */
  mailer?: Mailer | null
  emailFor: EmailResolver
}

/** Enrolled recipients of a session: opted in, not revoked, and not withdrawn by the user. */
export async function enrolledRecipients(db: D1DatabaseLike, meetingKey: string): Promise<RecipientClaim[]> {
  const r = await db
    .prepare(
      `SELECT c.claim_id, c.user_id, c.device_id, c.display_name, c.delivery FROM meeting_claims c
        WHERE c.meeting_key = ? AND c.status <> 'revoked' AND c.delivery <> 'none'
          AND NOT EXISTS (SELECT 1 FROM meeting_audit a WHERE a.meeting_key = c.meeting_key
                           AND a.actor = 'user:' || c.claim_id AND a.event = 'leave')
        ORDER BY c.intent_at, c.user_id`
    )
    .bind(meetingKey)
    .all<RecipientClaim>()
  return r.results ?? []
}

function validSummary(s: SummaryInput): boolean {
  return (
    typeof s?.title === 'string' &&
    s.title.trim().length > 0 &&
    s.title.length <= 200 &&
    typeof s.markdown === 'string' &&
    s.markdown.trim().length > 0 &&
    s.markdown.length <= 1_000_000 &&
    !!s.notes &&
    Array.isArray(s.notes.keyPoints) &&
    Array.isArray(s.notes.actionItems)
  )
}

async function buildPackage(
  meetingKey: string,
  endedAt: number | null,
  summary: SummaryInput,
  claim: RecipientClaim,
  mine: { text: string }[]
): Promise<MeetingPackage> {
  return MeetingPackageSchema.parse({
    v: 1,
    packageId: await derivePackageId(meetingKey, claim.user_id),
    meetingKey: publicMeetingKey(meetingKey),
    title: summary.title.trim(),
    endedAt,
    recipientName: claim.display_name,
    markdown: personalMarkdown(summary.markdown, mine),
    notes: summary.notes,
    yourActionItems: mine
  })
}

/**
 * Builds and queues the per-recipient packages for an ended session whose summary is ready, then (when a mailer is
 * given) sends the queued emails. Safe to call again: nothing is queued twice and failed emails are retried.
 */
export async function deliverSession(
  db: D1DatabaseLike,
  input: DeliverInput
): Promise<DeliverResult | { ok: false; reason: DeliverRefusal }> {
  const { now, meetingKey } = input
  const session = await getSession(db, meetingKey)
  if (!session) return { ok: false, reason: 'unknown_session' }
  if (session.state === 'deleted') return { ok: false, reason: 'deleted' }
  if (session.state !== 'ended' || session.summary_ready_at == null) return { ok: false, reason: 'not_ready' }
  if (session.retention_until != null && session.retention_until <= now) return { ok: false, reason: 'expired' }
  if (!validSummary(input.summary)) return { ok: false, reason: 'invalid_summary' }

  const recipients = await enrolledRecipients(db, meetingKey)
  const assigned = assignActionItems(
    input.summary.notes.actionItems,
    recipients.map((c) => ({ claimId: c.claim_id, name: c.display_name }))
  )
  let queued = 0
  let alreadyQueued = 0
  for (const claim of recipients) {
    const address = await input.emailFor(claim)
    const { channels, fallback } = channelsFor(claim.delivery, address !== null)
    if (channels.length === 0) continue
    const pkg = await buildPackage(meetingKey, session.ended_at, input.summary, claim, assigned.get(claim.claim_id) ?? [])
    const sealed = await sealText(JSON.stringify(pkg), input.vaultKey)
    for (const channel of channels) {
      const exists = await db
        .prepare('SELECT 1 AS x FROM meeting_deliveries WHERE meeting_key = ? AND user_id = ? AND channel = ?')
        .bind(meetingKey, claim.user_id, channel)
        .first<{ x: number }>()
      if (exists) {
        alreadyQueued++
        continue
      }
      await runBatch(db, [
        db
          .prepare(
            `INSERT OR IGNORE INTO meeting_deliveries (meeting_key, org_id, user_id, channel, status, package_sealed, updated_at)
               VALUES (?, ?, ?, ?, 'pending', ?, ?)`
          )
          .bind(meetingKey, session.org_id, claim.user_id, channel, sealed, now),
        auditStmt(db, meetingKey, now, 'operator', 'deliver', {
          channel,
          step: 'queued',
          ...(fallback ? { fallback: 'no_email' } : {})
        })
      ])
      queued++
    }
  }
  const email = input.mailer
    ? await sendQueuedEmails(db, { now, meetingKey, vaultKey: input.vaultKey, mailer: input.mailer, emailFor: input.emailFor })
    : { sent: 0, failed: 0, pending: await countEmail(db, meetingKey) }
  return { ok: true, recipients: recipients.length, queued, alreadyQueued, email }
}

async function countEmail(db: D1DatabaseLike, meetingKey: string): Promise<number> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM meeting_deliveries WHERE meeting_key = ? AND channel = 'email' AND status IN ('pending','failed')`
    )
    .bind(meetingKey)
    .first<{ n: number }>()
  return r?.n ?? 0
}

/** Sends every queued (or previously failed) email of a session through the mailer; deletes the sealed copy once sent. */
export async function sendQueuedEmails(
  db: D1DatabaseLike,
  input: { now: number; meetingKey: string; vaultKey: string; mailer: Mailer; emailFor: EmailResolver }
): Promise<{ sent: number; failed: number; pending: number }> {
  const { now, meetingKey } = input
  const due = await db
    .prepare(
      `SELECT d.user_id AS user_id, d.package_sealed AS sealed, c.device_id AS device_id FROM meeting_deliveries d
         JOIN meeting_claims c ON c.meeting_key = d.meeting_key AND c.user_id = d.user_id
        WHERE d.meeting_key = ? AND d.channel = 'email' AND d.status IN ('pending','failed') AND d.package_sealed IS NOT NULL
        ORDER BY d.user_id`
    )
    .bind(meetingKey)
    .all<{ user_id: string; sealed: Uint8Array; device_id: string }>()
  let sent = 0
  let failed = 0
  for (const row of due.results ?? []) {
    const outcome = await sendOne(row, input)
    const set =
      outcome === 'sent'
        ? `status = 'sent', package_sealed = NULL`
        : `status = 'failed'`
    await runBatch(db, [
      db
        .prepare(`UPDATE meeting_deliveries SET ${set}, updated_at = ? WHERE meeting_key = ? AND user_id = ? AND channel = 'email'`)
        .bind(now, meetingKey, row.user_id),
      auditStmt(db, meetingKey, now, 'operator', 'deliver', {
        channel: 'email',
        step: outcome === 'sent' ? 'sent' : 'failed',
        ...(outcome === 'sent' ? {} : { reason: outcome })
      })
    ])
    if (outcome === 'sent') sent++
    else failed++
  }
  return { sent, failed, pending: 0 }
}

async function sendOne(
  row: { user_id: string; sealed: Uint8Array; device_id: string },
  input: { vaultKey: string; mailer: Mailer; emailFor: EmailResolver }
): Promise<'sent' | 'no_address' | 'unreadable' | 'mailer_error'> {
  const to = await input.emailFor({ user_id: row.user_id, device_id: row.device_id })
  if (!to) return 'no_address'
  const plain = await unsealText(row.sealed, input.vaultKey)
  const parsed = plain ? MeetingPackageSchema.safeParse(safeJson(plain)) : null
  if (!parsed?.success) return 'unreadable'
  try {
    const r = await input.mailer.send({ to, subject: `Notes: ${parsed.data.title}`, text: parsed.data.markdown })
    return r.ok ? 'sent' : 'mailer_error'
  } catch {
    return 'mailer_error'
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// ---- seat side: list, fetch, ack ------------------------------------------------------------------------------------

interface VaultRow {
  meeting_key: string
  user_id: string
  claim_id: string
  status: string
  updated_at: number
  package_sealed: Uint8Array | null
}

/** The person's own vault rows (across their devices) for live (ended, not expired) sessions. Anything else is indistinguishable from absent. */
async function vaultRows(db: D1DatabaseLike, userId: string, now: number, statuses: string): Promise<VaultRow[]> {
  const r = await db
    .prepare(
      `SELECT d.meeting_key AS meeting_key, d.user_id AS user_id, c.claim_id AS claim_id, d.status AS status,
              d.updated_at AS updated_at, d.package_sealed AS package_sealed
         FROM meeting_deliveries d
         JOIN meeting_claims c ON c.meeting_key = d.meeting_key AND c.user_id = d.user_id
         JOIN meeting_sessions s ON s.meeting_key = d.meeting_key
        WHERE c.user_id = ? AND d.channel = 'vault' AND d.status IN (${statuses})
          AND s.state = 'ended' AND (s.retention_until IS NULL OR s.retention_until > ?)
        ORDER BY d.updated_at, d.meeting_key LIMIT 100`
    )
    .bind(userId, now)
    .all<VaultRow>()
  return r.results ?? []
}

export async function listPendingPackages(
  db: D1DatabaseLike,
  input: { now: number; userId: string }
): Promise<{ packageId: string; meetingKey: string; createdAt: number }[]> {
  const rows = await vaultRows(db, input.userId, input.now, `'pending'`)
  const out: { packageId: string; meetingKey: string; createdAt: number }[] = []
  for (const row of rows) {
    if (!row.package_sealed) continue
    out.push({ packageId: await derivePackageId(row.meeting_key, row.user_id), meetingKey: row.meeting_key, createdAt: row.updated_at })
  }
  return out
}

async function findRow(db: D1DatabaseLike, input: { now: number; userId: string; packageId: string }, statuses: string) {
  for (const row of await vaultRows(db, input.userId, input.now, statuses)) {
    if ((await derivePackageId(row.meeting_key, row.user_id)) === input.packageId) return row
  }
  return null
}

export async function fetchPackage(
  db: D1DatabaseLike,
  input: { now: number; userId: string; packageId: string; vaultKey: string }
): Promise<MeetingPackage | null> {
  const row = await findRow(db, input, `'pending'`)
  if (!row?.package_sealed) return null
  const plain = await unsealText(row.package_sealed, input.vaultKey)
  const parsed = plain ? MeetingPackageSchema.safeParse(safeJson(plain)) : null
  return parsed?.success ? parsed.data : null
}

export type AckResult = { ok: true; alreadyAcked: boolean } | { ok: false; error: 'unknown_package' }

/** Ack deletes the server copy (the sealed blob) and keeps a content-free `pulled` row. Repeating an ack is harmless. */
export async function ackPackage(
  db: D1DatabaseLike,
  input: { now: number; userId: string; packageId: string }
): Promise<AckResult> {
  const row = await findRow(db, input, `'pending','pulled'`)
  if (!row) return { ok: false, error: 'unknown_package' }
  if (row.status === 'pulled') return { ok: true, alreadyAcked: true }
  await runBatch(db, [
    db
      .prepare(
        `UPDATE meeting_deliveries SET status = 'pulled', package_sealed = NULL, updated_at = ?
          WHERE meeting_key = ? AND user_id = ? AND channel = 'vault'`
      )
      .bind(input.now, row.meeting_key, row.user_id),
    auditStmt(db, row.meeting_key, input.now, `user:${row.claim_id}`, 'deliver', { channel: 'vault', step: 'acked' })
  ])
  return { ok: true, alreadyAcked: false }
}
