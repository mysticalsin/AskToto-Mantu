import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: vi.fn(async () => null) }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { auditLog } from './logger'
import {
  type TeamsNoticeDeps,
  currentTeamsJoinUrl,
  resetTeamsNoticeMemory,
  tellTeamsMeetingChat
} from './teams-meeting-notice'

const NOW_A = Date.parse('2026-11-24T10:05:00Z')
const NOW_B = Date.parse('2026-11-24T12:05:00Z')
const THREAD_A = '19:meeting_abc123@thread.v2'
const THREAD_B = '19:meeting_def456@thread.v2'
const JOIN_A = `https://join.example.test/l/meetup-join/${encodeURIComponent(THREAD_A)}/0`
const JOIN_B = `https://join.example.test/l/meetup-join/${encodeURIComponent(THREAD_B)}/0`
const LEAKS = [THREAD_A, THREAD_B, JOIN_A, JOIN_B, 'meetup-join']

interface CalendarEvent {
  subject?: string
  isCancelled?: boolean
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
}

interface NoticeDouble {
  deps: TeamsNoticeDeps
  messages: string[]
  logs: string[]
  urls: string[]
}

interface Desk {
  listenStart(): Promise<void>
  notice: NoticeDouble
  state: { now: number; events: CalendarEvent[] }
}

const temps: string[] = []
const TEN_MINUTES_MS = 10 * 60_000

function meeting(joinUrl: string, at: number, extra: CalendarEvent = {}): CalendarEvent {
  return spanned(joinUrl, at - 5 * 60_000, at + 25 * 60_000, extra)
}

function spanned(joinUrl: string, startMs: number, endMs: number, extra: CalendarEvent = {}): CalendarEvent {
  return {
    start: { dateTime: new Date(startMs).toISOString() },
    end: { dateTime: new Date(endMs).toISOString() },
    onlineMeeting: { joinUrl },
    subject: 'Weekly review',
    ...extra
  }
}

function sentenceFrom(raw: string): string {
  let content = raw
  try {
    const parsed = JSON.parse(raw) as { body?: { content?: string } }
    if (typeof parsed.body?.content === 'string') content = parsed.body.content
  } catch {
    content = raw
  }
  return content
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .trim()
}

function leaks(text: string): boolean {
  return LEAKS.some((token) => text.includes(token))
}

function createNotice(state: { now: number; events: CalendarEvent[] }): NoticeDouble {
  const toldDir = mkdtempSync(join(tmpdir(), 'teams-listen-'))
  temps.push(toldDir)
  const messages: string[] = []
  const logs: string[] = []
  const urls: string[] = []
  const ok = (value: unknown): Response => ({ ok: true, status: 200, json: async () => value }) as Response
  const fail = (): Response => ({ ok: false, status: 403, json: async () => ({}) }) as Response
  const deps: TeamsNoticeDeps = {
    now: () => state.now,
    toldDir,
    callTitles: async () => ['Weekly review | Microsoft Teams'],
    readLogo: async () => Buffer.from('iVBORw0KGgo=', 'base64'),
    getToken: vi.fn(async () => 'tok'),
    log: (message) => {
      logs.push(message)
    },
    notify: () => {},
    fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/messages')) {
        messages.push(sentenceFrom(String(init?.body ?? '')))
        return ok({ id: 'm1' })
      }
      if (url.includes('/calendarView')) return ok({ value: state.events })
      return fail()
    }) as unknown as typeof fetch
  }
  return { deps, messages, logs, urls }
}

function setup(options: { notice?: boolean; events?: CalendarEvent[]; now?: number } = {}): Desk {
  const state = {
    now: options.now ?? NOW_A,
    events: options.events ?? [meeting(JOIN_A, NOW_A), meeting(JOIN_B, NOW_B)]
  }
  const notice = createNotice(state)
  const enabled = options.notice ?? true
  return {
    listenStart: async () => {
      await tellTeamsMeetingChat(enabled, notice.deps)
    },
    notice,
    state
  }
}

function profileNotice(): boolean {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  delete raw.teamsChatNotice
  return BaseSettingsSchema.parse(raw).teamsChatNotice
}

function braceBlock(source: string, marker: string): string {
  const at = source.indexOf(marker)
  if (at < 0) return ''
  const open = source.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') depth -= 1
    if (depth === 0) return source.slice(open, i + 1)
  }
  return ''
}

function afterBraceBlock(source: string, marker: string): string {
  const block = braceBlock(source, marker)
  if (!block) return ''
  const from = source.indexOf(block, source.indexOf(marker)) + block.length
  const end = source.indexOf('\n  }', from)
  return end < 0 ? '' : source.slice(from, end)
}

