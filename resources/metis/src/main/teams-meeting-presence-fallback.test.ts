import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  auditTeamsPresence: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { resetTeamsNoticeMemory } from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const THREAD = '19:meeting_fictitious01@thread.v2'
const JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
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
  authorization: string
}

interface Presence {
  onStart: (settings: typeof configured) => void
  onStop: () => Promise<void> | void
  finishExit: (boundMs?: number) => Promise<void>
  hasExitWork: () => boolean
}

const naive = (iso: string): string => iso.replace(/Z$/, '').replace(/\.000$/, '')
const liveEvent = () => ({
  start: { dateTime: naive('2026-11-24T10:00:00Z') },
  end: { dateTime: naive('2026-11-24T10:30:00Z') },
  onlineMeeting: { joinUrl: JOIN }
})

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

let createTeamsMeetingPresence: (deps: Record<string, unknown>) => Presence

function router(opts: {
  presence?: () => Promise<Response> | Response
  messages?: () => Response
  calendar?: () => Response | Promise<Response>
}) {
  const calls: Call[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({
      url,
      method: (init?.method ?? 'GET').toUpperCase(),
      authorization: headers.get('authorization') ?? ''
    })
    if (url.includes('/v1/presence/join')) return opts.presence ? opts.presence() : json(200, { state: 'announced' })
    if (url.includes('/v1/presence/leave')) return json(200, { state: 'left' })
    if (url.includes('calendarView')) return opts.calendar ? opts.calendar() : json(200, { value: [liveEvent()] })
    if (url.includes('/messages')) return opts.messages ? opts.messages() : json(201, { id: 'm1' })
    return json(404, {})
  }
  return { fetch, calls }
}

function harness(
  over: Record<string, unknown> = {},
  route: Parameters<typeof router>[0] = {}
): { presence: Presence; calls: Call[]; audit: ReturnType<typeof vi.fn> } {
  const routed = router(route)
  const audit = vi.fn()
  const presence = createTeamsMeetingPresence({
    now: () => NOW,
    getToken: async (scopes: string[]) => {
      if (scopes.includes('Calendars.Read') || scopes.includes('ChatMessage.Send')) return 'graph-token'
      if (scopes.length === 1 && scopes[0] === SCOPE) return 'presence-token'
      return null
    },
    fetch: routed.fetch,
    log: () => undefined,
    notify: () => undefined,
    audit,
    randomId: () => REQUEST,
    boundMs: 1_000,
    toldDir: mkdtempSync(join(tmpdir(), 'asktoto-presence-')),
    ...over
  })
  return { presence, calls: routed.calls, audit }
}

const joins = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/join'))
const cards = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/messages'))
const leaves = (calls: Call[]): Call[] => calls.filter((call) => call.url.includes('/v1/presence/leave'))

async function idle(presence: Presence): Promise<void> {
  await vi.waitFor(() => expect(presence.hasExitWork()).toBe(false))
}

