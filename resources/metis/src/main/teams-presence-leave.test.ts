import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({
  getGraphToken: vi.fn(async () => null)
}))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { readModuleSource } from '../test-helpers/module-source'
import { tellTeamsMeetingChat, type TeamsNoticeDeps } from './teams-meeting-notice'
import { setPresenceHeld } from './teams-presence-claim'
import {
  TEAMS_PRESENCE_SESSION_FILE,
  createTeamsPresenceLeave,
  installTeamsPresenceQuit,
  leaveBefore,
  type PresenceLeaveIo,
  type TeamsPresenceLeave,
  type TeamsPresenceLeaveDeps
} from './teams-presence-leave'

const THREAD = '19:meetingabc123@thread.v2'
const OTHER = '19:meetingdef456@thread.v2'
const JOIN = 'https://teams.microsoft.com/l/meetup-join/19%3Ameetingabc123%40thread.v2/0'
const OTHER_JOIN = 'https://teams.live.com/l/meetup-join/19%3Ameetingdef456%40thread.v2/0'
const REQUEST = '11111111-1111-4111-8111-111111111111'
const NEXT_REQUEST = '22222222-2222-4222-8222-222222222222'
const BASE = 'https://presence.example.test/service'
const SCOPE = 'api://presence.example.test/Presence.Join'
const TOKEN = 'presence-token'
const DIR = '/tmp/fixture-presence'

interface Call {
  url: string
  method: string
  authorization: string
  body: string
  redirect: string
}

interface Harness {
  presence: TeamsPresenceLeave
  calls: Call[]
  io: PresenceLeaveIo & { files: Map<string, string> }
  audit: ReturnType<typeof vi.fn>
  releaseJoin: () => void
  releaseToken: () => void
  releaseMeeting: () => void
  releaseLeave: () => void
  holdJoin: () => void
  holdToken: () => void
  holdMeeting: () => void
  holdLeave: () => void
  setMeeting: (meeting: { threadId: string; joinWebUrl: string } | null) => void
  setConfig: (config: { url: string; scope: string; noticeOn: boolean }) => void
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function memoryIo(): PresenceLeaveIo & { files: Map<string, string> } {
  const files = new Map<string, string>()
  return {
    files,
    read: async (path) => (files.has(path) ? files.get(path) ?? null : null),
    write: async (path, text) => {
      files.set(path, text)
    },
    remove: async (path) => {
      files.delete(path)
    }
  }
}

function harness(options?: { boundMs?: number }): Harness {
  const calls: Call[] = []
  const io = memoryIo()
  const audit = vi.fn()
  let meeting: { threadId: string; joinWebUrl: string } | null = { threadId: THREAD, joinWebUrl: JOIN }
  let config = { url: BASE, scope: SCOPE, noticeOn: true }
  let joinGate: Promise<void> = Promise.resolve()
  let openJoin: (() => void) | null = null
  let tokenGate: Promise<void> = Promise.resolve()
  let openToken: (() => void) | null = null
  let meetingGate: Promise<void> = Promise.resolve()
  let openMeeting: (() => void) | null = null
  let leaveGate: Promise<void> = Promise.resolve()
  let openLeave: (() => void) | null = null
  let requestIds = [REQUEST, NEXT_REQUEST]
  const deps: TeamsPresenceLeaveDeps = {
    dir: () => DIR,
    config: () => config,
    getToken: async () => {
      await tokenGate
      return TOKEN
    },
    fetch: async (url, init) => {
      const headers = init?.headers ?? {}
      const authorization = typeof headers.Authorization === 'string' ? headers.Authorization : ''
      calls.push({
        url,
        method: init?.method ?? 'GET',
        authorization,
        body: typeof init?.body === 'string' ? init.body : '',
        redirect: init?.redirect ?? ''
      })
      if (url.endsWith('/v1/presence/join')) {
        await joinGate
        return json(200, { state: 'announced' })
      }
      await leaveGate
      return json(200, { state: 'left' })
    },
    meeting: async () => {
      await meetingGate
      return meeting
    },
    randomId: () => requestIds.shift() ?? REQUEST,
    audit: () => {
      audit.mock.calls.push([])
    },
    io,
    boundMs: options?.boundMs ?? 1500
  }
  return {
    presence: createTeamsPresenceLeave(deps),
    calls,
    io,
    audit,
    releaseJoin: () => {
      openJoin?.()
      openJoin = null
    },
    releaseToken: () => {
      openToken?.()
      openToken = null
    },
    holdJoin: () => {
      joinGate = new Promise((resolve) => {
        openJoin = resolve
      })
    },
    holdToken: () => {
      tokenGate = new Promise((resolve) => {
        openToken = resolve
      })
    },
    releaseMeeting: () => {
      openMeeting?.()
      openMeeting = null
      meetingGate = Promise.resolve()
    },
    releaseLeave: () => {
      openLeave?.()
      openLeave = null
      leaveGate = Promise.resolve()
    },
    holdMeeting: () => {
      meetingGate = new Promise((resolve) => {
        openMeeting = resolve
      })
    },
    holdLeave: () => {
      leaveGate = new Promise((resolve) => {
        openLeave = resolve
      })
    },
    setMeeting: (next) => {
      meeting = next
    },
    setConfig: (next) => {
      config = next
    }
  }
}

const leaves = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/leave'))
const joins = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/join'))

async function joined(box: Harness): Promise<void> {
  box.presence.beginJoin()
  await box.presence.heldThisListen()
}

function sessionPath(): string {
  return `${DIR}/${TEAMS_PRESENCE_SESSION_FILE}`
}

function after(ms: number, signal: AbortSignal | undefined, body: unknown): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(json(200, body)), ms)
    const stop = (): void => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')) }
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

