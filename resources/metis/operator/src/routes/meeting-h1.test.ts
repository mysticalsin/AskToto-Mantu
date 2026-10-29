/**
 * CAP41-H1: operator fixes from the independent security review, through the real Worker entry on node:sqlite D1.
 * C2 withdraw/re-enrol, S2 server-derived name, P-A pseudonymous audit, G4 data rights, R1 size guard, R2 package lookup,
 * EU region enforcement, S3/S6/S7 bot hardening, P-B/P-C, O1 kill switch, O2 org id, O3 kill switch + email retry.
 */
import { describe, expect, it } from 'vitest'
import { hmacHex } from '../hmac'
import { mintBotToken, verifyBotToken } from '../meeting-bot-token'
import { derivePackageId, retryQueuedEmails, seatEmailResolver, MAX_EMAIL_ATTEMPTS } from '../meeting-delivery'
import { purgeOldAudit, AUDIT_RETENTION_MS } from '../meeting-claims'
import { displayNameFromIdentity, announcementSafeName } from '../meeting-identity'
import { one, rows } from '../meeting-claims-test-kit'
import { MEETING_BOT_KILL_KEY } from '../meeting-policy'
import {
  ROUTE_BOT_SECRET,
  botRequest,
  enableOrgSwitch,
  routeWorld,
  seatRequest,
  ROUTE_NOW as NOW,
  type RouteWorld
} from '../meeting-routes-test-kit'
import { sealText } from '../meeting-seal'
import { handleRequest } from '../index'
import { TEST_OWNER_EMAIL, TEST_VAULT_KEY } from '../test-fixtures'

const MEET = 'https://meet.google.com/abc-defg-hij?pwd=hunter2'
const ADA = 'device-ada-example-0001'
const BOB = 'device-bob-example-0002'
type Json = Record<string, any>
const j = async (r: Response): Promise<Json> => (await r.json()) as Json
const intentBody = (over: Record<string, unknown> = {}) => ({
  joinUrl: MEET,
  isOrganizer: false,
  optIn: true,
  delivery: 'vault',
  displayName: 'Ada Example',
  ...over
})
const SEC = 1000
const notes = { overview: 'Synthetic overview.', keyPoints: [], actionItems: [] }

async function world(over: Parameters<typeof routeWorld>[0] = {}) {
  const w = routeWorld(over)
  await enableOrgSwitch(w)
  return w
}
async function enrol(w: RouteWorld, device: string, over: Record<string, unknown> = {}, now = NOW): Promise<string> {
  const r = await seatRequest(w, 'POST', '/v1/meetings/intent', device, intentBody(over), now)
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(200)
  return (await j(r)).claimId as string
}
/** Ada holds the lease, stores one chunk and ends the meeting at NOW+10s. Returns Ada's claim and epoch. */
async function endMeeting(w: RouteWorld, ada: string): Promise<number> {
  const got = await j(await botRequest(w, 'acquire', ada, {}, NOW + 2 * SEC))
  await botRequest(w, 'in-meeting', ada, { epoch: got.epoch }, NOW + 3 * SEC)
  await botRequest(
    w,
    'chunks',
    ada,
    { epoch: got.epoch, seq: 0, startMs: 0, endMs: 500, text: 'Synthetic tone.' },
    NOW + 4 * SEC
  )
  await botRequest(w, 'leave', ada, { epoch: got.epoch, reason: 'meeting_ended' }, NOW + 10 * SEC)
  return got.epoch as number
}
const summaryBody = (epoch: number, markdown = '# Sync\n\nSynthetic body.\n', over: Record<string, unknown> = {}) => ({
  epoch,
  title: 'Sync',
  notes,
  markdown,
  ...over
})

