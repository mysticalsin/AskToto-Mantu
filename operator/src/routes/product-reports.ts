/**
 * Desktop bug and feature reports. Stores only the fields an admin should read.
 * Payloads that carry meeting content or credentials are refused.
 */
import {
  buildProductReport,
  type ProductReportDiagnostic,
  type ProductReportKind
} from '../../../src/shared/product-report'
import { json } from '../http'
import type { OperatorStore } from '../store'

const FORBIDDEN = new Set(['transcript', 'recording', 'credential', 'token', 'authorization'])

function forbiddenField(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.keys(value as Record<string, unknown>).some((key) => FORBIDDEN.has(key.toLowerCase()))
}

function diagnostic(value: unknown): ProductReportDiagnostic | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  if (forbiddenField(raw)) return undefined
  return {
    version: typeof raw.version === 'string' ? raw.version : '',
    os: typeof raw.os === 'string' ? raw.os : '',
    lines: Array.isArray(raw.lines) ? raw.lines.filter((line): line is string => typeof line === 'string') : []
  }
}

export async function handleProductReport(request: Request, store: OperatorStore, now: number): Promise<Response> {
  if (request.method !== 'POST') return json({ ok: false }, 405)
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return json({ ok: false }, 400)
  }
  if (!raw || typeof raw !== 'object' || forbiddenField(raw)) return json({ ok: false }, 400)
  const body = raw as Record<string, unknown>
  const kind = body.kind
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if ((kind !== 'bug' && kind !== 'feature') || !title || !text) return json({ ok: false }, 400)
  if (body.log != null && forbiddenField(body.log)) return json({ ok: false }, 400)
  const report = buildProductReport({
    kind: kind as ProductReportKind,
    title,
    body: text,
    note: typeof body.note === 'string' ? body.note : undefined,
    diagnostic: kind === 'bug' ? diagnostic(body.log) : undefined
  })
  await store.audit(crypto.randomUUID(), now, 'desktop', 'product-report', null, JSON.stringify(report), {
    route: '/v1/product-reports'
  })
  return json({ ok: true })
}