function live(io: PresenceLeaveIo, calls: Call[], parts: Partial<TeamsPresenceLeaveDeps> = {}): TeamsPresenceLeave {
  return createTeamsPresenceLeave({
    dir: () => DIR,
    config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
    getToken: parts.getToken ?? (async () => TOKEN),
    fetch: async (url, init) => {
      calls.push({
        url, method: init?.method ?? '', authorization: String(init?.headers?.Authorization ?? ''),
        body: typeof init?.body === 'string' ? init.body : '', redirect: init?.redirect ?? ''
      })
      if (parts.fetch) return parts.fetch(url, init)
      return json(200, { state: url.endsWith('/v1/presence/join') ? 'announced' : 'left' })
    },
    meeting: parts.meeting ?? (async () => ({ threadId: THREAD, joinWebUrl: JOIN })),
    randomId: () => REQUEST,
    audit: () => undefined,
    io
  })
}

afterEach(() => {
  setPresenceHeld(null)
})

describe('Teams presence leave', () => {
  it('leaves once when listening stops after an accepted join', async () => {
    const box = harness()
    await joined(box)
    await box.presence.leaveForStop()
    await box.presence.leaveForStop()
    expect(leaves(box.calls)).toHaveLength(1)
    const leave = leaves(box.calls)[0]
    expect(leave.url).toBe(`${BASE}/v1/presence/leave`)
    expect(leave.method).toBe('POST')
    expect(leave.authorization).toBe(`Bearer ${TOKEN}`)
    expect(leave.redirect).toBe('error')
    expect(JSON.parse(leave.body)).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(Object.keys(JSON.parse(leave.body) as object)).toEqual(['threadId', 'requestId'])
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.io.files.has(sessionPath())).toBe(false)
    expect(box.audit.mock.calls[0]).toEqual([])
  })

  it('does not leave or fetch a token when listening never joined', async () => {
    const box = harness()
    await box.presence.leaveForStop()
    expect(box.calls).toEqual([])
    expect(box.audit).not.toHaveBeenCalled()
  })

  it('leaves once if stop arrives while the join response is still in flight', async () => {
    const box = harness()
    box.holdJoin()
    box.presence.beginJoin()
    const leaving = box.presence.leaveForStop()
    const pending = await Promise.race([
      leaving.then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 40))
    ])
    expect(pending).toBe('pending')
    expect(leaves(box.calls)).toEqual([])
    box.releaseJoin()
    await leaving
    expect(leaves(box.calls)).toHaveLength(1)
    expect(box.io.files.has(sessionPath())).toBe(false)
  })

  it('does not post a stale leave after the same meeting is joined again', async () => {
    const box = harness()
    await joined(box)
    box.holdToken()
    const leaving = box.presence.leaveForStop()
    box.setMeeting({ threadId: THREAD, joinWebUrl: JOIN })
    box.presence.beginJoin()
    await new Promise((resolve) => setTimeout(resolve, 0))
    box.releaseToken()
    await leaving
    await box.presence.heldThisListen()
    expect(leaves(box.calls)).toEqual([])
    expect(joins(box.calls)).toHaveLength(2)
  })

  it('still leaves the previous meeting when the next join is a different thread', async () => {
    const box = harness()
    await joined(box)
    box.holdToken()
    const leaving = box.presence.leaveForStop()
    box.setMeeting({ threadId: OTHER, joinWebUrl: OTHER_JOIN })
    box.presence.beginJoin()
    await new Promise((resolve) => setTimeout(resolve, 0))
    box.releaseToken()
    await leaving
    await box.presence.heldThisListen()
    expect(leaves(box.calls).map((call) => JSON.parse(call.body))).toEqual([
      { threadId: THREAD, requestId: REQUEST }
    ])
  })

  it('stays quiet when the url or scope is empty, http, or has userinfo', async () => {
    for (const config of [
      { url: '', scope: SCOPE, noticeOn: true },
      { url: BASE, scope: '', noticeOn: true },
      { url: 'http://presence.example.test/service', scope: SCOPE, noticeOn: true },
      { url: 'https://user:secret@presence.example.test/service', scope: SCOPE, noticeOn: true },
      { url: 'not a url', scope: SCOPE, noticeOn: true }
    ]) {
      const box = harness()
      box.setConfig(config)
      box.presence.beginJoin()
      await box.presence.heldThisListen()
      await box.presence.leaveForStop()
      expect(box.calls).toEqual([])
    }
  })

  it('does not join when the notice is off, and still leaves a session already stored', async () => {
    const box = harness()
    box.setConfig({ url: BASE, scope: SCOPE, noticeOn: false })
    box.presence.beginJoin()
    await box.presence.heldThisListen()
    expect(joins(box.calls)).toEqual([])
    box.io.files.set(sessionPath(), JSON.stringify({ threadId: THREAD, requestId: REQUEST }))
    await box.presence.leaveStale()
    expect(leaves(box.calls)).toHaveLength(1)
  })

  it('keeps the session file when leave times out or the service is unavailable', async () => {
    const box = harness({ boundMs: 30 })
    await joined(box)
    box.calls.length = 0
    const depsFetch = box.calls
    void depsFetch
    box.presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: (url) =>
        url.endsWith('/v1/presence/join')
          ? Promise.resolve(json(200, { state: 'announced' }))
          : new Promise(() => undefined),
      meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
      randomId: () => REQUEST,
      audit: () => {
        box.audit.mock.calls.push([])
      },
      io: box.io,
      boundMs: 30
    })
    await box.presence.leaveStale()
    expect(box.io.files.has(sessionPath())).toBe(true)
  })

  it.each([
    [200, { state: 'left' }, false],
    [200, { state: 'not_joined' }, false],
    [403, { state: 'refused', reason: 'not_member' }, false],
    [500, { state: 'unavailable' }, true],
    [429, { state: 'rate_limited' }, true],
    [200, {}, true]
  ] as const)('status %s %j clears the file only when the service is finished (%s)', async (status, body, keep) => {
    const box = harness()
    await joined(box)
    const stored = box.io.files.get(sessionPath())
    box.calls.length = 0
    const next = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async () => json(status, body),
      meeting: async () => null,
      randomId: () => REQUEST,
      audit: vi.fn(),
      io: box.io,
      boundMs: 1500
    })
    await next.leaveStale()
    expect(box.io.files.has(sessionPath())).toBe(keep)
    if (keep) expect(box.io.files.get(sessionPath())).toBe(stored)
  })

  it('drops a malformed session file and does not call the service', async () => {
    const box = harness()
    box.io.files.set(sessionPath(), '{')
    await box.presence.leaveStale()
    box.io.files.set(sessionPath(), JSON.stringify({ threadId: 'bad', requestId: REQUEST, joinWebUrl: JOIN }))
    await box.presence.leaveStale()
    box.io.files.set(sessionPath(), JSON.stringify({ threadId: THREAD, requestId: 'not-a-uuid' }))
    await box.presence.leaveStale()
    expect(box.calls).toEqual([])
    expect(box.io.files.has(sessionPath())).toBe(false)
  })

  it('stores only the thread id and request id, under the configured directory', async () => {
    const box = harness()
    await joined(box)
    const raw = box.io.files.get(sessionPath()) ?? ''
    expect(JSON.parse(raw)).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(raw.includes(JOIN)).toBe(false)
    expect(raw.includes(TOKEN)).toBe(false)
    expect(sessionPath().endsWith(TEAMS_PRESENCE_SESSION_FILE)).toBe(true)
    expect(TEAMS_PRESENCE_SESSION_FILE.includes(THREAD)).toBe(false)
  })

  it('sends leave for a stale file on the next launch, then not again', async () => {
    const io = memoryIo()
    io.files.set(`${DIR}/${TEAMS_PRESENCE_SESSION_FILE}`, JSON.stringify({ threadId: THREAD, requestId: REQUEST }))
    const calls: Call[] = []
    const first = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async (url, init) => {
        calls.push({
          url,
          method: init?.method ?? '',
          authorization: String(init?.headers?.Authorization ?? ''),
          body: typeof init?.body === 'string' ? init.body : '',
          redirect: init?.redirect ?? ''
        })
        return json(200, { state: 'not_joined' })
      },
      meeting: async () => null,
      randomId: () => REQUEST,
      audit: vi.fn(),
      io,
      boundMs: 1500
    })
    await first.leaveStale()
    const second = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async () => json(200, { state: 'left' }),
      meeting: async () => null,
      randomId: () => REQUEST,
      audit: vi.fn(),
      io,
      boundMs: 1500
    })
    await second.leaveStale()
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].body)).toEqual({ threadId: THREAD, requestId: REQUEST })
  })

  it('keeps a stale file when the url is not configured yet', async () => {
    const box = harness()
    box.io.files.set(sessionPath(), JSON.stringify({ threadId: THREAD, requestId: REQUEST }))
    box.setConfig({ url: '', scope: '', noticeOn: true })
    await box.presence.leaveStale()
    expect(box.calls).toEqual([])
    expect(box.io.files.has(sessionPath())).toBe(true)
  })

  it('resolves sign-out while the token never arrives, and still drops the session after', async () => {
    const box = harness({ boundMs: 40 })
    await joined(box)
    box.holdToken()
    let dropped = false
    const status = await Promise.race([
      leaveBefore(box.presence, () => {
        dropped = true
      }).then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 300))
    ])
    expect(status).toBe('done')
    expect(dropped).toBe(true)
  })

  it('does not join or leave when the calendar lookup throws or is empty', async () => {
    const box = harness()
    box.setMeeting(null)
    box.presence.beginJoin()
    await box.presence.heldThisListen()
    expect(box.calls).toEqual([])
    const throwing = harness()
    throwing.presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async () => json(200, { state: 'announced' }),
      meeting: async () => {
        throw new Error('calendar-down')
      },
      randomId: () => REQUEST,
      audit: vi.fn(),
      io: throwing.io,
      boundMs: 1500
    })
    throwing.presence.beginJoin()
    await expect(throwing.presence.heldThisListen()).resolves.toBe(false)
    expect(throwing.io.files.size).toBe(0)
  })

  it('does not remember a refused join, and joins with only the three contract fields', async () => {
    const box = harness()
    box.presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async (_url, init) => {
        box.calls.push({
          url: _url,
          method: init?.method ?? '',
          authorization: String(init?.headers?.Authorization ?? ''),
          body: typeof init?.body === 'string' ? init.body : '',
          redirect: init?.redirect ?? ''
        })
        return json(503, { state: 'disabled' })
      },
      meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
      randomId: () => REQUEST,
      audit: () => {
        box.audit.mock.calls.push([])
      },
      io: box.io,
      boundMs: 1500
    })
    box.presence.beginJoin()
    await box.presence.heldThisListen()
    await box.presence.leaveForStop()
    expect(leaves(box.calls)).toEqual([])
    const join = joins(box.calls)[0]
    expect(JSON.parse(join.body)).toEqual({ threadId: THREAD, joinWebUrl: JOIN, requestId: REQUEST })
    expect(Object.keys(JSON.parse(join.body) as object)).toEqual(['threadId', 'joinWebUrl', 'requestId'])
    expect(join.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('skips the chat card when this listen already joined', async () => {
    setPresenceHeld(async () => true)
    const fetch = vi.fn()
    const deps: TeamsNoticeDeps = {
      now: () => Date.parse('2026-11-29T15:00:00Z'),
      getToken: async () => TOKEN,
      fetch,
      log: () => undefined,
      notify: () => undefined
    }
    await expect(tellTeamsMeetingChat(true, deps)).resolves.toBe('no-teams-meeting')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the call when the replacement listen is the same meeting', async () => {
    const box = harness()
    box.holdJoin()
    box.presence.beginJoin()
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.holdMeeting()
    box.presence.beginJoin()
    box.releaseJoin()
    await new Promise((resolve) => setTimeout(resolve, 0))
    box.releaseMeeting()
    await box.presence.heldThisListen()
    expect(leaves(box.calls)).toEqual([])
    expect(joins(box.calls)).toHaveLength(2)
  })

  it('leaves a join that was accepted after a different meeting already replaced it', async () => {
    const box = harness()
    box.holdJoin()
    box.presence.beginJoin()
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.holdMeeting()
    box.setMeeting({ threadId: OTHER, joinWebUrl: OTHER_JOIN })
    box.presence.beginJoin()
    box.releaseJoin()
    await new Promise((resolve) => setTimeout(resolve, 0))
    box.releaseMeeting()
    await box.presence.heldThisListen()
    expect(leaves(box.calls).map((call) => JSON.parse(call.body))).toEqual([
      { threadId: THREAD, requestId: REQUEST }
    ])
    expect(joins(box.calls)).toHaveLength(2)
  })

  it('leaves that accepted join when the next listen has the notice off', async () => {
    const box = harness()
    box.holdJoin()
    box.presence.beginJoin()
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.setConfig({ url: BASE, scope: SCOPE, noticeOn: false })
    box.presence.beginJoin()
    box.releaseJoin()
    await vi.waitFor(() => expect(leaves(box.calls)).toHaveLength(1))
    expect(JSON.parse(leaves(box.calls)[0].body)).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(joins(box.calls)).toHaveLength(1)
  })

  it('drops the listen when the calendar lookup never returns', async () => {
    const box = harness({ boundMs: 40 })
    box.holdMeeting()
    box.presence.beginJoin()
    await expect(box.presence.heldThisListen()).resolves.toBe(false)
    await vi.waitFor(() => expect(box.presence.hasExitWork()).toBe(false))
    expect(box.calls).toEqual([])
  })

  it('joins a calendar row that arrives after the quit wait and inside the lookup budget', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const row = { threadId: THREAD, joinWebUrl: JOIN }
    const presence = live(io, calls, {
      meeting: () => new Promise((resolve) => setTimeout(() => resolve(row), 2000))
    })
    presence.beginJoin()
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(joins(calls)).toHaveLength(1)
    const joinBody = JSON.parse(joins(calls)[0].body) as Record<string, unknown>
    expect(joinBody).toEqual({ ...row, requestId: REQUEST })
    expect(Object.keys(joinBody)).toEqual(['threadId', 'joinWebUrl', 'requestId'])
    await presence.leaveForStop()
    expect(leaves(calls)).toHaveLength(1)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(io.files.has(sessionPath())).toBe(false)
  })
  it('does not join when stop wins before the calendar lookup resolves', async () => {
    const calls: Call[] = []
    let release = (_row: { threadId: string; joinWebUrl: string }): void => undefined
    const presence = live(memoryIo(), calls, {
      meeting: () => new Promise((resolve) => { release = resolve })
    })
    presence.beginJoin()
    const leaving = presence.leaveForStop()
    setTimeout(() => release({ threadId: THREAD, joinWebUrl: JOIN }), 20)
    await leaving
    expect(joins(calls)).toEqual([])
  })
  it('holds the listen when the join is accepted after the quit wait', async () => {
    const io = memoryIo()
    const presence = live(io, [], {
      fetch: (_url, init) => after(2000, init?.signal, { state: 'announced' })
    })
    presence.beginJoin()
    await expect(presence.heldThisListen()).resolves.toBe(true)
    const stored = JSON.parse(io.files.get(sessionPath()) ?? '') as Record<string, unknown>
    expect(stored).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(Object.keys(stored)).toEqual(['threadId', 'requestId'])
  })
  it('does not post the chat card while the presence join is still in flight', async () => {
    const presence = live(memoryIo(), [], {
      fetch: (_url, init) => after(2000, init?.signal, { state: 'announced' })
    })
    const chatFetch = vi.fn(async () => json(200, { value: [] }))
    setPresenceHeld(() => presence.heldThisListen())
    presence.beginJoin()
    const outcome = tellTeamsMeetingChat(true, {
      now: () => Date.parse('2026-11-29T15:00:00Z'),
      getToken: async () => TOKEN,
      fetch: chatFetch,
      log: () => undefined
    })
    await expect(outcome).resolves.toBe('no-teams-meeting')
    expect(chatFetch).not.toHaveBeenCalled()
  })
  it('clears the file when leave answers after the quit wait', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = live(io, calls, {
      fetch: (url, init) =>
        url.endsWith('/v1/presence/join')
          ? Promise.resolve(json(200, { state: 'announced' }))
          : after(2000, init?.signal, { state: 'left' })
    })
    presence.beginJoin()
    await expect(presence.heldThisListen()).resolves.toBe(true)
    await presence.leaveForStop()
    expect(io.files.has(sessionPath())).toBe(false)
    expect(leaves(calls)[0].authorization).toBe(`Bearer ${TOKEN}`)
  })
  it('copies the bearer before sign-out drops it and still leaves an in-flight join', async () => {
    const calls: Call[] = []
    let dropped = false
    const presence = live(memoryIo(), calls, {
      getToken: async () => (dropped ? null : TOKEN),
      fetch: (url, init) =>
        url.endsWith('/v1/presence/join')
          ? after(2000, init?.signal, { state: 'announced' })
          : Promise.resolve(json(200, { state: 'left' }))
    })
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const raced = await Promise.race([
      leaveBefore(presence, () => { dropped = true }).then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 1800))
    ])
    expect(raced).toBe('done')
    expect(dropped).toBe(true)
    await vi.waitFor(() => expect(leaves(calls)).toHaveLength(1), { timeout: 2500 })
    expect(leaves(calls)[0].authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: THREAD, requestId: REQUEST })
  })
})