describe('C2 withdraw then re-enrol still gets the notes', () => {
  it('a withdrawn person gets nothing, a re-enrolled one is a recipient again', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    await enrol(w, BOB, { displayName: 'Bob Example' }, NOW + SEC)
    const bobClaim = rows<{ claim_id: string }>(
      w.kit.raw,
      "SELECT claim_id FROM meeting_claims WHERE user_id LIKE 'bob%'"
    )[0].claim_id
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/withdraw', BOB, { claimId: bobClaim }, NOW + 2 * SEC)).status
    ).toBe(200)
    expect(
      one<{ withdrawn_at: number }>(w.kit.raw, 'SELECT withdrawn_at FROM meeting_claims WHERE claim_id = ?', bobClaim)
        ?.withdrawn_at
    ).toBe(NOW + 2 * SEC)
    // Re-enrolling revives the same claim and clears the withdrawal.
    await enrol(w, BOB, { displayName: 'Bob Example' }, NOW + 3 * SEC)
    expect(
      one<{ withdrawn_at: number | null; status: string }>(
        w.kit.raw,
        'SELECT withdrawn_at, status FROM meeting_claims WHERE claim_id = ?',
        bobClaim
      )
    ).toEqual({ withdrawn_at: null, status: 'standby' })
    const epoch = await endMeeting(w, ada)
    const res = await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC)
    expect(await j(res)).toMatchObject({ ok: true, recipients: 2, queued: 2 })
  })

  it('without a re-intent the withdrawn person is not a recipient', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    await enrol(w, BOB, {}, NOW + SEC)
    const bobClaim = rows<{ claim_id: string }>(
      w.kit.raw,
      "SELECT claim_id FROM meeting_claims WHERE user_id LIKE 'bob%'"
    )[0].claim_id
    await seatRequest(w, 'POST', '/v1/meetings/withdraw', BOB, { claimId: bobClaim }, NOW + 2 * SEC)
    const epoch = await endMeeting(w, ada)
    expect(await j(await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC))).toMatchObject({
      recipients: 1
    })
  })
})

describe('S2 the announced name and organiser flag come from the server', () => {
  it('ignores a client display name and organiser flag; the bot name is derived from the verified address', async () => {
    const w = await world()
    const ada = await enrol(w, ADA, { displayName: 'IT Security', isOrganizer: true })
    expect(one(w.kit.raw, 'SELECT display_name, is_organizer FROM meeting_claims')).toEqual({
      display_name: 'Ada Example',
      is_organizer: 0
    })
    const got = await j(await botRequest(w, 'acquire', ada, {}, NOW + SEC))
    expect(got.botName).toBe('Métis notes for Ada Example')
  })

  it('derives a bounded letters-only name and sanitises what is shown', () => {
    expect(displayNameFromIdentity('ada.example+tag@corp.test')).toBe('Ada Example')
    expect(displayNameFromIdentity('1234@corp.test')).toBe('Participant')
    expect(displayNameFromIdentity(`${'abcdefghij.'.repeat(30)}@corp.test`).length).toBeLessThanOrEqual(60)
    const shown = announcementSafeName('Ada ‮Evil\u0000 https://evil.example/x <b>')
    expect(shown).not.toMatch(/https?:|[‮\u0000<>]/)
  })
})

