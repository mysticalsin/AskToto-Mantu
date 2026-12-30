import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: async () => null }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { TEAMS_NOTICE_LINES } from '@shared/teams-chat-notice'
import {
  type TeamsNoticeDeps,
  postOfferedTeamsNotice,
  postTeamsRecordingStoppedNotice,
  resetTeamsNoticeMemory,
  stopTeamsObjectionWatch,
  tellTeamsMeetingChat
} from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:05:00Z')
const chat = (id: string): string => `19:meeting_${id}@thread.v2`
const event = (subject: string, id: string) => ({
  subject,
  start: { dateTime: '2026-11-24T10:00:00' },
  end: { dateTime: '2026-11-24T10:30:00' },
  onlineMeeting: { joinUrl: `https://join.example.test/l/meetup-join/${encodeURIComponent(chat(id))}/0` }
})
const REVIEW = event('Weekly review', 'a')
const PLANNING = event('Budget planning', 'b')
const temps: string[] = []

function desk(events: unknown[], titles: string[] | null) {
  const posted: string[] = []
  const lines: string[] = []
  const offers: (string[] | undefined)[] = []
  const toldDir = mkdtempSync(join(tmpdir(), 'teams-proof-'))
  temps.push(toldDir)
  const d: TeamsNoticeDeps = {
    now: () => NOW,
    toldDir,
    readLogo: async () => Buffer.from('iVBORw0KGgo=', 'base64'),
    getToken: async () => 'tok',
    log: () => {},
    callTitles: async () => titles,
    notify: (line, extra) => {
      lines.push(line)
      offers.push(extra?.offers)
    },
    fetch: (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/messages')) posted.push(decodeURIComponent(url))
      const value = url.includes('/calendarView') ? events : []
      return { ok: true, status: 200, json: async () => ({ value }) } as Response
    }) as typeof fetch
  }
  return { d, posted, lines, offers }
}

afterEach(() => {
  resetTeamsNoticeMemory()
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('the notice goes only into the chat of the call being recorded', () => {
  it('posts when the call window carries the meeting name', async () => {
    const t = desk([REVIEW], ['Weekly review | Microsoft Teams', '(2) Chat | Sam | Microsoft Teams'])
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('posted')
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0]).toContain(chat('a'))
  })

  it.each([
    ['an unplanned Teams call', ['Call with Sam | Microsoft Teams']],
    ['a call in another app', ['Zoom Meeting']],
    ['only the meeting chat being read', ['Chat | Weekly review | Microsoft Teams']],
    ['the meeting window beside another call', ['Weekly review | Microsoft Teams', 'Zoom Meeting']],
    [
      'the meeting name beside a window that may be a one to one call',
      ['Weekly review | Microsoft Teams', 'Sam | Microsoft Teams']
    ],
    ['window titles that cannot be read', null]
  ])('during an event, %s posts nothing and offers a button', async (_name, titles) => {
    const t = desk([REVIEW], titles)
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('unproven')
    expect(t.posted).toEqual([])
    expect(t.lines).toEqual([TEAMS_NOTICE_LINES.unproven])
    expect(t.offers).toEqual([['Weekly review']])
  })

  it('with no event, says that nobody was told and offers nothing', async () => {
    const t = desk([], ['Call with Sam | Microsoft Teams'])
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('no-teams-meeting')
    expect(t.posted).toEqual([])
    expect(t.lines).toEqual([TEAMS_NOTICE_LINES['no-teams-meeting']])
    expect(t.offers).toEqual([undefined])
  })

  it('of two overlapping events, takes the one the call shows', async () => {
    const t = desk([REVIEW, PLANNING], ['Budget planning | Microsoft Teams'])
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('posted')
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0]).toContain(chat('b'))
  })

  it('of two overlapping events with no proof, posts in the one the person picks', async () => {
    const t = desk([REVIEW, PLANNING], [])
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('two-meetings')
    expect(t.offers).toEqual([['Weekly review', 'Budget planning']])
    expect(await postOfferedTeamsNotice(1, t.d)).toBe('posted')
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0]).toContain(chat('b'))
    expect(await postOfferedTeamsNotice(0, t.d)).toBe('stopped')
    expect(t.posted).toHaveLength(1)
  })

  it.each(['private', 'confidential'])('names no %s meeting on the button, only when it began', async (sensitivity) => {
    const t = desk([{ ...REVIEW, sensitivity }, PLANNING], [])
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('two-meetings')
    const began = new Date('2026-11-24T10:00:00Z').toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(t.offers).toEqual([[`A private meeting (${began})`, 'Budget planning']])
    expect(await postOfferedTeamsNotice(0, t.d)).toBe('posted')
    expect(t.posted[0]).toContain(chat('a'))
  })

  it('Stop takes back a line that was waiting for the person, once', async () => {
    const t = desk([REVIEW], [])
    const withdraw = vi.fn()
    t.d.withdraw = withdraw
    expect(await tellTeamsMeetingChat(true, t.d)).toBe('unproven')
    expect(withdraw).not.toHaveBeenCalled()
    stopTeamsObjectionWatch()
    stopTeamsObjectionWatch()
    expect(withdraw).toHaveBeenCalledTimes(1)
  })

  it('a button left from a recording that stopped posts nothing', async () => {
    const t = desk([REVIEW], [])
    await tellTeamsMeetingChat(true, t.d)
    stopTeamsObjectionWatch()
    expect(await postOfferedTeamsNotice(0, t.d)).toBe('stopped')
    expect(t.posted).toEqual([])
  })

  it('Stop while the chat is being found posts and watches nothing', async () => {
    const t = desk([REVIEW], ['Weekly review | Microsoft Teams'])
    const started = tellTeamsMeetingChat(true, t.d)
    stopTeamsObjectionWatch()
    expect(await started).toBe('stopped')
    expect(t.posted).toEqual([])
    expect(t.lines).toEqual([])
  })

  it('a later unproven recording never posts "stopped" into the earlier chat', async () => {
    const t = desk([REVIEW], ['Weekly review | Microsoft Teams'])
    await tellTeamsMeetingChat(true, t.d)
    stopTeamsObjectionWatch()
    t.d.callTitles = async () => ['Zoom Meeting']
    await tellTeamsMeetingChat(true, t.d)
    expect(await postTeamsRecordingStoppedNotice('en', t.d)).toBe('no-session')
    expect(t.posted).toHaveLength(1)
  })
})
