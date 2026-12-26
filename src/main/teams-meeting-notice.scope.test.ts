import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { DEFAULT_SETTINGS } from '@shared/ipc'
import { TEAMS_NOTICE_LINES, TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { type TeamsNoticeDeps, resetTeamsNoticeMemory, tellTeamsMeetingChat } from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const THREAD = '19:meeting_abc123@thread.v2'
const CLASSIC = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0`
const SHORT = 'https://teams.microsoft.com/meet/123456789?p=abc'
const PERMISSION = TEAMS_NOTICE_LINES['no-token']
const temps: string[] = []

const naive = (iso: string): string => iso.replace(/Z$/, '')
const event = (start: string, end: string, joinUrl?: string, extra: Record<string, unknown> = {}) => ({
  start: { dateTime: naive(start) },
  end: { dateTime: naive(end) },
  onlineMeeting: joinUrl ? { joinUrl } : null,
  subject: 'Weekly review',
  ...extra
})
const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC)
const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as unknown as Response

function askedToPost(getToken: TeamsNoticeDeps['getToken']): boolean {
  return vi.mocked(getToken).mock.calls.some((call) => call[0].includes('ChatMessage.Send'))
}

function deps(events: unknown[], opts: { token?: (scopes: string[]) => string | null; meeting?: unknown } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const toldDir = mkdtempSync(join(tmpdir(), 'teams-notice-scope-'))
  temps.push(toldDir)
  const lines: string[] = []
  const token = opts.token ?? ((): string | null => 'tok')
  const d: TeamsNoticeDeps = {
    now: () => NOW,
    toldDir,
    callTitles: async () => ['Weekly review | Microsoft Teams'],
    readLogo: async () => Buffer.from('iVBORw0KGgo=', 'base64'),
    getToken: vi.fn(async (scopes: string[]) => token(scopes)),
    log: vi.fn(),
    notify: (line) => lines.push(line),
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: events })
      if (url.includes('/onlineMeetings')) return opts.meeting ? ok(opts.meeting) : ok({ value: [] })
      if (url.includes('/messages')) return ok({ id: 'm1' })
      return ok({})
    }) as unknown as typeof fetch
  }
  return { d, calls, lines, toldDir }
}

/** Calendar consent can succeed while ChatMessage.Send is still refused. That is the QA profile. */
function splitToken(scopes: string[]): string | null {
  return scopes.includes('ChatMessage.Send') ? null : 'tok'
}

function sameScopes(scopes: string[], expected: readonly string[]): boolean {
  return scopes.length === expected.length && expected.every((scope, index) => scopes[index] === scope)
}

/** A token only for an exact list. Any other list, including a bundled one, is refused. */
function exactToken(granted: readonly (readonly string[])[]): (scopes: string[]) => string | null {
  return (scopes) => (granted.some((list) => sameScopes(scopes, list)) ? `tok:${scopes.join(',')}` : null)
}

function scopeLists(getToken: TeamsNoticeDeps['getToken']): string[][] {
  return vi.mocked(getToken).mock.calls.map((call) => call[0])
}

function know(d: TeamsNoticeDeps, events: unknown): void {
  Object.assign(d, { knownEvents: typeof events === 'function' ? events : () => events })
}

afterEach(() => {
  resetTeamsNoticeMemory()
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('Teams notice is not attempted without one current meeting [MF-109]', () => {
  it('keeps the default on and the posted sentence, and only says nobody was told when the calendar has no meeting', async () => {
    expect(DEFAULT_SETTINGS.teamsChatNotice).toBe(true)
    expect(TEAMS_NOTICE_TEXT).toBe('Métis is recording this call.')
    const { d, calls, lines } = deps([], { token: splitToken })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(askedToPost(d.getToken)).toBe(false)
    expect(JSON.stringify(vi.mocked(d.log).mock.calls)).not.toContain(THREAD)
  })

  it('does not show the permission banner when no meeting can be read', async () => {
    const { d, calls, lines } = deps([], { token: () => null })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(calls).toEqual([])
    expect(askedToPost(d.getToken)).toBe(false)
    expect(lines.join('')).not.toContain('no permission')
  })

  it('a known-empty calendar does not fetch a token or call the network', async () => {
    const { d, calls, lines } = deps([NOW_EVENT], { token: splitToken })
    know(d, [])
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(d.getToken).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
  })

  it('two known Teams meetings at once post nothing, ask for no token, and say so in one line', async () => {
    const rows = [
      event('2026-11-24T09:00:00Z', '2026-11-24T10:00:00Z', CLASSIC),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z'),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z', SHORT, { isCancelled: true }),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z', CLASSIC),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z', SHORT)
    ]
    const { d, calls, lines } = deps([NOW_EVENT], { token: splitToken })
    know(d, rows)
    expect(await tellTeamsMeetingChat(true, d)).toBe('two-meetings')
    expect(d.getToken).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(lines).toEqual([TEAMS_NOTICE_LINES['two-meetings']])
  })

  it('a known calendar with no Teams meeting on now does not fetch a token or banner', async () => {
    const rows = [
      event('2026-11-24T09:00:00Z', '2026-11-24T10:00:00Z', CLASSIC),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z'),
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z', SHORT, { isCancelled: true })
    ]
    const { d, calls, lines } = deps([NOW_EVENT], { token: splitToken })
    know(d, rows)
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(d.getToken).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
  })

  it.each(['darwin', 'win32'] as const)('stays silent with no meeting on %s', async (platform) => {
    const previous = process.platform
    Object.defineProperty(process, 'platform', { value: platform })
    try {
      const { d, calls, lines } = deps([], { token: splitToken })
      expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
      expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
      expect(askedToPost(d.getToken)).toBe(false)
      expect(calls.some((call) => call.url.includes('/messages'))).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', { value: previous })
    }
  })

  it('a calendar error, a bad body, or a thrown read does not post', async () => {
    const denied = deps([])
    denied.d.fetch = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }) as Response)
    expect(await tellTeamsMeetingChat(true, denied.d)).toBe('no-teams-meeting')
    expect(denied.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(askedToPost(denied.d.getToken)).toBe(false)

    const broken = deps([])
    const badJson = async (): Promise<unknown> => {
      throw new Error('bad json')
    }
    broken.d.fetch = vi.fn(async () => ({ ok: true, status: 200, json: badJson }) as Response)
    expect(await tellTeamsMeetingChat(true, broken.d)).toBe('no-teams-meeting')
    expect(broken.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])

    const thrown = deps([NOW_EVENT])
    thrown.d.fetch = vi.fn(async () => {
      throw new Error('timeout')
    }) as unknown as typeof fetch
    expect(await tellTeamsMeetingChat(true, thrown.d)).toBe('no-teams-meeting')
    expect(thrown.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(thrown.lines.join('')).not.toContain(TEAMS_NOTICE_LINES.failed)
  })

  it('a known calendar that throws or is not a list does not post', async () => {
    const boom = deps([NOW_EVENT])
    know(boom.d, () => {
      throw new Error('calendar reader failed')
    })
    await expect(tellTeamsMeetingChat(true, boom.d)).resolves.toBe('no-teams-meeting')
    expect(boom.d.getToken).not.toHaveBeenCalled()
    expect(boom.calls).toEqual([])
    expect(boom.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])

    const odd = deps([NOW_EVENT])
    know(odd.d, () => 'nope')
    expect(await tellTeamsMeetingChat(true, odd.d)).toBe('no-teams-meeting')
    expect(odd.d.getToken).not.toHaveBeenCalled()
    expect(odd.calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(odd.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
  })

  it('two Listens with no meeting post nothing', async () => {
    const { d, calls, lines } = deps([], { token: splitToken })
    const both = await Promise.all([tellTeamsMeetingChat(true, d), tellTeamsMeetingChat(true, d)])
    expect(both).toEqual(['no-teams-meeting', 'no-teams-meeting'])
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting'], TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(askedToPost(d.getToken)).toBe(false)
  })

  it('still says there is no post permission when one meeting is confirmed and the post token is missing', async () => {
    const { d, calls, lines } = deps([NOW_EVENT], { token: splitToken })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-token')
    expect(lines).toEqual([PERMISSION])
    expect(PERMISSION).toContain('no permission to post')
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(askedToPost(d.getToken)).toBe(true)
    const scopes = vi.mocked(d.getToken).mock.calls.map((call) => call[0])
    expect(scopes.some((scope) => !scope.includes('ChatMessage.Send'))).toBe(true)
  })

  it('posts the same sentence from a known classic meeting without reading the calendar again', async () => {
    const { d, calls, lines } = deps([], { token: () => 'tok' })
    know(d, [NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(lines[0]).toContain(TEAMS_NOTICE_TEXT)
    const post = calls.find((call) => call.url.includes('/messages'))
    expect(JSON.parse(String(post?.init?.body)).body.content).toContain(TEAMS_NOTICE_TEXT)
    expect(calls.some((call) => call.url.includes('/calendarView'))).toBe(false)
    expect(askedToPost(d.getToken)).toBe(true)
  })

  it('resolves a known short link without a calendar read, then posts', async () => {
    const { d, calls } = deps([], {
      token: () => 'tok',
      meeting: { value: [{ chatInfo: { threadId: THREAD } }] }
    })
    know(d, [event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT)])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(calls.some((call) => call.url.includes('/calendarView'))).toBe(false)
    expect(calls.some((call) => call.url.includes('/onlineMeetings'))).toBe(true)
    expect(calls.some((call) => call.url.includes('/messages'))).toBe(true)
  })

  it('a chat already told on disk does not ask for the post token again', async () => {
    const first = deps([], { token: () => 'tok' })
    know(first.d, [NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('posted')
    resetTeamsNoticeMemory()
    const second = deps([], { token: splitToken })
    second.d.toldDir = first.toldDir
    know(second.d, [NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, second.d)).toBe('already-told')
    expect(second.lines).toEqual([TEAMS_NOTICE_LINES['already-told']])
    expect(askedToPost(second.d.getToken)).toBe(false)
    expect(second.calls.filter((call) => call.url.includes('/messages'))).toEqual([])
  })

  it('a second Listen for a known meeting does not request the post token again', async () => {
    const { d, calls } = deps([], { token: () => 'tok' })
    know(d, [NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    vi.mocked(d.getToken).mockClear()
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(askedToPost(d.getToken)).toBe(false)
    expect(calls.filter((call) => call.url.includes('/messages'))).toHaveLength(1)
  })

  it('posts a current classic meeting with the calendar and chat scopes sign-in can grant', async () => {
    const { d, calls, lines } = deps([NOW_EVENT], {
      token: exactToken([['Calendars.Read'], ['ChatMessage.Send']])
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(calls.filter((call) => call.url.includes('/calendarView'))).toHaveLength(1)
    const post = calls.find((call) => call.url.includes('/messages'))
    expect(calls.filter((call) => call.url.includes('/messages'))).toHaveLength(1)
    expect(JSON.parse(String(post?.init?.body)).body.content).toContain('Métis is recording this call.')
    expect(post?.init?.headers).toMatchObject({ Authorization: 'Bearer tok:ChatMessage.Send' })
    const view = calls.find((call) => call.url.includes('/calendarView'))
    expect(view?.init?.headers).toMatchObject({ Authorization: 'Bearer tok:Calendars.Read' })
    expect(scopeLists(d.getToken)).toEqual([['Calendars.Read'], ['ChatMessage.Send']])
    expect(scopeLists(d.getToken).some((scopes) => scopes.includes('OnlineMeetings.Read'))).toBe(false)
    expect(lines[0]).toContain(TEAMS_NOTICE_TEXT)
  })

  it('shows the permission line when a classic meeting has no chat-send token', async () => {
    const { d, calls, lines } = deps([NOW_EVENT], { token: exactToken([['Calendars.Read']]) })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-token')
    expect(lines).toEqual([PERMISSION])
    expect(calls.filter((call) => call.url.includes('/calendarView'))).toHaveLength(1)
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(scopeLists(d.getToken)).toEqual([['Calendars.Read'], ['ChatMessage.Send']])
  })

  it('resolves one current short link with OnlineMeetings.Read alone, then posts', async () => {
    const row = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT)
    const { d, calls } = deps([row], {
      token: exactToken([['Calendars.Read'], ['OnlineMeetings.Read'], ['ChatMessage.Send']]),
      meeting: { value: [{ chatInfo: { threadId: THREAD } }] }
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(calls.filter((call) => call.url.includes('/calendarView'))).toHaveLength(1)
    const meeting = calls.find((call) => call.url.includes('/onlineMeetings'))
    expect(calls.filter((call) => call.url.includes('/onlineMeetings'))).toHaveLength(1)
    expect(meeting?.init?.headers).toMatchObject({ Authorization: 'Bearer tok:OnlineMeetings.Read' })
    expect(calls.filter((call) => call.url.includes('/messages'))).toHaveLength(1)
    const online = scopeLists(d.getToken).filter((scopes) => sameScopes(scopes, ['OnlineMeetings.Read']))
    expect(online).toHaveLength(1)
    expect(scopeLists(d.getToken)).toEqual([['Calendars.Read'], ['OnlineMeetings.Read'], ['ChatMessage.Send']])
  })

  it('an empty calendar, a calendar error, or a missing calendar token posts nothing', async () => {
    const granted = exactToken([['Calendars.Read'], ['ChatMessage.Send'], ['OnlineMeetings.Read']])
    const empty = deps([], { token: granted })
    expect(await tellTeamsMeetingChat(true, empty.d)).toBe('no-teams-meeting')
    expect(empty.calls.filter((call) => call.url.includes('/calendarView'))).toHaveLength(1)
    expect(askedToPost(empty.d.getToken)).toBe(false)
    expect(empty.calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(empty.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])

    const seen: string[] = []
    const denied = deps([NOW_EVENT], { token: granted })
    denied.d.fetch = vi.fn(async (input: string | URL | Request) => {
      seen.push(String(input))
      return { ok: false, status: 403, json: async () => ({}) } as Response
    })
    expect(await tellTeamsMeetingChat(true, denied.d)).toBe('no-teams-meeting')
    expect(scopeLists(denied.d.getToken)).toEqual([['Calendars.Read']])
    expect(seen.some((url) => url.includes('/calendarView'))).toBe(true)
    expect(seen.some((url) => url.includes('/messages'))).toBe(false)
    expect(askedToPost(denied.d.getToken)).toBe(false)
    expect(denied.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])

    const unsigned = deps([NOW_EVENT], {
      token: exactToken([['ChatMessage.Send'], ['OnlineMeetings.Read']])
    })
    expect(await tellTeamsMeetingChat(true, unsigned.d)).toBe('no-teams-meeting')
    expect(unsigned.calls).toEqual([])
    expect(scopeLists(unsigned.d.getToken)).toEqual([['Calendars.Read']])
    expect(askedToPost(unsigned.d.getToken)).toBe(false)
    expect(unsigned.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
  })

  it('does not post a short link when OnlineMeetings.Read is refused', async () => {
    const row = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT)
    const { d, calls, lines } = deps([row], {
      token: exactToken([['Calendars.Read'], ['ChatMessage.Send']]),
      meeting: { value: [{ chatInfo: { threadId: THREAD } }] }
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-chat')
    expect(calls.filter((call) => call.url.includes('/calendarView'))).toHaveLength(1)
    expect(calls.filter((call) => call.url.includes('/onlineMeetings'))).toEqual([])
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(askedToPost(d.getToken)).toBe(false)
    expect(scopeLists(d.getToken)).toEqual([['Calendars.Read'], ['OnlineMeetings.Read']])
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-chat']])
    expect(lines.join('')).not.toContain('no permission')
  })

  it('does not post when a short link resolves to no thread id', async () => {
    const row = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT)
    const { d, calls, lines } = deps([row], {
      token: exactToken([['Calendars.Read'], ['OnlineMeetings.Read'], ['ChatMessage.Send']]),
      meeting: { value: [{ chatInfo: {} }] }
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-chat')
    expect(calls.filter((call) => call.url.includes('/onlineMeetings'))).toHaveLength(1)
    expect(calls.filter((call) => call.url.includes('/messages'))).toEqual([])
    expect(askedToPost(d.getToken)).toBe(false)
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-chat']])
  })
})