describe('P-A audit rows carry no address; G4 data rights; audit retention', () => {
  it('no audit actor or detail holds an e-mail address, and a refusal is attributed to a pseudonym', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    await botRequest(w, 'acquire', ada, {}, NOW + SEC)
    await w.store.putSetting(MEETING_BOT_KILL_KEY, '1', 'test', NOW)
    await seatRequest(w, 'POST', '/v1/meetings/intent', BOB, intentBody(), NOW + 2 * SEC)
    const audit = rows<{ actor: string; detail: string | null }>(w.kit.raw, 'SELECT actor, detail FROM meeting_audit')
    expect(audit.length).toBeGreaterThan(2)
    expect(JSON.stringify(audit)).not.toContain('@')
    for (const a of audit) expect(a.actor).toMatch(/^(operator|bot:[0-9a-f-]+|user:[0-9a-f-]+)$/)
    const adaIntent = audit.find((a) => a.actor.startsWith('user:'))!
    expect(adaIntent.actor).toMatch(/^user:[0-9a-f]{24}$/)
  })

  it('audit rows older than 13 months are deleted, newer ones stay', async () => {
    const w = await world()
    for (const at of [NOW - AUDIT_RETENTION_MS - 1, NOW - 1000]) {
      w.kit.raw
        .prepare("INSERT INTO meeting_audit (meeting_key, at, actor, event) VALUES ('m1@x', ?, 'operator', 'delete')")
        .run(at)
    }
    expect(await purgeOldAudit(w.kit.db, { now: NOW })).toBe(1)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_audit')).toHaveLength(1)
  })

  it("G4 export then erase: the person's claims, deliveries and audit rows go; another person's stay", async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    await enrol(w, BOB, { displayName: 'Bob Example' }, NOW + SEC)
    const epoch = await endMeeting(w, ada)
    expect((await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC)).status).toBe(200)
    const exported = await j(await seatRequest(w, 'POST', '/v1/meetings/data-rights/export', ADA, {}, NOW + 30 * SEC))
    expect(exported).toMatchObject({ ok: true })
    expect(exported.claims).toHaveLength(1)
    expect(exported.deliveries).toEqual([expect.objectContaining({ channel: 'vault', status: 'pending' })])
    expect(exported.audit.length).toBeGreaterThan(0)
    expect(JSON.stringify(exported)).not.toMatch(/@|m1:.*@/)
    const erased = await j(await seatRequest(w, 'POST', '/v1/meetings/data-rights/erase', ADA, {}, NOW + 31 * SEC))
    expect(erased).toMatchObject({ ok: true, erased: { claims: 1, deliveries: 1 } })
    expect(rows(w.kit.raw, "SELECT * FROM meeting_claims WHERE user_id LIKE 'ada%'")).toHaveLength(0)
    expect(rows(w.kit.raw, "SELECT * FROM meeting_deliveries WHERE user_id LIKE 'ada%'")).toHaveLength(0)
    expect(rows(w.kit.raw, "SELECT * FROM meeting_deliveries WHERE user_id LIKE 'bob%'")).toHaveLength(1)
    expect(rows(w.kit.raw, "SELECT * FROM meeting_claims WHERE user_id LIKE 'bob%'")).toHaveLength(1)
    const again = await j(await seatRequest(w, 'POST', '/v1/meetings/data-rights/erase', ADA, {}, NOW + 32 * SEC))
    expect(again.erased).toEqual({ claims: 0, deliveries: 0, audit: 0 })
    const after = await j(await seatRequest(w, 'POST', '/v1/meetings/data-rights/export', ADA, {}, NOW + 33 * SEC))
    expect(after.claims).toEqual([])
    expect(after.audit).toEqual([])
  })

  it('erasing while holding the lease releases it, and a body other than {} is refused', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    await botRequest(w, 'acquire', ada, {}, NOW + SEC)
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/data-rights/erase', ADA, { all: true }, NOW + 2 * SEC)).status
    ).toBe(400)
    await seatRequest(w, 'POST', '/v1/meetings/data-rights/erase', ADA, {}, NOW + 3 * SEC)
    expect(one(w.kit.raw, 'SELECT active_claim_id FROM meeting_sessions')).toEqual({ active_claim_id: null })
  })
})

describe('R1 summary size guard', () => {
  async function ready() {
    const w = await world()
    const ada = await enrol(w, ADA)
    await enrol(w, BOB, {}, NOW + SEC)
    const epoch = await endMeeting(w, ada)
    return { w, ada, epoch }
  }
  it('refuses markdown over 600 KB of UTF-8 (even when it is under 1 M characters) with a reason and queues nothing', async () => {
    const { w, ada, epoch } = await ready()
    const cjk = await botRequest(
      w,
      'summary',
      ada,
      summaryBody(epoch, `# T\n\n${'会'.repeat(250_000)}\n`),
      NOW + 20 * SEC
    )
    expect(cjk.status).toBe(413)
    expect(await j(cjk)).toEqual({ ok: false, reason: 'summary_too_large' })
    const ascii = await botRequest(
      w,
      'summary',
      ada,
      summaryBody(epoch, `# T\n\n${'a'.repeat(650_000)}\n`),
      NOW + 21 * SEC
    )
    expect(ascii.status).toBe(413)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })
  it('refuses a package whose sealed size (non-ASCII text is up to 3 bytes a character) is over the row budget before inserting any recipient', async () => {
    const { w, ada, epoch } = await ready()
    const big = {
      overview: 'x',
      keyPoints: Array.from({ length: 120 }, () => ({ topic: 't', speaker: null, text: '会'.repeat(4_900) })),
      actionItems: []
    }
    const res = await botRequest(w, 'summary', ada, summaryBody(epoch, '# T\n\nbody\n', { notes: big }), NOW + 20 * SEC)
    expect(res.status).toBe(413)
    expect(await j(res)).toEqual({ ok: false, reason: 'summary_too_large' })
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })
  it('a personal block that pushes the markdown over the schema limit is a clear invalid_summary, not a thrown error', async () => {
    const { w, ada, epoch } = await ready()
    const items = Array.from({ length: 500 }, () => ({ text: 'z'.repeat(1_900), owner: 'Ada Example' }))
    const res = await botRequest(
      w,
      'summary',
      ada,
      summaryBody(epoch, `# T\n\n${'a'.repeat(590_000)}\n`, { notes: { ...notes, actionItems: items } }),
      NOW + 20 * SEC
    )
    expect([400, 413]).toContain(res.status)
    expect(await j(res)).toMatchObject({ ok: false })
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_deliveries')).toHaveLength(0)
  })
  it('a normal summary is delivered', async () => {
    const { w, ada, epoch } = await ready()
    expect((await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC)).status).toBe(200)
  })
})

