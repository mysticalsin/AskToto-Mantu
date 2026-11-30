import { describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({
  getGraphToken: vi.fn(async () => null)
}))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { setPresenceHeld } from './teams-presence-claim'
import { tellTeamsMeetingChat } from './teams-meeting-notice'
import {
  TEAMS_PRESENCE_SESSION_FILE,
  createTeamsPresenceLeave,
  type PresenceFetchInit,
  type PresenceLeaveIo,
  type TeamsPresenceLeave
} from './teams-presence-leave'

const THREAD = '19:meetingabc123@thread.v2'
const JOIN = 'https://teams.microsoft.com/l/meetup-join/19%3Ameetingabc123%40thread.v2/0'
const REQUEST = '11111111-1111-4111-8111-111111111111'
const OTHER_REQUEST = '33333333-3333-4333-8333-333333333333'
const BASE = 'https://presence.example.test/service'
const SCOPE = 'api://presence.example.test/Presence.Join'
const TOKEN = 'presence-token'
const DIR = '/tmp/fixture-presence'

interface Call {
  url: string
  body: string
  afterJoin: boolean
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

function sessionPath(): string {
  return `${DIR}/${TEAMS_PRESENCE_SESSION_FILE}`
}

function after(ms: number, signal: AbortSignal | undefined, body: unknown): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(json(200, body)), ms)
    const stop = (): void => {
      clearTimeout(timer)
      reject(new DOMException('aborted', 'AbortError'))
    }
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

/** Production clocks: boundMs is omitted, so quit and sign-out keep their real waits. */
function openPresence(
  io: PresenceLeaveIo,
  calls: Call[],
  fetchImpl: (url: string, init?: PresenceFetchInit) => Promise<Response>,
  joinSeen: { current: boolean },
  boundMs?: number
): TeamsPresenceLeave {
  return createTeamsPresenceLeave({
    dir: () => DIR,
    config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
    getToken: async () => TOKEN,
    fetch: async (url, init) => {
      calls.push({
        url,
        body: typeof init?.body === 'string' ? init.body : '',
        afterJoin: joinSeen.current
      })
      return fetchImpl(url, init)
    },
    meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
    randomId: () => REQUEST,
    audit: () => undefined,
    io,
    ...(boundMs === undefined ? {} : { boundMs })
  })
}

/** Join would announce later. A real fetch abort rejects on the signal first. */
function abortingJoin(
  announceMs: number
): (url: string, init?: PresenceFetchInit) => Promise<Response> {
  return (url, init) =>
    url.endsWith('/v1/presence/join')
      ? after(announceMs, init?.signal, { state: 'announced' })
      : Promise.resolve(json(200, { state: 'not_joined' }))
}

const leaves = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/leave'))
const joins = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/join'))

