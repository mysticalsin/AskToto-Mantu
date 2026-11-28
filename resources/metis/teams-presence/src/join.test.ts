import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from './index'
import { HANGUP_RETRY_MS, PRESENCE_MEMO_TEXT, TERMINAL_HOLD_MS } from './contract'
import { meetingKey } from './audit'
import {
  JOIN_URL,
  NOW_MS,
  ORGANIZER,
  ORIGIN,
  PERSON,
  REQUEST_ID,
  SECRET,
  TENANT,
  THREAD,
  syntheticGuid,
  callCreates,
  createTestEnv,
  happyJoin,
  joinBody,
  jsonResponse,
  meetingRecord,
  postJoin,
  recorded,
  resetHarness,
  setFetchRules,
  signedPresenceToken
} from './testing/support'
import { JOIN_LIMIT, JOIN_WINDOW_MS } from './contract'

function operationOrder(list = recorded()): string[] {
  const labels: string[] = []
  for (const call of list) {
    let pathname = ''
    try {
      pathname = new URL(call.url).pathname
    } catch {
      continue
    }
    if (call.method === 'POST' && pathname.includes('/installedApps')) labels.push('install')
    else if (call.method === 'POST' && pathname.includes('/activities')) labels.push('memo')
    else if (call.method === 'GET' && pathname.includes('/onlineMeetings')) labels.push('lookup')
    else if (call.method === 'POST' && pathname === '/v1.0/communications/calls') labels.push('call')
  }
  return labels
}

