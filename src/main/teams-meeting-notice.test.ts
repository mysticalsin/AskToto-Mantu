import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const graphToken = vi.hoisted(() => ({
  impl: async (_scopes: string[]): Promise<string | null> => null
}))

vi.mock('electron')
vi.mock('./open-window-titles', () => ({
  openWindowTitles: async () => ['Weekly review | Microsoft Teams']
}))
vi.mock('./auth', () => ({
  getGraphToken: (scopes: string[]) => graphToken.impl(scopes)
}))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { DATA_DISCLOSURES } from '../test-helpers/data-disclosure'
import { COMMAND_CONFIRM_IPC } from '@shared/metis-command-contract'
import { TEAMS_NOTICE_LINES } from '@shared/teams-chat-notice'
import { readModuleSource } from '../test-helpers/module-source'
import { auditLog } from './logger'
import {
  TEAMS_CONSENT_UNREADABLE_LINE,
  TEAMS_NOTICE_TEXT,
  type TeamsNoticeDeps,
  calendarRowsShape,
  calendarRowsSummary,
  currentTeamsJoinUrl,
  findTeamsObjection,
  resetTeamsNoticeMemory,
  tellTeamsMeetingChat,
  threadIdFromJoinUrl
} from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const DAY_MS = 24 * 60 * 60 * 1000
const TOLD_TTL_MS = 7 * DAY_MS
const TOLD_FILE = 'teams-notice-told.json'
const THREAD = '19:meeting_abc123@thread.v2'
const NOTICE = 'Métis is recording this call.'
const NOTICE_HTML = '<img src="../hostedContents/1/$value" width="60" height="32" alt="Mantu"> ' + NOTICE
const LOGO = fileURLToPath(new URL('../../build/teams-notice-logo.png', import.meta.url))
const threadHash = (id: string): string => createHash('sha256').update(id).digest('hex')
const temps: string[] = []
const tempToldDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'teams-notice-'))
  temps.push(dir)
  return dir
}
const CLASSIC_JOIN = `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(THREAD)}/0?context=%7b%7d`
const SHORT_JOIN = 'https://teams.microsoft.com/meet/123456789?p=abc'

const naive = (iso: string): string => iso.replace(/Z$/, '').replace(/\.000$/, '')
const event = (start: string, end: string, joinUrl?: string, extra: Record<string, unknown> = {}) => ({
  start: { dateTime: naive(start) },
  end: { dateTime: naive(end) },
  onlineMeeting: joinUrl ? { joinUrl } : null,
  subject: 'Weekly review',
  ...extra
})
// The notice only posts for a meeting that is happening at `now`. A TTL check that moves the clock
// must bring a meeting with it, or the outcome is no-teams-meeting before the told store is read.
const meetingCovering = (at: number) =>
  event(new Date(at - 5 * 60_000).toISOString(), new Date(at + 25 * 60_000).toISOString(), CLASSIC_JOIN)

const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as unknown as Response
const fail = () => ({ ok: false, status: 403, json: async () => ({}) }) as unknown as Response

interface NoticeBody {
  body: { contentType: string; content: string }
  hostedContents?: Array<{
    '@microsoft.graph.temporaryId': string
    contentBytes: string
    contentType: string
  }>
}

function messageCalls(calls: Array<{ url: string; init?: RequestInit }>): Array<{ url: string; init?: RequestInit }> {
  return calls.filter((call) => call.url.includes('/messages'))
}

function bodyOf(call: { init?: RequestInit } | undefined): NoticeBody {
  return JSON.parse(String(call?.init?.body)) as NoticeBody
}

function deps(
  events: unknown[],
  opts: {
    token?: string | null
    /** Post scopes only. Detection still uses `token` (default `tok`). */
    postToken?: string | null
    meeting?: unknown
    post?: Response
    now?: () => number
    toldDir?: string
  } = {}
) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const toldDir = opts.toldDir ?? tempToldDir()
  const d = {
    now: opts.now ?? (() => NOW),
    toldDir,
    callTitles: async () => ['Weekly review | Microsoft Teams'],
    getToken: vi.fn(async (scopes: string[]) => {
      if (opts.postToken !== undefined && scopes.includes('ChatMessage.Send')) return opts.postToken
      return opts.token === undefined ? 'tok' : opts.token
    }),
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: events })
      if (url.includes('/onlineMeetings')) return opts.meeting ? ok(opts.meeting) : fail()
      if (url.includes('/messages')) return opts.post ?? ok({ id: 'm1' })
      return fail()
    }) as unknown as typeof fetch,
    log: vi.fn()
  } as TeamsNoticeDeps
  return { d, calls, toldDir }
}

