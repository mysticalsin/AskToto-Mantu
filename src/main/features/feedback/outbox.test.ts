import { readdir, readFile } from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FeedbackReport } from '@shared/feedback-contract'
import { backoffForAttempt } from '../../operator-queue'
import { createFeedbackOutbox, type FeedbackSendAttempt } from './outbox'

const MARKER = 'FIXTURE-ZEBRA-PLANT'
const DAY = 24 * 60 * 60 * 1000
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function seal(plain: string): Buffer {
  const body = Buffer.from(plain, 'utf8')
  const out = Buffer.alloc(body.length)
  for (let i = 0; i < body.length; i += 1) out[i] = body[i] ^ 0xa5
  return out
}

function open(buf: Buffer): string {
  const out = Buffer.alloc(buf.length)
  for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ 0xa5
  return out.toString('utf8')
}

function payload(id: string, text = MARKER, shot = false): FeedbackReport {
  return {
    v: 1,
    reportId: id,
    kind: 'bug',
    text,
    createdAt: '2026-11-26T18:00:00.000Z',
    app: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64', osVersion: 'test-os' },
    crash: null,
    diagnostics: null,
    screenshot: shot
      ? { mime: 'image/jpeg', width: 8, height: 8, base64: Buffer.from('shot-bytes').toString('base64') }
      : null
  }
}

async function box(available = true) {
  const userData = await mkdtemp(join(tmpdir(), 'feedback-outbox-'))
  dirs.push(userData)
  const outbox = createFeedbackOutbox({ userData, encrypt: seal, decrypt: open, encryptionAvailable: () => available })
  return { userData, outbox }
}

async function files(userData: string): Promise<string[]> {
  try {
    return await readdir(join(userData, 'feedback-outbox'))
  } catch {
    return []
  }
}

