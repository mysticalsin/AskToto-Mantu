import { describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({
  getGraphToken: vi.fn(async () => null)
}))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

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
const SEEDED_REQUEST = '22222222-2222-4222-8222-222222222222'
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
    read: async (path) => (files.has(path) ? (files.get(path) ?? null) : null),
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

/** Production clocks when boundMs is omitted, so quit and sign-out keep their real waits. */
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

const leaves = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/leave'))
const joins = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/join'))

describe('Teams presence leave retry', () => {
  it('keeps the session when an accepted in-flight join leave does not finish', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const joinSeen = { current: false }
    let releaseJoin = (): void => undefined
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    const presence = openPresence(
      io,
      calls,
      async (url) => {
        if (url.endsWith('/v1/presence/join')) {
          await joinGate
          joinSeen.current = true
          return json(200, { state: 'announced' })
        }
        return json(500, { state: 'unavailable' })
      },
      joinSeen
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const leaving = presence.leaveForStop()
    releaseJoin()
    await leaving
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    const stored = JSON.parse(io.files.get(sessionPath()) ?? 'null') as {
      threadId: string
      requestId: string
    }
    expect(stored).toEqual({ threadId: sent.threadId, requestId: sent.requestId })
    expect(leaves(calls)).toHaveLength(1)
    const retryCalls: Call[] = []
    const retry = openPresence(io, retryCalls, async () => json(200, { state: 'left' }), { current: true })
    await retry.leaveStale()
    expect(leaves(retryCalls)).toHaveLength(1)
    expect(JSON.parse(leaves(retryCalls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
  })

  it('sends leave before quit resolves when the join answers after the sign-out wait', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const joinSeen = { current: false }
    const presence = openPresence(
      io,
      calls,
      (url, init) => {
        if (url.endsWith('/v1/presence/join')) {
          return after(2000, init?.signal, { state: 'announced' }).then((response) => {
            joinSeen.current = true
            return response
          })
        }
        return Promise.resolve(json(200, { state: 'left' }))
      },
      joinSeen
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const started = Date.now()
    await presence.leaveForQuit()
    expect(Date.now() - started).toBeLessThan(4000)
    expect(leaves(calls).length).toBeGreaterThan(0)
    expect(leaves(calls).every((call) => call.afterJoin)).toBe(true)
    expect(io.files.has(sessionPath())).toBe(false)
  })

  it('does not delete the session when not_joined arrives before the join response', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const seeded = JSON.stringify({ threadId: THREAD, requestId: REQUEST })
    io.files.set(sessionPath(), seeded)
    const joinSeen = { current: false }
    let releaseJoin = (): void => undefined
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    const presence = openPresence(
      io,
      calls,
      async (url) => {
        if (url.endsWith('/v1/presence/join')) {
          await joinGate
          joinSeen.current = true
          return json(200, { state: 'announced' })
        }
        if (!joinSeen.current) return json(200, { state: 'not_joined' })
        return json(200, { state: 'left' })
      },
      joinSeen
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const quitting = presence.leaveForQuit()
    await new Promise((resolve) => setTimeout(resolve, 3200))
    expect(joinSeen.current).toBe(false)
    expect(io.files.get(sessionPath())).toBe(seeded)
    expect(leaves(calls)).toEqual([])
    releaseJoin()
    await quitting
    expect(leaves(calls).some((call) => call.afterJoin)).toBe(true)
  })

  it('keeps a stored session when quit gives up and the join has not answered', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const seeded = JSON.stringify({ threadId: THREAD, requestId: REQUEST })
    io.files.set(sessionPath(), seeded)
    const presence = openPresence(
      io,
      calls,
      (url, init) =>
        url.endsWith('/v1/presence/join')
          ? after(30_000, init?.signal, { state: 'announced' })
          : Promise.resolve(json(200, { state: 'not_joined' })),
      { current: false }
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const started = Date.now()
    await presence.leaveForQuit()
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(14_000)
    expect(elapsed).toBeLessThan(20_000)
    expect(io.files.get(sessionPath())).toBe(seeded)
    expect(leaves(calls)).toEqual([])
  })

  it('retries a failed in-flight leave on the next stale pass after sign-out returns', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const joinSeen = { current: false }
    let releaseJoin = (): void => undefined
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    const presence = openPresence(
      io,
      calls,
      async (url) => {
        if (url.endsWith('/v1/presence/join')) {
          await joinGate
          joinSeen.current = true
          return json(200, { state: 'announced' })
        }
        return json(500, { state: 'unavailable' })
      },
      joinSeen
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const raced = await Promise.race([
      presence.leaveForSignOut().then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 4000))
    ])
    expect(raced).toBe('done')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(leaves(calls)).toEqual([])
    releaseJoin()
    await vi.waitFor(() => expect(io.files.has(sessionPath())).toBe(true))
    calls.length = 0
    await presence.leaveStale()
    expect(leaves(calls)).toHaveLength(1)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: THREAD, requestId: REQUEST })
  })

  it('keeps the session when the leave body has no finished state', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const joinSeen = { current: false }
    let releaseJoin = (): void => undefined
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    const presence = openPresence(
      io,
      calls,
      async (url) => {
        if (url.endsWith('/v1/presence/join')) {
          await joinGate
          joinSeen.current = true
          return json(200, { state: 'announced' })
        }
        return json(200, {})
      },
      joinSeen
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const leaving = presence.leaveForStop()
    releaseJoin()
    await leaving
    const stored = JSON.parse(io.files.get(sessionPath()) ?? 'null') as {
      threadId: string
      requestId: string
    }
    expect(stored).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(Object.keys(stored)).toEqual(['threadId', 'requestId'])
  })

  it('keeps a different seeded session byte for byte and sends no leave when join aborts on quit', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const seeded = `{"threadId":"${THREAD}", "requestId":"${SEEDED_REQUEST}"}`
    io.files.set(sessionPath(), seeded)
    const presence = openPresence(
      io,
      calls,
      (url, init) =>
        url.endsWith('/v1/presence/join')
          ? after(10_000, init?.signal, { state: 'announced' })
          : Promise.resolve(json(200, { state: 'not_joined' })),
      { current: false },
      500
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await presence.leaveForQuit()
    expect(io.files.get(sessionPath())).toBe(seeded)
    expect(leaves(calls)).toEqual([])
  })

  it('persists an unseeded join before fetch settles and leaves it on the next stale pass after abort', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(
      io,
      calls,
      (url, init) =>
        url.endsWith('/v1/presence/join')
          ? after(10_000, init?.signal, { state: 'announced' })
          : Promise.resolve(json(200, { state: 'not_joined' })),
      { current: false },
      500
    )
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await presence.leaveForQuit()
    expect(leaves(calls)).toEqual([])
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    const stored = JSON.parse(io.files.get(sessionPath()) ?? 'null') as {
      threadId: string
      requestId: string
    }
    expect(stored).toEqual({ threadId: sent.threadId, requestId: sent.requestId })
    const staleCalls: Call[] = []
    const next = openPresence(io, staleCalls, async () => json(200, { state: 'left' }), { current: true }, 500)
    await next.leaveStale()
    expect(leaves(staleCalls)).toHaveLength(1)
    expect(JSON.parse(leaves(staleCalls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
  })
})
