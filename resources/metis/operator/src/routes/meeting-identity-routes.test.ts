/**
 * CAP-41 owner decisions of 2026-10-26 09:05 through the real Worker entry.
 *  T-13  a meeting intent needs a verified identity; one person on two Macs is one claim and sees the same status.
 *  T-14  one bot per organisation: the seat's organisation comes from one resolver; two orgs get two sessions.
 */
import { describe, expect, it } from 'vitest'
import { meetingKit, rows } from '../meeting-claims-test-kit'
import { acquire } from '../meeting-claims'
import {
  UNVERIFIED_DEVICE_PREFIX,
  addSeat,
  defaultIdentity,
  enableOrgSwitch,
  routeWorld,
  seatRequest,
  ROUTE_NOW as NOW
} from '../meeting-routes-test-kit'
import { resolveSeatOrg } from '../meeting-policy'

const MEET = 'https://meet.google.com/abc-defg-hij?pwd=hunter2'
const MAC_ONE = 'device-ada-mac-one-0001'
const MAC_TWO = 'device-ada-mac-two-0002'
const BOB = 'device-bob-example-0002'
const UNVERIFIED = `${UNVERIFIED_DEVICE_PREFIX}-0009`
type Json = Record<string, any>
const body = async (r: Response): Promise<Json> => (await r.json()) as Json
const intentBody = (over: Record<string, unknown> = {}) => ({
  joinUrl: MEET,
  isOrganizer: false,
  optIn: true,
  delivery: 'vault',
  displayName: 'Ada Example',
  ...over
})

async function world() {
  const w = routeWorld()
  await enableOrgSwitch(w)
  return w
}

describe('T-13 verified identity is required', () => {
  it('refuses an unverified seat on every meeting call with identity_unverified (403) and stores nothing', async () => {
    const w = await world()
    await addSeat(w, UNVERIFIED, null)
    const intent = await seatRequest(w, 'POST', '/v1/meetings/intent', UNVERIFIED, intentBody(), NOW)
    expect(intent.status).toBe(403)
    expect(await body(intent)).toEqual({ ok: false, reason: 'identity_unverified' })
    const claim = '00000000-0000-4000-8000-000000000001'
    for (const [method, path, payload] of [
      ['GET', `/v1/meetings/status?claimId=${claim}`, undefined],
      ['POST', '/v1/meetings/withdraw', { claimId: claim }],
      ['POST', '/v1/meetings/objection', { claimId: claim }],
      ['GET', '/v1/meetings/packages', undefined],
      ['POST', '/v1/meetings/package/ack', { id: 'a'.repeat(32) }]
    ] as const) {
      const res = await seatRequest(w, method, path, UNVERIFIED, payload, NOW)
      expect(res.status, path).toBe(403)
      expect(await body(res), path).toEqual({ ok: false, reason: 'identity_unverified' })
    }
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_claims')).toHaveLength(0)
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_sessions')).toHaveLength(0)
  })

  it('an unverified-only SSO address is not an identity, and the unverified seat never ranks: a verified person still wins', async () => {
    const w = await world()
    // sso_email set but not verified: the seat has no sso_verified_email.
    await w.store.upsertSeat({
      device_id: UNVERIFIED,
      seat_hash: 'seat-x',
      os: 'darwin',
      app_version: '2.12.0',
      first_seen: NOW,
      last_seen: NOW,
      country: null,
      city: null,
      lat: null,
      lon: null,
      last_index_at: null,
      hostname: null,
      sso_email: 'mallory@example.test',
      license: null,
      sso_verified_email: null
    })
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/intent', UNVERIFIED, intentBody({ isOrganizer: true }), NOW)).status
    ).toBe(403)
    const ada = await body(await seatRequest(w, 'POST', '/v1/meetings/intent', MAC_ONE, intentBody(), NOW + 1000))
    expect(ada).toMatchObject({ ok: true, role: 'standby' })
    const won = await acquire(w.kit.db, { now: NOW + 2000, claimId: ada.claimId })
    expect(won).toMatchObject({ acquired: true })
    expect(rows<{ user_id: string }>(w.kit.raw, 'SELECT user_id FROM meeting_claims')).toEqual([
      { user_id: defaultIdentity(MAC_ONE) }
    ])
  })

  it('the claimant is the lower-cased verified address, never a device id', async () => {
    const w = await world()
    await addSeat(w, MAC_ONE, 'Ada.Example@Example.TEST')
    expect((await seatRequest(w, 'POST', '/v1/meetings/intent', MAC_ONE, intentBody(), NOW)).status).toBe(200)
    expect(rows<{ user_id: string }>(w.kit.raw, 'SELECT user_id FROM meeting_claims')).toEqual([
      { user_id: 'ada.example@example.test' }
    ])
  })

  it('one person on two Macs is one claim; both devices see the same status; only that person can use it', async () => {
    const w = await world()
    await addSeat(w, MAC_ONE, 'ada.example@example.test')
    await addSeat(w, MAC_TWO, 'ADA.example@example.test')
    await addSeat(w, BOB, 'bob.example@example.test')
    const one = await body(await seatRequest(w, 'POST', '/v1/meetings/intent', MAC_ONE, intentBody(), NOW))
    const two = await body(await seatRequest(w, 'POST', '/v1/meetings/intent', MAC_TWO, intentBody(), NOW + 5000))
    expect(one.ok && two.ok).toBe(true)
    expect(two.claimId).toBe(one.claimId)
    expect(two.created).toBe(false)
    const claims = rows<{ device_id: string }>(w.kit.raw, 'SELECT * FROM meeting_claims')
    expect(claims).toHaveLength(1)
    expect(claims[0].device_id).toBe(MAC_TWO)
    // Bob joins; Ada's bot wins; both of Ada's Macs read the same status, Bob reads his own.
    const bob = await body(
      await seatRequest(w, 'POST', '/v1/meetings/intent', BOB, intentBody({ displayName: 'Bob Example' }), NOW + 6000)
    )
    await acquire(w.kit.db, { now: NOW + 7000, claimId: one.claimId })
    const st = (device: string, claimId: string) =>
      seatRequest(w, 'GET', `/v1/meetings/status?claimId=${claimId}`, device, undefined, NOW + 8000)
    const fromOne = await body(await st(MAC_ONE, one.claimId))
    const fromTwo = await body(await st(MAC_TWO, one.claimId))
    expect(fromOne).toMatchObject({ ok: true, role: 'active', notesBy: 'Ada Example' })
    expect(fromTwo).toEqual(fromOne)
    expect(await body(await st(BOB, bob.claimId))).toMatchObject({ role: 'standby', notesBy: 'Ada Example' })
    // Nobody else can read, withdraw or delete her claim, from any device.
    expect((await st(BOB, one.claimId)).status).toBe(404)
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/withdraw', BOB, { claimId: one.claimId }, NOW + 9000)).status
    ).toBe(404)
    expect(
      (await seatRequest(w, 'POST', '/v1/meetings/objection', BOB, { claimId: one.claimId }, NOW + 9000)).status
    ).toBe(404)
    // Withdrawing from the OTHER Mac works, because the claim is the person's.
    const w1 = await seatRequest(w, 'POST', '/v1/meetings/withdraw', MAC_ONE, { claimId: one.claimId }, NOW + 10_000)
    expect(w1.status).toBe(200)
    expect(
      rows<{ status: string }>(
        w.kit.raw,
        "SELECT status FROM meeting_claims WHERE user_id = 'ada.example@example.test'"
      )
    ).toEqual([{ status: 'released' }])
  })
})

