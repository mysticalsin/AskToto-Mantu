/**
 * Owner feedback inbox. Every handler refuses a non-owner before it reads D1. Audits store the
 * report id only. A work item is a draft: it is created only when the owner posts /ticket.
 */
import { isOwnerEmail } from '../access'
import { adoConfig, createWorkItem, type WorkItemAttachment } from '../feedback/azure-devops'
import { scrubFeedbackField } from '../feedback/device-route'
import {
  countNewFeedback,
  decideFeedback,
  getFeedback,
  getFeedbackBlob,
  listFeedback,
  setFeedbackTicket,
  setFeedbackTicketError
} from '../feedback/store'
import { json, noStoreHeaders } from '../http'
import { auditLog, type AdminCtx } from './admin-ctx'
import { defineRoute } from './registry'

const STATUSES = new Set(['new', 'validated', 'rejected', 'ticketed', 'all'])
const ID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'

export function registerFeedbackRoutes(): void {
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/feedback.json',
    auth: 'admin',
    handler: (_request, ctx) => listInbox(ctx)
  })
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: new RegExp(`^/v1/admin/feedback/(?<id>${ID})\\.json$`),
    auth: 'admin',
    handler: (_request, ctx, match) => detailInbox(ctx, match.params.id ?? '')
  })
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: new RegExp(`^/v1/admin/feedback/(?<id>${ID})/screenshot$`),
    auth: 'admin',
    handler: (_request, ctx, match) => screenshotInbox(ctx, match.params.id ?? '')
  })
  defineRoute<AdminCtx>({
    method: 'POST',
    pattern: new RegExp(`^/v1/admin/feedback/(?<id>${ID})/decision$`),
    auth: 'admin',
    handler: (request, ctx, match) => decideInbox(request, ctx, match.params.id ?? '')
  })
  defineRoute<AdminCtx>({
    method: 'POST',
    pattern: new RegExp(`^/v1/admin/feedback/(?<id>${ID})/ticket$`),
    auth: 'admin',
    handler: (request, ctx, match) => ticketInbox(request, ctx, match.params.id ?? '')
  })
}

function ownerOnly(ctx: AdminCtx): Response | null {
  if (isOwnerEmail(ctx.email, ctx.env)) return null
  return json({ ok: false, error: 'Only the owner may read feedback.', code: 'not-owner' }, 403)
}

async function listInbox(ctx: AdminCtx): Promise<Response> {
  const denied = ownerOnly(ctx)
  if (denied) return denied
  const status = ctx.url.searchParams.get('status') ?? 'new'
  if (!STATUSES.has(status)) return json({ ok: false, error: 'invalid status' }, 400)
  if (!ctx.env.DB) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const reports = await listFeedback(ctx.env.DB, status)
    const newCount = await countNewFeedback(ctx.env.DB)
    return json({ ok: true, status, newCount, reports })
  } catch (error) {
    return dbFailed(error)
  }
}

async function detailInbox(ctx: AdminCtx, id: string): Promise<Response> {
  const denied = ownerOnly(ctx)
  if (denied) return denied
  if (!ctx.env.DB) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const row = await getFeedback(ctx.env.DB, id)
    if (!row) return json({ ok: false, error: 'not found' }, 404)
    return json({
      ok: true,
      report: {
        ...row,
        diagnostics: parseJson(row.diagnostics),
        ticketingConfigured: adoConfig(ctx.env) !== null
      }
    })
  } catch (error) {
    return dbFailed(error)
  }
}

async function screenshotInbox(ctx: AdminCtx, id: string): Promise<Response> {
  const denied = ownerOnly(ctx)
  if (denied) return denied
  if (!ctx.env.DB) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const blob = await getFeedbackBlob(ctx.env.DB, id, 'screenshot')
    const bytes = blob ? decodeBase64(blob.body) : null
    if (!bytes) return json({ ok: false, error: 'not found' }, 404)
    const buffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buffer).set(bytes)
    const headers = { 'content-type': 'image/jpeg', ...noStoreHeaders() }
    return new Response(buffer, { status: 200, headers })
  } catch (error) {
    return dbFailed(error)
  }
}

async function decideInbox(request: Request, ctx: AdminCtx, id: string): Promise<Response> {
  const denied = ownerOnly(ctx)
  if (denied) return denied
  const body = (await request.json().catch(() => null)) as {
    action?: unknown
    severity?: unknown
    title?: unknown
    note?: unknown
  } | null
  if (!body || (body.action !== 'validate' && body.action !== 'reject')) {
    return json({ ok: false, error: 'invalid decision' }, 400)
  }
  const note = optionalText(body.note, 500)
  if (note === undefined) return json({ ok: false, error: 'invalid decision' }, 400)
  let severity: number | null = null
  let title: string | null = null
  if (body.action === 'validate') {
    if (!Number.isInteger(body.severity) || (body.severity as number) < 1 || (body.severity as number) > 4) {
      return json({ ok: false, error: 'invalid decision' }, 400)
    }
    severity = body.severity as number
    const parsedTitle = optionalText(body.title, 200)
    if (parsedTitle === undefined) return json({ ok: false, error: 'invalid decision' }, 400)
    title = parsedTitle
  }
  if (!ctx.env.DB) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const result = await decideFeedback(ctx.env.DB, id, { action: body.action, severity, title, note, now: ctx.now })
    if (!result) return json({ ok: false, error: 'not found' }, 404)
    if (result.changed) {
      const action = body.action === 'validate' ? 'feedback.validate' : 'feedback.reject'
      await auditLog(ctx, action, id, id)
    }
    return json({ ok: true, status: result.status, severity: result.severity })
  } catch (error) {
    return dbFailed(error)
  }
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > max) return undefined
  return scrubFeedbackField(value)
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