describe('feedback outbox', () => {
  it('stores ciphertext and keeps the same report id across retries', async () => {
    const { userData, outbox } = await box()
    const id = '33333333-3333-4333-8333-333333333333'
    const now = 1_700_000_000_000
    await outbox.enqueue(payload(id), now)
    const raw = await readFile(join(userData, 'feedback-outbox', `${id}.bin`))
    expect(raw.includes(Buffer.from(MARKER))).toBe(false)
    const seen: string[] = []
    let n = 0
    const send = async (body: FeedbackReport): Promise<FeedbackSendAttempt> => {
      seen.push(body.reportId)
      n += 1
      return n < 3 ? { ok: false, status: 404 } : { ok: true }
    }
    await outbox.drain(send, now)
    await outbox.drain(send, now + DAY)
    await outbox.drain(send, now + 2 * DAY)
    expect(seen).toEqual([id, id, id])
    await outbox.drain(send, now + 3 * DAY)
    expect(seen).toEqual([id, id, id])
    expect(await files(userData)).toEqual([])
  })

  it('retries 404 and 429 with backoff and drops 400', async () => {
    const { userData, outbox } = await box()
    const now = 1_700_000_000_000
    const retryId = '44444444-4444-4444-8444-444444444444'
    const limitId = '55555555-5555-4555-8555-555555555555'
    const dropId = '66666666-6666-4666-8666-666666666666'
    await outbox.enqueue(payload(retryId, 'retry'), now)
    await outbox.enqueue(payload(limitId, 'limit'), now)
    await outbox.enqueue(payload(dropId, 'drop'), now)
    await outbox.drain(async (body) => {
      if (body.reportId === retryId) return { ok: false, status: 404 }
      if (body.reportId === limitId) return { ok: false, status: 429, retryAfterMs: 4321 }
      return { ok: false, status: 400 }
    }, now)
    const retry = JSON.parse(open(await readFile(join(userData, 'feedback-outbox', `${retryId}.bin`)))) as {
      attempts: number
      nextAttemptAt: number
      payload: FeedbackReport
    }
    const limit = JSON.parse(open(await readFile(join(userData, 'feedback-outbox', `${limitId}.bin`)))) as {
      nextAttemptAt: number
    }
    expect(retry.attempts).toBe(1)
    expect(retry.nextAttemptAt).toBe(now + backoffForAttempt(1))
    expect(retry.payload.reportId).toBe(retryId)
    expect(limit.nextAttemptAt).toBe(now + 4321)
    expect(await files(userData)).not.toContain(`${dropId}.bin`)
  })

  it('clamps a retry hint that is too small, not a number, or longer than an hour', async () => {
    const { userData, outbox } = await box()
    const now = 1_700_000_000_000
    const hour = 60 * 60 * 1000
    const zeroId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
    const hugeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    const nanId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3'
    const infId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4'
    const negId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5'
    await outbox.enqueue(payload(zeroId, 'zero'), now)
    await outbox.enqueue(payload(hugeId, 'huge'), now)
    await outbox.enqueue(payload(nanId, 'nan'), now)
    await outbox.enqueue(payload(infId, 'inf'), now)
    await outbox.enqueue(payload(negId, 'neg'), now)
    await outbox.drain(async (body) => {
      const hint: Record<string, number> = {
        [zeroId]: 0,
        [hugeId]: 48 * hour,
        [nanId]: Number.NaN,
        [infId]: Number.POSITIVE_INFINITY,
        [negId]: -5
      }
      return { ok: false, status: 429, retryAfterMs: hint[body.reportId] }
    }, now)
    const read = async (id: string) =>
      JSON.parse(open(await readFile(join(userData, 'feedback-outbox', `${id}.bin`)))) as { nextAttemptAt: number }
    expect((await read(zeroId)).nextAttemptAt).toBe(now + 1_000)
    expect((await read(hugeId)).nextAttemptAt).toBe(now + hour)
    expect((await read(infId)).nextAttemptAt).toBe(now + hour)
    expect((await read(nanId)).nextAttemptAt).toBe(now + backoffForAttempt(1))
    expect((await read(negId)).nextAttemptAt).toBe(now + backoffForAttempt(1))
  })

  it('drops the oldest, a 15-day-old report, a revoked report, and a screenshot without encryption', async () => {
    const now = 1_700_000_000_000
    const capped = await box()
    const ids = Array.from({ length: 6 }, (_, i) => `7777777${i}-7777-4777-8777-77777777777${i}`)
    const pushed: string[] = []
    for (let i = 0; i < ids.length; i += 1) {
      for (const out of await capped.outbox.enqueue(payload(ids[i], `item-${i}`), now + i)) pushed.push(out.reportId)
    }
    expect(pushed).toEqual([ids[0]])
    const names = await files(capped.userData)
    expect(names).toHaveLength(5)
    expect(names).not.toContain(`${ids[0]}.bin`)
    expect(names).toContain(`${ids[5]}.bin`)

    const agedBox = await box()
    const aged = '88888888-8888-4888-8888-888888888888'
    await agedBox.outbox.enqueue(payload(aged, 'aged'), now)
    let sent = 0
    const old = await agedBox.outbox.drain(
      async () => {
        sent += 1
        return { ok: true }
      },
      now + 15 * DAY
    )
    expect(old.untaken.map((item) => item.reportId)).toEqual([aged])
    expect(sent).toBe(0)
    expect(await files(agedBox.userData)).not.toContain(`${aged}.bin`)

    const revokedBox = await box()
    const revoked = '99999999-9999-4999-8999-999999999999'
    await revokedBox.outbox.enqueue(payload(revoked, 'revoked'), now)
    const report = await revokedBox.outbox.drain(async () => ({ ok: false, revoked: true }), now)
    expect(report.dropped).toContain(revoked)
    expect(report.untaken).toEqual([])
    expect(await files(revokedBox.userData)).not.toContain(`${revoked}.bin`)

    const plain = await box(false)
    const shotId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
    await plain.outbox.enqueue(payload(shotId, 'kept-text', true), now)
    const stored = JSON.parse(open(await readFile(join(plain.userData, 'feedback-outbox', `${shotId}.bin`)))) as {
      payload: FeedbackReport
    }
    expect(stored.payload.screenshot).toBeNull()
    expect(stored.payload.text).toBe('kept-text')
  })

  it('sends one queued report once when two drains overlap', async () => {
    const { outbox } = await box()
    const now = 1_700_000_000_000
    const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    await outbox.enqueue(payload(id, 'once'), now)
    let calls = 0
    const send = async (): Promise<FeedbackSendAttempt> => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 30))
      return { ok: true }
    }
    await Promise.all([outbox.drain(send, now), outbox.drain(send, now)])
    expect(calls).toBe(1)
  })

  it('waits while unenrolled and retries a 500 and a network error', async () => {
    const { userData, outbox } = await box()
    const now = 1_700_000_000_000
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    await outbox.enqueue(payload(id, 'wait'), now)
    let calls = 0
    await outbox.drain(async () => {
      calls += 1
      return { ok: false, unenrolled: true }
    }, now)
    await outbox.drain(async () => {
      calls += 1
      return { ok: false, unenrolled: true }
    }, now + 1000)
    expect(calls).toBe(2)
    const waiting = JSON.parse(open(await readFile(join(userData, 'feedback-outbox', `${id}.bin`)))) as {
      attempts: number
    }
    expect(waiting.attempts).toBe(0)
    await outbox.drain(async () => ({ ok: false, status: 503 }), now + 2000)
    await outbox.drain(async () => ({ ok: false, network: true }), now + DAY)
    const delayed = JSON.parse(open(await readFile(join(userData, 'feedback-outbox', `${id}.bin`)))) as {
      attempts: number
    }
    expect(delayed.attempts).toBe(2)
  })
})