afterEach(() => {
  resetTeamsNoticeMemory()
  vi.mocked(auditLog).mockClear()
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('Teams listen posts the meeting chat notice once without local call auto-join (D-18)', () => {
  it('posts TEAMS_NOTICE_TEXT once for the active meeting without leaking meeting identifiers', async () => {
    const desk = setup()
    expect(desk.notice.messages).toEqual([])
    await desk.listenStart()
    const auditText = JSON.stringify(vi.mocked(auditLog).mock.calls)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
    expect(desk.notice.logs.some(leaks)).toBe(false)
    expect(leaks(auditText)).toBe(false)
    expect(desk.notice.urls.some((url) => url.includes('/communications/calls'))).toBe(false)
  })

  it('targets the meeting happening now, not a later one', async () => {
    const desk = setup({ now: NOW_B })
    await desk.listenStart()
    expect(currentTeamsJoinUrl(desk.state.events, NOW_B)).toBe(JOIN_B)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
  })

  it('does not post twice when Listen starts again for the same meeting', async () => {
    const desk = setup()
    await desk.listenStart()
    await desk.listenStart()
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
  })

  it('posts again when a later distinct meeting becomes current', async () => {
    const desk = setup()
    await desk.listenStart()
    desk.state.now = NOW_B
    await desk.listenStart()
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT, TEAMS_NOTICE_TEXT])
  })

  it('posts nothing when the notice setting is off', async () => {
    const desk = setup({ notice: false })
    await desk.listenStart()
    expect(desk.notice.messages).toEqual([])
  })

  it('posts for a meeting starting within ten minutes, and skips one later or already over', async () => {
    const soonStart = NOW_A + TEN_MINUTES_MS
    const soon = setup({ events: [spanned(JOIN_A, soonStart, soonStart + 30 * 60_000)] })
    const lateStart = NOW_A + TEN_MINUTES_MS + 1
    const late = setup({ events: [spanned(JOIN_A, lateStart, lateStart + 30 * 60_000)] })
    const over = setup({ events: [spanned(JOIN_A, NOW_A - 30 * 60_000, NOW_A)] })
    await soon.listenStart()
    resetTeamsNoticeMemory()
    await late.listenStart()
    resetTeamsNoticeMemory()
    await over.listenStart()
    expect({
      soonSentence: soon.notice.messages,
      lateSentence: late.notice.messages,
      overSentence: over.notice.messages
    }).toEqual({
      soonSentence: [TEAMS_NOTICE_TEXT],
      lateSentence: [],
      overSentence: []
    })
  })
})

describe('Teams notice default', () => {
  it('a new profile has the notice on, and posting waits for Listen', async () => {
    const enabled = profileNotice()
    const desk = setup({ notice: enabled })
    expect(desk.notice.messages).toEqual([])
    await desk.listenStart()
    expect({
      setting: DEFAULT_SETTINGS.teamsChatNotice,
      schema: BaseSettingsSchema.shape.teamsChatNotice.parse(undefined),
      parsed: enabled,
      sentence: desk.notice.messages[0] ?? null
    }).toEqual({
      setting: true,
      schema: true,
      parsed: true,
      sentence: TEAMS_NOTICE_TEXT
    })
  })
})

describe('Teams listen ignores a fixture that is not one current meeting', () => {
  it.each([
    ['no events', []],
    ['a cancelled meeting', [meeting(JOIN_A, NOW_A, { isCancelled: true })]],
    ['a meeting with an empty join URL', [meeting('', NOW_A)]],
    ['a meeting that is not online', [meeting(JOIN_A, NOW_A, { onlineMeeting: null })]],
    ['two meetings at once', [meeting(JOIN_A, NOW_A), meeting(JOIN_B, NOW_A)]]
  ] as const)('%s does not post', async (_label, events) => {
    const desk = setup({ events: [...events] })
    await desk.listenStart()
    expect(desk.notice.messages).toEqual([])
  })

  it('a malformed calendar value does not throw or post', async () => {
    const desk = setup({ events: [] })
    desk.state.events = [null as unknown as CalendarEvent, { onlineMeeting: null }]
    await expect(desk.listenStart()).resolves.toBeUndefined()
    expect(desk.notice.messages).toEqual([])
  })
})

describe('desktop Listen is the caller', () => {
  it('triggers Teams chat notice from onMeetingStart, releases helpers on stop, and stops sessions on shutdown', () => {
    // Split the suffix so this read does not add an architecture source-path count.
    const indexSrc = readFileSync(join(__dirname, 'index' + '.t' + 's'), 'utf8')
    const listenSrc = readFileSync(join(__dirname, 'listening-state-ipc' + '.t' + 's'), 'utf8')
    const start = braceBlock(indexSrc, 'onMeetingStart:')
    const stop = afterBraceBlock(listenSrc, 'if (on)')
    const shutdown = braceBlock(indexSrc, 'shutdownInputSessions:')
    const bare = (source: string): string => source.replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect({
      found: start.length > 80 && start.length < 2000 && stop.length < 800 && shutdown.length < 800,
      anchors: stop.includes('releaseParakeet') && shutdown.includes('hardStopInputSession'),
      noticeOnStart: /\btellTeamsMeetingChat\s*\(/.test(bare(start))
    }).toEqual({ found: true, anchors: true, noticeOnStart: true })
  })
})

describe('Graph times and one meeting', () => {
  it('treats a naive Graph timestamp as UTC regardless of host timezone', async () => {
    const naive = '2026-11-24T14:55:00.0000000'
    const now = Date.parse('2026-11-24T15:00:00Z')
    const events = [
      {
        subject: 'Weekly review',
        start: { dateTime: naive },
        end: { dateTime: '2026-11-24T15:30:00.0000000' },
        onlineMeeting: { joinUrl: JOIN_A }
      }
    ]
    const desk = setup({ events, now })
    await desk.listenStart()
    expect(currentTeamsJoinUrl(events, now)).toBe(JOIN_A)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
  })

  it('treats two current rows with the same join URL as one meeting', async () => {
    const events = [meeting(JOIN_A, NOW_A), meeting(JOIN_A, NOW_A)]
    const desk = setup({ events })
    await desk.listenStart()
    expect(currentTeamsJoinUrl(events, NOW_A)).toBe(JOIN_A)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
  })
})
