/**
 * CAP-41 delivery through the real Worker entry: the bot pod submits the summary, each seat lists, fetches and acks
 * its own package. Covers auth for each audience, per-recipient content, non-enrolled gets nothing, preference
 * routing, ack deletes the server copy, expiry, rate limits and log hygiene.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleRequest } from '../index'
import { DAY_MS } from '../meeting-claims'
import { mintBotToken } from '../meeting-bot-token'
import { END_AT, SUMMARY, endedMeeting } from '../meeting-delivery-test-kit'
import {
  ROUTE_BOT_SECRET,
  addSeat,
  botRequest,
  routeWorld,
  seatRequest,
  type RouteWorld
} from '../meeting-routes-test-kit'
import { acquire, appendTranscriptChunk, leave, markInMeeting, schedulerTick } from '../meeting-claims'
import { SEC, T0, enrol, one, rows } from '../meeting-claims-test-kit'

const NOW = END_AT + 60_000
const ADA = 'device-ada-example-0001'
const BOB = 'device-bob-example-0002'
const DEE = 'device-dee-example-0003'
const CLEO = 'device-cleo-example-0004'

async function ended(w: RouteWorld) {
  await addSeat(w, ADA, 'ada@example.test')
  await addSeat(w, BOB, 'bob@example.test')
  await addSeat(w, DEE, 'dee@example.test')
  return endedMeeting(w.kit, [
    { userId: 'ada@example.test', name: 'Ada Example', delivery: 'vault', deviceId: ADA },
    { userId: 'bob@example.test', name: 'Bob Example', delivery: 'email', deviceId: BOB },
    { userId: 'dee@example.test', name: 'Dee Example', delivery: 'both', deviceId: DEE }
  ])
}

/** `endedMeeting` ends with its first user holding the lease at epoch 1. */
const summaryBody = { epoch: 1, title: SUMMARY.title, notes: SUMMARY.notes, markdown: SUMMARY.markdown }
const json = async (res: Response) => (await res.json()) as Record<string, any>

afterEach(() => vi.restoreAllMocks())

describe('POST /v1/meeting-bot/summary', () => {
  it('queues one package per enrolled recipient, sends email through the injected mailer, and is idempotent', async () => {
    const w = routeWorld()
    const m = await ended(w)
    const res = await botRequest(w, 'summary', m.claims['ada@example.test'], summaryBody, NOW)
    expect(res.status).toBe(200)
    expect(await json(res)).toMatchObject({
      ok: true,
      recipients: 3,
      queued: 4,
      alreadyQueued: 0,
      email: { sent: 2, failed: 0 }
    })
    expect(w.mailer.sent.map((x) => x.to).sort()).toEqual(['bob@example.test', 'dee@example.test'])
    const again = await json(await botRequest(w, 'summary', m.claims['ada@example.test'], summaryBody, NOW + 1000))
    expect(again).toMatchObject({ ok: true, queued: 0, alreadyQueued: 4, email: { sent: 0 } })
    expect(w.mailer.sent).toHaveLength(2)
  })

  it('requires the bot credential, the right claim, a strict body, and an ended session', async () => {
    const w = routeWorld()
    const m = await ended(w)
    const claim = m.claims['ada@example.test']
    expect((await botRequest(w, 'summary', claim, summaryBody, NOW, null)).status).toBe(401)
    expect((await botRequest(w, 'summary', claim, { ...summaryBody, surprise: 1 }, NOW)).status).toBe(400)
    expect((await botRequest(w, 'summary', claim, { ...summaryBody, markdown: '' }, NOW)).status).toBe(400)
    const wrong = await botRequest(
      w,
      'summary',
      claim,
      summaryBody,
      NOW,
      await mintBotToken(ROUTE_BOT_SECRET, m.claims['bob@example.test'], NOW)
    )
    expect(wrong.status).toBe(403)
    // A session that has not ended is not ready.
    w.kit.raw.prepare("UPDATE meeting_sessions SET state = 'active', summary_ready_at = NULL").run()
    const notReady = await botRequest(w, 'summary', claim, summaryBody, NOW)
    expect(notReady.status).toBe(409)
    expect(await json(notReady)).toMatchObject({ ok: false, reason: 'not_ready' })
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })

  it('without a sealing key it refuses and stores nothing', async () => {
    const w = routeWorld({ OPERATOR_VAULT_KEY: '' })
    const m = await ended(w)
    expect((await botRequest(w, 'summary', m.claims['ada@example.test'], summaryBody, NOW)).status).toBe(503)
  })
})

