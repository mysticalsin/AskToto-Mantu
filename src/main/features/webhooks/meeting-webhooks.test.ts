import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeetingWebhookConfig } from '@shared/local-tools'
import {
  computeBackoffMs,
  MeetingWebhookOutbox,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature,
  WEBHOOK_BACKOFF_MS,
  WEBHOOK_MAX_ATTEMPTS,
  type WebhookFetch
} from './meeting-webhooks'

describe('meeting-webhooks', () => {
  let workDir = ''

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'metis-webhooks-'))
  })

  afterEach(async () => {
    if (workDir) await rm(workDir, { recursive: true, force: true })
  })

  it('validates HTTPS and localhost URLs and rejects unsafe schemes or credentials', () => {
    expect(validateWebhookUrl('https://hooks.example.com/metis')).toEqual({ ok: true })
    expect(validateWebhookUrl('http://localhost:8080/hook')).toEqual({ ok: true })
    expect(validateWebhookUrl('http://127.0.0.1:9000/hook')).toEqual({ ok: true })
    expect(validateWebhookUrl('http://[::1]:9000/hook')).toEqual({ ok: true })
    expect(validateWebhookUrl('http://hooks.example.com/metis').ok).toBe(false)
    expect(validateWebhookUrl('file:///etc/passwd').ok).toBe(false)
    expect(validateWebhookUrl('javascript:alert(1)').ok).toBe(false)
    expect(validateWebhookUrl('https://user:pass@hooks.example.com/metis').ok).toBe(false)
    // SSRF guard: reject private RFC1918, cloud metadata, IPv6 ULA/link-local, and .internal hosts
    expect(validateWebhookUrl('https://169.254.169.254/latest/meta-data/').ok).toBe(false)
    expect(validateWebhookUrl('https://10.0.0.5/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://172.16.1.2/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://192.168.1.10/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://[::ffff:169.254.169.254]/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://[fd00::1]/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://[fe80::1]/hook').ok).toBe(false)
    expect(validateWebhookUrl('https://metadata.google.internal/computeMetadata/v1/').ok).toBe(false)
  })

  it('creates and verifies HMAC-SHA256 webhook signatures', () => {
    const sig = signWebhookPayload('top-secret', 1765224000, '{"hello":"world"}')
    expect(sig.startsWith('sha256=')).toBe(true)
    expect(verifyWebhookSignature('top-secret', 1765224000, '{"hello":"world"}', sig)).toBe(true)
    expect(verifyWebhookSignature('wrong-secret', 1765224000, '{"hello":"world"}', sig)).toBe(false)
    expect(verifyWebhookSignature('top-secret', 1765224001, '{"hello":"world"}', sig)).toBe(false)
  })

  it('enqueues matching enabled webhooks, signs requests, and flushes with persistence', async () => {
    let clock = 1_765_224_000_000
    const filePath = join(workDir, 'outbox.json')
    const outbox = new MeetingWebhookOutbox({ filePath, now: () => clock })
    const hooks: MeetingWebhookConfig[] = [
      {
        id: 'wh1',
        name: 'CRM Sync',
        url: 'https://hooks.example.com/crm',
        secretRef: 'sec-1',
        events: ['meeting.recap_ready'],
        enabled: true
      },
      {
        id: 'wh2',
        name: 'Disabled Hook',
        url: 'https://hooks.example.com/disabled',
        secretRef: 'sec-2',
        events: ['meeting.recap_ready'],
        enabled: false
      },
      {
        id: 'wh3',
        name: 'Start Only',
        url: 'https://hooks.example.com/start',
        secretRef: 'sec-3',
        events: ['meeting.started'],
        enabled: true
      }
    ]

    const queued = await outbox.enqueue('meeting.recap_ready', { meetingId: 'm-42' }, hooks)
    expect(queued).toHaveLength(1)
    expect(queued[0].webhookId).toBe('wh1')

    let capturedHeaders: Record<string, string> = {}
    let capturedBody = ''
    const fetchImpl: WebhookFetch = vi.fn(async (_url, init) => {
      capturedHeaders = init.headers
      capturedBody = init.body
      return { ok: true, status: 202 }
    })

    // Reload from disk in a fresh instance to verify durability
    const reloaded = new MeetingWebhookOutbox({ filePath, now: () => clock })
    const summary = await reloaded.flushOnce({
      fetchImpl,
      resolveSecret: () => 'my-signing-key',
      now: () => clock
    })
    expect(summary).toEqual({ attempted: 1, delivered: 1, requeued: 0, failed: 0 })
    expect(capturedHeaders['X-Metis-Event']).toBe('meeting.recap_ready')
    expect(capturedHeaders['X-Metis-Timestamp']).toBe(String(Math.floor(clock / 1000)))
    expect(
      verifyWebhookSignature(
        'my-signing-key',
        Number(capturedHeaders['X-Metis-Timestamp']),
        capturedBody,
        capturedHeaders['X-Metis-Signature']
      )
    ).toBe(true)

    const deliveries = await reloaded.listDeliveries()
    expect(deliveries[0].status).toBe('delivered')
    expect(deliveries[0].httpStatus).toBe(202)
  })

  it('retries failed deliveries with exponential backoff from 2s to 1h up to 6 attempts', async () => {
    let clock = 1_000_000
    const outbox = new MeetingWebhookOutbox({ filePath: join(workDir, 'retry.json'), now: () => clock })
    await outbox.enqueue('meeting.completed', { meetingId: 'm-99' }, [
      {
        id: 'wh-retry',
        name: 'Retry Hook',
        url: 'http://127.0.0.1:9999/hook',
        secretRef: '',
        events: ['meeting.completed'],
        enabled: true
      }
    ])

    const failingFetch: WebhookFetch = vi.fn(async () => ({ ok: false, status: 503 }))

    for (let attempt = 1; attempt < WEBHOOK_MAX_ATTEMPTS; attempt++) {
      const res = await outbox.flushOnce({ fetchImpl: failingFetch, resolveSecret: () => '', now: () => clock })
      expect(res).toEqual({ attempted: 1, delivered: 0, requeued: 1, failed: 0 })

      // Flush immediately before backoff expires should not attempt again
      const early = await outbox.flushOnce({ fetchImpl: failingFetch, resolveSecret: () => '', now: () => clock + 100 })
      expect(early.attempted).toBe(0)

      clock += computeBackoffMs(attempt)
    }

    expect(WEBHOOK_BACKOFF_MS[0]).toBe(2_000)
    expect(WEBHOOK_BACKOFF_MS[WEBHOOK_BACKOFF_MS.length - 1]).toBe(3_600_000)

    const finalRes = await outbox.flushOnce({ fetchImpl: failingFetch, resolveSecret: () => '', now: () => clock })
    expect(finalRes).toEqual({ attempted: 1, delivered: 0, requeued: 0, failed: 1 })
    const deliveries = await outbox.listDeliveries()
    expect(deliveries[0].status).toBe('failed')
    expect(deliveries[0].attempts).toBe(6)
  })

  it('sends signed test pings and reports latency or errors cleanly', async () => {
    let clock = 5000
    const outbox = new MeetingWebhookOutbox({ filePath: join(workDir, 'test.json'), now: () => clock })
    const hook: MeetingWebhookConfig = {
      id: 'wh-test',
      name: 'Ping',
      url: 'https://hooks.example.com/ping',
      secretRef: 'ref',
      events: ['meeting.started'],
      enabled: true
    }

    const fetchOk: WebhookFetch = vi.fn(async () => {
      clock += 42
      return { ok: true, status: 200 }
    })
    const okResult = await outbox.sendTest(hook, { fetchImpl: fetchOk, secret: 's3cr3t', now: () => clock })
    expect(okResult).toEqual({ ok: true, httpStatus: 200, latencyMs: 42 })

    const badUrlResult = await outbox.sendTest(
      { ...hook, url: 'http://remote.invalid/hook' },
      {
        fetchImpl: fetchOk,
        secret: 's3cr3t'
      }
    )
    expect(badUrlResult.ok).toBe(false)
    expect(badUrlResult.error).toContain('https://')
  })
})
