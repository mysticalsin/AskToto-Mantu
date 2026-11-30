import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TEAMS_NOTICE_LINES } from '@shared/teams-chat-notice'
import { ManagedPolicyAuthority, validSettingsKeysOnly } from './fresh-lean-speech-defaults'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import {
  resetTeamsNoticeMemory,
  tellTeamsMeetingChat,
  type TeamsNoticeDeps
} from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const THREAD = '19:meeting_fictitious01@thread.v2'
const JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
const LIVE_JOIN = `https://teams.live.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
const PRESENCE = 'https://presence.example/service'
const SCOPE = 'api://11111111-1111-1111-1111-111111111111/Presence.Join'
const REQUEST = '00000000-0000-4000-8000-000000000001'
const configured = {
  teamsChatNotice: true,
  teamsNoticePresence: true,
  teamsPresenceUrl: PRESENCE,
  teamsPresenceScope: SCOPE
}

interface Call {
  url: string
  method: string
  body: string
  authorization: string
  redirect: string
}

interface Presence {
  onStart: (settings: typeof configured) => void
  onStop: () => Promise<void> | void
  finishExit: (boundMs?: number) => Promise<void>
  hasExitWork: () => boolean
}

const naive = (iso: string): string => iso.replace(/Z$/, '').replace(/\.000$/, '')
const liveEvent = (joinUrl = JOIN) => ({
  start: { dateTime: naive('2026-11-24T10:00:00Z') },
  end: { dateTime: naive('2026-11-24T10:30:00Z') },
  onlineMeeting: { joinUrl }
})

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function drain(): Promise<void> {
  // The chat card reads the logo and writes the told file. setImmediate returns in the check
  // phase, which can run before that poll, so settle on a short timer.
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 15))
}

let createTeamsMeetingPresence: (deps: Record<string, unknown>) => Presence

describe('Teams presence managed settings', () => {
  it('keeps an https URL and an api://…/Presence.Join scope, and drops anything else', () => {
    const kept = validSettingsKeysOnly({
      teamsNoticePresence: false,
      teamsPresenceUrl: 'https://presence.example/service',
      teamsPresenceScope: SCOPE
    })
    expect(kept).toMatchObject({
      teamsNoticePresence: false,
      teamsPresenceUrl: 'https://presence.example/service',
      teamsPresenceScope: SCOPE
    })
    expect(validSettingsKeysOnly({ teamsPresenceUrl: '', teamsPresenceScope: '' })).toMatchObject({
      teamsPresenceUrl: '',
      teamsPresenceScope: ''
    })
    expect(validSettingsKeysOnly({ teamsPresenceUrl: 'http://presence.example' })).not.toHaveProperty(
      'teamsPresenceUrl'
    )
    expect(validSettingsKeysOnly({ teamsPresenceUrl: 'https://user:secret@presence.example' })).not.toHaveProperty(
      'teamsPresenceUrl'
    )
    expect(validSettingsKeysOnly({ teamsPresenceScope: 'Presence.Join' })).not.toHaveProperty('teamsPresenceScope')
    expect(validSettingsKeysOnly({ teamsPresenceScope: 'https://presence.example/Presence.Join' })).not.toHaveProperty(
      'teamsPresenceScope'
    )
  })

  it('managed config can lock the three keys by name', () => {
    const authority = new ManagedPolicyAuthority()
    expect(
      authority.parseLocked(
        JSON.stringify({ locked: ['teamsNoticePresence', 'teamsPresenceUrl', 'teamsPresenceScope'] }),
        'user'
      )
    ).toEqual(['teamsNoticePresence', 'teamsPresenceUrl', 'teamsPresenceScope'])
    const managed = authority.parseManaged(
      JSON.stringify({ teamsNoticePresence: false, teamsPresenceUrl: PRESENCE }),
      'admin',
      validSettingsKeysOnly
    )
    expect(managed).toMatchObject({ teamsNoticePresence: false, teamsPresenceUrl: PRESENCE })
    expect(authority.readable).toBe(true)
  })
})

function router(opts: {
  presence?: (init?: RequestInit) => Promise<Response> | Response
  events?: unknown[]
  onJoin?: (init: RequestInit | undefined) => void
} = {}) {
  const calls: Call[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      body: typeof init?.body === 'string' ? init.body : '',
      authorization: headers.get('authorization') ?? '',
      redirect: init?.redirect ?? ''
    })
    if (url.includes('/v1/presence/join')) {
      opts.onJoin?.(init)
      return opts.presence ? opts.presence() : json(200, { state: 'announced' })
    }
    if (url.includes('/v1/presence/leave')) return json(200, { state: 'left' })
    if (url.includes('calendarView')) return json(200, { value: opts.events ?? [liveEvent()] })
    if (url.includes('onlineMeetings')) return json(200, { value: [{ chatInfo: { threadId: THREAD } }] })
    if (url.includes('/messages')) return json(201, { id: 'm1' })
    return json(404, {})
  }
  return { fetch, calls }
}

function harness(over: Record<string, unknown> = {}, route?: Parameters<typeof router>[0]) {
  const routed = router(route)
  const audit = vi.fn()
  const notify = vi.fn()
  const getToken = vi.fn(async (scopes: string[]) => {
    if (grantsGraph(scopes)) return 'graph-token'
    if (scopes.length === 1 && scopes[0] === SCOPE) return 'presence-token'
    return null
  })
  const presence = createTeamsMeetingPresence({
    now: () => NOW,
    getToken,
    fetch: routed.fetch,
    log: () => undefined,
    notify,
    audit,
    randomId: () => REQUEST,
    boundMs: 40,
    toldDir: mkdtempSync(join(tmpdir(), 'asktoto-presence-')),
    ...over
  })
  return { presence, calls: routed.calls, audit, notify, getToken }
}

async function start(box: ReturnType<typeof harness>, settings = configured): Promise<void> {
  box.presence.onStart(settings)
  await drain()
}

function grantsGraph(scopes: string[]): boolean {
  return (
    scopes.includes('Calendars.Read') ||
    scopes.includes('ChatMessage.Send') ||
    scopes.includes('OnlineMeetings.Read')
  )
}

const joins = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/join'))
const cards = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/messages'))
const leaves = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/leave'))

describe('Teams presence on Listen', () => {
  beforeAll(async () => {
    const mod = await import('./teams-meeting-presence')
    createTeamsMeetingPresence = mod.createTeamsMeetingPresence as unknown as (
      deps: Record<string, unknown>
    ) => Presence
  })

  afterEach(() => {
    resetTeamsNoticeMemory()
  })

  it('does nothing when the notice master switch is off', async () => {
    const box = harness()
    await start(box, { ...configured, teamsChatNotice: false })
    expect(box.calls).toEqual([])
    expect(box.getToken).not.toHaveBeenCalled()
    expect(box.audit).not.toHaveBeenCalled()
    expect(box.notify).not.toHaveBeenCalled()
  })

  it('uses the chat card path exactly when presence is off, the URL is empty, or the scope is empty', async () => {
    const noticeDeps = (fetch: typeof globalThis.fetch): TeamsNoticeDeps => ({
      now: () => NOW,
      getToken: async () => 'graph-token',
      fetch,
      log: () => undefined,
      notify: () => undefined,
      toldDir: mkdtempSync(join(tmpdir(), 'asktoto-notice-'))
    })
    const signature = (calls: Call[]) => calls.map((call) => [call.method, call.url, call.body, call.authorization])
    for (const patch of [
      { teamsNoticePresence: false },
      { teamsPresenceUrl: '' },
      { teamsPresenceScope: '' },
      { teamsPresenceUrl: 'http://presence.example' }
    ] as const) {
      resetTeamsNoticeMemory()
      const baseline = router()
      expect(await tellTeamsMeetingChat(true, noticeDeps(baseline.fetch))).toBe('posted')
      resetTeamsNoticeMemory()
      const box = harness()
      await start(box, { ...configured, ...patch })
      expect(joins(box.calls)).toEqual([])
      expect(signature(box.calls)).toEqual(signature(baseline.calls))
    }
  })

  it('sends only the thread, join link and request id, with the presence-scope token', async () => {
    const box = harness()
    await start(box)
    expect(joins(box.calls)).toHaveLength(1)
    const join = joins(box.calls)[0]
    expect(join.url).toBe('https://presence.example/service/v1/presence/join')
    expect(join.method).toBe('POST')
    expect(join.authorization).toBe('Bearer presence-token')
    expect(join.redirect).toBe('error')
    expect(JSON.parse(join.body)).toEqual({ threadId: THREAD, joinWebUrl: JOIN, requestId: REQUEST })
    expect(Object.keys(JSON.parse(join.body) as object)).toEqual(['threadId', 'joinWebUrl', 'requestId'])
    expect(cards(box.calls)).toEqual([])
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.requested', { state: 'announced' })
    expect(box.notify).not.toHaveBeenCalled()
    expect(box.getToken).toHaveBeenCalledWith([SCOPE])
    expect(join.authorization).not.toContain('graph-token')
  })

  it('accepts a trailing-slash base URL and a teams.live.com join link', async () => {
    const box = harness({}, { events: [liveEvent(LIVE_JOIN)] })
    await start(box, { ...configured, teamsPresenceUrl: 'https://presence.example/service/' })
    const join = joins(box.calls)[0]
    expect(join.url).toBe('https://presence.example/service/v1/presence/join')
    expect(JSON.parse(join.body).joinWebUrl).toBe(LIVE_JOIN)
    expect(cards(box.calls)).toEqual([])
  })

  it.each([
    [202, { state: 'joining' }, 'joining'],
    [200, { state: 'already' }, 'already']
  ] as const)('state %j posts no card and no overlay line', async (status, body, state) => {
    const box = harness({}, { presence: () => json(status, body) })
    await start(box)
    expect(cards(box.calls)).toEqual([])
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.requested', { state })
    expect(box.notify).not.toHaveBeenCalled()
  })

  it.each([
    [503, { state: 'disabled' }, 'disabled'],
    [503, { state: 'unavailable' }, 'unavailable'],
    [403, { state: 'refused', reason: 'not_member' }, 'not_member'],
    [403, { state: 'refused', reason: 'tenant' }, 'tenant'],
    [403, { state: 'refused', reason: 'scope' }, 'scope'],
    [409, { state: 'busy' }, 'busy'],
    [429, { state: 'rate_limited' }, 'rate_limited'],
    [500, { state: 'unavailable' }, 'unavailable'],
    [200, {}, 'unavailable'],
    [200, { state: 'announced', extra: true }, 'unavailable'],
    [200, { state: 'joining' }, 'unavailable'],
    [403, { state: 'refused', reason: 'other' }, 'unavailable'],
    [200, { state: 'announced', note: 'x'.repeat(5000) }, 'unavailable']
  ] as const)('HTTP %s falls back to one card and audits %s', async (status, body, reason) => {
    const box = harness({}, { presence: () => json(status, body) })
    await start(box)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toHaveLength(1)
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason })
    expect(box.audit.mock.calls.some((call) => call[0] === 'teams.presence.requested')).toBe(false)
    expect(box.notify).toHaveBeenCalledWith(TEAMS_NOTICE_LINES.posted)
    box.presence.onStop()
    await drain()
    expect(leaves(box.calls)).toEqual([])
  })

  it('audits timeout when the presence call never finishes, then cards once', async () => {
    const box = harness(
      {},
      {
        presence: (_init) => new Promise(() => undefined) as Promise<Response>
      }
    )
    await start(box)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'timeout' })
    expect(cards(box.calls)).toHaveLength(1)
    expect(box.audit.mock.calls.some((call) => call[0] === 'teams.presence.requested')).toBe(false)
  })

  it('audits network when fetch throws, and no_token when either token is missing', async () => {
    const network = harness(
      {},
      {
        presence: () => {
          throw new TypeError('offline')
        }
      }
    )
    await start(network)
    expect(network.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'network' })
    expect(cards(network.calls)).toHaveLength(1)

    resetTeamsNoticeMemory()
    const noPresence = harness({
      getToken: vi.fn(async (scopes: string[]) => (grantsGraph(scopes) ? 'graph-token' : null))
    })
    await start(noPresence)
    expect(joins(noPresence.calls)).toEqual([])
    expect(cards(noPresence.calls)).toHaveLength(1)
    expect(noPresence.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'no_token' })

    resetTeamsNoticeMemory()
    const noGraph = harness({ getToken: vi.fn(async () => null) })
    await start(noGraph)
    expect(noGraph.calls).toEqual([])
    expect(noGraph.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'no_token' })
    expect(noGraph.notify).toHaveBeenCalledWith(TEAMS_NOTICE_LINES['no-token'])
  })

  it('does not call presence when no single Teams meeting is on the calendar', async () => {
    const box = harness({}, { events: [] })
    await start(box)
    expect(joins(box.calls)).toEqual([])
    expect(box.audit).not.toHaveBeenCalled()
    expect(box.notify).toHaveBeenCalledWith(TEAMS_NOTICE_LINES['no-teams-meeting'])
  })

  it('refuses a non-https join link and cards once', async () => {
    const httpJoin = `http://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
    const box = harness({}, { events: [liveEvent(httpJoin)] })
    await start(box)
    expect(joins(box.calls)).toEqual([])
    expect(cards(box.calls)).toHaveLength(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'unavailable' })
  })

  it('does not request again for a second Listen in the same meeting', async () => {
    const box = harness()
    await start(box)
    await start(box)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toEqual([])
    expect(box.audit).toHaveBeenCalledTimes(2)
    expect(box.audit).toHaveBeenLastCalledWith('teams.presence.requested', { state: 'already' })
    expect(box.notify).not.toHaveBeenCalled()
  })

  it('does not join after a card fallback for the same meeting', async () => {
    const box = harness({}, { presence: () => json(503, { state: 'disabled' }) })
    await start(box)
    await start(box)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toHaveLength(1)
  })

  it('leaves once after an accepted join, and not when Listen never joined', async () => {
    const box = harness()
    await start(box)
    box.presence.onStop()
    await drain()
    expect(leaves(box.calls)).toHaveLength(1)
    const leave = leaves(box.calls)[0]
    expect(leave.url).toBe('https://presence.example/service/v1/presence/leave')
    expect(leave.authorization).toBe('Bearer presence-token')
    expect(JSON.parse(leave.body)).toEqual({ threadId: THREAD, requestId: REQUEST })
    expect(Object.keys(JSON.parse(leave.body) as object)).toEqual(['threadId', 'requestId'])
    expect(box.audit).toHaveBeenCalledWith('teams.presence.leave_requested', {})
    box.presence.onStop()
    await drain()
    expect(leaves(box.calls)).toHaveLength(1)

    const idle = harness()
    idle.presence.onStop()
    await drain()
    expect(leaves(idle.calls)).toEqual([])
    expect(idle.audit).not.toHaveBeenCalled()
  })

  it('leaves once if Listen stops while the join response is still in flight', async () => {
    let release: ((response: Response) => void) | undefined
    const box = harness(
      { boundMs: 1_000 },
      {
        presence: () =>
          new Promise<Response>((resolve) => {
            release = resolve
          })
      }
    )
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.presence.onStop()
    await drain()
    expect(leaves(box.calls)).toEqual([])
    release?.(json(200, { state: 'announced' }))
    await drain()
    expect(leaves(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toEqual([])
    expect(box.notify).not.toHaveBeenCalled()
  })

  it('keeps an in-flight accept when Listen starts again before the response', async () => {
    let release: ((response: Response) => void) | undefined
    const box = harness(
      { boundMs: 1_000 },
      {
        presence: () =>
          new Promise<Response>((resolve) => {
            release = resolve
          })
      }
    )
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.presence.onStop()
    box.presence.onStart(configured)
    release?.(json(200, { state: 'announced' }))
    await drain()
    expect(leaves(box.calls)).toEqual([])
    expect(cards(box.calls)).toEqual([])
    expect(joins(box.calls)).toHaveLength(1)
    expect(box.notify).not.toHaveBeenCalled()
  })

  it('returns before a fetch that never resolves', async () => {
    const box = harness({ boundMs: 40 }, { presence: () => new Promise<Response>(() => undefined) })
    const startMs = Date.now()
    box.presence.onStart(configured)
    expect(Date.now() - startMs).toBeLessThan(30)
    expect(box.presence.onStart(configured)).toBeUndefined()
  })

  it('accepts a join while the worker phase is creating and does not card', async () => {
    const box = harness({}, { presence: () => json(202, { state: 'joining', phase: 'creating' }) })
    await start(box)
    expect(cards(box.calls)).toEqual([])
    expect(box.audit).toHaveBeenCalledWith('teams.presence.requested', { state: 'joining' })
    expect(box.notify).not.toHaveBeenCalled()
  })

  it('cards when a join carries a phase outside the closed set', async () => {
    const box = harness({}, { presence: () => json(202, { state: 'joining', phase: 'establishing' }) })
    await start(box)
    expect(cards(box.calls)).toHaveLength(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'unavailable' })
  })

  it('does not leave when the next join is still in flight as the leave token arrives', async () => {
    let releaseLeave: ((token: string | null) => void) | undefined
    let releaseJoin: ((response: Response) => void) | undefined
    let presenceCalls = 0
    let joinCalls = 0
    const box = harness(
      {
        boundMs: 1_000,
        getToken: vi.fn((scopes: string[]) => {
          if (scopes.length === 1 && scopes[0] === SCOPE) {
            presenceCalls += 1
            if (presenceCalls === 2) {
              return new Promise<string | null>((resolve) => {
                releaseLeave = resolve
              })
            }
            return Promise.resolve('presence-token')
          }
          return Promise.resolve(grantsGraph(scopes) ? 'graph-token' : null)
        })
      },
      {
        presence: () => {
          joinCalls += 1
          if (joinCalls === 1) return json(200, { state: 'announced' })
          return new Promise<Response>((resolve) => {
            releaseJoin = resolve
          })
        }
      }
    )
    await start(box)
    const leaving = box.presence.onStop()
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(2))
    releaseLeave?.('presence-token')
    await drain()
    expect(leaves(box.calls)).toEqual([])
    releaseJoin?.(json(202, { state: 'joining', phase: 'creating' }))
    await leaving
    await drain()
    expect(leaves(box.calls)).toEqual([])
    expect(cards(box.calls)).toEqual([])
    expect(box.notify).not.toHaveBeenCalled()
    expect(box.audit).toHaveBeenCalledWith('teams.presence.requested', { state: 'joining' })
  })

  it('does not post a stale leave after Listen joins the same meeting again', async () => {
    let releaseLeave: ((token: string | null) => void) | undefined
    let presenceCalls = 0
    const box = harness({
      boundMs: 1_000,
      getToken: vi.fn((scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          if (presenceCalls === 2) {
            return new Promise<string | null>((resolve) => {
              releaseLeave = resolve
            })
          }
          return Promise.resolve('presence-token')
        }
        return Promise.resolve(grantsGraph(scopes) ? 'graph-token' : null)
      })
    })
    await start(box)
    const leaving = box.presence.onStop()
    await start(box)
    expect(joins(box.calls)).toHaveLength(2)
    expect(releaseLeave).toEqual(expect.any(Function))
    releaseLeave?.('presence-token')
    await leaving
    await drain()
    expect(leaves(box.calls)).toEqual([])
    expect(box.audit.mock.calls.filter((call) => call[0] === 'teams.presence.leave_requested')).toEqual([])
  })

  it('joins again after a leave for the same meeting', async () => {
    let n = 0
    const box = harness({
      randomId: () => {
        n += 1
        return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
      }
    })
    await start(box)
    await box.presence.onStop()
    await drain()
    await start(box)
    expect(joins(box.calls)).toHaveLength(2)
    expect(cards(box.calls)).toEqual([])
    expect(box.notify).not.toHaveBeenCalled()
    await box.presence.onStop()
    await drain()
    expect(leaves(box.calls)).toHaveLength(2)
  })

  it('bounds a graph token that never settles so a later Listen can join', async () => {
    let hang = true
    const box = harness({
      boundMs: 30,
      getToken: vi.fn(async (scopes: string[]) => {
        if (hang) return new Promise<string | null>(() => undefined)
        if (grantsGraph(scopes)) return 'graph-token'
        if (scopes.length === 1 && scopes[0] === SCOPE) return 'presence-token'
        return null
      })
    })
    box.presence.onStart(configured)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'timeout' })
    expect(joins(box.calls)).toEqual([])
    expect(cards(box.calls)).toEqual([])
    expect(box.notify).not.toHaveBeenCalled()
    hang = false
    await start(box)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toEqual([])
  })

  it('bounds a presence token that never settles, cards once, and does not join again', async () => {
    let hang = true
    const box = harness({
      boundMs: 30,
      getToken: vi.fn(async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE && hang) return new Promise<string | null>(() => undefined)
        if (grantsGraph(scopes)) return 'graph-token'
        if (scopes.length === 1 && scopes[0] === SCOPE) return 'presence-token'
        return null
      })
    })
    box.presence.onStart(configured)
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'timeout' })
    expect(cards(box.calls)).toHaveLength(1)
    expect(joins(box.calls)).toEqual([])
    hang = false
    await start(box)
    expect(joins(box.calls)).toEqual([])
    expect(cards(box.calls)).toHaveLength(1)
  })

  it('finishes the leave before the caller drops the session', async () => {
    const order: string[] = []
    const box = harness({
      getToken: vi.fn(async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          order.push('token')
          return 'presence-token'
        }
        return grantsGraph(scopes) ? 'graph-token' : null
      })
    })
    await start(box)
    order.length = 0
    await box.presence.finishExit(500)
    order.push('drop')
    expect(order).toEqual(['token', 'drop'])
    expect(leaves(box.calls)).toHaveLength(1)
  })

  it('does not block sign-out past the exit bound when the leave token never settles', async () => {
    let presenceCalls = 0
    const box = harness({
      boundMs: 1_000,
      getToken: vi.fn(async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          if (presenceCalls > 1) return new Promise<string | null>(() => undefined)
          return 'presence-token'
        }
        return grantsGraph(scopes) ? 'graph-token' : null
      })
    })
    await start(box)
    const began = Date.now()
    await box.presence.finishExit(40)
    expect(Date.now() - began).toBeLessThan(350)
  })
})