describe('Teams presence launch leave', () => {
  it('leaves a crashed session before listen joins while launch leave waits on the token', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const oldThread = '19:meetingoldthread01@thread.v2'
    const newThread = '19:meetingnewthread02@thread.v2'
    const oldRequest = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const newRequest = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const newJoin = 'https://teams.microsoft.com/l/meetup-join/19%3Ameetingnewthread02%40thread.v2/0'
    const seeded = JSON.stringify({ threadId: oldThread, requestId: oldRequest })
    io.files.set(sessionPath(), seeded)
    let releaseToken = (): void => undefined
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve
    })
    let tokenCalls = 0
    let meetings = 0
    let releaseMeeting = (): void => undefined
    const meetingGate = new Promise<void>((resolve) => {
      releaseMeeting = resolve
    })
    const presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => {
        tokenCalls += 1
        if (tokenCalls === 1) await tokenGate
        return TOKEN
      },
      fetch: async (url, init) => {
        calls.push({
          url,
          body: typeof init?.body === 'string' ? init.body : '',
          afterJoin: false
        })
        if (url.endsWith('/v1/presence/join')) return json(200, { state: 'announced' })
        return json(200, { state: 'left' })
      },
      meeting: async () => {
        meetings += 1
        await meetingGate
        return { threadId: newThread, joinWebUrl: newJoin }
      },
      randomId: () => newRequest,
      audit: () => undefined,
      io
    })
    const stale = presence.leaveStale()
    await vi.waitFor(() => expect(tokenCalls).toBe(1))
    presence.beginJoin()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(tokenCalls).toBe(1)
    expect(meetings).toBe(0)
    expect(calls).toEqual([])
    expect(io.files.get(sessionPath())).toBe(seeded)
    releaseToken()
    await vi.waitFor(() => expect(leaves(calls)).toHaveLength(1))
    expect(joins(calls)).toEqual([])
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: oldThread, requestId: oldRequest })
    expect(io.files.get(sessionPath()) ?? '').not.toContain(newRequest)
    releaseMeeting()
    await expect(presence.heldThisListen()).resolves.toBe(true)
    expect(joins(calls)).toHaveLength(1)
    const joinBody = JSON.parse(joins(calls)[0].body) as Record<string, unknown>
    expect(joinBody).toEqual({ threadId: newThread, joinWebUrl: newJoin, requestId: newRequest })
    expect(Object.keys(joinBody)).toEqual(['threadId', 'joinWebUrl', 'requestId'])
    expect(JSON.parse(io.files.get(sessionPath()) ?? 'null')).toEqual({
      threadId: newThread,
      requestId: newRequest
    })
    const leaveAt = calls.findIndex((call) => call.url.includes('/v1/presence/leave'))
    const joinAt = calls.findIndex((call) => call.url.includes('/v1/presence/join'))
    expect(joinAt).toBeGreaterThan(leaveAt)
    await stale
  })

  it('does not ask for a listen token until the pending launch leave bound', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const oldThread = '19:meetingoldthread01@thread.v2'
    const oldRequest = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    io.files.set(sessionPath(), JSON.stringify({ threadId: oldThread, requestId: oldRequest }))
    let releaseToken = (): void => undefined
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve
    })
    let tokenCalls = 0
    const presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => {
        tokenCalls += 1
        if (tokenCalls === 1) await tokenGate
        return TOKEN
      },
      fetch: async (url, init) => {
        calls.push({
          url,
          body: typeof init?.body === 'string' ? init.body : '',
          afterJoin: false
        })
        const state = url.endsWith('/v1/presence/join') ? 'announced' : 'left'
        return json(200, { state })
      },
      meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
      randomId: () => REQUEST,
      audit: () => undefined,
      io,
      boundMs: 400
    })
    void presence.leaveStale()
    await vi.waitFor(() => expect(tokenCalls).toBe(1))
    presence.beginJoin()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tokenCalls).toBe(1)
    expect(joins(calls)).toEqual([])
    expect(io.files.get(sessionPath())).toContain(oldRequest)
    releaseToken()
    await vi.waitFor(() => expect(leaves(calls)).toHaveLength(1))
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: oldThread, requestId: oldRequest })
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const leaveAt = calls.findIndex((call) => call.url.includes('/v1/presence/leave'))
    const joinAt = calls.findIndex((call) => call.url.includes('/v1/presence/join'))
    expect(joinAt).toBeGreaterThan(leaveAt)
    expect(JSON.parse(io.files.get(sessionPath()) ?? 'null')).toEqual({
      threadId: THREAD,
      requestId: REQUEST
    })
  })

  it('does not join when quit arrives while the launch leave waits on the token', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const oldThread = '19:meetingoldthread01@thread.v2'
    const oldRequest = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    io.files.set(sessionPath(), JSON.stringify({ threadId: oldThread, requestId: oldRequest }))
    let releaseToken = (): void => undefined
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve
    })
    let tokenCalls = 0
    const presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => {
        tokenCalls += 1
        if (tokenCalls === 1) await tokenGate
        return TOKEN
      },
      fetch: async (url, init) => {
        calls.push({
          url,
          body: typeof init?.body === 'string' ? init.body : '',
          afterJoin: false
        })
        const state = url.endsWith('/v1/presence/join') ? 'announced' : 'left'
        return json(200, { state })
      },
      meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
      randomId: () => REQUEST,
      audit: () => undefined,
      io
    })
    const stale = presence.leaveStale()
    await vi.waitFor(() => expect(tokenCalls).toBe(1))
    presence.beginJoin()
    const quitting = presence.leaveForQuit()
    releaseToken()
    await quitting
    await stale
    expect(joins(calls)).toEqual([])
    expect(leaves(calls)).toHaveLength(1)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: oldThread, requestId: oldRequest })
    expect(io.files.has(sessionPath())).toBe(false)
  })

  const OLD_THREAD = '19:meetingoldthread01@thread.v2'
  const OLD_REQUEST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const NEW_THREAD = '19:meetingnewthread02@thread.v2'
  const NEW_REQUEST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const NEW_JOIN = 'https://teams.microsoft.com/l/meetup-join/19%3Ameetingnewthread02%40thread.v2/0'

  /** Crashed session on disk, launch leave held on its token, Listen started behind it. */
  function crashedSession(leaveState: { status: number; state: string }) {
    const calls: Call[] = []
    const io = memoryIo()
    const seeded = JSON.stringify({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
    io.files.set(sessionPath(), seeded)
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let tokenCalls = 0
    const presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => {
        tokenCalls += 1
        if (tokenCalls === 1) await gate
        return TOKEN
      },
      fetch: async (url, init) => {
        calls.push({ url, body: typeof init?.body === 'string' ? init.body : '', afterJoin: false })
        if (url.endsWith('/v1/presence/join')) return json(200, { state: 'announced' })
        return json(leaveState.status, { state: leaveState.state })
      },
      meeting: async () => ({ threadId: NEW_THREAD, joinWebUrl: NEW_JOIN }),
      randomId: () => NEW_REQUEST,
      audit: () => undefined,
      io
    })
    return { calls, io, seeded, presence, release, tokenCalls: () => tokenCalls }
  }

  const cancels: Array<[string, (p: TeamsPresenceLeave) => Promise<void>]> = [
    ['leaveForStop (stop, lock, sleep, renderer crash)', (p) => p.leaveForStop()],
    ['leaveForSignOut', (p) => p.leaveForSignOut()]
  ]
  for (const [name, cancel] of cancels) {
    it(`does not join or post the chat card when ${name} arrives while the launch leave waits`, async () => {
      const t = crashedSession({ status: 200, state: 'left' })
      const notify = vi.fn()
      const chatUrls: string[] = []
      setPresenceHeld(() => t.presence.heldThisListen())
      const stale = t.presence.leaveStale()
      await vi.waitFor(() => expect(t.tokenCalls()).toBe(1))
      t.presence.beginJoin()
      const notice = tellTeamsMeetingChat(true, {
        now: () => Date.parse('2026-11-29T15:00:00Z'),
        getToken: async () => TOKEN,
        fetch: async (url) => {
          chatUrls.push(String(url))
          return json(200, { value: [] })
        },
        knownEvents: () => [
          {
            start: { dateTime: '2026-11-29T14:55:00' },
            end: { dateTime: '2026-11-29T15:30:00' },
            onlineMeeting: { joinUrl: NEW_JOIN }
          }
        ],
        notify,
        log: () => undefined
      })
      const cancelled = cancel(t.presence)
      t.release()
      await cancelled
      await stale
      await expect(notice).resolves.toBe('no-teams-meeting')
      await new Promise((resolve) => setTimeout(resolve, 30))
      setPresenceHeld(null)
      expect(joins(t.calls)).toEqual([])
      expect(leaves(t.calls)).toHaveLength(1)
      expect(JSON.parse(leaves(t.calls)[0].body)).toEqual({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
      expect(t.io.files.get(sessionPath()) ?? '').not.toContain(NEW_REQUEST)
      expect(notify).not.toHaveBeenCalled()
      expect(chatUrls.filter((url) => url.includes('/messages'))).toEqual([])
    })
  }

  it('keeps the crashed session file and joins nothing when the launch leave returns 500', async () => {
    const t = crashedSession({ status: 500, state: 'unavailable' })
    const stale = t.presence.leaveStale()
    await vi.waitFor(() => expect(t.tokenCalls()).toBe(1))
    t.presence.beginJoin()
    t.release()
    await stale
    await expect(t.presence.heldThisListen()).resolves.toBe(false)
    expect(leaves(t.calls)).toHaveLength(1)
    expect(JSON.parse(leaves(t.calls)[0].body)).toEqual({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
    expect(joins(t.calls)).toEqual([])
    expect(t.io.files.get(sessionPath())).toBe(t.seeded)
  })

  /** The launch leave never got a token. Listen starts during the budget or after it, same meeting or not. */
  const timings = ['during the budget', 'after the budget'] as const
  const meetings = [
    ['a different meeting', NEW_THREAD, NEW_JOIN],
    ['the same meeting', OLD_THREAD, 'https://teams.microsoft.com/l/meetup-join/19%3Ameetingoldthread01%40thread.v2/0']
  ] as const
  for (const timing of timings) {
    for (const [meetingName, thread, joinUrl] of meetings) {
      for (const answer of ['left', 'unavailable'] as const) {
        const label = answer === 'left' ? 'then joins' : 'then keeps the file and skips the join'
        it(`sends the pending leave first for ${meetingName} ${timing}, ${label}`, async () => {
          const calls: Call[] = []
          const io = memoryIo()
          const seeded = JSON.stringify({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
          io.files.set(sessionPath(), seeded)
          let tokenCalls = 0
          const presence = createTeamsPresenceLeave({
            dir: () => DIR,
            config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
            getToken: async () => {
              tokenCalls += 1
              if (tokenCalls === 1) return new Promise<string>(() => undefined)
              return TOKEN
            },
            fetch: async (url, init) => {
              calls.push({ url, body: typeof init?.body === 'string' ? init.body : '', afterJoin: false })
              if (url.endsWith('/v1/presence/join')) return json(200, { state: 'announced' })
              return json(answer === 'left' ? 200 : 500, { state: answer })
            },
            meeting: async () => ({ threadId: thread, joinWebUrl: joinUrl }),
            randomId: () => NEW_REQUEST,
            audit: () => undefined,
            io,
            boundMs: 300
          })
          void presence.leaveStale()
          if (timing === 'after the budget') await new Promise((resolve) => setTimeout(resolve, 400))
          presence.beginJoin()
          await presence.heldThisListen()
          expect(leaves(calls)).toHaveLength(1)
          expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
          if (answer === 'left') {
            expect(joins(calls)).toHaveLength(1)
            expect(calls.findIndex((c) => c.url.includes('/join'))).toBeGreaterThan(
              calls.findIndex((c) => c.url.includes('/leave'))
            )
          } else {
            expect(joins(calls)).toEqual([])
            expect(io.files.get(sessionPath())).toBe(seeded)
          }
        })
      }
    }
  }

  for (const calendar of ['null', 'timeout'] as const) {
    for (const answer of ['left', 'unavailable'] as const) {
      const name = `sends the pending leave once when the calendar is ${calendar} after the budget, ${answer}`
      it(name, async () => {
        const calls: Call[] = []
        const io = memoryIo()
        const seeded = JSON.stringify({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
        io.files.set(sessionPath(), seeded)
        let tokenCalls = 0
        const presence = createTeamsPresenceLeave({
          dir: () => DIR,
          config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
          getToken: async () => {
            tokenCalls += 1
            if (tokenCalls === 1) return new Promise<string>(() => undefined)
            return TOKEN
          },
          fetch: async (url, init) => {
            calls.push({ url, body: typeof init?.body === 'string' ? init.body : '', afterJoin: false })
            if (url.endsWith('/v1/presence/join')) return json(200, { state: 'announced' })
            return json(answer === 'left' ? 200 : 500, { state: answer })
          },
          meeting: () => (calendar === 'null' ? Promise.resolve(null) : new Promise(() => undefined)),
          randomId: () => NEW_REQUEST,
          audit: () => undefined,
          io,
          boundMs: 300
        })
        void presence.leaveStale()
        await new Promise((resolve) => setTimeout(resolve, 400))
        presence.beginJoin()
        await presence.heldThisListen()
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(leaves(calls)).toHaveLength(1)
        expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: OLD_THREAD, requestId: OLD_REQUEST })
        expect(joins(calls)).toEqual([])
        if (answer === 'left') expect(io.files.has(sessionPath())).toBe(false)
        else expect(io.files.get(sessionPath())).toBe(seeded)
      })
    }
  }
})
