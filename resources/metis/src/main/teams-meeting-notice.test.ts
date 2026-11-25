import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({ auditLog: vi.fn(), mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { TEAMS_NOTICE_LINES } from '@shared/teams-chat-notice'
import { auditLog } from './logger'
import {
  TEAMS_NOTICE_SCOPES,
  TEAMS_NOTICE_TEXT,
  type TeamsNoticeDeps,
  currentTeamsJoinUrl,
  resetTeamsNoticeMemory,
  tellTeamsMeetingChat,
  threadIdFromJoinUrl
} from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const THREAD = '19:meeting_abc123@thread.v2'
const CLASSIC_JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0?context=%7b%7d`
const SHORT_JOIN = 'https://teams.microsoft.com/meet/123456789?p=abc'

const naive = (iso: string): string => iso.replace(/Z$/, '').replace(/\.000$/, '')
const event = (start: string, end: string, joinUrl?: string, extra: Record<string, unknown> = {}) => ({
  start: { dateTime: naive(start) },
  end: { dateTime: naive(end) },
  onlineMeeting: joinUrl ? { joinUrl } : null,
  ...extra
})

const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as unknown as Response
const fail = () => ({ ok: false, status: 403, json: async () => ({}) }) as unknown as Response

function deps(events: unknown[], opts: { token?: string | null; meeting?: unknown; post?: Response } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const d: TeamsNoticeDeps = {
    now: () => NOW,
    getToken: vi.fn(async () => (opts.token === undefined ? 'tok' : opts.token)),
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: events })
      if (url.includes('/onlineMeetings')) return opts.meeting ? ok(opts.meeting) : fail()
      if (url.includes('/messages')) return opts.post ?? ok({ id: 'm1' })
      return fail()
    }) as unknown as typeof fetch,
    log: vi.fn()
  }
  return { d, calls }
}

afterEach(() => {
  resetTeamsNoticeMemory()
  vi.mocked(auditLog).mockClear()
})

describe('Teams chat notice', () => {
  it('posts the notice once in the chat of the Teams meeting happening now', async () => {
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(d.getToken).toHaveBeenCalledWith(TEAMS_NOTICE_SCOPES)
    expect(vi.mocked(auditLog)).toHaveBeenCalledWith('teams.notice.posted', {})
    const post = calls.find((c) => c.url.includes('/messages'))
    expect(post?.url).toBe(`https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(THREAD)}/messages`)
    expect(post?.init?.method).toBe('POST')
    expect(JSON.parse(String(post?.init?.body))).toEqual({ body: { contentType: 'text', content: TEAMS_NOTICE_TEXT } })
    // A second Listen in the same meeting tells nobody again.
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(calls.filter((c) => c.url.includes('/messages'))).toHaveLength(1)
  })

  it('does nothing at all while the setting is off', async () => {
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(false, d)).toBe('off')
    expect(d.getToken).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it('stays quiet without a Graph token (permission not granted yet, or signed out)', async () => {
    const { d, calls } = deps([], { token: null })
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-token')
    expect(calls).toEqual([])
  })

  it('posts nothing when no Teams meeting is on the calendar right now', async () => {
    const { d, calls } = deps([
      event('2026-11-24T09:00:00Z', '2026-11-24T10:00:00Z', CLASSIC_JOIN), // just ended
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z'), // no Teams link
      event('2026-11-24T10:00:00Z', '2026-11-24T11:00:00Z', SHORT_JOIN, { isCancelled: true })
    ])
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false)
  })

  it('resolves a short join link to its chat through Graph', async () => {
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT_JOIN)], {
      meeting: { value: [{ chatInfo: { threadId: THREAD } }] }
    })
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(calls.some((c) => c.url.includes(`/chats/${encodeURIComponent(THREAD)}/messages`))).toBe(true)
  })

  it('reports no-chat when Graph cannot resolve a short link', async () => {
    const { d } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT_JOIN)])
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-chat')
  })

  it('a refused post is reported and can be tried again on the next Listen', async () => {
    const { d } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)], { post: fail() })
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    const again = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
  })

  it('a thrown fetch never escapes', async () => {
    const { d } = deps([])
    d.fetch = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
  })
})

describe('the person is told what happened, in one line', () => {
  const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)

  async function lineFor(events: unknown[], opts: Parameters<typeof deps>[1] = {}, enabled = true): Promise<string[]> {
    const { d } = deps(events, opts)
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    await tellTeamsMeetingChat(enabled, d)
    return lines
  }

  it('says posted, then already told, then each way it could not post', async () => {
    const { d } = deps([NOW_EVENT])
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    await tellTeamsMeetingChat(true, d)
    await tellTeamsMeetingChat(true, d)
    expect(lines).toEqual([TEAMS_NOTICE_LINES.posted, TEAMS_NOTICE_LINES['already-told']])
    resetTeamsNoticeMemory()
    expect(await lineFor([NOW_EVENT], { token: null })).toEqual([TEAMS_NOTICE_LINES['no-token']])
    expect(await lineFor([])).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(await lineFor([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT_JOIN)])).toEqual([
      TEAMS_NOTICE_LINES['no-chat']
    ])
    expect(await lineFor([NOW_EVENT], { post: fail() })).toEqual([TEAMS_NOTICE_LINES.failed])
  })

  it('says nothing while the setting is off, and a failing display never changes the outcome', async () => {
    expect(await lineFor([NOW_EVENT], {}, false)).toEqual([])
    const { d } = deps([NOW_EVENT])
    d.notify = () => {
      throw new Error('window gone')
    }
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
  })

  it('every line is one plain sentence with no meeting content', () => {
    for (const line of Object.values(TEAMS_NOTICE_LINES)) {
      expect(line.length).toBeLessThan(140)
      expect(line).not.toMatch(/[\n]/)
    }
  })
})

describe('current Teams meeting selection', () => {
  it('counts a Listen up to 10 minutes before the start, and refuses to guess between overlapping Teams meetings', () => {
    const early = currentTeamsJoinUrl([event('2026-11-24T10:14:00Z', '2026-11-24T11:00:00Z', 'a')], NOW)
    expect(early).toBe('a')
    const tooEarly = currentTeamsJoinUrl([event('2026-11-24T10:16:00Z', '2026-11-24T11:00:00Z', 'a')], NOW)
    expect(tooEarly).toBeNull()
    const overlap = currentTeamsJoinUrl(
      [
        event('2026-11-24T09:00:00Z', '2026-11-24T11:00:00Z', 'long'),
        event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', 'now')
      ],
      NOW
    )
    expect(overlap).toBeNull()
    const sameLinkTwice = currentTeamsJoinUrl(
      [
        event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', 'a'),
        event('2026-11-24T10:01:00Z', '2026-11-24T10:30:00Z', 'a')
      ],
      NOW
    )
    expect(sameLinkTwice).toBe('a')
  })

  it('reads the thread id out of a classic join link only', () => {
    expect(threadIdFromJoinUrl(CLASSIC_JOIN)).toBe(THREAD)
    expect(threadIdFromJoinUrl(SHORT_JOIN)).toBeNull()
    expect(threadIdFromJoinUrl('https://teams.microsoft.com/l/meetup-join/not-a-thread/0')).toBeNull()
  })
})

describe('Teams notice audit, overlap and failure lines [SEC-05]', () => {
  const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)

  it('audits teams.notice.posted exactly once per post, and not for a repeat, a refusal or an off setting', async () => {
    const { d } = deps([NOW_EVENT])
    await tellTeamsMeetingChat(true, d)
    await tellTeamsMeetingChat(true, d) // already-told
    expect(vi.mocked(auditLog).mock.calls.filter((c) => c[0] === 'teams.notice.posted')).toHaveLength(1)
    resetTeamsNoticeMemory()
    vi.mocked(auditLog).mockClear()
    await tellTeamsMeetingChat(true, deps([NOW_EVENT], { post: fail() }).d)
    await tellTeamsMeetingChat(false, deps([NOW_EVENT]).d)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
  })

  it('refuses to post when two different Teams meetings overlap, and says so in one line', async () => {
    const { d, calls } = deps([
      event('2026-11-24T09:00:00Z', '2026-11-24T11:00:00Z', CLASSIC_JOIN),
      event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', `${CLASSIC_JOIN}&second`)
    ])
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
  })

  it('a thrown fetch gives the failed outcome line', async () => {
    const { d } = deps([])
    d.fetch = vi.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(lines).toEqual([TEAMS_NOTICE_LINES.failed])
  })
})