describe('Teams presence quit', () => {
  it('holds quit until leave finishes, and will-quit does not send a second leave', async () => {
    const box = harness()
    await joined(box)
    box.calls.length = 0
    const before: Array<(event: { defaultPrevented: boolean; preventDefault(): void }) => void> = []
    const will: Array<() => void> = []
    let quits = 0
    const app = {
      on(event: 'before-quit' | 'will-quit', listener: (...args: never[]) => void) {
        const beforeListener = listener as (event: { defaultPrevented: boolean; preventDefault(): void }) => void
        if (event === 'before-quit') before.push(beforeListener)
        else will.push(listener as () => void)
      },
      removeListener() {},
      quit() {
        quits += 1
      }
    }
    installTeamsPresenceQuit(app, box.presence)
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    before[0](event)
    await vi.waitFor(() => {
      expect(leaves(box.calls)).toHaveLength(1)
      expect(quits).toBe(1)
    })
    expect(event.defaultPrevented).toBe(true)
    will[0]()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(leaves(box.calls)).toHaveLength(1)
  })

  it('does not hold quit when there is nothing to leave', () => {
    const box = harness()
    const before: Array<(event: { defaultPrevented: boolean; preventDefault(): void }) => void> = []
    const app = {
      on(event: 'before-quit' | 'will-quit', listener: (...args: never[]) => void) {
        const beforeListener = listener as (event: { defaultPrevented: boolean; preventDefault(): void }) => void
        if (event === 'before-quit') before.push(beforeListener)
      },
      removeListener() {},
      quit() {}
    }
    installTeamsPresenceQuit(app, box.presence)
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    before[0](event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('does not arm quit again while the first leave is still in flight', async () => {
    const box = harness({ boundMs: 40 })
    await joined(box)
    box.holdLeave()
    const before: Array<(event: { defaultPrevented: boolean; preventDefault(): void }) => void> = []
    let quits = 0
    let secondPrevented = false
    const app = {
      on(event: 'before-quit' | 'will-quit', listener: (...args: never[]) => void) {
        const beforeListener = listener as (event: { defaultPrevented: boolean; preventDefault(): void }) => void
        if (event === 'before-quit') before.push(beforeListener)
      },
      removeListener() {},
      quit() {
        quits += 1
        if (quits !== 1) return
        const again = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true
            secondPrevented = true
          }
        }
        before[0](again)
      }
    }
    installTeamsPresenceQuit(app, box.presence)
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    before[0](event)
    await vi.waitFor(() => expect(quits).toBe(1))
    expect(event.defaultPrevented).toBe(true)
    expect(secondPrevented).toBe(false)
  })
})

describe('desktop wires leave on stop, quit, crash, and sign-out', () => {
  it('keeps the chat notice call and sends leave from each path', () => {
    const index = readModuleSource(__dirname, './index').text
    const notice = readModuleSource(__dirname, './teams-meeting-notice').text
    const leave = readModuleSource(__dirname, './teams-presence-leave').text
    expect(index).toContain('tellTeamsMeetingChat(s.teamsChatNotice)')
    expect(index).toContain('teamsPresenceLeave.beginJoin()')
    expect(index).toContain('void teamsPresenceLeave.leaveForStop()')
    expect(index).toContain('await leaveTeamsPresenceBefore(authSignOut)')
    expect(index).toContain('await teamsPresenceLeave.leaveForSignOut()')
    expect(index).toContain('teamsPresenceLeave.leaveStale()')
    expect(index).toContain('installTeamsPresenceLifecycle(app)')
    expect(notice).toContain('presenceHeldThisListen')
    expect(leave).not.toContain('/v1/presence/callback')
    expect(leave).not.toContain('/api/messages')
  })
})
