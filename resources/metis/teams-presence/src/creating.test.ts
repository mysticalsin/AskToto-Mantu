import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { meetingKey } from './audit'
import { HANGUP_RETRY_MS } from './contract'
import worker from './index'
import {
  CALL_ID,
  INSTALL_ID,
  NOW_MS,
  ORIGIN,
  OTHER_OID,
  THREAD,
  callCreates,
  callDeletes,
  createTestEnv,
  graphCallbackClaims,
  joinBody,
  jsonResponse,
  meetingRecord,
  muteCalls,
  postCallback,
  postJoin,
  postLeave,
  captureAuditLines,
  recorded,
  resetHarness,
  setFetchRules,
  signJwt,
  signedPresenceToken,
  syntheticGuid,
  type TestEnv
} from './testing/support'

const OTHER_CALL = 'other-call-2'
const LOST_CALL = 'lost-call-3'

function callNotice(id: string, state: string): unknown {
  return { value: [{ resourceData: { id, state } }] }
}

function isCallCreate(call: { url: string; method: string }): boolean {
  if (call.method !== 'POST') return false
  try {
    return new URL(call.url).pathname === '/v1.0/communications/calls'
  } catch {
    return false
  }
}

function isInstall(call: { url: string; method: string }): boolean {
  if (call.method !== 'POST') return false
  try {
    return new URL(call.url).pathname.endsWith('/installedApps')
  } catch {
    return false
  }
}

const LIVE = new Set(['joining', 'in_call', 'in_lobby', 'creating'])
const SETTLED = new Set(['announced', 'done', 'failed', 'joining', 'in_call', 'in_lobby', 'creating'])

function appUninstalls(): number {
  return recorded().filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/')).length
}

async function joinWhileCreate(
  env: TestEnv,
  notice: unknown,
  settle: Response | 'abort'
): Promise<{ response: Response; deletesWhileOpen: number }> {
  const key = (await meetingKey(THREAD)).full
  const callbackToken = await signJwt(graphCallbackClaims())
  let deletesWhileOpen = -1
  setFetchRules([async call => {
    if (!isCallCreate(call)) return null
    await postCallback(env, callbackToken, notice, key)
    deletesWhileOpen = callDeletes().length
    if (settle === 'abort') throw new Error('response lost')
    return settle
  }])
  const response = await postJoin(env, joinBody(), await signedPresenceToken())
  return { response, deletesWhileOpen }
}

