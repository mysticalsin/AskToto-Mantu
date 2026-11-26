import { describe, expect, it, vi } from 'vitest'
import { OPERATOR_HMAC_HEADERS, ingestCanonical } from '@shared/operator-hmac'
import { sha256HexUtf8, signOperatorIngest } from '../../operator-hmac-sign'
import { OperatorMeetingClient, type IntentPayload } from './client'

const SECRET = 'test-only-seat-secret-for-client-tests'
const DEVICE = 'device-ada-example-0001'
const KEY = `m1:${'A'.repeat(43)}`
const NOW = 1_800_000_000_000

const payload: IntentPayload = {
  joinUrl: 'https://meet.google.com/abc-defg-hij?pwd=hunter2',
  isOrganizer: true,
  optIn: true,
  delivery: 'vault',
  displayName: 'Ada Example'
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

function client(fetchImpl: typeof fetch) {
  return new OperatorMeetingClient(
    { baseUrl: 'https://operator.test', secret: SECRET, deviceId: DEVICE },
    fetchImpl,
    () => NOW
  )
}

describe('OperatorMeetingClient', () => {
  it('signs an intent like every other seat call and parses the answer', async () => {
    const fetchImpl = vi.fn(async () =>
      reply(200, {
        ok: true,
        claimId: 'claim-0001-abcd',
        meetingKey: KEY,
        role: 'standby',
        state: 'scheduled',
        created: true
      })
    )
    const out = await client(fetchImpl as never).intent(payload)
    expect(out).toEqual({
      kind: 'ok',
      data: { ok: true, claimId: 'claim-0001-abcd', meetingKey: KEY, role: 'standby', state: 'scheduled' }
    })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://operator.test/v1/meetings/intent')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('manual')
    const h = init.headers as Record<string, string>
    const body = String(init.body)
    expect(JSON.parse(body)).toEqual(payload)
    expect(h[OPERATOR_HMAC_HEADERS.device]).toBe(DEVICE)
    expect(h[OPERATOR_HMAC_HEADERS.ts]).toBe(String(NOW))
    const expected = signOperatorIngest(
      SECRET,
      h[OPERATOR_HMAC_HEADERS.ts],
      h[OPERATOR_HMAC_HEADERS.nonce],
      DEVICE,
      body
    )
    expect(h[OPERATOR_HMAC_HEADERS.sig]).toBe(expected)
    expect(ingestCanonical('1', 'n', 'd', sha256HexUtf8(''))).toContain('d')
  })

  it('status is a signed GET with an empty body and the claim id URL-encoded', async () => {
    const fetchImpl = vi.fn(async () =>
      reply(200, { ok: true, role: 'standby', notesBy: 'Bob Example', state: 'active', gaps: 1, disabled: null })
    )
    const out = await client(fetchImpl as never).status('claim 0001/abcd')
    expect(out).toMatchObject({ kind: 'ok', data: { role: 'standby', notesBy: 'Bob Example', gaps: 1 } })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://operator.test/v1/meetings/status?claimId=claim%200001%2Fabcd')
    expect(init.body).toBeUndefined()
    const h = init.headers as Record<string, string>
    expect(h[OPERATOR_HMAC_HEADERS.sig]).toBe(
      signOperatorIngest(SECRET, String(NOW), h[OPERATOR_HMAC_HEADERS.nonce], DEVICE, '')
    )
  })

  it('maps refusals to enumerated reasons and never echoes server text', async () => {
    const refuse = (status: number, reason?: string) =>
      client((async () => reply(status, { ok: false, reason, error: 'free text hunter2' })) as never).intent(payload)
    expect(await refuse(403, 'org_disabled')).toEqual({ kind: 'refused', reason: 'org_disabled' })
    expect(await refuse(409, 'meeting_objected')).toEqual({ kind: 'refused', reason: 'meeting_objected' })
    expect(await refuse(400, 'made_up_reason')).toEqual({ kind: 'refused', reason: 'invalid' })
    expect(await refuse(503)).toEqual({ kind: 'refused', reason: 'unavailable' })
  })

  it('404 on status is gone; transport errors, junk, oversize and bad shapes are unavailable', async () => {
    expect(await client((async () => reply(404, { ok: false })) as never).status('claim-0001-abcd')).toEqual({
      kind: 'gone'
    })
    expect(
      await client((async () => {
        throw new Error('offline hunter2')
      }) as never).status('claim-0001-abcd')
    ).toEqual({ kind: 'unavailable' })
    expect(await client((async () => reply(200, 'not json')) as never).status('claim-0001-abcd')).toEqual({
      kind: 'unavailable'
    })
    expect(
      await client((async () => reply(200, { ok: true, role: 'boss' })) as never).status('claim-0001-abcd')
    ).toEqual({ kind: 'unavailable' })
    expect(
      await client((async () => reply(200, { ok: true }, { 'content-length': '999999' })) as never).status(
        'claim-0001-abcd'
      )
    ).toEqual({ kind: 'unavailable' })
    expect(await client((async () => reply(200, 'x'.repeat(20_000))) as never).status('claim-0001-abcd')).toEqual({
      kind: 'unavailable'
    })
  })

  it('withdraw and delete post only the claim id', async () => {
    const fetchImpl = vi.fn(async () => reply(200, { ok: true }))
    const c = client(fetchImpl as never)
    expect(await c.withdraw('claim-0001-abcd')).toEqual({ kind: 'ok', data: { ok: true } })
    expect(await c.deleteMeeting('claim-0001-abcd')).toEqual({ kind: 'ok', data: { ok: true } })
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([u]) => u)).toEqual([
      'https://operator.test/v1/meetings/withdraw',
      'https://operator.test/v1/meetings/objection'
    ])
    for (const [, init] of calls) expect(JSON.parse(String(init.body))).toEqual({ claimId: 'claim-0001-abcd' })
  })

  it('T-13: a 403 identity_unverified from the Operator maps to the typed refusal on intent, status and packages', async () => {
    const fetchImpl = vi.fn(async () => reply(403, { ok: false, reason: 'identity_unverified' }))
    const c = client(fetchImpl as never)
    expect(await c.intent(payload)).toEqual({ kind: 'refused', reason: 'identity_unverified' })
    expect(await c.status('claim-0001-abcd')).toEqual({ kind: 'refused', reason: 'identity_unverified' })
    expect(await c.listPackages()).toEqual({ kind: 'refused', reason: 'identity_unverified' })
  })
})
