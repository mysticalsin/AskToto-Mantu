import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'
import type { FeedbackReport } from '@shared/feedback-contract'
import { createFeedbackOutbox, classifyFeedbackSend, type FeedbackSendAttempt } from './outbox'

const SEED = 20261128
const RUNS = 200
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

function openSeal(buf: Buffer): string {
  const out = Buffer.alloc(buf.length)
  for (let i = 0; i < buf.length; i += 1) out[i] = buf[i] ^ 0xa5
  return out.toString('utf8')
}

function payload(id: string, text = 'synthetic-note', shot: string | null = null): FeedbackReport {
  return {
    v: 1,
    reportId: id,
    kind: 'bug',
    text,
    createdAt: '2026-11-26T18:00:00.000Z',
    app: { version: '9.9.9', packaged: false, platform: 'darwin', arch: 'arm64', osVersion: 'test-os' },
    crash: null,
    diagnostics: null,
    screenshot: shot ? { mime: 'image/jpeg', width: 8, height: 8, base64: shot } : null
  }
}

async function box(available = true, encrypt = seal) {
  const userData = await mkdtemp(join(tmpdir(), 'feedback-inv-'))
  dirs.push(userData)
  const outbox = createFeedbackOutbox({
    userData,
    encrypt,
    decrypt: openSeal,
    encryptionAvailable: () => available
  })
  return { userData, outbox }
}

function disposition(result: FeedbackSendAttempt): 'sent' | 'drop' | 'retry' | 'wait' {
  if (result.revoked) return 'drop'
  if (result.unenrolled) return 'wait'
  if (result.ok) return 'sent'
  if (result.network || result.status === undefined) return 'retry'
  const status = result.status
  if (status === 404 || status === 408 || status === 429 || status >= 500) return 'retry'
  if (status >= 400 && status < 500) return 'drop'
  return 'retry'
}

describe('INV-53 feedback disposition', () => {
  it('INV-53 SUSPECT revoked and unenrolled beat ok, checked to bound 16', () => {
    for (const ok of [false, true]) {
      for (const revoked of [false, true]) {
        for (const unenrolled of [false, true]) {
          for (const network of [false, true]) {
            const result = { ok, revoked, unenrolled, network, status: 400 }
            expect(classifyFeedbackSend(result)).toBe(disposition(result))
          }
        }
      }
    }
  })

  it('INV-53 status class checked to bound 599', () => {
    for (let status = 100; status <= 599; status += 1) {
      expect(classifyFeedbackSend({ ok: false, status })).toBe(disposition({ ok: false, status }))
    }
  })

  it('INV-53 bug class: 400 drops and 404 retries, for any other flags that do not outrank them', () => {
    fc.assert(
      fc.property(
        fc.record({
          ok: fc.boolean(),
          revoked: fc.boolean(),
          unenrolled: fc.boolean(),
          network: fc.boolean(),
          status: fc.option(fc.integer({ min: 100, max: 599 }), { nil: undefined })
        }),
        (result) => classifyFeedbackSend(result) === disposition(result)
      ),
      { seed: SEED, numRuns: RUNS }
    )
  })

  it('INV-53 SUSPECT an ok and revoked report is dropped, not recorded as sent', async () => {
    const { outbox } = await box()
    const id = '12121212-1212-4121-8121-121212121212'
    const now = 1_700_000_000_000
    await outbox.enqueue(payload(id), now)
    const report = await outbox.drain(async () => ({ ok: true, revoked: true }), now)
    expect(report.sent).not.toContain(id)
    expect(report.dropped).toContain(id)
    expect(await outbox.pending(id)).toBe(false)
  })

  it('INV-53 SUSPECT an ok and unenrolled report waits instead of being sent', async () => {
    const { outbox } = await box()
    const id = '13131313-1313-4131-8131-131313131313'
    const now = 1_700_000_000_000
    await outbox.enqueue(payload(id), now)
    const report = await outbox.drain(async () => ({ ok: true, unenrolled: true }), now)
    expect(report.sent).not.toContain(id)
    expect(report.queued).toContain(id)
    expect(await outbox.pending(id)).toBe(true)
  })

  it('bug class: overlapping drains send a queued report once, checked to bound 4', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 4 }), async (copies) => {
        const { outbox } = await box()
        const id = '14141414-1414-4141-8141-141414141414'
        const now = 1_700_000_000_000
        await outbox.enqueue(payload(id, 'once'), now)
        let calls = 0
        let release: () => void = () => undefined
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        const send = async (): Promise<FeedbackSendAttempt> => {
          calls += 1
          await gate
          return { ok: true }
        }
        const pending = Promise.all(Array.from({ length: copies }, () => outbox.drain(send, now)))
        release()
        await pending
        return calls === 1
      }),
      { seed: SEED, numRuns: 20 }
    )
  })

  it('bug class: a screenshot is not stored when encryption is off, and the text remains', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z ]{1,24}$/),
        fc.hexaString({ minLength: 8, maxLength: 12 }),
        async (text, shot) => {
        const seen: string[] = []
        const { userData, outbox } = await box(false, (plain) => {
          seen.push(plain)
          return seal(plain)
        })
        const id = '15151515-1515-4151-8151-151515151515'
        const picture = `PIC${shot}`
        await outbox.enqueue(payload(id, text, picture), 1_700_000_000_000)
        const raw = await readFile(join(userData, 'feedback-outbox', `${id}.bin`))
        const stored = JSON.parse(openSeal(raw)) as { payload: FeedbackReport }
        return (
          stored.payload.screenshot === null &&
          stored.payload.text === text &&
          seen.every((plain) => !plain.includes(picture))
        )
      }),
      { seed: SEED, numRuns: 20 }
    )
  })

  it('a non-v4 id is not written, and a report older than 14 days is not sent', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uuid({ version: 1 }), async (id) => {
        const { userData, outbox } = await box()
        await outbox.enqueue(payload(id), 1_700_000_000_000)
        let names: string[] = []
        try {
          names = await readdir(join(userData, 'feedback-outbox'))
        } catch {
          names = []
        }
        return !names.includes(`${id}.bin`)
      }),
      { seed: SEED, numRuns: 12 }
    )
    const { outbox } = await box()
    const id = '16161616-1616-4161-8161-161616161616'
    const now = 1_700_000_000_000
    await outbox.enqueue(payload(id, 'aged'), now)
    let calls = 0
    await outbox.drain(async () => {
      calls += 1
      return { ok: true }
    }, now + 15 * DAY)
    expect(calls).toBe(0)
    expect(await outbox.pending(id)).toBe(false)
  })

  it('a ciphertext that does not decrypt is deleted on drain', async () => {
    const { userData, outbox } = await box()
    const id = '17171717-1717-4171-8171-171717171717'
    const dir = join(userData, 'feedback-outbox')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${id}.bin`), Buffer.from('not-ciphertext'))
    const report = await outbox.drain(async () => ({ ok: true }), 1_700_000_000_000)
    expect(report.sent).toEqual([])
    expect(await outbox.pending(id)).toBe(false)
  })
})
