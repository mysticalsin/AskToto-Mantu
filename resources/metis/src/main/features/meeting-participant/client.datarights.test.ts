/** CAP41-H1 G4 (desktop side): the signed data-rights calls, the service outcomes and the region in the status. */
import { describe, expect, it, vi } from 'vitest'
import { OperatorMeetingClient } from './client'
import { MeetingParticipantService } from './service'

const SECRET = 'test-only-seat-secret-for-client-tests'
const DEVICE = 'device-ada-example-0001'
const NOW = 1_800_000_000_000
const reply = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const client = (f: unknown) =>
  new OperatorMeetingClient(
    { baseUrl: 'https://operator.test', secret: SECRET, deviceId: DEVICE },
    f as typeof fetch,
    () => NOW
  )
const service = (c: OperatorMeetingClient | null) =>
  new MeetingParticipantService({
    settings: () => ({ meetingParticipantOptIn: false, meetingParticipantDelivery: 'vault' }),
    client: () => c,
    now: () => NOW
  })

describe('data rights calls', () => {
  it('erase posts {} to the signed erase route and reports counts', async () => {
    const f = vi.fn(async () => reply(200, { ok: true, erased: { claims: 1, deliveries: 2, audit: 3 } }))
    expect(await client(f).eraseServerData()).toEqual({ kind: 'ok', data: { claims: 1, deliveries: 2, audit: 3 } })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://operator.test/v1/meetings/data-rights/erase')
    expect(init.body).toBe('{}')
  })

  it("export reads the person's record; a malformed answer is unavailable", async () => {
    const good = vi.fn(async () => reply(200, { ok: true, claims: [{}], deliveries: [], audit: [] }))
    expect(await client(good).exportServerData()).toEqual({
      kind: 'ok',
      data: { claims: [{}], deliveries: [], audit: [] }
    })
    expect(await client(vi.fn(async () => reply(200, { ok: true }))).exportServerData()).toEqual({
      kind: 'unavailable'
    })
  })

  it('the service maps outcomes to eraser tokens', async () => {
    const erased = vi.fn(async () => reply(200, { ok: true, erased: { claims: 1, deliveries: 0, audit: 0 } }))
    expect(await service(client(erased)).eraseServerData()).toBe('erased')
    const none = vi.fn(async () => reply(200, { ok: true, erased: { claims: 0, deliveries: 0, audit: 0 } }))
    expect(await service(client(none)).eraseServerData()).toBe('nothing')
    const unverified = vi.fn(async () => reply(403, { ok: false, reason: 'identity_unverified' }))
    expect(await service(client(unverified)).eraseServerData()).toBe('nothing')
    expect(await service(client(vi.fn(async () => reply(500, { ok: false })))).eraseServerData()).toBe('failed')
    expect(
      await service(
        client(
          vi.fn(async () => {
            throw new Error('offline')
          })
        )
      ).eraseServerData()
    ).toBe('failed')
    expect(await service(null).eraseServerData()).toBe('not-configured')
    expect(await service(null).exportServerData()).toBeNull()
  })

  it('the status answer carries the region into the read model', async () => {
    const claimId = 'claim-0000-aaaa'
    const key = `m1:${'A'.repeat(43)}`
    const f = vi.fn(async (url: string) =>
      String(url).includes('/intent')
        ? reply(200, { ok: true, claimId, meetingKey: key, role: 'active', state: 'active' })
        : reply(200, {
            ok: true,
            role: 'active',
            notesBy: 'Ada Example',
            state: 'active',
            gaps: 0,
            disabled: null,
            region: 'eu'
          })
    )
    let clock = NOW
    const svc = new MeetingParticipantService({
      settings: () => ({ meetingParticipantOptIn: true, meetingParticipantDelivery: 'vault' }),
      client: () => client(f),
      now: () => clock
    })
    await svc.register({
      joinUrl: 'https://meet.google.com/abc-defg-hij',
      isOrganizer: false,
      displayName: 'Ada Example'
    })
    clock = NOW + 60_000
    await svc.poll()
    expect(svc.readModel().entries[0]).toMatchObject({ region: 'eu' })
  })
})