describe('callback while the call is being created', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps the call when established arrives before create returns', async () => {
    const env = createTestEnv()
    const opened = await joinWhileCreate(env, callNotice(CALL_ID, 'established'), jsonResponse(201, { id: CALL_ID }))
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(202)
    expect(await opened.response.json()).toEqual({ state: 'joining' })
    expect(callDeletes()).toHaveLength(0)
    expect(appUninstalls()).toBe(0)
    expect(muteCalls()).toHaveLength(1)
    const stored = await meetingRecord(env)
    expect(stored?.callId).toBe(CALL_ID)
    // Plan 3.3 stores a muted established call as in_call.
    expect(stored?.phase).toBe('in_call')
  })

  it('applies the later established notice when both arrive before create returns', async () => {
    const env = createTestEnv()
    const key = (await meetingKey(THREAD)).full
    const token = await signJwt(graphCallbackClaims())
    let deletesWhileOpen = -1
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      await postCallback(env, token, callNotice(CALL_ID, 'establishing'), key)
      await postCallback(env, token, callNotice(CALL_ID, 'established'), key)
      deletesWhileOpen = callDeletes().length
      return jsonResponse(201, { id: CALL_ID })
    }])
    const logs = captureAuditLines()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(deletesWhileOpen).toBe(0)
    expect(response.status).toBe(202)
    expect(callDeletes()).toHaveLength(0)
    expect(muteCalls()).toHaveLength(1)
    expect((await meetingRecord(env))?.phase).toBe('in_call')
    const blob = logs.join('\n')
    expect(blob).not.toContain(THREAD)
    expect(blob).not.toContain(CALL_ID)
    expect(blob).not.toContain('recording this call')
  })

  it('parks in the lobby when establishing arrives before create returns', async () => {
    const env = createTestEnv()
    const opened = await joinWhileCreate(env, callNotice(CALL_ID, 'establishing'), jsonResponse(201, { id: CALL_ID }))
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(202)
    expect(callDeletes()).toHaveLength(0)
    expect(muteCalls()).toHaveLength(0)
    const stored = await meetingRecord(env)
    expect(stored?.callId).toBe(CALL_ID)
    expect(stored?.phase).toBe('in_lobby')
  })

  it('does not join when the call terminates before create returns', async () => {
    const env = createTestEnv()
    const opened = await joinWhileCreate(env, callNotice(CALL_ID, 'terminated'), jsonResponse(201, { id: CALL_ID }))
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(200)
    expect(await opened.response.json()).toEqual({ state: 'announced' })
    expect(callDeletes()).toHaveLength(0)
    expect(muteCalls()).toHaveLength(0)
    expect((await meetingRecord(env))?.phase).toBe('done')
    expect((await meetingRecord(env))?.hungUp).toBe(true)
  })

  it('deletes once when the callback arrives and create then aborts', async () => {
    const env = createTestEnv()
    const notice = callNotice(LOST_CALL, 'established')
    const opened = await joinWhileCreate(env, notice, 'abort')
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(200)
    expect(await opened.response.json()).toEqual({ state: 'announced' })
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${LOST_CALL}`)
    expect(muteCalls()).toHaveLength(0)
    expect((await meetingRecord(env))?.phase).toBe('done')
    const before = recorded().length
    const key = (await meetingKey(THREAD)).full
    const again = await postCallback(env, await signJwt(graphCallbackClaims()), notice, key)
    expect(again.status).toBe(200)
    expect(callDeletes(recorded().slice(before))).toHaveLength(0)
  })

  it('deletes once when the callback arrives and create then returns an error', async () => {
    const env = createTestEnv()
    const opened = await joinWhileCreate(
      env,
      callNotice(LOST_CALL, 'established'),
      jsonResponse(500, { error: 'down' })
    )
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(200)
    expect(await opened.response.json()).toEqual({ state: 'announced' })
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${LOST_CALL}`)
    expect((await meetingRecord(env))?.phase).toBe('done')
  })

  it('drops a second id after create returns and keeps the matching call', async () => {
    const env = createTestEnv()
    const notice = {
      value: [
        { resourceData: { id: CALL_ID, state: 'established' } },
        { resourceData: { id: OTHER_CALL, state: 'established' } }
      ]
    }
    const opened = await joinWhileCreate(env, notice, jsonResponse(201, { id: CALL_ID }))
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(202)
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${OTHER_CALL}`)
    expect(deletes.some(call => call.url.includes(`/communications/calls/${CALL_ID}`))).toBe(false)
    const stored = await meetingRecord(env)
    expect(stored?.callId).toBe(CALL_ID)
    expect(stored?.phase).toBe('in_call')
  })

  it('hangs up only the unknown id when the callback and create disagree', async () => {
    const env = createTestEnv()
    const opened = await joinWhileCreate(env, callNotice(OTHER_CALL, 'established'), jsonResponse(201, { id: CALL_ID }))
    expect(opened.deletesWhileOpen).toBe(0)
    expect(opened.response.status).toBe(202)
    expect(await opened.response.json()).toEqual({ state: 'joining' })
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${OTHER_CALL}`)
    expect(deletes.some(call => call.url.includes(`/communications/calls/${CALL_ID}`))).toBe(false)
    expect(muteCalls()).toHaveLength(0)
    expect(appUninstalls()).toBe(0)
    const stored = await meetingRecord(env)
    expect(stored?.phase).toBe('joining')
    expect(stored?.callId).toBe(CALL_ID)
  })

  it('retries a refused hangup of the unknown id and keeps the created call', async () => {
    const env = createTestEnv()
    const key = (await meetingKey(THREAD)).full
    const token = await signJwt(graphCallbackClaims())
    let unknownDeletes = 0
    setFetchRules([async call => {
      if (isCallCreate(call)) {
        await postCallback(env, token, callNotice(OTHER_CALL, 'established'), key)
        return jsonResponse(201, { id: CALL_ID })
      }
      if (call.method === 'DELETE' && call.url.includes(OTHER_CALL)) {
        unknownDeletes += 1
        if (unknownDeletes === 1) return jsonResponse(503, { error: 'busy' })
      }
      return null
    }])
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(202)
    expect(unknownDeletes).toBe(1)
    expect((await meetingRecord(env))?.callId).toBe(CALL_ID)
    expect((await meetingRecord(env))?.phase).toBe('joining')
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + HANGUP_RETRY_MS)
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HANGUP_RETRY_MS)
    await env.alarm(key)
    expect(unknownDeletes).toBe(2)
    expect((await meetingRecord(env))?.callId).toBe(CALL_ID)
    expect((await meetingRecord(env))?.phase).toBe('joining')
    expect(callDeletes().some(call => call.url.endsWith(`/communications/calls/${CALL_ID}`))).toBe(false)
  })

  it('hangs up when the switch turns off before create returns', async () => {
    const env = createTestEnv()
    const key = (await meetingKey(THREAD)).full
    const token = await signJwt(graphCallbackClaims())
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      await postCallback(env, token, callNotice(CALL_ID, 'established'), key)
      env.PRESENCE_ENABLED = 'off'
      return jsonResponse(201, { id: CALL_ID })
    }])
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ state: 'disabled' })
    expect(callDeletes()).toHaveLength(1)
    expect(callDeletes()[0]?.url).toContain(`/communications/calls/${CALL_ID}`)
    expect(muteCalls()).toHaveLength(0)
    const stored = await meetingRecord(env)
    expect(stored?.phase).toBe('done')
    expect(stored?.hungUp).toBe(true)
  })
})

