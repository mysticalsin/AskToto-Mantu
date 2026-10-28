/**
 * CAP41-O4: operator-side, content-free counters for the note-taker. Counts and closed-vocabulary reasons only: no
 * meeting text, no join URL, no names, no e-mail addresses, no device ids, no meeting keys. Org-scoped like the audit read.
 */
import { describe, expect, it } from 'vitest'
import { handleRequest } from '../index'
import { rows } from '../meeting-claims-test-kit'
import {
  botRequest,
  enableOrgSwitch,
  routeWorld,
  seatRequest,
  ROUTE_NOW as NOW,
  type RouteWorld
} from '../meeting-routes-test-kit'
import { TEST_ADMIN_EMAIL, TEST_OWNER_EMAIL } from '../test-fixtures'

const MEET = 'https://meet.google.com/abc-defg-hij?pwd=hunter2'
const ADA = 'device-ada-example-0001'
const SEC = 1000
type Json = Record<string, any>
const j = async (r: Response): Promise<Json> => (await r.json()) as Json
const PATH = '/v1/admin/meeting-bot/counters.json'

async function world(): Promise<RouteWorld> {
  const w = routeWorld()
  await enableOrgSwitch(w)
  return w
}
function adminGet(w: RouteWorld, email: string | null): Promise<Response> {
  return handleRequest(
    new Request(`https://operator.test${PATH}`),
    w.env,
    { access: { getIdentity: async () => (email ? { email } : null) } },
    { store: w.store, now: NOW + 60 * SEC }
  )
}

describe('O4 operator counters are content-free and org-scoped', () => {
  it('needs an admin identity', async () => {
    const w = await world()
    expect((await adminGet(w, null)).status).toBe(401)
    expect((await adminGet(w, 'stranger@example.test')).status).toBe(401)
    expect((await adminGet(w, TEST_ADMIN_EMAIL)).status).toBe(200)
  })

  it('counts sessions, claims, deliveries, gaps and audit events by closed vocabulary, with no content', async () => {
    const w = await world()
    const enrolled = await seatRequest(
      w,
      'POST',
      '/v1/meetings/intent',
      ADA,
      { joinUrl: MEET, isOrganizer: false, optIn: true, delivery: 'vault', displayName: 'Ada Example' },
      NOW
    )
    const ada = ((await j(enrolled)).claimId as string) ?? ''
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
    // Another organisation's rows must not be counted.
    w.kit.raw
      .prepare(
        "INSERT INTO meeting_sessions (meeting_key, provider, org_id, region, state, created_at) VALUES (?, 'meet', 'org-other', 'us', 'ended', ?)"
      )
      .run(`m1:${'Z'.repeat(43)}@org-other`, NOW)
    w.kit.raw
      .prepare("INSERT INTO meeting_audit (meeting_key, at, actor, event) VALUES (?, ?, 'operator', 'other_org_event')")
      .run(`m1:${'Z'.repeat(43)}@org-other`, NOW)
    w.kit.raw
      .prepare("INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason) VALUES (?, ?, NULL, 'other_org_gap')")
      .run(`m1:${'Z'.repeat(43)}@org-other`, NOW)

    const res = await adminGet(w, TEST_OWNER_EMAIL)
    expect(res.status).toBe(200)
    const body = await j(res)
    expect(body.ok).toBe(true)
    expect(body.sessions).toMatchObject({ scheduled: 0, active: 0, ended: 1, deleted: 0 })
    expect(Object.keys(body.claims).sort()).toEqual(['active', 'lost', 'released', 'revoked', 'standby'])
    expect(body.claims.released).toBeGreaterThanOrEqual(1)
    expect(Object.keys(body.deliveries)).toEqual(['email', 'vault'])
    expect(body.events.acquire).toBeGreaterThanOrEqual(1)
    expect(body.events).not.toHaveProperty('other_org_event')
    expect(body.gaps).not.toHaveProperty('other_org_gap')
    // Counts only: every leaf is a non-negative integer.
    const leaves: unknown[] = []
    const walk = (v: unknown): void => {
      if (v && typeof v === 'object') Object.values(v).forEach(walk)
      else leaves.push(v)
    }
    for (const k of ['sessions', 'claims', 'deliveries', 'gaps', 'events']) walk(body[k])
    expect(leaves.every((n) => Number.isInteger(n) && (n as number) >= 0)).toBe(true)
    // No content of any kind.
    const text = JSON.stringify(body)
    for (const forbidden of [
      '@',
      'Ada Example',
      'hunter2',
      'meet.google.com',
      'Synthetic',
      ADA,
      ada,
      'm1:',
      'org-other'
    ]) {
      expect(text, forbidden).not.toContain(forbidden)
    }
    expect(rows(w.kit.raw, 'SELECT * FROM meeting_audit').length).toBeGreaterThan(0)
  })

  it('refuses to echo an unexpected free-text reason', async () => {
    const w = await world()
    await seatRequest(
      w,
      'POST',
      '/v1/meetings/intent',
      ADA,
      { joinUrl: MEET, isOrganizer: false, optIn: true, delivery: 'vault', displayName: 'Ada Example' },
      NOW
    )
    const key = rows<{ meeting_key: string }>(w.kit.raw, 'SELECT meeting_key FROM meeting_sessions')[0].meeting_key
    w.kit.raw
      .prepare(
        "INSERT INTO meeting_gaps (meeting_key, from_at, to_at, reason) VALUES (?, ?, NULL, 'Ada said: budget is 5M')"
      )
      .run(key, NOW)
    const body = await j(await adminGet(w, TEST_OWNER_EMAIL))
    expect(JSON.stringify(body)).not.toContain('budget')
    expect(body.gaps.other).toBe(1)
  })
})