type NoticeWindow = {
  isDestroyed: () => boolean
  webContents: { send: (channel: string, payload: unknown) => void }
}

const getAllWindows = vi.fn(() => [] as NoticeWindow[])

afterEach(() => {
  resetTeamsNoticeMemory()
  vi.mocked(auditLog).mockClear()
  vi.unstubAllGlobals()
  graphToken.impl = async () => null
  getAllWindows.mockReset()
  getAllWindows.mockImplementation(() => [])
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('Teams chat notice', () => {
  it('posts the notice once in the chat of the Teams meeting happening now', async () => {
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(TEAMS_NOTICE_TEXT).toBe(NOTICE)
    expect(d.getToken).toHaveBeenCalledWith(['ChatMessage.Send'])
    expect(vi.mocked(d.getToken).mock.calls.map((call) => call[0])).toEqual([['Calendars.Read'], ['ChatMessage.Send']])
    expect(vi.mocked(auditLog)).toHaveBeenCalledWith('teams.notice.posted', { variant: 'card' })
    const post = calls.find((c) => c.url.includes('/messages'))
    expect(post?.url).toBe(`https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(THREAD)}/messages`)
    expect(post?.init?.method).toBe('POST')
    expect(post?.init?.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    const card = bodyOf(post)
    expect(card.body).toEqual({ contentType: 'html', content: NOTICE_HTML })
    expect(Object.keys(card)).toEqual(['body', 'hostedContents'])
    expect(card.hostedContents).toEqual([
      {
        '@microsoft.graph.temporaryId': '1',
        contentBytes: readFileSync(LOGO).toString('base64'),
        contentType: 'image/png'
      }
    ])
    const png = Buffer.from(card.hostedContents?.[0].contentBytes ?? '', 'base64')
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(card.hostedContents?.[0].contentBytes).not.toContain(THREAD)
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
    expect(await tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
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
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)], { post: fail() })
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(messageCalls(calls)).toHaveLength(1)
    expect(bodyOf(messageCalls(calls)[0]).body.contentType).toBe('html')
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    const again = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
  })

  it('a thrown fetch never escapes', async () => {
    const live = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)
    const { d } = deps([live])
    d.fetch = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/calendarView')) return ok({ value: [live] })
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
    expect(await lineFor([NOW_EVENT], { postToken: null })).toEqual([TEAMS_NOTICE_LINES['no-token']])
    expect(await lineFor([])).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(await lineFor([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', SHORT_JOIN)])).toEqual([
      TEAMS_NOTICE_LINES['no-chat']
    ])
    expect(await lineFor([NOW_EVENT], { post: fail() })).toEqual([TEAMS_NOTICE_LINES.failed])
  })

  it('a successful post tells the person the same recording sentence the chat received', async () => {
    const { d, calls } = deps([NOW_EVENT])
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(bodyOf(messageCalls(calls)[0]).body.content).toContain(TEAMS_NOTICE_TEXT)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(TEAMS_NOTICE_TEXT)
    expect(lines[0]).not.toContain('taking notes')
    const logged = JSON.stringify((d.log as ReturnType<typeof vi.fn>).mock.calls)
    expect(logged).not.toContain(TEAMS_NOTICE_TEXT)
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
  it('counts a Listen up to 10 minutes before the start, and will not guess overlapping meetings', () => {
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

  it('audits teams.notice.posted once per post, and not for a repeat, a refusal or an off setting', async () => {
    const { d } = deps([NOW_EVENT])
    await tellTeamsMeetingChat(true, d)
    await tellTeamsMeetingChat(true, d) // already-told
    expect(vi.mocked(auditLog).mock.calls.filter((c) => c[0] === 'teams.notice.posted')).toEqual([
      ['teams.notice.posted', { variant: 'card' }]
    ])
    resetTeamsNoticeMemory()
    vi.mocked(auditLog).mockClear()
    await tellTeamsMeetingChat(true, deps([NOW_EVENT], { post: fail() }).d)
    await tellTeamsMeetingChat(false, deps([NOW_EVENT]).d)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
  })

  it('refuses to post or banner when two different Teams meetings overlap', async () => {
    const { d, calls } = deps([
      event('2026-11-24T09:00:00Z', '2026-11-24T11:00:00Z', CLASSIC_JOIN),
      event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', `${CLASSIC_JOIN}&second`)
    ])
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('two-meetings')
    expect(calls.some((c) => c.url.includes('/messages'))).toBe(false)
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
    expect(lines).toEqual([TEAMS_NOTICE_LINES['two-meetings']])
    expect(vi.mocked(d.getToken).mock.calls.some((call) => call[0].includes('ChatMessage.Send'))).toBe(false)
  })

  it('a thrown fetch gives the failed outcome line', async () => {
    const { d } = deps([NOW_EVENT])
    d.fetch = vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes('/calendarView')) return ok({ value: [NOW_EVENT] })
      throw new Error('offline')
    }) as unknown as typeof fetch
    const lines: string[] = []
    d.notify = (line) => lines.push(line)
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(lines).toEqual([TEAMS_NOTICE_LINES.failed])
  })
})

describe('told chats survive a restart for 7 days [MF-42]', () => {
  const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)
  const posts = (calls: Array<{ url: string }>): number => calls.filter((c) => c.url.includes('/messages')).length
  const toldText = (dir: string): string => readFileSync(join(dir, TOLD_FILE), 'utf8')

  async function freshModule(): Promise<typeof import('./teams-meeting-notice')> {
    vi.resetModules()
    const next = await import('./teams-meeting-notice')
    expect(next.resetTeamsNoticeMemory).not.toBe(resetTeamsNoticeMemory)
    return next
  }

  const HOUR_MS = 60 * 60 * 1000

  it('posts nothing twice in the same occurrence, including after a restart', async () => {
    const long = event('2026-11-24T10:00:00Z', '2026-11-24T23:30:00Z', CLASSIC_JOIN)
    const first = deps([long])
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('posted')
    const later = NOW + 13 * HOUR_MS
    const same = deps([long], { toldDir: first.toldDir, now: () => later })
    expect(await tellTeamsMeetingChat(true, same.d)).toBe('already-told')
    const next = await freshModule()
    const second = deps([long], { toldDir: first.toldDir, now: () => later })
    expect(await next.tellTeamsMeetingChat(true, second.d)).toBe('already-told')
    expect(posts(second.calls)).toBe(0)
  })

  it('tells the next occurrence of a daily series', async () => {
    let now = NOW
    const later = NOW + DAY_MS
    const { d, calls } = deps([NOW_EVENT, meetingCovering(later)], { now: () => now })
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    now = later
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(posts(calls)).toBe(2)
  })

  it('tells the next occurrence after a restart and keeps one row for the chat', async () => {
    const first = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('posted')
    const next = await freshModule()
    const later = NOW + 7 * DAY_MS
    const second = deps([meetingCovering(later)], { toldDir: first.toldDir, now: () => later })
    expect(await next.tellTeamsMeetingChat(true, second.d)).toBe('posted')
    expect(posts(second.calls)).toBe(1)
    expect(JSON.parse(toldText(first.toldDir))).toEqual([{ id: threadHash(THREAD), at: later }])
  })

  it('writes only the sha256 of the thread id and the time, mode 0600', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const text = toldText(toldDir)
    expect(text).not.toContain(THREAD)
    expect(text).not.toContain('meeting_abc123')
    expect(JSON.parse(text)).toEqual([{ id: threadHash(THREAD), at: NOW }])
    if (process.platform !== 'win32') expect(statSync(join(toldDir, TOLD_FILE)).mode & 0o777).toBe(0o600)
  })

  it('remembers a cleared in-memory set from the file', async () => {
    const { d, calls } = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    resetTeamsNoticeMemory()
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(posts(calls)).toBe(1)
  })

  it('a huge told file is ignored and replaced with the new hash', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    writeFileSync(join(toldDir, TOLD_FILE), 'x'.repeat(70_000))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const text = toldText(toldDir)
    expect(text.length).toBeLessThan(200)
    expect(text).not.toContain(THREAD)
    expect(JSON.parse(text)).toEqual([{ id: threadHash(THREAD), at: NOW }])
  })

  it('a corrupt file posts once and is rewritten without the raw thread id', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    writeFileSync(join(toldDir, TOLD_FILE), '{not json')
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const text = toldText(toldDir)
    expect(text).not.toContain(THREAD)
    expect(JSON.parse(text)).toEqual([{ id: threadHash(THREAD), at: NOW }])
  })

  it('drops a raw thread id stored beside a valid hash and does not post', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    const id = threadHash(THREAD)
    writeFileSync(join(toldDir, TOLD_FILE), JSON.stringify([{ id, at: NOW, thread: THREAD }]))
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(posts(calls)).toBe(0)
    const text = toldText(toldDir)
    expect(text).not.toContain(THREAD)
    expect(JSON.parse(text)).toEqual([{ id, at: NOW }])
  })

  it('a raw thread id left in the file does not count as already told', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    writeFileSync(join(toldDir, TOLD_FILE), JSON.stringify([{ id: THREAD, at: NOW }, { nope: true }]))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const text = toldText(toldDir)
    expect(text).not.toContain(THREAD)
    expect(JSON.parse(text)).toEqual([{ id: threadHash(THREAD), at: NOW }])
  })

  it('keeps at most 500 hashes and drops the oldest', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    const rows = Array.from({ length: 500 }, (_, i) => ({
      id: threadHash(`seed-${i}`),
      at: NOW - 500 + i
    }))
    writeFileSync(join(toldDir, TOLD_FILE), JSON.stringify(rows))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    const text = toldText(toldDir)
    const parsed = JSON.parse(text) as Array<{ id: string; at: number }>
    expect(parsed).toHaveLength(500)
    expect(parsed.some((row) => row.id === threadHash(THREAD))).toBe(true)
    expect(parsed.some((row) => row.id === threadHash('seed-0'))).toBe(false)
    expect(text).not.toContain(THREAD)
  })

  it('a refused post records nothing, so the next Listen can post', async () => {
    const first = deps([NOW_EVENT], { post: fail() })
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('failed')
    expect(() => toldText(first.toldDir)).toThrow()
    const again = deps([NOW_EVENT], { toldDir: first.toldDir })
    expect(await tellTeamsMeetingChat(true, again.d)).toBe('posted')
    expect(JSON.parse(toldText(first.toldDir))).toEqual([{ id: threadHash(THREAD), at: NOW }])
  })

  it('does nothing and writes nothing while the setting is off', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    expect(await tellTeamsMeetingChat(false, d)).toBe('off')
    expect(d.getToken).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(() => toldText(toldDir)).toThrow()
  })

  it('a disk write failure after a successful post still returns posted and does not post twice', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    // Replace the directory with a regular file after the post succeeds so persisting the told store fails
    // on every OS (including Windows, where chmodSync cannot revoke a directory write bit).
    const baseFetch = d.fetch
    d.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const response = await baseFetch(input, init)
      if (String(input).includes('/messages')) {
        rmSync(toldDir, { recursive: true, force: true })
        writeFileSync(toldDir, 'blocked')
      }
      return response
    }) as unknown as typeof fetch
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(d.log).toHaveBeenCalledWith('[teams-notice] told-store-write-failed')
    expect(posts(calls)).toBe(1)
    expect(() => toldText(toldDir)).toThrow()
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(posts(calls)).toBe(1)
  })

  it('drops expired hashes, ignores a future time, and still honours a live one', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    const id = threadHash(THREAD)
    writeFileSync(
      join(toldDir, TOLD_FILE),
      JSON.stringify([
        { id: threadHash('old-chat'), at: NOW - TOLD_TTL_MS - 1 },
        { id, at: NOW + DAY_MS },
        { id, at: NOW - 60_000 }
      ])
    )
    expect(await tellTeamsMeetingChat(true, d)).toBe('already-told')
    expect(posts(calls)).toBe(0)
    expect(JSON.parse(toldText(toldDir))).toEqual([{ id, at: NOW - 60_000 }])
    expect(toldText(toldDir)).not.toContain(THREAD)
  })

  it('a file of future-dated hashes cannot crowd out the chat just told', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    const future = Array.from({ length: 500 }, (_, i) => ({
      id: threadHash(`future-${i}`),
      at: NOW + DAY_MS + i
    }))
    writeFileSync(join(toldDir, TOLD_FILE), JSON.stringify(future))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(JSON.parse(toldText(toldDir))).toEqual([{ id: threadHash(THREAD), at: NOW }])
    expect(toldText(toldDir)).not.toContain(THREAD)
  })

  it('a hash stored with a non-numeric time does not count as already told', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    writeFileSync(join(toldDir, TOLD_FILE), JSON.stringify([{ id: threadHash(THREAD), at: '2026-11-24' }]))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(JSON.parse(toldText(toldDir))).toEqual([{ id: threadHash(THREAD), at: NOW }])
    expect(toldText(toldDir)).not.toContain(THREAD)
  })

  it('an empty file posts once and is rewritten without the raw thread id', async () => {
    const { d, toldDir } = deps([NOW_EVENT])
    writeFileSync(join(toldDir, TOLD_FILE), '')
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    expect(JSON.parse(toldText(toldDir))).toEqual([{ id: threadHash(THREAD), at: NOW }])
    expect(toldText(toldDir)).not.toContain(THREAD)
  })

  it('a directory where the told file should be is left in place and does not post', async () => {
    const { d, calls, toldDir } = deps([NOW_EVENT])
    const path = join(toldDir, TOLD_FILE)
    mkdirSync(path)
    writeFileSync(join(path, 'keep'), 'stay')
    expect(await tellTeamsMeetingChat(true, d)).toBe('failed')
    expect(posts(calls)).toBe(0)
    expect(readFileSync(join(path, 'keep'), 'utf8')).toBe('stay')
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled()
  })

  it('two Listens at once post once', async () => {
    let release: (value: Response) => void = () => undefined
    const pending = new Promise<Response>((resolve) => {
      release = resolve
    })
    const { d, calls } = deps([NOW_EVENT])
    d.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return ok({ value: [NOW_EVENT] })
      if (url.includes('/messages')) return pending
      return fail()
    }) as unknown as typeof fetch
    const first = tellTeamsMeetingChat(true, d)
    await vi.waitFor(() => expect(posts(calls)).toBe(1))
    const second = tellTeamsMeetingChat(true, d)
    expect(await second).toBe('already-told')
    release(ok({ id: 'm1' }))
    expect(await first).toBe('posted')
    expect(posts(calls)).toBe(1)
  })

  it('two Listens that start together still post once', async () => {
    let releaseCalendar: (value: Response) => void = () => undefined
    const calendar = new Promise<Response>((resolve) => {
      releaseCalendar = resolve
    })
    const { d, calls, toldDir } = deps([NOW_EVENT])
    d.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.includes('/calendarView')) return calendar
      if (url.includes('/messages')) return ok({ id: 'm1' })
      return fail()
    }) as unknown as typeof fetch
    const first = tellTeamsMeetingChat(true, d)
    const second = tellTeamsMeetingChat(true, d)
    await vi.waitFor(() => expect(calls.filter((c) => c.url.includes('/calendarView'))).toHaveLength(2))
    releaseCalendar(ok({ value: [NOW_EVENT] }))
    expect((await Promise.all([first, second])).sort()).toEqual(['already-told', 'posted'])
    expect(posts(calls)).toBe(1)
    expect(JSON.parse(toldText(toldDir))).toEqual([{ id: threadHash(THREAD), at: NOW }])
  })

  it('a Listen still waiting for its sign-in does not post again once another one has posted', async () => {
    const { d, calls } = deps([NOW_EVENT])
    let signIn: (token: string) => void = () => undefined
    const slow = {
      ...d,
      getToken: vi.fn(async (scopes: string[]) =>
        scopes.includes('ChatMessage.Send') ? new Promise<string>((resolve) => (signIn = resolve)) : 'tok'
      )
    } as TeamsNoticeDeps
    const second = tellTeamsMeetingChat(true, slow)
    await vi.waitFor(() => expect(slow.getToken).toHaveBeenCalledWith(['ChatMessage.Send']))
    expect(await tellTeamsMeetingChat(true, d)).toBe('posted')
    signIn('tok')
    expect(await second).toBe('already-told')
    expect(posts(calls)).toBe(1)
  })

  it('names the store in the disclosure with a 7-day retention and the erase route', () => {
    const row = DATA_DISCLOSURES.find((item) => item.userDataEntries.includes(TOLD_FILE))
    expect(row?.retention).toMatch(/7 days/)
    expect(row?.howToDelete).toContain('Erase in Settings › Meetings › Your data')
    const { text } = readModuleSource(__dirname, './teams-meeting-notice')
    expect(text).toContain(TOLD_FILE)
    expect(text).toContain("getPath('userData')")
    expect(text).toContain("createHash('sha256')")
    expect(text).toContain('7 * 24 * 60 * 60 * 1000')
  })
})

