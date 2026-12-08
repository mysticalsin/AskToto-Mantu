import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { MeetingWebhookConfig } from '@shared/local-tools'
import {
  MeetingWebhookOutbox,
  signWebhookPayload,
  verifyWebhookSignature,
  type OutboxEntry
} from './meeting-webhooks'

describe('meeting-webhooks invariants (fast-check)', () => {
  it('signature verification round-trips, rejects empty secrets, tampered inputs, and out-of-window timestamps', () => {
    const secretArb = fc.string({ minLength: 1, maxLength: 64 })
    const bodyArb = fc.string({ minLength: 0, maxLength: 200 })
    const tsArb = fc.integer({ min: 1_000_000, max: 2_000_000_000 })
    const skewDeltaArb = fc.integer({ min: -300, max: 300 })
    const outsideDeltaArb = fc.oneof(fc.integer({ min: 301, max: 100_000 }), fc.integer({ min: -100_000, max: -301 }))

    fc.assert(
      fc.property(secretArb, bodyArb, tsArb, skewDeltaArb, outsideDeltaArb, (secret, body, ts, inSkew, outSkew) => {
        const sig = signWebhookPayload(secret, ts, body)
        expect(verifyWebhookSignature(secret, ts, body, sig)).toBe(true)
        expect(verifyWebhookSignature(secret, ts, body, sig, { nowSec: ts + inSkew })).toBe(true)
        expect(verifyWebhookSignature(secret, ts, body, sig, { nowSec: ts + outSkew })).toBe(false)

        // Empty secret must always be rejected
        const emptySig = signWebhookPayload('', ts, body)
        expect(verifyWebhookSignature('', ts, body, emptySig)).toBe(false)

        // Mutated body must fail
        expect(verifyWebhookSignature(secret, ts, `${body}!`, sig)).toBe(false)
      }),
      { seed: 20261226, numRuns: 200 }
    )
  })

  it('prunes terminal records before pending deliveries and recovers persisted in_flight entries', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'metis-wh-inv-'))
    try {
      const filePath = join(workDir, 'outbox.json')
      const baseTs = 1_765_000_000_000

      // Seed 10 pending entries (oldest) + 210 delivered/failed terminal entries + 1 stale in_flight entry
      const seedEntries: OutboxEntry[] = []
      for (let i = 0; i < 10; i += 1) {
        seedEntries.push({
          id: `whd_pending_${i}`,
          webhookId: 'wh1',
          event: 'meeting.recap_ready',
          url: 'https://hooks.example.com/crm',
          secretRef: 'sec-1',
          payloadJson: JSON.stringify({ idx: i }),
          status: 'pending',
          attempts: 1,
          nextAttemptAt: baseTs + 60_000,
          createdAt: baseTs + i,
          updatedAt: baseTs + i
        })
      }
      seedEntries.push({
        id: 'whd_inflight_0',
        webhookId: 'wh1',
        event: 'meeting.recap_ready',
        url: 'https://hooks.example.com/crm',
        secretRef: 'sec-1',
        payloadJson: JSON.stringify({ crash: true }),
        status: 'in_flight',
        attempts: 1,
        nextAttemptAt: baseTs,
        createdAt: baseTs + 20,
        updatedAt: baseTs + 20
      })
      for (let i = 0; i < 210; i += 1) {
        seedEntries.push({
          id: `whd_done_${i}`,
          webhookId: 'wh1',
          event: 'meeting.recap_ready',
          url: 'https://hooks.example.com/crm',
          secretRef: 'sec-1',
          payloadJson: JSON.stringify({ done: i }),
          status: i % 2 === 0 ? 'delivered' : 'failed',
          attempts: 1,
          nextAttemptAt: baseTs,
          createdAt: baseTs + 100 + i,
          updatedAt: baseTs + 100 + i
        })
      }
      await writeFile(filePath, JSON.stringify(seedEntries), 'utf8')

      const outbox = new MeetingWebhookOutbox({ filePath, now: () => baseTs + 5_000 })
      const hooks: MeetingWebhookConfig[] = [
        {
          id: 'wh1',
          name: 'CRM',
          url: 'https://hooks.example.com/crm',
          secretRef: 'sec-1',
          events: ['meeting.recap_ready'],
          enabled: true
        }
      ]

      // Enqueue triggers pruning while preserving all 10 pending + recovered in_flight entry
      await outbox.enqueue('meeting.recap_ready', { fresh: true }, hooks)
      const all = await outbox.listDeliveries(300)
      expect(all.length).toBeLessThanOrEqual(200)
      const ids = new Set(all.map((d) => d.id))
      for (let i = 0; i < 10; i += 1) {
        expect(ids.has(`whd_pending_${i}`)).toBe(true)
      }
      expect(ids.has('whd_inflight_0')).toBe(true)

      // Concurrent flushOnce calls must serialize and deliver each due entry exactly once
      const deliveredIds: string[] = []
      const [r1, r2] = await Promise.all([
        outbox.flushOnce({
          fetchImpl: async (_url, init) => {
            deliveredIds.push(init.headers['X-Metis-Delivery'])
            return { ok: true, status: 200 }
          },
          resolveSecret: () => 'secret',
          now: () => baseTs + 5_000
        }),
        outbox.flushOnce({
          fetchImpl: async (_url, init) => {
            deliveredIds.push(init.headers['X-Metis-Delivery'])
            return { ok: true, status: 200 }
          },
          resolveSecret: () => 'secret',
          now: () => baseTs + 5_000
        })
      ])
      expect(r1.delivered + r2.delivered).toBe(2) // recovered whd_inflight_0 + fresh enqueue
      expect(new Set(deliveredIds).size).toBe(deliveredIds.length)
    } finally {
      await rm(workDir, { recursive: true, force: true })
    }
  })
})
