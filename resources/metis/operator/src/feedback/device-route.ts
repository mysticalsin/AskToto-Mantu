/**
 * Device ingress for POST /v1/feedback. HMAC, the per-window bucket and the body cap are applied
 * by index.ts before this runs. This handler enforces the method, the kill switch, the daily cap,
 * the contract, a second scrub, idempotent storage and a content-free notification.
 */
import { FEEDBACK_BODY_MAX_BYTES, FeedbackReportV1, type FeedbackReport } from '../../../src/shared/feedback-contract'
import type { D1DatabaseLike } from '../d1'
import { json } from '../http'
import { tokenPatternForTests } from '../redact'
import {
  DIAGNOSTICS_OPEN_MS,
  REPORT_RETAIN_MS,
  SCREENSHOT_RETAIN_MS,
  feedbackReceivedAt,
  insertFeedback
} from './store'
import { NOTIFY_COALESCE_MS, type FeedbackNotifier } from './notifier'

export const FEEDBACK_DAILY_MAX = 20
export const FEEDBACK_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000

const NOTIFY_KEY = 'feedback-notify'
const EXTRA_TOKENS = [
  '\\bAIza[0-9A-Za-z_-]{20,}',
  '\\b[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{10,}\\b'
].join('|')

export interface FeedbackDeviceEnv {
  DB?: D1DatabaseLike
  FEEDBACK_DISABLED?: string
}

export interface FeedbackDeviceOpts {
  request: Request
  bodyText: string
  env: FeedbackDeviceEnv
  store: { hitRate(key: string, now: number, windowMs: number, max: number): Promise<boolean> }
  deviceId: string
  license?: { jti: string } | null
  now: number
  notifier: FeedbackNotifier
  waitUntil?: (promise: Promise<unknown>) => void
}

export function scrubFeedbackField(text: string): string {
  const auth = /authorization\s*[:=]\s*["']?[^"'\s,}\\]+/gi
  const apiKey = /x-api-key\s*[:=]\s*["']?[^"'\s,}\\]+/gi
  const basic = /basic\s+[a-z0-9+/=]{8,}/gi
  const tokens = new RegExp(`${tokenPatternForTests().source}|${EXTRA_TOKENS}`, 'gi')
  return text
    .replace(auth, 'authorization:[redacted]')
    .replace(apiKey, 'x-api-key:[redacted]')
    .replace(basic, '[redacted]')
    .replace(tokens, '[redacted]')
}

export async function readFeedbackBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > FEEDBACK_BODY_MAX_BYTES) return null
  const body = request.body
  if (!body) {
    const text = await request.text()
    return utf8Size(text) > FEEDBACK_BODY_MAX_BYTES ? null : text
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      total += step.value.byteLength
      if (total > FEEDBACK_BODY_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(step.value)
    }
  } catch {
    return null
  }
  return new TextDecoder().decode(concatBytes(chunks))
}

export async function handleFeedbackDevice(opts: FeedbackDeviceOpts): Promise<Response> {
  if (opts.request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405)
  if (feedbackDisabled(opts.env.FEEDBACK_DISABLED)) return json({ ok: false, error: 'feedback disabled' }, 503)
  const report = parseReport(opts.bodyText)
  if (!report) return json({ ok: false, error: 'invalid report' }, 400)
  const db = opts.env.DB
  if (!db) return json({ ok: false, error: 'not migrated' }, 503)
  try {
    const prior = await feedbackReceivedAt(db, report.reportId)
    if (prior === null) {
      const dayKey = `feedback-day:${opts.deviceId}`
      const limited = await opts.store.hitRate(dayKey, opts.now, FEEDBACK_DAILY_WINDOW_MS, FEEDBACK_DAILY_MAX)
      if (limited) {
        return json({ ok: false, error: 'rate limited', retryAfterMs: FEEDBACK_DAILY_WINDOW_MS }, 429)
      }
    }
    const clock = prior ?? opts.now
    const written = await insertFeedback(db, toInsert(report, { ...opts, now: clock }))
    if (written.inserted) await notify(opts, report.kind)
    return received(report.reportId)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const errorText = /no such table/i.test(message) ? 'not migrated' : 'feedback failed'
    return json({ ok: false, error: errorText }, /no such table/i.test(message) ? 503 : 500)
  }
}

function received(reportId: string): Response {
  return json({ ok: true, reportId, status: 'received' })
}

function feedbackDisabled(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'yes'
}

function parseReport(bodyText: string): FeedbackReport | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    return null
  }
  const result = FeedbackReportV1.safeParse(parsed)
  return result.success ? result.data : null
}

function toInsert(report: FeedbackReport, opts: FeedbackDeviceOpts) {
  const files = (report.diagnostics?.files ?? []).map((file) => ({
    name: file.name,
    sha256: file.sha256,
    redactions: file.redactions,
    text: scrubFeedbackField(file.text)
  }))
  const diagnosticsBody = report.diagnostics ? JSON.stringify({ files }) : null
  const screenshot = report.screenshot?.base64 ?? null
  return {
    id: report.reportId,
    deviceId: opts.deviceId,
    licenseJti: opts.license?.jti?.trim() ? opts.license.jti.trim() : null,
    receivedAt: opts.now,
    kind: report.kind,
    text: scrubFeedbackField(report.text),
    appVersion: report.app.version,
    platform: report.app.platform,
    arch: report.app.arch,
    osVersion: report.app.osVersion,
    crashJson: report.crash ? JSON.stringify(report.crash) : null,
    purgeAfter: opts.now + REPORT_RETAIN_MS,
    diagnostics: diagnosticsBody
      ? { body: diagnosticsBody, bytes: utf8Size(diagnosticsBody), purgeAfter: opts.now + DIAGNOSTICS_OPEN_MS }
      : null,
    screenshot: screenshot
      ? { body: screenshot, bytes: base64Size(screenshot), purgeAfter: opts.now + SCREENSHOT_RETAIN_MS }
      : null
  }
}

async function notify(opts: FeedbackDeviceOpts, kind: string): Promise<void> {
  try {
    const paused = await opts.store.hitRate(NOTIFY_KEY, opts.now, NOTIFY_COALESCE_MS, 1)
    if (paused) return
    const job = Promise.resolve()
      .then(() => opts.notifier.notify({ kind }))
      .then(
        () => undefined,
        () => undefined
      )
    if (opts.waitUntil) {
      opts.waitUntil(job)
      return
    }
    await job
  } catch {
    return
  }
}

function utf8Size(text: string): number {
  return new TextEncoder().encode(text).length
}

function base64Size(value: string): number {
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  return (value.length * 3) / 4 - pad
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}