describe('POST /v1/presence/join', () => {
  beforeEach(async () => {
    await resetHarness()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns 403 not_member when Graph refuses the chat read', async () => {
    setFetchRules([call => {
      const path = new URL(call.url).pathname
      if (call.method === 'GET' && path.includes('/chats/') && !path.includes('installedApps')) {
        return jsonResponse(403, { error: { code: 'notFound' } })
      }
      return null
    }])
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const response = await postJoin(env, joinBody(), token)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ state: 'refused', reason: 'not_member' })
    expect(operationOrder()).not.toContain('install')
    expect(callCreates()).toHaveLength(0)
  })

  it('installs, posts the memo, looks up the meeting, creates the call, and answers 202 joining', async () => {
    const env = createTestEnv()
    const { response } = await happyJoin(env)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ state: 'joining' })
    expect(operationOrder()).toEqual(['install', 'memo', 'lookup', 'call'])
    const member = recorded().find(call => {
      const path = new URL(call.url).pathname
      return call.method === 'GET' && path.includes('/chats/') && !path.includes('installedApps')
    })
    const installAt = recorded().findIndex(call => call.url.includes('/installedApps') && call.method === 'POST')
    const memberAt = recorded().indexOf(member!)
    expect(memberAt).toBeGreaterThanOrEqual(0)
    expect(memberAt).toBeLessThan(installAt)
    const created = callCreates()
    expect(created).toHaveLength(1)
    const body = JSON.parse(created[0].body) as {
      requestedModalities: string[]
      mediaConfig: Record<string, string>
      chatInfo: { threadId: string; messageId: string }
      meetingInfo: { '@odata.type': string; organizer: { user: { id: string } } }
      tenantId: string
      callbackUri: string
    }
    expect(body.requestedModalities).toEqual(['audio'])
    expect(body.mediaConfig).toEqual({ '@odata.type': '#microsoft.graph.serviceHostedMediaConfig' })
    expect(JSON.stringify(body)).not.toContain('appHostedMediaConfig')
    expect(body.chatInfo.threadId).toBe(THREAD)
    expect(body.meetingInfo['@odata.type']).toBe('#microsoft.graph.organizerMeetingInfo')
    expect(body.tenantId).toBe(TENANT)
    const { full } = await meetingKey(THREAD)
    expect(body.callbackUri).toBe(`${ORIGIN}/v1/presence/callback?k=${full}`)
    const install = recorded().find(call => call.method === 'POST' && call.url.includes('/installedApps'))
    const installed = JSON.parse(install?.body ?? '{}') as {
      consentedPermissionSet?: { resourceSpecificPermissions?: { permissionValue: string; permissionType: string }[] }
    }
    expect(installed.consentedPermissionSet?.resourceSpecificPermissions).toEqual([
      { permissionValue: 'Calls.JoinGroupCalls.Chat', permissionType: 'Application' }
    ])
    const forms = recorded()
      .filter(call => call.url.includes('/oauth2/v2.0/token'))
      .map(call => new URLSearchParams(call.body))
    const obo = 'https://graph.microsoft.com/Chat.ReadBasic https://graph.microsoft.com/OnlineMeetings.Read'
    const graphScope = 'https://graph.microsoft.com/.default'
    const botScope = 'https://api.botframework.com/.default'
    const uses = (grant: string, scope: string) => forms.some(form => {
      return form.get('grant_type') === grant && form.get('scope') === scope
    })
    const oboPosted = forms.some(form => {
      return form.get('requested_token_use') === 'on_behalf_of' && form.get('scope') === obo
    })
    expect(oboPosted).toBe(true)
    expect(uses('client_credentials', graphScope)).toBe(true)
    expect(uses('client_credentials', botScope)).toBe(true)
    const memo = recorded().find(call => call.url.includes('/activities'))
    const memoBody = JSON.parse(memo!.body) as { text: string; attachments: { contentType: string }[] }
    expect(memoBody.text).toBe(PRESENCE_MEMO_TEXT)
    expect(memoBody.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive')
    expect(JSON.stringify(memoBody)).toContain('data:image/png;base64,')
    expect(JSON.stringify(memoBody)).not.toContain(PERSON)
  })

  it('returns 200 already for a second join of the same thread and does not call Graph', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const first = await postJoin(env, joinBody(), token)
    expect(first.status).toBe(202)
    const before = recorded().length
    const secondBody = joinBody(THREAD, syntheticGuid(38))
    const second = await postJoin(env, secondBody, token)
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ state: 'already' })
    const extra = recorded().slice(before)
    expect(extra.filter(call => call.url.includes('graph.microsoft.com'))).toEqual([])
    expect(extra.filter(call => call.url.includes('/activities'))).toEqual([])
  })

  it('treats an install 409 as already installed and still joins', async () => {
    setFetchRules([call => {
      if (call.method === 'POST' && call.url.includes('/installedApps')) return jsonResponse(409, {})
      return null
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ state: 'joining' })
    expect(callCreates()).toHaveLength(1)
    expect(recorded().some(call => call.method === 'GET' && call.url.includes('/installedApps'))).toBe(true)
  })

  it('returns 503 unavailable when the memo fails and does not create a call', async () => {
    setFetchRules([call => {
      if (call.url.includes('/activities')) return jsonResponse(500, { error: 'down' })
      return null
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ state: 'unavailable' })
    expect(callCreates()).toHaveLength(0)
    const removed = recorded().filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(removed).toHaveLength(1)
  })

  it('sends the memo as text alone when the card is refused', async () => {
    let posts = 0
    setFetchRules([call => {
      if (!call.url.includes('/activities')) return null
      posts += 1
      if (posts === 1) return jsonResponse(400, { error: 'card refused' })
      return jsonResponse(201, { id: 'activity-text' })
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(202)
    const memos = recorded().filter(call => call.url.includes('/activities'))
    expect(memos).toHaveLength(2)
    const retry = JSON.parse(memos[1].body) as { text?: string; attachments?: unknown }
    expect(retry.text).toBe(PRESENCE_MEMO_TEXT)
    expect(retry.attachments).toBeUndefined()
    expect(callCreates()).toHaveLength(1)
  })

  it('returns 200 announced when the memo is posted and the call is not created', async () => {
    setFetchRules([call => {
      if (call.method === 'POST' && new URL(call.url).pathname === '/v1.0/communications/calls') {
        return jsonResponse(500, { error: 'calls down' })
      }
      return null
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    expect(recorded().some(call => call.url.includes('/activities'))).toBe(true)
    const removed = recorded().filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(removed).toHaveLength(1)
  })

  it('returns 503 disabled and makes no outbound call when the switch is off', async () => {
    const env = createTestEnv({ PRESENCE_ENABLED: 'off' })
    let read = false
    const stream = new ReadableStream({
      pull(controller) {
        read = true
        controller.enqueue(new TextEncoder().encode('{}'))
        controller.close()
      }
    })
    const response = await envFetchDisabled(env, stream)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ state: 'disabled' })
    expect(recorded()).toEqual([])
    expect(read).toBe(false)
    expect(SECRET).not.toBe('')
  })

  it('returns 429 when one oid joins more than 30 times in an hour', async () => {
    const env = createTestEnv()
    const token = await signedPresenceToken()
    for (let index = 0; index < JOIN_LIMIT; index += 1) {
      const threadId = `19:meeting_fictitious_${index}@thread.v2`
      const requestId = syntheticGuid(40 + index)
      const response = await postJoin(env, { threadId, joinWebUrl: JOIN_URL, requestId }, token)
      expect(response.status, `join ${index}`).toBe(202)
    }
    const before = recorded().length
    const limited = await postJoin(
      env,
      {
        threadId: '19:meeting_fictitious_limited@thread.v2',
        joinWebUrl: JOIN_URL,
        requestId: REQUEST_ID
      },
      token
    )
    expect(limited.status).toBe(429)
    expect(await limited.json()).toEqual({ state: 'rate_limited' })
    expect(recorded().slice(before).filter(call => call.url.includes('graph.microsoft.com'))).toEqual([])
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + JOIN_WINDOW_MS)
    const again = await postJoin(
      env,
      {
        threadId: '19:meeting_fictitious_after_window@thread.v2',
        joinWebUrl: JOIN_URL,
        requestId: syntheticGuid(70)
      },
      token
    )
    expect(again.status).toBe(202)
  })

  it('returns 409 busy when a join for that meeting is already in progress', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    setFetchRules([call => {
      const path = new URL(call.url).pathname
      if (call.method === 'GET' && path.includes('/chats/') && !path.includes('installedApps')) {
        return gate.then(() => jsonResponse(200, { id: 'chat' }))
      }
      return null
    }])
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const first = postJoin(env, joinBody(), token)
    await vi.waitUntil(() => recorded().some(call => call.method === 'GET' && call.url.includes('/chats/')))
    const second = await postJoin(env, joinBody(), token)
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ state: 'busy' })
    release()
    const finished = await first
    expect(finished.status).toBe(202)
  })

  it('does not create a call when the meeting thread does not match the chat', async () => {
    setFetchRules([call => {
      if (call.method === 'GET' && call.url.includes('/onlineMeetings')) {
        return jsonResponse(200, {
          value: [
            {
              chatInfo: { threadId: '19:meeting_other@thread.v2', messageId: '0' },
              participants: { organizer: { identity: { user: { id: ORGANIZER } } } }
            }
          ]
        })
      }
      return null
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'announced' })
    expect(callCreates()).toHaveLength(0)
  })

  it('retries a refused uninstall on the next join', async () => {
    setFetchRules([call => {
      if (call.url.includes('/activities')) return jsonResponse(500, { error: 'down' })
      if (call.method === 'DELETE' && call.url.includes('/installedApps/')) return jsonResponse(500, { error: 'down' })
      return null
    }])
    const env = createTestEnv()
    const token = await signedPresenceToken()
    const failed = await postJoin(env, joinBody(), token)
    expect(failed.status).toBe(503)
    const before = recorded().length
    setFetchRules([])
    const again = await postJoin(env, joinBody(THREAD, syntheticGuid(71)), token)
    expect(again.status).toBe(202)
    const removed = recorded().slice(before).filter(call => {
      return call.method === 'DELETE' && call.url.includes('/installedApps/')
    })
    expect(removed).toHaveLength(1)
  })

  it('retries a refused uninstall while the meeting stays announced', async () => {
    setFetchRules([call => {
      if (call.method === 'POST' && new URL(call.url).pathname === '/v1.0/communications/calls') {
        return jsonResponse(500, { error: 'calls down' })
      }
      if (call.method === 'DELETE' && call.url.includes('/installedApps/')) return jsonResponse(500, { error: 'down' })
      return null
    }])
    const env = createTestEnv()
    const response = await postJoin(env, joinBody(), await signedPresenceToken())
    expect(response.status).toBe(200)
    const key = (await meetingKey(THREAD)).full
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + HANGUP_RETRY_MS)
    setFetchRules([])
    vi.spyOn(Date, 'now').mockReturnValue(NOW_MS + HANGUP_RETRY_MS)
    await env.alarm(key)
    const removed = recorded().filter(call => call.method === 'DELETE' && call.url.includes('/installedApps/'))
    expect(removed).toHaveLength(2)
    expect((await meetingRecord(env))?.phase).toBe('announced')
    expect(await env.storageFor(key).getAlarm()).toBe(NOW_MS + TERMINAL_HOLD_MS)
  })
})

function envFetchDisabled(env: ReturnType<typeof createTestEnv>, stream: ReadableStream): Promise<Response> {
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half'
  }
  return worker.fetch(new Request(`${ORIGIN}/v1/presence/join`, init), env)
}