function noticeWindow(send: ReturnType<typeof vi.fn>, destroyed: boolean): NoticeWindow {
  return {
    isDestroyed: () => destroyed,
    webContents: { send: send as NoticeWindow['webContents']['send'] }
  }
}

async function loadNotice(windows: NoticeWindow[]) {
  vi.resetModules()
  getAllWindows.mockReset()
  getAllWindows.mockImplementation(() => windows)
  const electron = await import('electron')
  Object.assign(electron.BrowserWindow, { getAllWindows })
  return import('./teams-meeting-notice')
}

function armLiveMeetingWithoutPostToken(): void {
  graphToken.impl = async (scopes) => (scopes.includes('ChatMessage.Send') ? null : 'tok')
  const at = Date.now()
  const row = {
    subject: 'Weekly review',
    start: { dateTime: new Date(at - 60_000).toISOString() },
    end: { dateTime: new Date(at + 30 * 60_000).toISOString() },
    onlineMeeting: {
      joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_abc123%40thread.v2/0'
    }
  }
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    if (String(input).includes('calendarView')) return ok({ value: [row] })
    return { ok: false, status: 404, json: async () => ({}) }
  })
}

it('waits to be dismissed, and only passes by once the listening reminder is turned off', async () => {
  const seen: unknown[] = []
  for (const off of [false, true]) {
    const { d } = deps([])
    await tellTeamsMeetingChat(true, {
      ...d,
      reminderOff: () => off,
      notify: (line, extra) => void seen.push([line, extra?.sticky])
    })
  }
  const line = TEAMS_NOTICE_LINES['no-teams-meeting']
  expect(seen).toEqual([
    [line, true],
    [line, undefined]
  ])
})