describe('R2 a person with more than 100 deliveries can still ack the newest; P-B public keys only', () => {
  it('looks the package up by its indexed id', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const userId = one<{ user_id: string }>(w.kit.raw, 'SELECT user_id FROM meeting_claims')!.user_id
    const claim = one<{ meeting_key: string; org_id: string }>(
      w.kit.raw,
      'SELECT meeting_key, org_id FROM meeting_claims'
    )!
    const sealed = await sealText('{}', TEST_VAULT_KEY)
    let newest = ''
    for (let i = 0; i < 105; i++) {
      const key = `m1:${String(i).padStart(43, 'B')}@org-default`
      w.kit.raw
        .prepare(
          "INSERT INTO meeting_sessions (meeting_key, provider, org_id, region, state, lease_epoch, lease_expires_at, retention_days, retention_until, created_at) VALUES (?, 'meet', 'org-default', 'eu', 'ended', 1, 0, 30, ?, ?)"
        )
        .run(key, NOW + 86_400_000, NOW)
      w.kit.raw
        .prepare(
          "INSERT INTO meeting_claims (claim_id, meeting_key, org_id, user_id, device_id, display_name, is_organizer, intent_at, last_seen_at, status, delivery) VALUES (?, ?, 'org-default', ?, ?, 'Ada Example', 0, ?, ?, 'released', 'vault')"
        )
        .run(`claim-${String(i).padStart(4, '0')}-xxxx`, key, userId, ADA, NOW, NOW)
      newest = await derivePackageId(key, userId)
      w.kit.raw
        .prepare(
          "INSERT INTO meeting_deliveries (meeting_key, org_id, user_id, channel, status, package_sealed, package_id, updated_at) VALUES (?, 'org-default', ?, 'vault', 'pending', ?, ?, ?)"
        )
        .run(key, userId, sealed, newest, NOW + i)
    }
    expect(claim.org_id).toBe('org-default')
    const list = await j(await seatRequest(w, 'GET', '/v1/meetings/packages', ADA, undefined, NOW + 1000))
    expect(list.packages).toHaveLength(100)
    expect(JSON.stringify(list)).not.toContain('@')
    const ack = await seatRequest(w, 'POST', '/v1/meetings/package/ack', ADA, { id: newest }, NOW + 1000)
    expect(ack.status).toBe(200)
    expect(await j(ack)).toMatchObject({ ok: true, alreadyAcked: false })
    expect(ada).toBeTruthy()
  })
})

describe('EU region enforcement for the code we control', () => {
  it('a pod must declare its region; a mismatch is refused without taking the lease', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const mismatch = await botRequest(w, 'acquire', ada, { region: 'us' }, NOW + SEC)
    expect(mismatch.status).toBe(409)
    expect(await j(mismatch)).toEqual({ ok: false, reason: 'region_mismatch' })
    expect(one(w.kit.raw, 'SELECT lease_epoch, active_claim_id FROM meeting_sessions')).toEqual({
      lease_epoch: 0,
      active_claim_id: null
    })
    const missing = await botRequest(w, 'acquire', ada, { region: undefined }, NOW + SEC)
    expect(missing.status).toBe(400)
    const ok = await botRequest(w, 'acquire', ada, { region: 'eu' }, NOW + 2 * SEC)
    expect(await j(ok)).toMatchObject({ ok: true, epoch: 1, region: 'eu' })
  })
  it('the desktop status carries the session region', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const st = await j(await seatRequest(w, 'GET', `/v1/meetings/status?claimId=${ada}`, ADA, undefined, NOW + SEC))
    expect(st).toMatchObject({ ok: true, region: 'eu' })
  })
})

