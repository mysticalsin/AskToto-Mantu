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

describe('Teams presence leave retry', () => {
  it('keeps the session when an accepted in-flight join leave does not finish', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const joinSeen = { current: false }
    let releaseJoin = (): void => undefined
    const joinGate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) {
        await joinGate
        joinSeen.current = true
        return json(200, { state: 'announced' })
      }
      return json(500, { state: 'unavailable' })
    }, joinSeen)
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
    const presence = openPresence(io, calls, (url, init) => {
      if (url.endsWith('/v1/presence/join')) {
        return after(2000, init?.signal, { state: 'announced' }).then((response) => {
          joinSeen.current = true
          return response
        })
      }
      return Promise.resolve(json(200, { state: 'left' }))
    }, joinSeen)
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
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) {
        await joinGate
        joinSeen.current = true
        return json(200, { state: 'announced' })
      }
      if (!joinSeen.current) return json(200, { state: 'not_joined' })
      return json(200, { state: 'left' })
    }, joinSeen)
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
      abortingJoin(60_000),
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
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) {
        await joinGate
        joinSeen.current = true
        return json(200, { state: 'announced' })
      }
      return json(500, { state: 'unavailable' })
    }, joinSeen)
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
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) {
        await joinGate
        joinSeen.current = true
        return json(200, { state: 'announced' })
      }
      return json(200, {})
    }, joinSeen)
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

  it('leaves a different stored request id first, then keeps the new join when quit aborts its fetch', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    io.files.set(sessionPath(), JSON.stringify({ threadId: THREAD, requestId: OTHER_REQUEST }))
    const presence = openPresence(io, calls, abortingJoin(10_000), { current: false }, 500)
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await presence.leaveForQuit()
    await presence.leaveForQuit()
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({ threadId: THREAD, requestId: OTHER_REQUEST })
    expect(calls.findIndex((c) => c.url.includes('/leave'))).toBeLessThan(
      calls.findIndex((c) => c.url.includes('/join'))
    )
    expect(JSON.parse(io.files.get(sessionPath()) ?? 'null')).toEqual({ threadId: THREAD, requestId: REQUEST })
  })

  it('remembers a posted join when quit aborts the fetch and nothing was stored', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, abortingJoin(10_000), { current: false }, 500)
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await presence.leaveForQuit()
    await presence.leaveForQuit()
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    const stored = JSON.parse(io.files.get(sessionPath()) ?? 'null') as {
      threadId: string
      requestId: string
    }
    expect(stored).toEqual({ threadId: sent.threadId, requestId: sent.requestId })
    expect(Object.keys(stored)).toEqual(['threadId', 'requestId'])
    expect(leaves(calls)).toEqual([])
    const retryCalls: Call[] = []
    const retry = openPresence(
      io,
      retryCalls,
      async () => json(200, { state: 'not_joined' }),
      { current: true },
      500
    )
    await retry.leaveStale()
    expect(leaves(retryCalls)).toHaveLength(1)
    expect(JSON.parse(leaves(retryCalls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
  })

  it('hangs up an unanswered join when listening stops and not_joined keeps the retry', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) throw new Error('join failed')
      return json(200, { state: 'not_joined' })
    }, { current: false })
    presence.beginJoin()
    await vi.waitFor(() => expect(io.files.has(sessionPath())).toBe(true))
    await presence.leaveForStop()
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    expect(leaves(calls)).toHaveLength(1)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
    expect(io.files.get(sessionPath())).toBe(
      JSON.stringify({ threadId: sent.threadId, requestId: sent.requestId })
    )
    const retryCalls: Call[] = []
    const retry = openPresence(
      io,
      retryCalls,
      async () => json(200, { state: 'not_joined' }),
      { current: true }
    )
    await retry.leaveStale()
    expect(leaves(retryCalls)).toHaveLength(1)
    expect(JSON.parse(leaves(retryCalls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
    expect(io.files.has(sessionPath())).toBe(false)
  })

  it('hangs up an unanswered join on sign-out and not_joined keeps the retry', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) throw new Error('join failed')
      return json(200, { state: 'not_joined' })
    }, { current: false })
    presence.beginJoin()
    await vi.waitFor(() => expect(io.files.has(sessionPath())).toBe(true))
    await presence.leaveForSignOut()
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    expect(leaves(calls)).toHaveLength(1)
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
    expect(io.files.get(sessionPath())).toBe(
      JSON.stringify({ threadId: sent.threadId, requestId: sent.requestId })
    )
  })

  it('hangs up an in-flight unanswered join that stop aborts and not_joined keeps the retry', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, abortingJoin(10_000), { current: false }, 500)
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await presence.leaveForStop()
    await vi.waitFor(() => expect(leaves(calls)).toHaveLength(1), { timeout: 3000 })
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
    expect(io.files.get(sessionPath())).toBe(
      JSON.stringify({ threadId: sent.threadId, requestId: sent.requestId })
    )
  })

  it('leaves an unanswered join after sign-out returns and retries it on sign-in', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, (url, init) => {
      if (!url.endsWith('/v1/presence/join')) return Promise.resolve(json(200, { state: 'not_joined' }))
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('join failed')), 2000)
        const stop = (): void => {
          clearTimeout(timer)
          reject(new DOMException('aborted', 'AbortError'))
        }
        if (init?.signal?.aborted) stop()
        else init?.signal?.addEventListener('abort', stop, { once: true })
      })
    }, { current: false })
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    const raced = await Promise.race([
      presence.leaveForSignOut().then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 1800))
    ])
    expect(raced).toBe('done')
    expect(leaves(calls)).toEqual([])
    await vi.waitFor(() => expect(leaves(calls)).toHaveLength(1), { timeout: 4000 })
    const sent = JSON.parse(joins(calls)[0].body) as { threadId: string; requestId: string }
    expect(JSON.parse(leaves(calls)[0].body)).toEqual({
      threadId: sent.threadId,
      requestId: sent.requestId
    })
    expect(io.files.has(sessionPath())).toBe(true)
    await presence.leaveStale()
    expect(leaves(calls)).toHaveLength(2)
    expect(io.files.get(sessionPath())).toBe(
      JSON.stringify({ threadId: sent.threadId, requestId: sent.requestId })
    )
  })

  it('leaves a stored unanswered request when a later join is accepted', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const ids = [OTHER_REQUEST, REQUEST]
    let joinsSeen = 0
    const presence = createTeamsPresenceLeave({
      dir: () => DIR,
      config: () => ({ url: BASE, scope: SCOPE, noticeOn: true }),
      getToken: async () => TOKEN,
      fetch: async (url, init) => {
        calls.push({
          url,
          body: typeof init?.body === 'string' ? init.body : '',
          afterJoin: false
        })
        if (url.endsWith('/v1/presence/join')) {
          joinsSeen += 1
          if (joinsSeen === 1) throw new Error('join failed')
          return json(200, { state: 'announced' })
        }
        return json(200, { state: 'left' })
      },
      meeting: async () => ({ threadId: THREAD, joinWebUrl: JOIN }),
      randomId: () => ids.shift() ?? REQUEST,
      audit: () => undefined,
      io
    })
    presence.beginJoin()
    await vi.waitFor(() => expect(joins(calls)).toHaveLength(1))
    await vi.waitFor(() => expect(io.files.get(sessionPath())).toContain(OTHER_REQUEST))
    expect(leaves(calls)).toEqual([])
    presence.beginJoin()
    await expect(presence.heldThisListen()).resolves.toBe(true)
    expect(leaves(calls).map((call) => JSON.parse(call.body))).toEqual([
      { threadId: THREAD, requestId: OTHER_REQUEST }
    ])
    expect(JSON.parse(io.files.get(sessionPath()) ?? 'null')).toEqual({
      threadId: THREAD,
      requestId: REQUEST
    })
    await presence.leaveForStop()
    expect(leaves(calls).map((call) => JSON.parse(call.body))).toEqual([
      { threadId: THREAD, requestId: OTHER_REQUEST },
      { threadId: THREAD, requestId: REQUEST }
    ])
    expect(io.files.has(sessionPath())).toBe(false)
  })

  it('keeps the retry when an unanswered join leave says left', async () => {
    const calls: Call[] = []
    const io = memoryIo()
    const presence = openPresence(io, calls, async (url) => {
      if (url.endsWith('/v1/presence/join')) throw new Error('join failed')
      return json(200, { state: 'left' })
    }, { current: false })
    presence.beginJoin()
    await vi.waitFor(() => expect(io.files.has(sessionPath())).toBe(true))
    const before = io.files.get(sessionPath())
    await presence.leaveForStop()
    expect(leaves(calls)).toHaveLength(1)
    expect(io.files.get(sessionPath())).toBe(before)
  })
})