describe('POST /v1/meeting-bot/summary: only the final holder', () => {
  /** Ada's bot crashes in the meeting; Bob's bot takes over at epoch 2 and ends the meeting. */
  async function replaced() {
    const w = routeWorld()
    await addSeat(w, ADA, 'ada@example.test')
    await addSeat(w, BOB, 'bob@example.test')
    const a = await enrol(w.kit.db, { userId: 'ada@example.test', now: T0, displayName: 'Ada Example', deviceId: ADA })
    const b = await enrol(w.kit.db, {
      userId: 'bob@example.test',
      now: T0 + SEC,
      displayName: 'Bob Example',
      deviceId: BOB
    })
    const first = await acquire(w.kit.db, { now: T0 + 2 * SEC, claimId: a })
    if (!first.acquired) throw new Error('setup')
    await markInMeeting(w.kit.db, { now: T0 + 3 * SEC, claimId: a, epoch: first.epoch })
    await appendTranscriptChunk(w.kit.db, {
      now: T0 + 4 * SEC,
      claimId: a,
      epoch: first.epoch,
      seq: 0,
      startMs: 0,
      endMs: 900,
      textSealed: new TextEncoder().encode('x')
    })
    await schedulerTick(w.kit.db, { now: T0 + 60 * SEC })
    await w.kit.db
      .prepare('UPDATE meeting_claims SET last_seen_at = ? WHERE claim_id = ?')
      .bind(T0 + 59 * SEC, b)
      .run()
    const second = await acquire(w.kit.db, { now: T0 + 61 * SEC, claimId: b })
    if (!second.acquired) throw new Error('setup: takeover')
    await markInMeeting(w.kit.db, { now: T0 + 62 * SEC, claimId: b, epoch: second.epoch })
    await appendTranscriptChunk(w.kit.db, {
      now: T0 + 63 * SEC,
      claimId: b,
      epoch: second.epoch,
      seq: 0,
      startMs: 1000,
      endMs: 1900,
      textSealed: new TextEncoder().encode('y')
    })
    const left = await leave(w.kit.db, { now: END_AT, claimId: b, epoch: second.epoch, reason: 'meeting_ended' })
    if (!left.ok || !left.summaryReady) throw new Error('setup: leave')
    return { w, a, b, e1: first.epoch, e2: second.epoch }
  }
  const body = (epoch: number) => ({ ...summaryBody, epoch })

  it('a replaced bot cannot post a summary (right claim, old epoch or current epoch): refused, nothing queued', async () => {
    const { w, a, b, e1, e2 } = await replaced()
    expect(e1).toBe(1)
    expect(e2).toBe(2)
    for (const [claim, epoch] of [
      [a, e1],
      [a, e2],
      [b, e1],
      [b, e2 + 1]
    ] as const) {
      const res = await botRequest(w, 'summary', claim, body(epoch), NOW)
      expect(res.status, `${claim} @${epoch}`).toBe(403)
      expect(await json(res)).toEqual({ ok: false, reason: 'not_final_holder' })
    }
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
    expect(w.mailer.sent).toHaveLength(0)
  })

  it('the final holder is accepted at its epoch; a repeat is an idempotent alreadyQueued', async () => {
    const { w, b, e2 } = await replaced()
    const res = await botRequest(w, 'summary', b, body(e2), NOW)
    expect(res.status).toBe(200)
    expect(await json(res)).toMatchObject({ ok: true, recipients: 2, queued: 2, alreadyQueued: 0 })
    const again = await botRequest(w, 'summary', b, body(e2), NOW + 1000)
    expect(await json(again)).toMatchObject({ ok: true, queued: 0, alreadyQueued: 2 })
  })

  it('a stale summary posted first cannot take the place of the real one', async () => {
    const { w, a, b, e1, e2 } = await replaced()
    expect((await botRequest(w, 'summary', a, body(e1), NOW)).status).toBe(403)
    expect((await botRequest(w, 'summary', b, body(e2), NOW + 1000)).status).toBe(200)
  })
})