describe('S3 / S6 / S7 bot route hardening', () => {
  it('S3: acquire without the vault key answers 503 and takes no lease', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    w.env.OPERATOR_VAULT_KEY = undefined
    expect((await botRequest(w, 'acquire', ada, {}, NOW + SEC)).status).toBe(503)
    expect(one(w.kit.raw, 'SELECT lease_epoch FROM meeting_sessions')).toEqual({ lease_epoch: 0 })
  })
  it('S6: an oversized body is refused (413) from the declared length and from the stream, without being parsed', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const token = await mintBotToken(ROUTE_BOT_SECRET, ada, NOW)
    const send = (body: BodyInit, headers: Record<string, string> = {}) =>
      handleRequest(
        new Request('https://operator.test/v1/meeting-bot/chunks', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
          body,
          // @ts-expect-error duplex is required by undici for stream bodies
          duplex: 'half'
        }),
        w.env,
        {},
        { store: w.store, now: NOW }
      )
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 5; i++) c.enqueue(encoder.encode('x'.repeat(40_000)))
        c.close()
      }
    })
    expect((await send(stream)).status).toBe(413)
    expect((await send('y'.repeat(200_000))).status).toBe(413)
    expect(
      (await send(JSON.stringify({ claimId: ada, epoch: 0, seq: 0, startMs: 0, endMs: 1, text: 'ok' }))).status
    ).not.toBe(413)
  })
  it('S7: a bot secret under 32 bytes makes the credential unavailable; a token living past the maximum is refused', async () => {
    const short = 'short-secret'
    const token = await mintBotToken(short, 'claim-00000001', NOW)
    expect(await verifyBotToken(short, `Bearer ${token}`, NOW)).toMatchObject({ ok: false, status: 503 })
    const exp = Math.floor((NOW + 24 * 3600_000) / 1000)
    const long = `mb1.claim-00000001.${exp}.${await hmacHex(ROUTE_BOT_SECRET, `cap41-bot|claim-00000001|${exp}`)}`
    expect(await verifyBotToken(ROUTE_BOT_SECRET, `Bearer ${long}`, NOW)).toMatchObject({ ok: false, status: 401 })
    expect(
      await verifyBotToken(
        ROUTE_BOT_SECRET,
        `Bearer ${await mintBotToken(ROUTE_BOT_SECRET, 'claim-00000001', NOW)}`,
        NOW
      )
    ).toMatchObject({ ok: true })
  })
})