interface TicketBody {
  type: 'bug' | 'feature'
  title: string
  description: string
  severity: number
  includeLogs: boolean
  includeScreenshot: boolean
  factory: boolean
}

const TICKET_KEYS = ['type', 'title', 'description', 'severity', 'includeLogs', 'includeScreenshot', 'factory']

async function ticketInbox(request: Request, ctx: AdminCtx, id: string): Promise<Response> {
  const denied = ownerOnly(ctx)
  if (denied) return denied
  const parsed = parseTicket(await request.json().catch(() => null))
  if (!parsed) return json({ ok: false, error: 'invalid ticket' }, 400)
  if (!ctx.env.DB) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const row = await getFeedback(ctx.env.DB, id)
    if (!row) return json({ ok: false, error: 'not found' }, 404)
    if (row.ticketId != null) return json({ ok: true, id: row.ticketId, url: row.ticketUrl })
    if (row.status !== 'validated') return json({ ok: false, error: 'not validated' }, 409)
    const cfg = adoConfig(ctx.env)
    if (!cfg) return json({ ok: false, error: 'Ticketing is not configured.' }, 503)
    const attachments = await ticketAttachments(ctx.env.DB, row, parsed)
    const created = await createWorkItem({
      report: {
        id: row.id,
        appVersion: row.appVersion,
        platform: row.platform,
        arch: row.arch,
        osVersion: row.osVersion
      },
      input: parsed,
      cfg,
      attachments,
      fetchImpl: ctx.opts.providerFetch ?? fetch
    })
    if (!created.ok) {
      await setFeedbackTicketError(ctx.env.DB, id, created.error)
      await auditLog(ctx, 'feedback.ticket', id, id)
      return json({ ok: false, error: created.error }, 502)
    }
    await setFeedbackTicket(ctx.env.DB, id, { ticketId: created.id, ticketUrl: created.url }, ctx.now)
    await auditLog(ctx, 'feedback.ticket', id, String(created.id))
    return json({ ok: true, id: created.id, url: created.url })
  } catch (error) {
    return dbFailed(error)
  }
}

function parseTicket(raw: unknown): TicketBody | null {
  if (!raw || typeof raw !== 'object') return null
  const body = raw as Record<string, unknown>
  const keys = Object.keys(body)
  const missing = TICKET_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(body, key))
  if (keys.length !== TICKET_KEYS.length || missing) return null
  if (body.type !== 'bug' && body.type !== 'feature') return null
  if (typeof body.title !== 'string' || body.title.trim().length < 1 || body.title.length > 200) return null
  if (typeof body.description !== 'string' || body.description.length > 4000) return null
  const severity = body.severity
  if (typeof severity !== 'number' || !Number.isInteger(severity) || severity < 1 || severity > 4) return null
  if (typeof body.includeLogs !== 'boolean' || typeof body.includeScreenshot !== 'boolean') return null
  if (typeof body.factory !== 'boolean') return null
  return {
    type: body.type,
    title: body.title,
    description: body.description,
    severity,
    includeLogs: body.includeLogs,
    includeScreenshot: body.includeScreenshot,
    factory: body.factory
  }
}

async function ticketAttachments(
  db: NonNullable<AdminCtx['env']['DB']>,
  row: { id: string; diagnostics: string | null; hasScreenshot: boolean },
  body: TicketBody
): Promise<WorkItemAttachment[]> {
  const files: WorkItemAttachment[] = []
  if (body.includeLogs && row.diagnostics) {
    files.push({ fileName: `diagnostics-${row.id}.txt`, bytes: new TextEncoder().encode(row.diagnostics) })
  }
  if (body.includeScreenshot && row.hasScreenshot) {
    const shot = await getFeedbackBlob(db, row.id, 'screenshot')
    const bytes = shot ? decodeBase64(shot.body) : null
    if (bytes) files.push({ fileName: `screenshot-${row.id}.jpg`, bytes })
  }
  return files
}

function dbFailed(error: unknown): Response {
  const message = error instanceof Error ? error.message : ''
  if (/no such table/i.test(message)) return json({ ok: false, error: 'not migrated' }, 503)
  return json({ ok: false, error: 'feedback failed' }, 500)
}