describe('cancel an in-flight join', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('deletes a call when the joiner leaves while create is open', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    let creates = 0
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      creates += 1
      if (creates > 1) return null
      const left = await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(51) }, token)
      expect(left.status).toBe(200)
      expect(await left.json()).toEqual({ state: 'not_joined' })
      return jsonResponse(201, { id: CALL_ID })
    }])
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${CALL_ID}`)
    expect(muteCalls()).toHaveLength(0)
    expect(LIVE.has(String((await meetingRecord(env))?.phase))).toBe(false)
    const again = await postJoin(env, joinBody(THREAD, syntheticGuid(52)), token)
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ state: 'already' })
    expect(callDeletes()).toHaveLength(1)
    const before = recorded().length
    const key = (await meetingKey(THREAD)).full
    const replay = await postCallback(env, await signJwt(graphCallbackClaims()), callNotice(CALL_ID, 'terminated'), key)
    expect(replay.status).toBe(200)
    expect(callDeletes(recorded().slice(before))).toHaveLength(0)
  })

  it('drops the memo and the call when the joiner leaves during install', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    let installs = 0
    setFetchRules([async call => {
      if (!isInstall(call)) return null
      installs += 1
      if (installs > 1) return null
      await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(53) }, token)
      return jsonResponse(201, { id: INSTALL_ID })
    }])
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ state: 'unavailable' })
    expect(recorded().some(call => call.url.includes('/activities'))).toBe(false)
    expect(callCreates()).toHaveLength(0)
    expect(SETTLED.has(String((await meetingRecord(env))?.phase))).toBe(false)
    const again = await postJoin(env, joinBody(THREAD, syntheticGuid(54)), token)
    expect(again.status).toBe(202)
    expect(await again.json()).toEqual({ state: 'joining' })
    expect(callCreates()).toHaveLength(1)
  })

  it('does not let a different user cancel an in-flight join', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const other = await signedPresenceToken({ oid: OTHER_OID })
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      const left = await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(55) }, other)
      expect(left.status).toBe(200)
      expect(await left.json()).toEqual({ state: 'not_joined' })
      return jsonResponse(201, { id: CALL_ID })
    }])
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ state: 'joining' })
    expect(callDeletes()).toHaveLength(0)
    const stored = await meetingRecord(env)
    expect(stored?.callId).toBe(CALL_ID)
    expect(stored?.phase).toBe('joining')
  })

  it('deletes the call when the join request is aborted during create', async () => {
    const env = createTestEnv()
    const controller = new AbortController()
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      controller.abort()
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const stored = await meetingRecord(env)
        if (stored?.leaveRequested === true) break
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      return jsonResponse(201, { id: CALL_ID })
    }])
    const token = await signedPresenceToken()
    const request = new Request(`${ORIGIN}/v1/presence/join`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify(joinBody()),
      signal: controller.signal
    })
    try {
      await worker.fetch(request, env)
    } catch {
      // The caller already gave up. The bot still has to leave.
    }
    const deletes = callDeletes()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]?.url).toContain(`/communications/calls/${CALL_ID}`)
    expect(muteCalls()).toHaveLength(0)
    expect(LIVE.has(String((await meetingRecord(env))?.phase))).toBe(false)
  })

  it('does not create a call when the joiner leaves after the memo', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    let lookups = 0
    setFetchRules([async call => {
      if (call.method !== 'GET' || !call.url.includes('/onlineMeetings')) return null
      lookups += 1
      if (lookups > 1) return null
      await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(57) }, token)
      return null
    }])
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    expect(callCreates()).toHaveLength(0)
    expect(muteCalls()).toHaveLength(0)
    expect(LIVE.has(String((await meetingRecord(env))?.phase))).toBe(false)
    const again = await postJoin(env, joinBody(THREAD, syntheticGuid(58)), token)
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ state: 'already' })
    expect(callCreates()).toHaveLength(0)
  })

  it('does not start a join that is already aborted', async () => {
    const env = createTestEnv()
    const controller = new AbortController()
    controller.abort()
    const token = await signedPresenceToken()
    const request = new Request(`${ORIGIN}/v1/presence/join`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify(joinBody()),
      signal: controller.signal
    })
    const response = await worker.fetch(request, env)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ state: 'unavailable' })
    expect(callCreates()).toHaveLength(0)
    expect(recorded().some(call => call.url.includes('/activities'))).toBe(false)
    expect(recorded().some(call => call.method === 'POST' && call.url.includes('/installedApps'))).toBe(false)
  })

  it('keeps a leave that arrives before a buffered callback from being overwritten', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const key = (await meetingKey(THREAD)).full
    const callback = await signJwt(graphCallbackClaims())
    setFetchRules([async call => {
      if (!isCallCreate(call)) return null
      await postLeave(env, { threadId: THREAD, requestId: syntheticGuid(56) }, token)
      await postCallback(env, callback, callNotice(CALL_ID, 'established'), key)
      return jsonResponse(201, { id: CALL_ID })
    }])
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    expect(callDeletes()).toHaveLength(1)
    expect(muteCalls()).toHaveLength(0)
    expect(LIVE.has(String((await meetingRecord(env))?.phase))).toBe(false)
  })
})
