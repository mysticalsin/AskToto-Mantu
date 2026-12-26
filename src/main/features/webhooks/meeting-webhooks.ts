import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  MeetingWebhookConfig,
  MeetingWebhookEvent,
  WebhookDeliveryRecord,
  WebhookTestResult
} from '@shared/local-tools'

export const WEBHOOK_MAX_ATTEMPTS = 6
export const WEBHOOK_BACKOFF_MS: readonly number[] = [2_000, 15_000, 120_000, 600_000, 3_600_000]

const MAX_RETAINED_RECORDS = 200
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function isPrivateOrMetadataHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === '0.0.0.0' || host === '::' || host.endsWith('.internal') || host.endsWith('.local')) return true
  // IPv4-mapped IPv6 (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe normalized by WHATWG URL)
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    return isPrivateOrMetadataHost(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`)
  }
  const mappedV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)
  if (mappedV4) return isPrivateOrMetadataHost(mappedV4[1])
  // IPv4 dotted-quad (Node WHATWG URL normalizes decimal/octal/hex IPv4 literals to dotted-quad)
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a >= 224) return true
    return false
  }
  // IPv6 ULA (fc00::/7) and link-local (fe80::/10)
  if (host.includes(':')) {
    const firstHextet = parseInt(host.split(':')[0] || '0', 16)
    if ((firstHextet & 0xfe00) === 0xfc00) return true
    if ((firstHextet & 0xffc0) === 0xfe80) return true
  }
  return false
}

export type WebhookFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; text?: () => Promise<string> }>

export type OutboxDeliveryStatus = WebhookDeliveryRecord['status'] | 'in_flight'

export interface OutboxEntry extends Omit<WebhookDeliveryRecord, 'status'> {
  status: OutboxDeliveryStatus
  secretRef: string
  payloadJson: string
}

export interface VerifyWebhookSignatureOptions {
  nowSec?: number
  maxSkewSec?: number
}

const DEFAULT_MAX_SKEW_SEC = 300

export interface UrlValidationResult {
  ok: boolean
  reason?: string
}

export function validateWebhookUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { ok: false, reason: 'URL is required' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Invalid URL' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not allowed' }
  }
  const host = parsed.hostname.toLowerCase()
  if (LOOPBACK_HOSTS.has(host) && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return { ok: true }
  }
  if (parsed.protocol === 'https:') {
    if (isPrivateOrMetadataHost(host)) {
      return { ok: false, reason: 'Private network and metadata IP webhook targets are not allowed' }
    }
    return { ok: true }
  }
  return { ok: false, reason: 'Only https:// or localhost http:// URLs are allowed' }
}

export function signWebhookPayload(secret: string, timestampSec: number, body: string): string {
  const digest = createHmac('sha256', secret).update(`${timestampSec}.${body}`, 'utf8').digest('hex')
  return `sha256=${digest}`
}

export function verifyWebhookSignature(
  secret: string,
  timestampSec: number,
  body: string,
  signatureHeader: string,
  options?: VerifyWebhookSignatureOptions
): boolean {
  if (!secret || !Number.isFinite(timestampSec) || timestampSec < 0) return false
  if (options?.nowSec !== undefined) {
    const maxSkew = options.maxSkewSec ?? DEFAULT_MAX_SKEW_SEC
    if (!Number.isFinite(options.nowSec) || !Number.isFinite(maxSkew) || maxSkew < 0) return false
    if (Math.abs(options.nowSec - timestampSec) > maxSkew) return false
  }
  if (!signatureHeader.startsWith('sha256=')) return false
  const expected = signWebhookPayload(secret, timestampSec, body)
  const a = Buffer.from(signatureHeader, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function computeBackoffMs(failedAttempts: number): number {
  const idx = Math.max(0, Math.min(failedAttempts - 1, WEBHOOK_BACKOFF_MS.length - 1))
  return WEBHOOK_BACKOFF_MS[idx]
}

function buildSignedHeaders(params: {
  event: string
  deliveryId: string
  body: string
  secret: string
  nowMs: number
}): Record<string, string> {
  const timestampSec = Math.floor(params.nowMs / 1000)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Metis-Event': params.event,
    'X-Metis-Timestamp': String(timestampSec),
    'X-Metis-Delivery': params.deliveryId
  }
  if (params.secret) {
    headers['X-Metis-Signature'] = signWebhookPayload(params.secret, timestampSec, params.body)
  }
  return headers
}

function toPublicRecord(entry: OutboxEntry): WebhookDeliveryRecord {
  return {
    id: entry.id,
    webhookId: entry.webhookId,
    event: entry.event,
    url: entry.url,
    status: entry.status === 'in_flight' ? 'pending' : entry.status,
    attempts: entry.attempts,
    ...(entry.httpStatus !== undefined ? { httpStatus: entry.httpStatus } : {}),
    ...(entry.lastError ? { lastError: entry.lastError } : {}),
    nextAttemptAt: entry.nextAttemptAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}

function pruneRetainedEntries(entries: OutboxEntry[]): OutboxEntry[] {
  if (entries.length <= MAX_RETAINED_RECORDS) return entries
  let excess = entries.length - MAX_RETAINED_RECORDS
  // First pass: drop oldest terminal entries (delivered/failed) so active pending/in_flight deliveries survive.
  const kept: OutboxEntry[] = []
  for (const entry of entries) {
    if (excess > 0 && (entry.status === 'delivered' || entry.status === 'failed')) {
      excess -= 1
      continue
    }
    kept.push(entry)
  }
  // If active entries alone exceed MAX_RETAINED_RECORDS, retain the newest MAX_RETAINED_RECORDS.
  return kept.length > MAX_RETAINED_RECORDS ? kept.slice(-MAX_RETAINED_RECORDS) : kept
}

export interface FlushOptions {
  fetchImpl: WebhookFetch
  resolveSecret: (secretRef: string, webhookId: string) => Promise<string> | string
  now?: () => number
  timeoutMs?: number
}

export class MeetingWebhookOutbox {
  private readonly filePath: string
  private readonly nowFn: () => number
  private queue: Promise<void> = Promise.resolve()

  constructor(options: { filePath: string; now?: () => number }) {
    this.filePath = options.filePath
    this.nowFn = options.now ?? Date.now
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.queue
    let release!: () => void
    this.queue = new Promise<void>((resolve) => {
      release = resolve
    })
    return prev.then(fn).finally(() => release())
  }

  private async loadEntries(): Promise<{ entries: OutboxEntry[]; recovered: boolean }> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return { entries: [], recovered: false }
      const entries = parsed as OutboxEntry[]
      let recovered = false
      for (const entry of entries) {
        if (entry.status === 'in_flight') {
          recovered = true
          if (entry.attempts >= WEBHOOK_MAX_ATTEMPTS) {
            entry.status = 'failed'
            entry.lastError = entry.lastError ?? 'Interrupted in flight'
          } else {
            entry.status = 'pending'
          }
        }
      }
      return { entries, recovered }
    } catch {
      return { entries: [], recovered: false }
    }
  }

  private async saveEntries(entries: OutboxEntry[]): Promise<void> {
    const trimmed = pruneRetainedEntries(entries)
    await mkdir(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`
    await writeFile(tmp, `${JSON.stringify(trimmed, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.filePath)
  }

  async enqueue(
    event: MeetingWebhookEvent,
    payload: Record<string, unknown>,
    webhooks: readonly MeetingWebhookConfig[]
  ): Promise<WebhookDeliveryRecord[]> {
    return this.runExclusive(async () => {
      const now = this.nowFn()
      const matching = webhooks.filter((w) => w.enabled && w.events.includes(event) && validateWebhookUrl(w.url).ok)
      if (matching.length === 0) return []

      const { entries } = await this.loadEntries()
      const created: OutboxEntry[] = []
      const body = JSON.stringify({ event, timestamp: new Date(now).toISOString(), data: payload })

      for (const hook of matching) {
        const entry: OutboxEntry = {
          id: `whd_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
          webhookId: hook.id,
          event,
          url: hook.url,
          secretRef: hook.secretRef,
          payloadJson: body,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now
        }
        entries.push(entry)
        created.push(entry)
      }

      await this.saveEntries(entries)
      return created.map(toPublicRecord)
    })
  }

  async flushOnce(options: FlushOptions): Promise<{
    attempted: number
    delivered: number
    requeued: number
    failed: number
  }> {
    return this.runExclusive(async () => {
      const now = options.now ?? this.nowFn
      const { entries, recovered } = await this.loadEntries()
      let attempted = 0
      let delivered = 0
      let requeued = 0
      let failed = 0
      let dirty = recovered

      for (const entry of entries) {
        const ts = now()
        if (entry.status !== 'pending' || entry.nextAttemptAt > ts) continue
        dirty = true
        attempted += 1
        entry.attempts += 1
        entry.updatedAt = ts

        const validation = validateWebhookUrl(entry.url)
        if (!validation.ok) {
          entry.status = 'failed'
          entry.lastError = validation.reason ?? 'Invalid URL'
          failed += 1
          continue
        }

        // Persist in_flight transition before network dispatch so crash recovery sees the attempt.
        entry.status = 'in_flight'
        await this.saveEntries(entries)

        const secret = await options.resolveSecret(entry.secretRef, entry.webhookId)
        const headers = buildSignedHeaders({
          event: entry.event,
          deliveryId: entry.id,
          body: entry.payloadJson,
          secret,
          nowMs: ts
        })

        try {
          const signal = options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined
          const res = await options.fetchImpl(entry.url, {
            method: 'POST',
            headers,
            body: entry.payloadJson,
            ...(signal ? { signal } : {})
          })
          entry.httpStatus = res.status
          if (res.ok) {
            entry.status = 'delivered'
            entry.lastError = undefined
            delivered += 1
            continue
          }
          entry.lastError = `HTTP ${res.status}`
        } catch (err) {
          entry.lastError = err instanceof Error ? err.message.slice(0, 200) : 'Network error'
        }

        if (entry.attempts >= WEBHOOK_MAX_ATTEMPTS) {
          entry.status = 'failed'
          failed += 1
        } else {
          entry.status = 'pending'
          entry.nextAttemptAt = ts + computeBackoffMs(entry.attempts)
          requeued += 1
        }
      }

      if (dirty) await this.saveEntries(entries)
      return { attempted, delivered, requeued, failed }
    })
  }

  async listDeliveries(limit = 50): Promise<WebhookDeliveryRecord[]> {
    return this.runExclusive(async () => {
      const { entries } = await this.loadEntries()
      return entries.slice(-limit).reverse().map(toPublicRecord)
    })
  }

  async sendTest(
    webhook: MeetingWebhookConfig,
    options: { fetchImpl: WebhookFetch; secret: string; now?: () => number; timeoutMs?: number }
  ): Promise<WebhookTestResult> {
    const validation = validateWebhookUrl(webhook.url)
    if (!validation.ok) {
      return { ok: false, latencyMs: 0, error: validation.reason }
    }
    const now = options.now ?? this.nowFn
    const start = now()
    const event: MeetingWebhookEvent = webhook.events[0] ?? 'meeting.recap_ready'
    const body = JSON.stringify({
      event,
      test: true,
      timestamp: new Date(start).toISOString(),
      data: { webhookId: webhook.id, name: webhook.name, message: 'Metis webhook test delivery' }
    })
    const headers = buildSignedHeaders({
      event,
      deliveryId: `wht_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      body,
      secret: options.secret,
      nowMs: start
    })

    try {
      const signal = options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined
      const res = await options.fetchImpl(webhook.url, {
        method: 'POST',
        headers,
        body,
        ...(signal ? { signal } : {})
      })
      const latencyMs = Math.max(0, now() - start)
      return res.ok
        ? { ok: true, httpStatus: res.status, latencyMs }
        : { ok: false, httpStatus: res.status, latencyMs, error: `HTTP ${res.status}` }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(0, now() - start),
        error: err instanceof Error ? err.message.slice(0, 200) : 'Network error'
      }
    }
  }
}
