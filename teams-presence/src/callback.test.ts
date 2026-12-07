import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { meetingKey } from './audit'
import { HANGUP_RETRY_MS, HARD_CAP_MS, LOBBY_WAIT_MS, PRESENCE_MEMO_TEXT, TERMINAL_HOLD_MS } from './contract'
import {
  APP_ID,
  CALL_ID,
  DEVICE_A,
  DEVICE_B,
  MEETING_RECORD_KEY,
  NOW_MS,
  OTHER_OID,
  OTHER_TENANT,
  PERSON,
  THREAD,
  syntheticGuid,
  callCreates,
  callDeletes,
  createTestEnv,
  graphCallbackClaims,
  happyJoin,
  joinBody,
  meetingRecord,
  muteCalls,
  postCallback,
  postJoin,
  postLeave,
  postMessages,
  jsonResponse,
  captureAuditLines,
  recorded,
  resetHarness,
  setFetchRules,
  signJwt,
  signedPresenceToken
} from './testing/support'

describe('callbacks, alarms, and leave', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not seal a meeting that never got a call', async () => {
    setFetchRules([call => {
      if (call.url.includes('/activities')) return jsonResponse(500, { error: 'down' })
      return null
    }])
    const env = createTestEnv()
    const failed = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(failed.status).toBe(503)
    const key = await meetingKey(THREAD)
    const notice = {
      value: [{ resourceData: { state: 'terminated', id: CALL_ID, resultInfo: { code: 5001 } } }]
    }
    const response = await postCallback(env, await signJwt(graphCallbackClaims()), notice, key.full)
    expect(response.status).toBe(200)
    expect((await meetingRecord(env))?.phase).toBe('idle')
    setFetchRules([])
    const again = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(again.status).toBe(202)
    const left = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(30) },
      await signedPresenceToken()
    )
    expect(left.status).toBe(200)
    const removed = recorded().filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(removed.length).toBeGreaterThanOrEqual(2)
  })

  it('rejects an unauthenticated callback before the body is read', async () => {
    const env = createTestEnv()
    let read = false
    const stream = new ReadableStream({
      pull(controller) {
        read = true
        controller.enqueue(new TextEncoder().encode('{"value":[]}'))
        controller.close()
      }
    })
    const response = await postCallback(env, null, null, 'a'.repeat(64), stream)
    expect(response.status).toBe(401)
    expect(read).toBe(false)
    expect(recorded()).toEqual([])
  })

  it('rejects a callback token from a tenant that is not allowed', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const before = recorded().length
    const token = await signJwt(
      graphCallbackClaims({ tid: OTHER_TENANT })
    )
    const response = await postCallback(env, token, notification('established'), joined.full)
    expect(response.status).toBe(401)
    expect(muteCalls(recorded().slice(before))).toHaveLength(0)
  })

  it('mutes once when the call is established even if the callback token has no tid', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const before = recorded().length
    const claims = graphCallbackClaims()
    delete claims.tid
    const token = await signJwt(claims)
    const response = await postCallback(env, token, notification('established'), joined.full)
    expect(response.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(1)
  })

  it('mutes once when the call is established', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    expect(joined.response.status).toBe(202)
    const before = recorded().length
    const token = await signJwt(graphCallbackClaims())
    const response = await postCallback(env, token, notification('established'), joined.full)
    expect(response.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(1)
    const again = await postCallback(env, token, notification('established'), joined.full)
    expect(again.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(1)
    const stored = await meetingRecord(env)
    expect(stored?.phase).toBe('in_call')
    expect(stored?.muted).toBe(true)
  })

  it('moves to done on terminated, keeps the terminal record, and deletes it after 12 hours', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const logs = captureAuditLines()
    const token = await signJwt(graphCallbackClaims())
    const response = await postCallback(
      env,
      token,
      {
        value: [
          {
            resource: `/communications/calls/${CALL_ID}`,
            resourceData: {
              id: CALL_ID,
              state: 'terminated',
              resultInfo: { code: 5001, message: 'should-not-log', subcode: 5001 }
            }
          }
        ]
      },
      joined.full
    )
    expect(response.status).toBe(200)
    const stored = await env.storageFor(joined.full).get<Record<string, unknown>>(MEETING_RECORD_KEY)
    expect(stored?.phase).toBe('done')
    expect(stored?.joinWebUrl).toBeNull()
    expect(await env.storageFor(joined.full).getAlarm()).toBe(NOW_MS + TERMINAL_HOLD_MS)
    expect(logs.join('\n')).not.toContain('should-not-log')
    expect(logs.join('\n')).toContain('"code":5001')
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + TERMINAL_HOLD_MS)
    await env.alarm(joined.full)
    expect(await env.storageFor(joined.full).get(MEETING_RECORD_KEY)).toBeUndefined()
  })

  it('deletes the call when the lobby wait of 5 minutes elapses', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const token = await signJwt(graphCallbackClaims())
    await postCallback(env, token, notification('establishing'), joined.full)
    const stored = await meetingRecord(env)
    expect(stored?.phase).toBe('in_lobby')
    expect(await env.storageFor(joined.full).getAlarm()).toBe(NOW_MS + LOBBY_WAIT_MS)
    const before = recorded().length
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + LOBBY_WAIT_MS)
    await env.alarm(joined.full)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('deletes the call when the 4 hour hard cap elapses', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const token = await signJwt(graphCallbackClaims())
    await postCallback(env, token, notification('established'), joined.full)
    expect(await env.storageFor(joined.full).getAlarm()).toBe(NOW_MS + HARD_CAP_MS)
    const before = recorded().length
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HARD_CAP_MS)
    await env.alarm(joined.full)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('does not report left when the hangup is refused, and the next leave retries', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const callback = await signJwt(graphCallbackClaims())
    await postCallback(env, callback, notification('established'), joined.full)
    setFetchRules([call => {
      if (call.method === 'DELETE' && call.url.includes('/communications/calls/')) return jsonResponse(500, {})
      return null
    }])
    const presence = await signedPresenceToken()
    const before = recorded().length
    const first = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(30) },
      presence
    )
    expect(first.status).toBe(503)
    expect(await first.json()).toEqual({ state: 'unavailable' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.hungUp).toBe(false)
    setFetchRules([])
    const second = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(31) },
      presence
    )
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ state: 'left' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(2)
  })

  it('does not mute a call that is already leaving', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const callback = await signJwt(graphCallbackClaims())
    await postCallback(env, callback, notification('established'), joined.full)
    setFetchRules([call => {
      if (call.method === 'DELETE' && call.url.includes('/communications/calls/')) return jsonResponse(500, {})
      return null
    }])
    await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(32) },
      await signedPresenceToken()
    )
    setFetchRules([])
    const before = recorded().length
    const again = await postCallback(env, callback, notification('established'), joined.full)
    expect(again.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(0)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('retries a refused hangup when its alarm fires', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    await postCallback(env, await signJwt(graphCallbackClaims()), notification('established'), joined.full)
    setFetchRules([call => {
      if (call.method === 'DELETE' && call.url.includes('/communications/calls/')) return jsonResponse(500, {})
      return null
    }])
    const presence = await signedPresenceToken()
    const refused = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(33) },
      presence
    )
    expect(refused.status).toBe(503)
    expect(await env.storageFor(joined.full).getAlarm()).toBe(NOW_MS + HANGUP_RETRY_MS)
    setFetchRules([])
    const before = recorded().length
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HANGUP_RETRY_MS)
    await env.alarm(joined.full)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('leaves once and treats a second leave as not joined', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const token = await signJwt(graphCallbackClaims())
    await postCallback(env, token, notification('established'), joined.full)
    const before = recorded().length
    const presence = await signedPresenceToken()
    const first = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(34) },
      presence
    )
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ state: 'left' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    const removed = recorded()
      .slice(before)
      .filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(removed).toHaveLength(1)
    const second = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(35) },
      presence
    )
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ state: 'not_joined' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
  })

  it('returns not_joined when the meeting was never joined', async () => {
    const env = createTestEnv()
    const presence = await signedPresenceToken()
    const response = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(36) },
      presence
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'not_joined' })
    expect(callDeletes()).toHaveLength(0)
  })

  it('hangs up a live call on the next callback when the switch is off', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    env.PRESENCE_ENABLED = 'off'
    const before = recorded().length
    const token = await signJwt(graphCallbackClaims())
    const response = await postCallback(env, token, notification('established'), joined.full)
    expect(response.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(0)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
  })

  it('records a validated serviceUrl and drops every other activity unread', async () => {
    const env = createTestEnv()
    const serviceUrl = 'https://smba.trafficmanager.net/amer/'
    const bot = await signJwt({
      aud: APP_ID,
      iss: 'https://api.botframework.com',
      serviceUrl,
      nbf: Math.floor(NOW_MS / 1000) - 10,
      exp: Math.floor(NOW_MS / 1000) + 3600
    })
    const logs = captureAuditLines()
    const ignored = await postMessages(env, bot, {
      type: 'message',
      text: 'fictitious-phrase-01',
      serviceUrl,
      conversation: { id: THREAD },
      from: { name: PERSON }
    })
    expect(ignored.status).toBe(200)
    expect(logs.join('\n')).not.toContain('fictitious-phrase-01')
    expect(logs.join('\n')).not.toContain(PERSON)
    const saved = await postMessages(env, bot, {
      type: 'conversationUpdate',
      serviceUrl,
      conversation: { id: THREAD },
      membersAdded: [{ name: PERSON }]
    })
    expect(saved.status).toBe(200)
    const presence = await signedPresenceToken()
    const joined = await postJoin(env, joinBody(), presence)
    expect(joined.status).toBe(202)
    const memo = recorded().find(call => call.url.includes('/activities'))
    expect(memo?.url.startsWith(`${serviceUrl}v3/conversations/`)).toBe(true)
    expect(JSON.parse(memo!.body).text).toBe(PRESENCE_MEMO_TEXT)
  })

  it('does not fetch a serviceUrl that is not on the Teams host', async () => {
    const env = createTestEnv()
    const evil = 'https://evil.example/hook'
    const bot = await signJwt({
      aud: APP_ID,
      iss: 'https://api.botframework.com',
      serviceUrl: evil,
      nbf: Math.floor(NOW_MS / 1000) - 10,
      exp: Math.floor(NOW_MS / 1000) + 3600
    })
    const response = await postMessages(env, bot, {
      type: 'conversationUpdate',
      serviceUrl: evil,
      conversation: { id: THREAD }
    })
    expect(response.status).toBe(200)
    await postJoin(env, joinBody(), await signedPresenceToken())
    expect(recorded().some(call => call.url.includes('evil.example'))).toBe(false)
    const memo = recorded().find(call => call.url.includes('/activities'))
    expect(memo?.url.startsWith('https://smba.trafficmanager.net/teams/')).toBe(true)
  })

  it('does not uninstall when the uninstall flag is off', async () => {
    const env = createTestEnv({ PRESENCE_UNINSTALL: 'off' })
    const joined = await happyJoin(env)
    const token = await signJwt(graphCallbackClaims())
    await postCallback(env, token, notification('established'), joined.full)
    const before = recorded().length
    const presence = await signedPresenceToken()
    await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(37) }, presence)
    const uninstalls = recorded()
      .slice(before)
      .filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(uninstalls).toHaveLength(0)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
  })

  it('hangs up an orphan when call create loses its response', async () => {
    const env = createTestEnv()
    let mid: Record<string, unknown> | undefined
    let midAlarm: number | null = null
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      const key = (await meetingKey(THREAD)).full
      mid = await env.storageFor(key).get(MEETING_RECORD_KEY)
      midAlarm = await env.storageFor(key).getAlarm()
      throw new Error('response lost')
    }])
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    expect(mid?.phase).toBe('creating')
    expect(mid?.callId).toBeNull()
    expect(mid?.hardCapAt).toBe(NOW_MS + HARD_CAP_MS)
    expect(midAlarm).toBe(NOW_MS + HARD_CAP_MS)
    const logs = captureAuditLines()
    const retry = await postJoin(
      env,
      joinBody(THREAD, syntheticGuid(38)),
      await signedPresenceToken()
    )
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual({ state: 'already' })
    expect(callCreates()).toHaveLength(1)
    const orphanId = 'orphan-call-9'
    const key = (await meetingKey(THREAD)).full
    const before = recorded().length
    const token = await signJwt(graphCallbackClaims())
    const notice = {
      value: [{ resourceData: { id: orphanId, state: 'established' } }]
    }
    const callback = await postCallback(env, token, notice, key)
    expect(callback.status).toBe(200)
    const deletes = recorded().slice(before).filter(call => call.method === 'DELETE')
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${orphanId}`)
    expect(muteCalls(recorded().slice(before))).toHaveLength(0)
    expect((await meetingRecord(env))?.phase).toBe('done')
    const again = await postCallback(env, token, notice, key)
    expect(again.status).toBe(200)
    expect(recorded().slice(before).filter(call => call.method === 'DELETE')).toHaveLength(1)
    const blob = logs.join('\n')
    expect(blob).toContain('"evt":"orphan"')
    expect(blob).not.toContain(THREAD)
    expect(blob).not.toContain(orphanId)
  })

  it('cleans an unconfirmed call when the hard cap elapses and no callback arrived', async () => {
    const env = createTestEnv()
    setFetchRules([call => {
      if (isCallCreate(call)) throw new Error('response lost')
      return null
    }])
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(200)
    const key = (await meetingKey(THREAD)).full
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + HARD_CAP_MS)
    const before = recorded().length
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HARD_CAP_MS)
    await env.alarm(key)
    expect(recorded().slice(before).filter(call => call.method === 'DELETE' && call.url.includes('/calls/'))).toEqual(
      []
    )
    expect((await meetingRecord(env))?.phase).toBe('done')
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + HARD_CAP_MS + TERMINAL_HOLD_MS)
  })

  it('hangs up if the signed callback arrives after the hard cap cleaned the slot', async () => {
    const env = createTestEnv()
    setFetchRules([call => {
      if (isCallCreate(call)) throw new Error('response lost')
      return null
    }])
    await postJoin(env, joinBody(), await signedPresenceToken())
    const key = (await meetingKey(THREAD)).full
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HARD_CAP_MS)
    await env.alarm(key)
    expect((await meetingRecord(env))?.phase).toBe('done')
    setFetchRules([])
    const before = recorded().length
    const orphanId = 'orphan-call-9'
    const atCap = Math.floor((NOW_MS + HARD_CAP_MS) / 1000)
    const token = await signJwt(graphCallbackClaims({ nbf: atCap - 10, exp: atCap + 3600 }))
    const notice = { value: [{ resourceData: { id: orphanId, state: 'established' } }] }
    const callback = await postCallback(env, token, notice, key)
    expect(callback.status).toBe(200)
    const deletes = recorded().slice(before).filter(call => call.method === 'DELETE')
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${orphanId}`)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('does not adopt a callback call id that is not a Graph id', async () => {
    const env = createTestEnv()
    setFetchRules([call => {
      if (isCallCreate(call)) throw new Error('response lost')
      return null
    }])
    await postJoin(env, joinBody(), await signedPresenceToken())
    const key = (await meetingKey(THREAD)).full
    const before = recorded().length
    const notice = { value: [{ resourceData: { id: 'https://evil.example/call', state: 'established' } }] }
    const callback = await postCallback(env, await signJwt(graphCallbackClaims()), notice, key)
    expect(callback.status).toBe(200)
    expect(recorded().slice(before).some(call => call.url.includes('evil.example'))).toBe(false)
    expect(callDeletes(recorded().slice(before))).toHaveLength(0)
    expect((await meetingRecord(env))?.phase).toBe('announced')
  })

  it('does not let a different user leave a meeting that was never joined', async () => {
    const env = createTestEnv()
    const other = OTHER_OID
    const response = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(39) },
      await signedPresenceToken({ oid: other })
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'not_joined' })
    expect(callDeletes()).toHaveLength(0)
  })

  it('refuses leave from a different signed-in user', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    const callback = await signJwt(graphCallbackClaims())
    await postCallback(env, callback, notification('established'), joined.full)
    const other = OTHER_OID
    const logs = captureAuditLines()
    const before = recorded().length
    const denied = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(41) },
      await signedPresenceToken({ oid: other })
    )
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ state: 'refused', reason: 'not_member' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(0)
    expect(logs.join('\n')).not.toContain(other)
    expect((await meetingRecord(env))?.phase).toBe('in_call')
    const allowed = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(42) },
      joined.token
    )
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ state: 'left' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
  })

  it('refuses leave from the same user on a different device', async () => {
    const env = createTestEnv()
    const deviceA = DEVICE_A
    const deviceB = DEVICE_B
    const owner = await signedPresenceToken({ deviceid: deviceA })
    const joined = await postJoin(env, joinBody(), owner)
    expect(joined.status).toBe(202)
    const full = (await meetingKey(THREAD)).full
    await postCallback(env, await signJwt(graphCallbackClaims()), notification('established'), full)
    const before = recorded().length
    const denied = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(43) },
      await signedPresenceToken({ deviceid: deviceB })
    )
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ state: 'refused', reason: 'not_member' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(0)
    const allowed = await postLeave(
      env,
      { threadId: THREAD, requestId: syntheticGuid(44) },
      owner
    )
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ state: 'left' })
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
  })

  it('drops a service URL 12 hours after the install notice when nobody joins', async () => {
    const env = createTestEnv()
    const serviceUrl = 'https://smba.trafficmanager.net/amer/'
    const bot = await signJwt({
      aud: APP_ID,
      iss: 'https://api.botframework.com',
      serviceUrl,
      nbf: Math.floor(NOW_MS / 1000) - 10,
      exp: Math.floor(NOW_MS / 1000) + 3600
    })
    const saved = await postMessages(env, bot, {
      type: 'conversationUpdate',
      serviceUrl,
      conversation: { id: THREAD }
    })
    expect(saved.status).toBe(200)
    const key = (await meetingKey(THREAD)).full
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + TERMINAL_HOLD_MS)
    const again = await postMessages(env, bot, {
      type: 'conversationUpdate',
      serviceUrl,
      conversation: { id: THREAD }
    })
    expect(again.status).toBe(200)
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + TERMINAL_HOLD_MS)
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + TERMINAL_HOLD_MS)
    await env.alarm(key)
    expect(await env.storageFor(key).get(MEETING_RECORD_KEY)).toBeUndefined()
  })

  it('keeps the service URL hold when a join is refused', async () => {
    const env = createTestEnv()
    const serviceUrl = 'https://smba.trafficmanager.net/amer/'
    const bot = await signJwt({
      aud: APP_ID,
      iss: 'https://api.botframework.com',
      serviceUrl,
      nbf: Math.floor(NOW_MS / 1000) - 10,
      exp: Math.floor(NOW_MS / 1000) + 3600
    })
    const saved = await postMessages(env, bot, {
      type: 'conversationUpdate',
      serviceUrl,
      conversation: { id: THREAD }
    })
    expect(saved.status).toBe(200)
    setFetchRules([call => {
      const path = new URL(call.url).pathname
      if (call.method === 'GET' && path.includes('/chats/') && !path.includes('installedApps')) {
        return jsonResponse(403, { error: { code: 'notFound' } })
      }
      return null
    }])
    const refused = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(refused.status).toBe(403)
    const key = (await meetingKey(THREAD)).full
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + TERMINAL_HOLD_MS)
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + TERMINAL_HOLD_MS)
    await env.alarm(key)
    expect(await env.storageFor(key).get(MEETING_RECORD_KEY)).toBeUndefined()
  })

  it('hangs up on the 60 second alarm when mute never succeeds', async () => {
    const env = createTestEnv()
    const joined = await happyJoin(env)
    setFetchRules([call => {
      if (call.method === 'POST' && call.url.includes('/mute')) return jsonResponse(500, {})
      return null
    }])
    const before = recorded().length
    const callback = await postCallback(
      env,
      await signJwt(graphCallbackClaims()),
      notification('established'),
      joined.full
    )
    expect(callback.status).toBe(200)
    expect(muteCalls(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('joining')
    expect(await env.storageFor(joined.full).getAlarm()).toBe(NOW_MS + HANGUP_RETRY_MS)
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HANGUP_RETRY_MS)
    await env.alarm(joined.full)
    expect(callDeletes(recorded().slice(before))).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('done')
    expect((await meetingRecord(env))?.hungUp).toBe(true)
  })
})

function isCallCreate(call: { url: string; method: string }): boolean {
  if (call.method !== 'POST') return false
  try {
    return new URL(call.url).pathname === '/v1.0/communications/calls'
  } catch {
    return false
  }
}

function notification(state: string): unknown {
  return {
    value: [
      {
        resource: `/communications/calls/${CALL_ID}`,
        resourceData: { id: CALL_ID, state }
      }
    ]
  }
}
