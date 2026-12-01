/**
 * D1 storage for owner feedback. Statements are parameterised. List rows never include text,
 * blobs, device ids or licence ids. Retention periods are plan 4.6.
 */
import type { D1DatabaseLike } from '../d1'

const DAY_MS = 24 * 60 * 60 * 1000
export const SCREENSHOT_RETAIN_MS = 30 * DAY_MS
export const DIAGNOSTICS_CLOSED_MS = 30 * DAY_MS
export const DIAGNOSTICS_OPEN_MS = 90 * DAY_MS
export const REPORT_RETAIN_MS = 180 * DAY_MS

export interface FeedbackBlobInsert {
  body: string
  bytes: number
  purgeAfter: number
}

export interface FeedbackInsert {
  id: string
  deviceId: string
  licenseJti: string | null
  receivedAt: number
  kind: string
  text: string
  appVersion: string
  platform: string
  arch: string
  osVersion: string
  crashJson: string | null
  purgeAfter: number
  diagnostics: FeedbackBlobInsert | null
  screenshot: FeedbackBlobInsert | null
}

export interface FeedbackListItem {
  id: string
  kind: string
  appVersion: string
  platform: string
  arch: string
  osVersion: string
  receivedAt: number
  status: string
  severity: number | null
  title: string | null
}

export interface FeedbackDetailRow extends FeedbackListItem {
  text: string
  crash: unknown
  diagnostics: string | null
  hasScreenshot: boolean
  ownerNote: string | null
  decidedAt: number | null
  ticketId: number | null
  ticketUrl: string | null
  ticketError: string | null
}

export interface FeedbackDecision {
  action: 'validate' | 'reject'
  note?: string | null
  severity?: number | null
  title?: string | null
  now: number
}

interface ListRow {
  id: string
  kind: string
  app_version: string
  platform: string
  arch: string
  os_version: string
  received_at: number
  status: string
  severity: number | null
  owner_title: string | null
}

interface DetailSql extends ListRow {
  text: string
  crash_json: string | null
  owner_note: string | null
  decided_at: number | null
  ticket_id: number | null
  ticket_url: string | null
  ticket_error: string | null
}

const LIST_COLUMNS = `id, kind, app_version, platform, arch, os_version, received_at, status, severity, owner_title`

function changesOf(result: unknown): number {
  if (!result || typeof result !== 'object' || !('meta' in result)) return 0
  const meta = (result as { meta?: { changes?: number } }).meta
  return typeof meta?.changes === 'number' ? meta.changes : 0
}

function toListItem(row: ListRow): FeedbackListItem {
  return {
    id: row.id,
    kind: row.kind,
    appVersion: row.app_version,
    platform: row.platform,
    arch: row.arch,
    osVersion: row.os_version,
    receivedAt: row.received_at,
    status: row.status,
    severity: row.severity,
    title: row.owner_title
  }
}

