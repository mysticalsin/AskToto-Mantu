/**
 * CAP41-H1 S1: the meeting seat routes act on one person's notes, so they accept only the per-device licence
 * credential (exactly like the speech routes). The legacy fleet-secret HMAC proves a shared secret, not a device.
 */
import { describe, expect, it } from 'vitest'
import { MEETING_SEAT_PATHS } from './meeting-seat'
import {
  addSeat,
  enableOrgSwitch,
  legacySeatRequest,
  routeWorld,
  seatRequest,
  ROUTE_NOW as NOW
} from '../meeting-routes-test-kit'

const VICTIM = 'device-victim-0000000001'
const MEET = 'https://meet.google.com/abc-defg-hij'

const GET_PATHS = new Set<string>(['/v1/meetings/status', '/v1/meetings/packages', '/v1/meetings/package'])

describe('S1 meeting seat routes refuse the legacy fleet HMAC', () => {
  it('refuses a fleet-signed request to every /v1/meetings/* route with 401 license-required', async () => {
    const w = routeWorld()
    await enableOrgSwitch(w)
    await addSeat(w, VICTIM, 'victim@example.test')
    for (const path of MEETING_SEAT_PATHS) {
      const method = GET_PATHS.has(path) ? 'GET' : 'POST'
      const res = await legacySeatRequest(w, method, path, VICTIM, method === 'GET' ? undefined : {}, NOW)
      expect(res.status, path).toBe(401)
      expect(await res.json(), path).toMatchObject({ ok: false, code: 'license-required' })
    }
  })

  it('a fleet-signed intent registers nothing; the same call with the per-device licence succeeds', async () => {
    const w = routeWorld()
    await enableOrgSwitch(w)
    const body = { joinUrl: MEET, isOrganizer: false, optIn: true, delivery: 'vault', displayName: 'Ada Example' }
    const legacy = await legacySeatRequest(w, 'POST', '/v1/meetings/intent', VICTIM, body, NOW)
    expect(legacy.status).toBe(401)
    const licensed = await seatRequest(w, 'POST', '/v1/meetings/intent', VICTIM, body, NOW)
    expect(licensed.status).toBe(200)
    expect(await licensed.json()).toMatchObject({ ok: true })
  })

  it('a revoked seat gets no identity even with a valid licence', async () => {
    const w = routeWorld()
    await enableOrgSwitch(w)
    await addSeat(w, VICTIM, 'victim@example.test')
    await w.store.updateSeatApproval(VICTIM, 'revoked')
    const res = await seatRequest(w, 'GET', '/v1/meetings/packages', VICTIM, undefined, NOW)
    expect([401, 403]).toContain(res.status)
  })
})