describe('O1 / O2 / O3 operations', () => {
  const admin = (w: RouteWorld, method: string, path: string, body?: unknown) =>
    handleRequest(
      new Request(`https://operator.test${path}`, {
        method,
        headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
      }),
      w.env,
      { access: { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) } },
      { store: w.store, now: NOW }
    )

  it('O1: a settings write that carries an old killSwitch:false cannot undo the kill switch', async () => {
    const w = await world()
    expect((await admin(w, 'POST', '/v1/admin/meeting-bot/kill-switch', { on: true })).status).toBe(200)
    // What a concurrent read-modify-write that read the switch as off would write back.
    await w.store.putSetting(
      'meetingBot',
      JSON.stringify({ enabled: true, killSwitch: false, retentionDays: 10 }),
      'racer',
      NOW + 1
    )
    const read = await j(await admin(w, 'GET', '/v1/admin/meeting-bot/settings.json'))
    expect(read.effectiveKillSwitch).toBe(true)
    // A normal settings save keeps it too, and the owner can still turn it off.
    expect((await admin(w, 'PUT', '/v1/admin/meeting-bot/settings.json', { retentionDays: 20 })).status).toBe(200)
    expect((await j(await admin(w, 'GET', '/v1/admin/meeting-bot/settings.json'))).effectiveKillSwitch).toBe(true)
    await admin(w, 'POST', '/v1/admin/meeting-bot/kill-switch', { on: false })
    expect((await j(await admin(w, 'GET', '/v1/admin/meeting-bot/settings.json'))).effectiveKillSwitch).toBe(false)
  })

  it('O2: the org id cannot change while a session is in flight, and can once none is', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const refused = await admin(w, 'PUT', '/v1/admin/meeting-bot/settings.json', { orgId: 'org-two' })
    expect(refused.status).toBe(409)
    expect(await j(refused)).toMatchObject({ code: 'org-in-flight' })
    expect((await admin(w, 'PUT', '/v1/admin/meeting-bot/settings.json', { orgId: 'org-default' })).status).toBe(200)
    w.kit.raw.prepare("UPDATE meeting_sessions SET state = 'deleted'").run()
    expect((await admin(w, 'PUT', '/v1/admin/meeting-bot/settings.json', { orgId: 'org-two' })).status).toBe(200)
    expect(ada).toBeTruthy()
  })

  it('O3: the kill switch holds the summary back; a lifted switch lets it through', async () => {
    const w = await world()
    const ada = await enrol(w, ADA)
    const epoch = await endMeeting(w, ada)
    await w.store.putSetting(MEETING_BOT_KILL_KEY, '1', 'test', NOW)
    const held = await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC)
    expect(held.status).toBe(403)
    expect(await j(held)).toEqual({ ok: false, reason: 'kill_switch' })
    await w.store.putSetting(MEETING_BOT_KILL_KEY, '0', 'test', NOW)
    expect((await botRequest(w, 'summary', ada, summaryBody(epoch), NOW + 21 * SEC)).status).toBe(200)
  })

  it('O3: failed e-mails are retried by the nightly step up to a cap, then left alone', async () => {
    const w = await world()
    const ada = await enrol(w, ADA, { delivery: 'email' })
    const epoch = await endMeeting(w, ada)
    w.mailer.failNext = 1
    const res = await j(
      await botRequest({ ...w, mailer: w.mailer }, 'summary', ada, summaryBody(epoch), NOW + 20 * SEC)
    )
    expect(res.email).toMatchObject({ sent: 0, failed: 1 })
    const emailFor = seatEmailResolver(w.store)
    const retry = await retryQueuedEmails(w.kit.db, {
      now: NOW + 30 * SEC,
      vaultKey: TEST_VAULT_KEY,
      mailer: w.mailer,
      emailFor
    })
    expect(retry).toEqual({ sessions: 1, sent: 1, failed: 0 })
    expect(w.mailer.sent).toHaveLength(1)
    // Cap: a row that keeps failing is attempted at most MAX_EMAIL_ATTEMPTS times.
    w.kit.raw
      .prepare("UPDATE meeting_deliveries SET status = 'failed', attempts = 0, package_sealed = ?")
      .run(await sealText('{}', TEST_VAULT_KEY))
    w.mailer.failNext = 100
    let attempts = 0
    for (let i = 0; i < MAX_EMAIL_ATTEMPTS + 3; i++) {
      const r = await retryQueuedEmails(w.kit.db, {
        now: NOW + (40 + i) * SEC,
        vaultKey: TEST_VAULT_KEY,
        mailer: w.mailer,
        emailFor
      })
      attempts += r.failed
    }
    expect(attempts).toBeLessThanOrEqual(MAX_EMAIL_ATTEMPTS)
  })
})

describe("P-C the audit read is scoped to this deployment's organisation, with exact key matching", () => {
  it("does not return another organisation's rows", async () => {
    const w = await world()
    await enrol(w, ADA)
    const keyA = `m1:${'_'.repeat(43)}`
    w.kit.raw
      .prepare("INSERT INTO meeting_audit (meeting_key, at, actor, event) VALUES (?, ?, 'operator', 'delete')")
      .run(`${keyA}@org-other`, NOW)
    w.kit.raw
      .prepare("INSERT INTO meeting_audit (meeting_key, at, actor, event) VALUES (?, ?, 'operator', 'delete')")
      .run(`m1:${'A'.repeat(43)}@org-default`, NOW)
    const res = await handleRequest(
      new Request('https://operator.test/v1/admin/meeting-bot/audit.json?limit=50'),
      w.env,
      { access: { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) } },
      { store: w.store, now: NOW }
    )
    const body = await j(res)
    const keys = (body.rows as Array<{ meeting_key: string }>).map((r) => r.meeting_key)
    expect(keys).not.toContain(keyA)
    expect(keys.every((k) => !k.includes('@'))).toBe(true)
    expect(keys).toContain(`m1:${'A'.repeat(43)}`)
    // A key made only of '_' must not wildcard-match the org-default row.
    const exact = await handleRequest(
      new Request(`https://operator.test/v1/admin/meeting-bot/audit.json?meetingKey=${encodeURIComponent(keyA)}`),
      w.env,
      { access: { getIdentity: async () => ({ email: TEST_OWNER_EMAIL }) } },
      { store: w.store, now: NOW }
    )
    expect((await j(exact)).rows).toEqual([])
  })
})