describe('seat package routes', () => {
  async function delivered() {
    const w = routeWorld()
    const m = await ended(w)
    await botRequest(w, 'summary', m.claims['ada@example.test'], summaryBody, NOW)
    return { w, m }
  }

  it('lists, fetches and acks a package; ack deletes the server copy', async () => {
    const { w } = await delivered()
    const list = await json(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW))
    expect(list.packages).toHaveLength(1)
    const id = list.packages[0].packageId as string
    const got = await seatRequest(w, 'GET', `/v1/meetings/package?id=${id}`, ADA, undefined, NOW)
    expect(got.status).toBe(200)
    const pkg = (await json(got)).package
    expect(pkg).toMatchObject({
      v: 1,
      packageId: id,
      title: 'Launch sync',
      recipientName: 'Ada Example',
      yourActionItems: [{ text: 'Send the launch checklist' }]
    })
    expect(pkg.markdown).toContain('## Transcript')
    const ack = await seatRequest(w, 'POST', '/v1/meetings/package/ack', ADA, { id }, NOW + 1000)
    expect(await json(ack)).toEqual({ ok: true, alreadyAcked: false })
    expect(
      one<{ package_sealed: unknown }>(
        w.kit.raw,
        "SELECT package_sealed FROM meeting_deliveries WHERE user_id = 'ada@example.test' AND channel = 'vault'"
      )!.package_sealed
    ).toBeNull()
    expect((await seatRequest(w, 'GET', `/v1/meetings/package?id=${id}`, ADA, undefined, NOW + 2000)).status).toBe(404)
    expect(
      (await json(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW + 2000))).packages
    ).toEqual([])
    expect(await json(await seatRequest(w, 'POST', '/v1/meetings/package/ack', ADA, { id }, NOW + 3000))).toEqual({
      ok: true,
      alreadyAcked: true
    })
  })

  it('honours the preference: email-only has no vault package, both has one, a stranger and a non-enrolled device see nothing', async () => {
    const { w } = await delivered()
    for (const [device, n] of [
      [BOB, 0],
      [DEE, 1],
      [CLEO, 0],
      ['device-stranger-0009', 0]
    ] as const) {
      const list = await json(await seatRequest(w, 'GET', '/v1/meetings/packages', device, undefined, NOW))
      expect(list.packages, device).toHaveLength(n)
    }
    const adaId = (await json(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW))).packages[0]
      .packageId
    expect((await seatRequest(w, 'GET', `/v1/meetings/package?id=${adaId}`, DEE, undefined, NOW)).status).toBe(404)
    expect((await seatRequest(w, 'POST', '/v1/meetings/package/ack', DEE, { id: adaId }, NOW)).status).toBe(404)
    // Dee's own package carries her items, never Ada's.
    const deeId = (await json(await seatRequest(w, 'GET', '/v1/meetings/packages', DEE, undefined, NOW))).packages[0]
      .packageId
    const dee = (await json(await seatRequest(w, 'GET', `/v1/meetings/package?id=${deeId}`, DEE, undefined, NOW)))
      .package
    expect(dee.yourActionItems).toEqual([])
    expect(JSON.stringify(dee)).not.toContain('ada@example.test')
  })

  it('expires at retention', async () => {
    const { w } = await delivered()
    const later = END_AT + 30 * DAY_MS + 1
    expect((await json(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, later))).packages).toEqual(
      []
    )
  })

  it('refuses unsigned requests, wrong methods and malformed ids without echoing input', async () => {
    const { w } = await delivered()
    for (const [method, path] of [
      ['GET', '/v1/meetings/packages'],
      ['GET', '/v1/meetings/package?id=x'],
      ['POST', '/v1/meetings/package/ack']
    ] as const) {
      const res = await handleRequest(
        new Request(`https://operator.test${path}`, { method, body: method === 'GET' ? undefined : '{}' }),
        w.env,
        {},
        { store: w.store, now: NOW }
      )
      expect(res.status, path).toBe(401)
    }
    expect((await seatRequest(w, 'POST', '/v1/meetings/packages', ADA, {}, NOW)).status).toBe(405)
    expect((await seatRequest(w, 'GET', '/v1/meetings/package/ack', ADA, undefined, NOW)).status).toBe(405)
    const bad = await seatRequest(w, 'GET', '/v1/meetings/package?id=not-an-id', ADA, undefined, NOW)
    expect(bad.status).toBe(400)
    expect(JSON.stringify(await json(bad))).not.toContain('not-an-id')
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/package/ack', ADA, { id: 'a'.repeat(32), extra: 1 }, NOW)).status
    ).toBe(400)
  })

  it('rate limits package calls per device', async () => {
    const { w } = await delivered()
    let last = 0
    for (let i = 0; i < 21; i++)
      last = (await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW)).status
    expect(last).toBe(429)
    expect((await seatRequest(w, 'GET', '/v1/meetings/packages', DEE, undefined, NOW)).status).toBe(200)
  })

  it('never logs a package, address, transcript or credential', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { w, m } = await delivered()
    const id = (await json(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW))).packages[0]
      .packageId
    await seatRequest(w, 'GET', `/v1/meetings/package?id=${id}`, ADA, undefined, NOW)
    await botRequest(w, 'summary', m.claims['ada@example.test'], summaryBody, NOW)
    const logged = JSON.stringify([...spy.mock.calls, ...err.mock.calls])
    for (const needle of ['example.test', 'Launch sync', 'checklist', 'Bearer', 'mb1.', 'Transcript'])
      expect(logged).not.toContain(needle)
  })
})
