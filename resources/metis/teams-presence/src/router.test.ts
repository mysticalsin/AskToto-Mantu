import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from './index'
import { BODY_CAP_BYTES, joinBodySchema, leaveBodySchema } from './contract'
import {
  JOIN_URL,
  ORIGIN,
  OTHER_TENANT,
  REQUEST_ID,
  THREAD,
  createTestEnv,
  joinBody,
  postJoin,
  presenceClaims,
  recorded,
  resetHarness,
  signJwt,
  signedPresenceToken
} from './testing/support'

describe('router', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers health with no auth and no outbound call', async () => {
    const env = createTestEnv()
    const response = await worker.fetch(new Request(`${ORIGIN}/v1/presence/health`), env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, enabled: true })
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(recorded()).toEqual([])
    env.PRESENCE_ENABLED = 'off'
    const disabled = await worker.fetch(new Request(`${ORIGIN}/v1/presence/health`), env)
    expect(await disabled.json()).toEqual({ ok: true, enabled: false })
  })

  it('returns 404 for an unknown path and 405 for the wrong method', async () => {
    const env = createTestEnv()
    const missing = await worker.fetch(new Request(`${ORIGIN}/v1/presence/nope`), env)
    expect(missing.status).toBe(404)
    const wrong = await worker.fetch(new Request(`${ORIGIN}/v1/presence/join`), env)
    expect(wrong.status).toBe(405)
    const healthPost = await worker.fetch(new Request(`${ORIGIN}/v1/presence/health`, { method: 'POST' }), env)
    expect(healthPost.status).toBe(405)
    expect(recorded()).toEqual([])
  })

  it('rejects a body over 16 KB and a non-JSON content type', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const oversized = JSON.stringify({ ...joinBody(), pad: 'x'.repeat(BODY_CAP_BYTES) })
    expect(oversized.length).toBeGreaterThan(BODY_CAP_BYTES)
    const tooBig = await worker.fetch(
      new Request(`${ORIGIN}/v1/presence/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: oversized
      }),
      env
    )
    expect(tooBig.status).toBe(413)
    const text = await worker.fetch(
      new Request(`${ORIGIN}/v1/presence/join`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', authorization: `Bearer ${token}` },
        body: '{}'
      }),
      env
    )
    expect(text.status).toBe(415)
    const patch = await worker.fetch(
      new Request(`${ORIGIN}/v1/presence/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json-patch+json', authorization: `Bearer ${token}` },
        body: '{}'
      }),
      env
    )
    expect(patch.status).toBe(415)
    expect(recorded().filter(call => call.url.includes('graph.microsoft.com'))).toEqual([])
  })

  it('rejects an extra field, a bad thread id, and a non-Teams join URL', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const extra = await postJoin(env, { ...joinBody(), title: 'standup' }, token)
    expect(extra.status).toBe(400)
    const thread = await postJoin(env, { ...joinBody(), threadId: 'not-a-thread' }, token)
    expect(thread.status).toBe(400)
    const url = await postJoin(env, { ...joinBody(), joinWebUrl: 'http://teams.microsoft.com/l/meetup-join/x' }, token)
    expect(url.status).toBe(400)
    const foreign = await postJoin(env, { ...joinBody(), joinWebUrl: 'https://evil.example/join' }, token)
    expect(foreign.status).toBe(400)
    expect(recorded().filter(call => call.url.includes('graph.microsoft.com'))).toEqual([])
  })

  it('accepts teams.live.com in the join schema and rejects unknown states', () => {
    const live = joinBodySchema.safeParse({
      threadId: THREAD,
      joinWebUrl: 'https://teams.live.com/meet/fictitious',
      requestId: REQUEST_ID
    })
    expect(live.success).toBe(true)
    const skype = joinBodySchema.safeParse({
      threadId: '19:meeting_fictitious@thread.skype',
      joinWebUrl: JOIN_URL,
      requestId: REQUEST_ID
    })
    expect(skype.success).toBe(true)
    const tacv2 = joinBodySchema.safeParse({
      threadId: '19:meeting_fictitious@thread.tacv2',
      joinWebUrl: JOIN_URL,
      requestId: REQUEST_ID
    })
    expect(tacv2.success).toBe(true)
    expect(leaveBodySchema.safeParse({ threadId: THREAD, requestId: REQUEST_ID, extra: 1 }).success).toBe(false)
  })

  it('returns 401 for a join with no bearer token and 403 for a bad scope', async () => {
    const env = createTestEnv()
    const missing = await postJoin(env, joinBody())
    expect(missing.status).toBe(401)
    const token = await signJwt(presenceClaims({ scp: 'User.Read' }))
    const scope = await postJoin(env, joinBody(), token)
    expect(scope.status).toBe(403)
    expect(await scope.json()).toEqual({ state: 'refused', reason: 'scope' })
    const tenantToken = await signJwt(
      presenceClaims({
        tid: OTHER_TENANT,
        iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0`
      })
    )
    const tenant = await postJoin(env, joinBody(), tenantToken)
    expect(tenant.status).toBe(403)
    expect(await tenant.json()).toEqual({ state: 'refused', reason: 'tenant' })
  })
})