describe('Teams presence fallback does not silence the meeting', () => {
  beforeAll(async () => {
    const mod = await import('./teams-meeting-presence')
    createTeamsMeetingPresence = mod.createTeamsMeetingPresence as unknown as (
      deps: Record<string, unknown>
    ) => Presence
  })

  afterEach(() => {
    resetTeamsNoticeMemory()
  })

  it('does not card when Listen stops before a 503, and the next Listen joins', async () => {
    let release: ((response: Response) => void) | undefined
    const box = harness(
      {},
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
    release?.(json(503, { state: 'disabled' }))
    await idle(box.presence)
    expect(cards(box.calls)).toHaveLength(0)
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(2))
    expect(cards(box.calls)).toHaveLength(0)
    box.presence.onStop()
    release?.(json(503, { state: 'disabled' }))
    await idle(box.presence)
    expect(cards(box.calls)).toHaveLength(0)
  })

  it('sends a new join when the presence call times out after Listen stops', async () => {
    const box = harness({ boundMs: 500 }, { presence: () => new Promise<Response>(() => undefined) })
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    box.presence.onStop()
    await idle(box.presence)
    expect(cards(box.calls)).toHaveLength(0)
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(2))
    expect(cards(box.calls)).toHaveLength(0)
    box.presence.onStop()
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(2)
    expect(cards(box.calls)).toHaveLength(0)
  })

  it('retries the join after a failed chat post and does not post a second card', async () => {
    const box = harness(
      {},
      {
        presence: () => json(503, { state: 'disabled' }),
        messages: () => json(500, {})
      }
    )
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toHaveLength(1)
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'disabled' })
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(2)
    expect(cards(box.calls)).toHaveLength(1)
  })

  it('does not join after a card that followed a calendar failure', async () => {
    let calendars = 0
    const box = harness(
      {},
      {
        presence: () => json(200, { state: 'announced' }),
        calendar: () => {
          calendars += 1
          if (calendars === 1) throw new TypeError('offline')
          return json(200, { value: [liveEvent()] })
        }
      }
    )
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(cards(box.calls)).toHaveLength(1)
    expect(joins(box.calls)).toHaveLength(0)
    expect(box.audit).toHaveBeenCalledTimes(1)
    expect(box.audit).toHaveBeenCalledWith('teams.presence.fallback', { reason: 'network' })
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(0)
    expect(cards(box.calls)).toHaveLength(1)
  })

  it('leaves with the join bearer when acceptance arrives after the exit ceiling', async () => {
    let release: ((response: Response) => void) | undefined
    let presenceTokens = 0
    const box = harness(
      {
        boundMs: 5_000,
        getToken: async (scopes: string[]) => {
          if (scopes.length === 1 && scopes[0] === SCOPE) {
            presenceTokens += 1
            return presenceTokens === 1 ? 'presence-token' : null
          }
          if (scopes.includes('Calendars.Read') || scopes.includes('ChatMessage.Send')) return 'graph-token'
          return null
        }
      },
      {
        presence: () =>
          new Promise<Response>((resolve) => {
            release = resolve
          })
      }
    )
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    await box.presence.finishExit(30)
    expect(leaves(box.calls)).toHaveLength(0)
    release?.(json(200, { state: 'announced' }))
    await idle(box.presence)
    expect(leaves(box.calls)).toHaveLength(1)
    const leave = leaves(box.calls)[0]
    expect(leave.authorization).toBe('Bearer presence-token')
    expect(presenceTokens).toBe(1)
  })

  it('joins after a failed card, then cards again once that bot has left', async () => {
    let n = 0
    const box = harness(
      {},
      {
        presence: () => {
          n += 1
          if (n === 2) return json(200, { state: 'announced' })
          return json(503, { state: 'disabled' })
        },
        messages: () => json(500, {})
      }
    )
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(1)
    expect(cards(box.calls)).toHaveLength(1)
    box.presence.onStart(configured)
    await vi.waitFor(() => {
      expect(box.audit).toHaveBeenCalledWith('teams.presence.requested', { state: 'announced' })
    })
    expect(joins(box.calls)).toHaveLength(2)
    expect(cards(box.calls)).toHaveLength(1)
    await box.presence.onStop()
    box.presence.onStart(configured)
    await idle(box.presence)
    expect(joins(box.calls)).toHaveLength(3)
    expect(cards(box.calls)).toHaveLength(2)
  })

  it('leaves with the stored join bearer when the exit ceiling beats a hung token refetch', async () => {
    let presenceCalls = 0
    const box = harness({
      boundMs: 5_000,
      getToken: async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          if (presenceCalls > 1) return new Promise<string | null>(() => undefined)
          return 'presence-token'
        }
        if (scopes.includes('Calendars.Read') || scopes.includes('ChatMessage.Send')) return 'graph-token'
        return null
      }
    })
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    const began = Date.now()
    await box.presence.finishExit(30)
    expect(Date.now() - began).toBeLessThan(350)
    expect(leaves(box.calls)).toHaveLength(1)
    expect(leaves(box.calls)[0]?.authorization).toBe('Bearer presence-token')
    expect(presenceCalls).toBe(2)
    expect(cards(box.calls)).toHaveLength(0)
  })

  it('leaves with the stored join bearer when the token refetch returns nothing', async () => {
    let presenceCalls = 0
    const box = harness({
      getToken: async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          return presenceCalls === 1 ? 'presence-token' : null
        }
        if (scopes.includes('Calendars.Read') || scopes.includes('ChatMessage.Send')) return 'graph-token'
        return null
      }
    })
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    const began = Date.now()
    await box.presence.finishExit(500)
    expect(Date.now() - began).toBeLessThan(350)
    expect(leaves(box.calls)).toHaveLength(1)
    expect(leaves(box.calls)[0]?.authorization).toBe('Bearer presence-token')
    expect(presenceCalls).toBe(2)
    expect(cards(box.calls)).toHaveLength(0)
  })

  it('does not use the stored bearer when a newer Listen has already accepted', async () => {
    let releaseLeave: ((token: string | null) => void) | undefined
    let presenceCalls = 0
    const box = harness({
      boundMs: 5_000,
      getToken: async (scopes: string[]) => {
        if (scopes.length === 1 && scopes[0] === SCOPE) {
          presenceCalls += 1
          if (presenceCalls === 2) {
            return new Promise<string | null>((resolve) => {
              releaseLeave = resolve
            })
          }
          return 'presence-token'
        }
        if (scopes.includes('Calendars.Read') || scopes.includes('ChatMessage.Send')) return 'graph-token'
        return null
      }
    })
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(1))
    const exiting = box.presence.finishExit(2_000)
    box.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(box.calls)).toHaveLength(2))
    releaseLeave?.(null)
    await exiting
    expect(leaves(box.calls)).toHaveLength(0)
    expect(cards(box.calls)).toHaveLength(0)
  })

  it('does not join or card when the told file has a fresh row, and joins when that row is old', async () => {
    const seed = (dir: string, at: number): void => {
      const id = createHash('sha256').update(THREAD).digest('hex')
      writeFileSync(join(dir, 'teams-notice-told.json'), JSON.stringify([{ id, at }]))
    }
    const freshDir = mkdtempSync(join(tmpdir(), 'asktoto-told-fresh-'))
    seed(freshDir, NOW)
    const fresh = harness({ toldDir: freshDir })
    fresh.presence.onStart(configured)
    await idle(fresh.presence)
    expect(joins(fresh.calls)).toHaveLength(0)
    expect(cards(fresh.calls)).toHaveLength(0)
    fresh.presence.onStart(configured)
    await idle(fresh.presence)
    expect(joins(fresh.calls)).toHaveLength(0)
    expect(cards(fresh.calls)).toHaveLength(0)

    const oldDir = mkdtempSync(join(tmpdir(), 'asktoto-told-old-'))
    seed(oldDir, NOW - 8 * 24 * 60 * 60 * 1000)
    const old = harness({ toldDir: oldDir })
    old.presence.onStart(configured)
    await vi.waitFor(() => expect(joins(old.calls)).toHaveLength(1))
    expect(cards(old.calls)).toHaveLength(0)
    await old.presence.onStop()
  })
})