interface QuitApp {
  on(
    event: 'before-quit' | 'will-quit',
    listener: (event?: { defaultPrevented: boolean; preventDefault(): void }) => void
  ): void
  quit(): void
}

function quitHarness(): {
  app: QuitApp
  emit: (event: 'before-quit' | 'will-quit', held?: boolean) => void
  quits: number
  prevented: number
} {
  const listeners = new Map<string, Array<(event?: { defaultPrevented: boolean; preventDefault(): void }) => void>>()
  let quits = 0
  let prevented = 0
  const app: QuitApp = {
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    quit() {
      quits += 1
    }
  }
  const emit = (event: 'before-quit' | 'will-quit', held = false): void => {
    for (const listener of listeners.get(event) ?? []) {
      listener({
        defaultPrevented: held,
        preventDefault() {
          prevented += 1
        }
      })
    }
  }
  return {
    app,
    emit,
    get quits() {
      return quits
    },
    get prevented() {
      return prevented
    }
  }
}

describe('Teams presence leave on quit', () => {
  it('leaves on before-quit, bounds a hung leave, and leaves on will-quit without a second call', async () => {
    const mod = (await import('./teams-meeting-presence')) as {
      bindTeamsPresenceQuit?: (app: QuitApp, presence: Presence) => QuitApp
    }
    expect(typeof mod.bindTeamsPresenceQuit).toBe('function')
    const bind = mod.bindTeamsPresenceQuit as (app: QuitApp, presence: Presence) => QuitApp
    const arm = async (app: QuitApp, presence: Presence): Promise<void> => {
      bind(app, presence)
      await Promise.resolve()
    }

    const idle = harness()
    const idleQuit = quitHarness()
    await arm(idleQuit.app, idle.presence)
    idleQuit.emit('before-quit')
    expect(idleQuit.prevented).toBe(0)
    expect(idleQuit.quits).toBe(0)
    expect(leaves(idle.calls)).toEqual([])

    const box = harness()
    const quit = quitHarness()
    await arm(quit.app, box.presence)
    await start(box)
    quit.emit('before-quit')
    await drain()
    expect(quit.prevented).toBe(1)
    expect(leaves(box.calls)).toHaveLength(1)
    expect(quit.quits).toBe(1)
    quit.emit('will-quit')
    await drain()
    expect(leaves(box.calls)).toHaveLength(1)

    let presenceCalls = 0
    const hung = harness({
      boundMs: 3_000,
      getToken: vi.fn(async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          if (presenceCalls > 1) return new Promise<string | null>(() => undefined)
          return 'presence-token'
        }
        return grantsGraph(scopes) ? 'graph-token' : null
      })
    })
    const slow = quitHarness()
    await arm(slow.app, hung.presence)
    await start(hung)
    const began = Date.now()
    slow.emit('before-quit')
    await vi.waitFor(() => expect(slow.quits).toBe(1), { timeout: 2_500 })
    const elapsed = Date.now() - began
    expect(elapsed).toBeGreaterThan(1_200)
    expect(elapsed).toBeLessThan(2_200)
  })

  it('will-quit leaves when before-quit did not run', async () => {
    const mod = (await import('./teams-meeting-presence')) as {
      bindTeamsPresenceQuit?: (app: QuitApp, presence: Presence) => QuitApp
    }
    const bind = mod.bindTeamsPresenceQuit as (app: QuitApp, presence: Presence) => QuitApp
    const box = harness()
    const quit = quitHarness()
    bind(quit.app, box.presence)
    await Promise.resolve()
    await start(box)
    quit.emit('will-quit')
    await drain()
    expect(leaves(box.calls)).toHaveLength(1)
    expect(quit.quits).toBe(0)
  })

  it('leaves without resuming a quit another handler is already holding', async () => {
    const mod = (await import('./teams-meeting-presence')) as {
      bindTeamsPresenceQuit?: (app: QuitApp, presence: Presence) => QuitApp
    }
    const bind = mod.bindTeamsPresenceQuit as (app: QuitApp, presence: Presence) => QuitApp
    const box = harness()
    const quit = quitHarness()
    bind(quit.app, box.presence)
    await Promise.resolve()
    await start(box)
    quit.emit('before-quit', true)
    await drain()
    expect(quit.prevented).toBe(0)
    expect(quit.quits).toBe(0)
    expect(leaves(box.calls)).toHaveLength(1)
  })
})