it('waits to be dismissed even so when the calendar could not be read, for a meeting may be running', async () => {
  const waits = async (over: Partial<TeamsNoticeDeps>, token: string | null = 'tok'): Promise<boolean> => {
    let sticky = false
    const { d } = deps([], { token })
    const notify: TeamsNoticeDeps['notify'] = (_line, extra) => void (sticky = extra?.sticky === true)
    await tellTeamsMeetingChat(true, { ...d, reminderOff: () => true, notify, ...over })
    return sticky
  }
  const gone = (): never => {
    throw new Error('offline')
  }
  expect(await waits({ fetch: async () => new Response('', { status: 503 }) })).toBe(true)
  expect(await waits({ fetch: gone })).toBe(true)
  expect(await waits({ knownEvents: gone })).toBe(true)
  expect(await waits({ signedIn: () => true }, null)).toBe(true)
  // No Microsoft account: there is no calendar that could be read at the next start either.
  expect(await waits({ signedIn: () => false }, null)).toBe(false)
})

describe('the notice line reaches open windows synchronously', () => {
  const payload = {
    code: 'teams_notice',
    copy: TEAMS_NOTICE_LINES['no-token'],
    sticky: true
  }
  const live = (send: ReturnType<typeof vi.fn>): NoticeWindow => noticeWindow(send, false)
  const dead = (send: ReturnType<typeof vi.fn>): NoticeWindow => noticeWindow(send, true)

  it('looks up windows before the call resolves and skips destroyed ones', async () => {
    const send = vi.fn()
    const deadSend = vi.fn()
    const notice = await loadNotice([dead(deadSend), live(send)])
    const lines: string[] = []
    const { d } = deps([], { token: null })
    d.notify = (line) => lines.push(line)
    expect(await notice.tellTeamsMeetingChat(true, d)).toBe('no-teams-meeting')
    expect(lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(getAllWindows).not.toHaveBeenCalled()
    expect(await notice.tellTeamsMeetingChat(false)).toBe('off')
    expect(getAllWindows).not.toHaveBeenCalled()
    armLiveMeetingWithoutPostToken()
    let looked = false
    getAllWindows.mockImplementation(() => {
      looked = true
      return [dead(deadSend), live(send)]
    })
    const pending = notice.tellTeamsMeetingChat(true)
    expect(looked).toBe(false)
    expect(await pending).toBe('no-token')
    expect(looked).toBe(true)
    expect(getAllWindows).toHaveBeenCalledTimes(1)
    expect(deadSend).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(COMMAND_CONFIRM_IPC.notice, payload)
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/meetup-join|thread\.v2/)
  })

  it('keeps the outcome when the window list is empty, null, or a send throws', async () => {
    armLiveMeetingWithoutPostToken()
    const empty = await loadNotice([])
    expect(await empty.tellTeamsMeetingChat(true)).toBe('no-token')
    expect(getAllWindows).toHaveBeenCalledTimes(1)
    const send = vi.fn(() => {
      throw new Error('gone')
    })
    const second = vi.fn()
    const throwing = await loadNotice([live(send), live(second)])
    expect(await throwing.tellTeamsMeetingChat(true)).toBe('no-token')
    expect(send).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    const boom = await loadNotice([
      {
        isDestroyed: () => {
          throw new Error('destroyed-check')
        },
        webContents: { send: vi.fn() }
      }
    ])
    expect(await boom.tellTeamsMeetingChat(true)).toBe('no-token')
    expect(getAllWindows).toHaveBeenCalled()
    const missing = await loadNotice([])
    getAllWindows.mockImplementation(() => null as unknown as NoticeWindow[])
    expect(await missing.tellTeamsMeetingChat(true)).toBe('no-token')
    expect(getAllWindows).toHaveBeenCalled()
  })

  it('two notices at once each reach the window before they resolve', async () => {
    armLiveMeetingWithoutPostToken()
    const send = vi.fn()
    const notice = await loadNotice([live(send)])
    const both = await Promise.all([notice.tellTeamsMeetingChat(true), notice.tellTeamsMeetingChat(true)])
    expect(both).toEqual(['no-token', 'no-token'])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenNthCalledWith(1, COMMAND_CONFIRM_IPC.notice, payload)
    expect(send).toHaveBeenNthCalledWith(2, COMMAND_CONFIRM_IPC.notice, payload)
  })

  it('imports BrowserWindow statically and does not dynamically import electron', () => {
    const { text } = readModuleSource(__dirname, './teams-meeting-notice')
    expect(text).toMatch(/^import \{[^}]*\bBrowserWindow\b[^}]*\} from 'electron'$/m)
    expect(text).toContain('BrowserWindow.getAllWindows()')
    expect(text).toContain('isDestroyed()')
    expect(text).not.toContain("import('electron').then")
    expect(text).not.toContain('void import(')
  })
})