describe('T-14 one bot per organisation, through the routes', () => {
  it('resolves the seat organisation in one function (the deployment org today)', () => {
    expect(resolveSeatOrg({ orgId: 'org-x' })).toBe('org-x')
    expect(resolveSeatOrg({ orgId: 'org-x' }, { device_id: 'd' })).toBe('org-x')
  })

  it('a second organisation is never refused: the same meeting gets one session per org with the same public key', async () => {
    const w = await world()
    await addSeat(w, MAC_ONE, 'ada@org-a.example')
    await addSeat(w, BOB, 'bea@org-b.example')
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, orgId: 'org-a' }), 'test', NOW)
    const a = await body(await seatRequest(w, 'POST', '/v1/meetings/intent', MAC_ONE, intentBody(), NOW))
    // The deployment is re-pointed at another organisation (stands in for a seat group mapped to another org).
    await w.store.putSetting('meetingBot', JSON.stringify({ enabled: true, orgId: 'org-b' }), 'test', NOW)
    const b = await body(
      await seatRequest(w, 'POST', '/v1/meetings/intent', BOB, intentBody({ displayName: 'Bea Example' }), NOW + 1000)
    )
    expect(a).toMatchObject({ ok: true, created: true })
    expect(b).toMatchObject({ ok: true, created: true })
    expect(b.meetingKey).toBe(a.meetingKey)
    expect(a.meetingKey).toMatch(/^m1:[A-Za-z0-9_-]{43}$/)
    expect(rows<{ org_id: string }>(w.kit.raw, 'SELECT org_id FROM meeting_sessions ORDER BY org_id')).toEqual([
      { org_id: 'org-a' },
      { org_id: 'org-b' }
    ])
    // Each seat's status is its own org's session.
    const stA = await body(
      await seatRequest(w, 'GET', `/v1/meetings/status?claimId=${a.claimId}`, MAC_ONE, undefined, NOW + 2000)
    )
    expect(stA).toMatchObject({ ok: true, role: 'standby' })
  })
})