function parseCrash(raw: string | null): unknown {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

export async function insertFeedback(db: D1DatabaseLike, row: FeedbackInsert): Promise<{ inserted: boolean }> {
  const result = await db
    .prepare(
      `INSERT INTO feedback_reports (
        id, device_id, license_jti, received_at, kind, text, app_version, platform, arch, os_version,
        crash_json, purge_after
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`
    )
    .bind(
      row.id,
      row.deviceId,
      row.licenseJti,
      row.receivedAt,
      row.kind,
      row.text,
      row.appVersion,
      row.platform,
      row.arch,
      row.osVersion,
      row.crashJson,
      row.purgeAfter
    )
    .run()
  await insertBlob(db, row.id, 'diagnostics', row.diagnostics)
  await insertBlob(db, row.id, 'screenshot', row.screenshot)
  return { inserted: changesOf(result) > 0 }
}

async function insertBlob(
  db: D1DatabaseLike,
  reportId: string,
  kind: 'diagnostics' | 'screenshot',
  blob: FeedbackBlobInsert | null
): Promise<void> {
  if (!blob) return
  await db
    .prepare(
      `INSERT INTO feedback_blobs (report_id, kind, body, bytes, purge_after)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(report_id, kind) DO NOTHING`
    )
    .bind(reportId, kind, blob.body, blob.bytes, blob.purgeAfter)
    .run()
}

export async function feedbackReceivedAt(db: D1DatabaseLike, id: string): Promise<number | null> {
  const row = await db
    .prepare('SELECT received_at FROM feedback_reports WHERE id = ?')
    .bind(id)
    .first<{ received_at: number }>()
  return typeof row?.received_at === 'number' ? row.received_at : null
}

export async function countNewFeedback(db: D1DatabaseLike): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM feedback_reports WHERE status = 'new'`)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

export async function listFeedback(db: D1DatabaseLike, status: string): Promise<FeedbackListItem[]> {
  const filtered = status !== 'all'
  const sql = filtered
    ? `SELECT ${LIST_COLUMNS} FROM feedback_reports WHERE status = ? ORDER BY received_at DESC`
    : `SELECT ${LIST_COLUMNS} FROM feedback_reports ORDER BY received_at DESC`
  const statement = filtered ? db.prepare(sql).bind(status) : db.prepare(sql)
  const { results } = await statement.all<ListRow>()
  return results.map(toListItem)
}

export async function getFeedback(db: D1DatabaseLike, id: string): Promise<FeedbackDetailRow | null> {
  const row = await db
    .prepare(
      `SELECT ${LIST_COLUMNS}, text, crash_json, owner_note, decided_at, ticket_id, ticket_url, ticket_error
       FROM feedback_reports WHERE id = ?`
    )
    .bind(id)
    .first<DetailSql>()
  if (!row) return null
  const diagnostics = await db
    .prepare(`SELECT body FROM feedback_blobs WHERE report_id = ? AND kind = 'diagnostics'`)
    .bind(id)
    .first<{ body: string }>()
  const shot = await db
    .prepare(`SELECT 1 AS ok FROM feedback_blobs WHERE report_id = ? AND kind = 'screenshot'`)
    .bind(id)
    .first<{ ok: number }>()
  return {
    ...toListItem(row),
    text: row.text,
    crash: parseCrash(row.crash_json),
    diagnostics: diagnostics?.body ?? null,
    hasScreenshot: shot !== null,
    ownerNote: row.owner_note,
    decidedAt: row.decided_at,
    ticketId: row.ticket_id,
    ticketUrl: row.ticket_url,
    ticketError: row.ticket_error
  }
}

export async function setFeedbackTicketError(db: D1DatabaseLike, id: string, error: string): Promise<void> {
  const text = error.replace(/[\r\n\u0000]/g, ' ').trim().slice(0, 300)
  await db.prepare(`UPDATE feedback_reports SET ticket_error = ? WHERE id = ?`).bind(text, id).run()
}

export async function getFeedbackBlob(
  db: D1DatabaseLike,
  id: string,
  kind: 'diagnostics' | 'screenshot'
): Promise<{ body: string; bytes: number; purgeAfter: number } | null> {
  const row = await db
    .prepare(`SELECT body, bytes, purge_after FROM feedback_blobs WHERE report_id = ? AND kind = ?`)
    .bind(id, kind)
    .first<{ body: string; bytes: number; purge_after: number }>()
  if (!row) return null
  return { body: row.body, bytes: row.bytes, purgeAfter: row.purge_after }
}

export async function decideFeedback(
  db: D1DatabaseLike,
  id: string,
  input: FeedbackDecision
): Promise<{ status: string; severity: number | null; changed: boolean } | null> {
  const note = input.note ?? null
  const title = input.title ?? null
  const result =
    input.action === 'validate'
      ? await db
          .prepare(
            `UPDATE feedback_reports
             SET status = 'validated', severity = ?, owner_title = ?, owner_note = ?, decided_at = ?
             WHERE id = ? AND status = 'new'`
          )
          .bind(input.severity ?? null, title, note, input.now, id)
          .run()
      : await db
          .prepare(
            `UPDATE feedback_reports
             SET status = 'rejected', owner_note = ?, decided_at = ?
             WHERE id = ? AND status = 'new'`
          )
          .bind(note, input.now, id)
          .run()
  if (changesOf(result) > 0 && input.action === 'reject') {
    await shortenDiagnostics(db, id, input.now + DIAGNOSTICS_CLOSED_MS)
  }
  const current = await readDecision(db, id)
  if (!current) return null
  return { ...current, changed: changesOf(result) > 0 }
}

export async function setFeedbackTicket(
  db: D1DatabaseLike,
  id: string,
  ticket: { ticketId: number; ticketUrl: string },
  now: number
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE feedback_reports
       SET status = 'ticketed', ticket_id = ?, ticket_url = ?, ticket_error = NULL
       WHERE id = ? AND status = 'validated'`
    )
    .bind(ticket.ticketId, ticket.ticketUrl, id)
    .run()
  if (changesOf(result) > 0) {
    await shortenDiagnostics(db, id, now + DIAGNOSTICS_CLOSED_MS)
    return true
  }
  const current = await readDecision(db, id)
  return current?.status === 'ticketed'
}

export async function purgeFeedback(db: D1DatabaseLike, now: number): Promise<{ reports: number; blobs: number }> {
  const blobs = await db
    .prepare(
      `DELETE FROM feedback_blobs
       WHERE purge_after <= ?
          OR report_id IN (SELECT id FROM feedback_reports WHERE purge_after <= ?)`
    )
    .bind(now, now)
    .run()
  const reports = await db.prepare(`DELETE FROM feedback_reports WHERE purge_after <= ?`).bind(now).run()
  return { reports: changesOf(reports), blobs: changesOf(blobs) }
}

async function shortenDiagnostics(db: D1DatabaseLike, id: string, purgeAfter: number): Promise<void> {
  await db
    .prepare(
      `UPDATE feedback_blobs
       SET purge_after = MIN(purge_after, ?)
       WHERE report_id = ? AND kind = 'diagnostics'`
    )
    .bind(purgeAfter, id)
    .run()
}

async function readDecision(
  db: D1DatabaseLike,
  id: string
): Promise<{ status: string; severity: number | null } | null> {
  return db
    .prepare(`SELECT status, severity FROM feedback_reports WHERE id = ?`)
    .bind(id)
    .first<{ status: string; severity: number | null }>()
}