// MEETINGS-FR-25, MEETINGS-AC-24/25: the meeting chat is read for objections whenever consent was asked.
describe('Teams chat consent watch', () => {
  const NOW_EVENT = event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)
  const ME = 'me-id'
  const msg = (from: string, content: string, at = NOW + 60_000, extra: Record<string, unknown> = {}) => ({
    messageType: 'message',
    createdDateTime: new Date(at).toISOString(),
    from: { user: { id: from } },
    body: { content },
    ...extra
  })

  function watchDeps(
    chat: () => unknown[],
    opts: { readScopes?: string[]; readStatus?: number; toldDir?: string } = {}
  ) {
    const reads: string[] = []
    const objections: string[] = []
    const lines: string[] = []
    const base = deps([NOW_EVENT], { toldDir: opts.toldDir })
    const d = {
      ...base.d,
      bilingualConsent: true,
      userLanguage: 'fr',
      notify: (line: string) => lines.push(line),
      onObjection: (locale: string) => objections.push(locale),
      getToken: vi.fn(async (scopes: string[]) => {
        if (scopes.includes('Chat.Read') || scopes.includes('ChatMessage.Read')) {
          const allowed = opts.readScopes ?? ['Chat.Read']
          return scopes.some((s) => allowed.includes(s)) ? `read:${scopes[0]}` : null
        }
        return 'tok'
      }),
      fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/calendarView')) return ok({ value: [NOW_EVENT] })
        if (url.endsWith('/me?$select=id')) return ok({ id: ME })
        if (url.includes('/messages') && init?.method === 'POST') return ok({ id: 'm1' })
        if (url.includes('/messages')) {
          reads.push(String((init?.headers as Record<string, string>)?.Authorization))
          if (opts.readStatus)
            return { ok: false, status: opts.readStatus, json: async () => ({}) } as unknown as Response
          return ok({ value: chat() })
        }
        return fail()
      }) as unknown as typeof fetch
    } as TeamsNoticeDeps
    return { d, reads, objections, lines, toldDir: base.toldDir }
  }

  it('ignores own replies, system events, deleted and older messages', () => {
    const since = NOW
    expect(findTeamsObjection([msg(ME, 'Je ne consens pas')], ME, since)).toBeNull()
    expect(findTeamsObjection([msg('x', 'Je ne consens pas', NOW - 60_000)], ME, since)).toBeNull()
    expect(
      findTeamsObjection([msg('x', 'Je ne consens pas', NOW, { messageType: 'systemEventMessage' })], ME, since)
    ).toBeNull()
    expect(
      findTeamsObjection([msg('x', 'Je ne consens pas', NOW, { deletedDateTime: '2026-11-24T10:06:00Z' })], ME, since)
    ).toBeNull()
    expect(findTeamsObjection([msg('x', 'ok pour moi')], ME, since)).toBeNull()
    expect(findTeamsObjection([msg('x', '<p>Je ne consens pas</p>')], ME, since)?.locale).toBe('fr')
  })

  it("stops on another participant's objection after the consent card is posted", async () => {
    const w = watchDeps(() => [msg('other', 'I do not consent')])
    expect(await tellTeamsMeetingChat(true, w.d)).toBe('posted')
    await vi.waitFor(() => expect(w.objections).toEqual(['en']))
  })

  it('keeps reading the chat on a second Listen in the same meeting (already told)', async () => {
    const toldDir = tempToldDir()
    const first = watchDeps(() => [], { toldDir })
    expect(await tellTeamsMeetingChat(true, first.d)).toBe('posted')
    resetTeamsNoticeMemory() // restart: memory gone, the told file stays
    const second = watchDeps(() => [msg('other', 'Je ne consens pas')], { toldDir })
    expect(await tellTeamsMeetingChat(true, second.d)).toBe('already-told')
    await vi.waitFor(() => expect(second.objections).toEqual(['fr']))
  })

  it('falls back to ChatMessage.Read when Chat.Read is not granted', async () => {
    const w = watchDeps(() => [msg('other', 'I do not consent')], { readScopes: ['ChatMessage.Read'] })
    await tellTeamsMeetingChat(true, w.d)
    await vi.waitFor(() => expect(w.objections).toEqual(['en']))
    expect(w.reads[0]).toBe('Bearer read:ChatMessage.Read')
  })

  it('says once that objections cannot be read when no read token or Graph refuses', async () => {
    const none = watchDeps(() => [], { readScopes: [] })
    await tellTeamsMeetingChat(true, none.d)
    await vi.waitFor(() => expect(none.lines).toContain(TEAMS_CONSENT_UNREADABLE_LINE))
    resetTeamsNoticeMemory()
    const refused = watchDeps(() => [], { readStatus: 403 })
    await tellTeamsMeetingChat(true, refused.d)
    await vi.waitFor(() => expect(refused.lines.filter((l) => l === TEAMS_CONSENT_UNREADABLE_LINE)).toHaveLength(1))
  })
})

// MEETINGS-AC-23: the calendar read asks the Agenda's fields and logs why no meeting was chosen, counts only.
describe('Teams meeting lookup diagnostics', () => {
  it('reads the calendar with the Agenda field set, ordered by start', async () => {
    const { d, calls } = deps([event('2026-11-24T10:00:00Z', '2026-11-24T10:30:00Z', CLASSIC_JOIN)])
    await tellTeamsMeetingChat(true, d)
    const url = decodeURIComponent(calls.find((c) => c.url.includes('/calendarView'))?.url ?? '')
    expect(url).toContain(
      '$select=subject,start,end,location,isAllDay,onlineMeeting,attendees,sensitivity,isCancelled,responseStatus'
    )
    expect(url).toContain('$orderby=start/dateTime')
  })

  it('logs calendar:no_current with counts and calendar:no_token, never a link', async () => {
    const later = deps([event('2026-11-24T10:20:00Z', '2026-11-24T11:00:00Z', CLASSIC_JOIN)])
    expect(await tellTeamsMeetingChat(true, later.d)).toBe('no-teams-meeting')
    const lines = vi.mocked(later.d.log).mock.calls.map((c) => String(c[0]))
    expect(lines.some((l) => l.startsWith('[teams-notice] calendar:no_current rows=1'))).toBe(true)
    expect(lines.join('\n')).not.toContain('teams.microsoft.com')
    const none = deps([], { token: null })
    await tellTeamsMeetingChat(true, none.d)
    expect(vi.mocked(none.d.log).mock.calls.map((c) => String(c[0]))).toContain('[teams-notice] calendar:no_token')
  })

  it('summarises rows and onlineMeeting shape by counts and field names only', () => {
    expect(calendarRowsSummary([], NOW)).toBe('rows=0 cancelled=0 withJoin=0 current=0 nearestStartMin=none')
    const shape = calendarRowsShape([
      { id: 'x', '@odata.etag': 'e', subject: 'secret', onlineMeeting: null },
      { id: 'y', subject: 'secret' },
      { id: 'z', onlineMeeting: { conferenceId: '1' } }
    ])
    expect(shape).toBe('onlineMeeting:missing=1,null=1,noJoinUrl=1 keys=id,onlineMeeting,subject')
  })
})
