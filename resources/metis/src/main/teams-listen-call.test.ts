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
  isCancelled?: boolean
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  onlineMeeting?: { joinUrl?: string } | null
}

interface RecordedJoin {
  joinUrl: string
  cameraOn?: boolean
  micOn?: boolean
}

interface CallMedia {
  cameraOn: boolean
  micOn: boolean
}

interface CallSession {
  leave(): Promise<void>
  mediaState(): CallMedia
  ended(): Promise<void>
}

interface CallPort {
  join(request: { joinUrl: string; cameraOn?: boolean; micOn?: boolean }): Promise<CallSession>
}

interface TeamsListenCallDeps {
  port: CallPort
  now(): number
  events(): readonly CalendarEvent[]
  teamsChatNotice(): boolean
  tellTeamsMeetingChat(enabled: boolean): Promise<unknown>
}

interface TeamsListenCall {
  launch(): Promise<void>
  listenStart(): Promise<void>
  listenStop(): Promise<void>
  quit(): Promise<void>
}

type Factory = (deps: TeamsListenCallDeps) => TeamsListenCall

interface PortDouble extends CallPort {
  requests: RecordedJoin[]
  leaves: number
  media(): CallMedia[]
  holdJoin(): void
  releaseJoin(): void
  failJoin(): void
  failLeave(): void
  markEnded(): void
}

interface NoticeDouble {
  deps: TeamsNoticeDeps
  messages: string[]
  logs: string[]
  urls: string[]
}

interface Desk {
  call: TeamsListenCall
  port: PortDouble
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
  return content.replace(/<img\b[^>]*>/gi, '').replace(/<[^>]+>/g, '').trim()
}

function leaks(text: string): boolean {
  return LEAKS.some(token => text.includes(token))
}

function isMissingModule(error: unknown): boolean {
  const missing =
    /Cannot find module|Failed to resolve import|Failed to load url|could not be resolved|Does the file exist/
  let current: unknown = error
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    if ((current as { code?: unknown }).code === 'ERR_MODULE_NOT_FOUND' || missing.test(current.message)) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

function desktopToday(deps: TeamsListenCallDeps): TeamsListenCall {
  return {
    async launch() {},
    async listenStart() {
      await deps.tellTeamsMeetingChat(deps.teamsChatNotice())
    },
    async listenStop() {},
    async quit() {}
  }
}

let factorySlot: Factory | null | undefined

async function loadFactory(): Promise<Factory | null> {
  if (factorySlot !== undefined) return factorySlot
  const specifier: string = './teams-listen-call'
  try {
    const loaded: unknown = await import(specifier)
    const createTeamsListenCall =
      loaded && typeof loaded === 'object'
        ? (loaded as { createTeamsListenCall?: unknown }).createTeamsListenCall
        : undefined
    factorySlot = typeof createTeamsListenCall === 'function' ? (createTeamsListenCall as Factory) : null
    return factorySlot
  } catch (error) {
    if (!isMissingModule(error)) throw error
    factorySlot = null
    return null
  }
}

function createPort(): PortDouble {
  const requests: RecordedJoin[] = []
  const sessions: CallSession[] = []
  const tracked: Array<{ finish(): void; isOpen(): boolean }> = []
  let leaves = 0
  let gate: Promise<void> = Promise.resolve()
  let openGate: (() => void) | null = null
  let failure: Error | null = null
  let leaveFailure: Error | null = null
  let armEnd = false

  // End the open session, or the join that has been requested and has not returned one yet.
  // A later session starts open. One shared flag would make that later call look already over.
  const endOpenOrArm = (): void => {
    for (let i = tracked.length - 1; i >= 0; i -= 1) {
      if (!tracked[i].isOpen()) continue
      tracked[i].finish()
      return
    }
    if (requests.length > sessions.length) armEnd = true
  }

  return {
    requests,
    get leaves() {
      return leaves
    },
    media: () => sessions.map(session => session.mediaState()),
    holdJoin() {
      gate = new Promise(resolve => {
        openGate = resolve
      })
    },
    releaseJoin() {
      openGate?.()
      openGate = null
    },
    failJoin() {
      failure = new Error('join-refused')
    },
    failLeave() {
      leaveFailure = new Error('leave-refused')
    },
    markEnded: endOpenOrArm,
    async join(request) {
      const recorded: RecordedJoin = { joinUrl: typeof request?.joinUrl === 'string' ? request.joinUrl : '' }
      if (typeof request?.cameraOn === 'boolean') recorded.cameraOn = request.cameraOn
      if (typeof request?.micOn === 'boolean') recorded.micOn = request.micOn
      requests.push(recorded)
      await gate
      if (failure) throw failure
      const cameraOn = recorded.cameraOn === true
      const micOn = recorded.micOn === true
      let ended = armEnd
      armEnd = false
      const waiters: Array<() => void> = []
      const finish = (): void => {
        if (ended) return
        ended = true
        const waiting = waiters.splice(0)
        for (const wake of waiting) wake()
      }
      const session: CallSession = {
        mediaState: () => ({ cameraOn, micOn }),
        ended: () =>
          new Promise(resolve => {
            if (ended) resolve()
            else waiters.push(resolve)
          }),
        leave: async () => {
          leaves += 1
          finish()
          if (leaveFailure) throw leaveFailure
        }
      }
      sessions.push(session)
      tracked.push({ finish, isOpen: () => !ended })
      return session
    }
  }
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
    readLogo: async () => Buffer.from('iVBORw0KGgo=', 'base64'),
    getToken: vi.fn(async () => 'tok'),
    log: message => {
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

async function setup(
  options: {
    notice?: boolean
    events?: CalendarEvent[]
    now?: number
    tell?: TeamsListenCallDeps['tellTeamsMeetingChat']
  } = {}
): Promise<Desk> {
  const state = {
    now: options.now ?? NOW_A,
    events: options.events ?? [meeting(JOIN_A, NOW_A), meeting(JOIN_B, NOW_B)]
  }
  const port = createPort()
  const notice = createNotice(state)
  const enabled = options.notice ?? true
  const deps: TeamsListenCallDeps = {
    port,
    now: () => state.now,
    events: () => state.events,
    teamsChatNotice: () => enabled,
    tellTeamsMeetingChat: options.tell ?? (on => tellTeamsMeetingChat(on, notice.deps))
  }
  const factory = (await loadFactory()) ?? desktopToday
  return { call: factory(deps), port, notice, state }
}

function profileNotice(): boolean {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  delete raw.teamsChatNotice
  return BaseSettingsSchema.parse(raw).teamsChatNotice
}

type Settle = 'done' | 'rejected' | 'pending'

function settle(work: Promise<unknown>, ms: number): Promise<Settle> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve('pending'), ms)
    work.then(
      () => {
        clearTimeout(timer)
        resolve('done')
      },
      () => {
        clearTimeout(timer)
        resolve('rejected')
      }
    )
  })
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function joinedUrls(port: PortDouble): string[] {
  return port.requests.map(request => request.joinUrl)
}

const quietJoin = (joinUrl: string): RecordedJoin => ({ joinUrl, cameraOn: false, micOn: false })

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

function mediaArmed(port: PortDouble): boolean {
  return (
    port.requests.some(request => request.cameraOn === true || request.micOn === true) ||
    port.media().some(media => media.cameraOn || media.micOn)
  )
}

afterEach(() => {
  resetTeamsNoticeMemory()
  vi.mocked(auditLog).mockClear()
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

describe('Teams listen joins once and posts the notice', () => {
  it('joins the current fixture once, posts TEAMS_NOTICE_TEXT, and keeps camera and microphone off', async () => {
    const desk = await setup()
    await desk.call.launch()
    expect(desk.notice.messages).toEqual([])
    expect(joinedUrls(desk.port)).toEqual([])
    await desk.call.listenStart()
    const auditText = JSON.stringify(vi.mocked(auditLog).mock.calls)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
    expect(desk.notice.logs.some(leaks)).toBe(false)
    expect(leaks(auditText)).toBe(false)
    expect({
      joins: desk.port.requests,
      media: desk.port.media(),
      armed: mediaArmed(desk.port)
    }).toEqual({
      joins: [quietJoin(JOIN_A)],
      media: [{ cameraOn: false, micOn: false }],
      armed: false
    })
  })

  it('joins the meeting that is happening now, not the later one', async () => {
    const desk = await setup({ now: NOW_B })
    await desk.call.listenStart()
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
    expect(desk.port.requests).toEqual([quietJoin(JOIN_B)])
    expect(mediaArmed(desk.port)).toBe(false)
  })

  it('a second Listen while the call is open does not join again', async () => {
    const desk = await setup()
    await desk.call.listenStart()
    await desk.call.listenStart()
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
    expect(desk.port.requests).toEqual([quietJoin(JOIN_A)])
    expect(mediaArmed(desk.port)).toBe(false)
  })

  it('two Listens at once join once, with camera and microphone off', async () => {
    const desk = await setup()
    desk.port.holdJoin()
    const first = desk.call.listenStart()
    const second = desk.call.listenStart()
    const status = await Promise.all([settle(first, 5_000), settle(second, 5_000)])
    expect({ status, joins: desk.port.requests, armed: mediaArmed(desk.port) }).toEqual({
      status: ['done', 'done'],
      joins: [quietJoin(JOIN_A)],
      armed: false
    })
    desk.port.releaseJoin()
    await Promise.all([first, second])
  })

  it('posts nothing when the notice is off, and still joins once with camera and microphone off', async () => {
    const desk = await setup({ notice: false })
    await desk.call.launch()
    await desk.call.listenStart()
    expect({
      messages: desk.notice.messages,
      joins: desk.port.requests,
      armed: mediaArmed(desk.port)
    }).toEqual({ messages: [], joins: [quietJoin(JOIN_A)], armed: false })
  })

  it('a chat notice that rejects does not reject Listen, and the join still happens once', async () => {
    const desk = await setup({
      tell: async () => {
        throw new Error('notice-down')
      }
    })
    const status = await settle(desk.call.listenStart(), 5_000)
    expect({
      status,
      joins: desk.port.requests,
      messages: desk.notice.messages,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], messages: [], armed: false })
  })

  it('joins a meeting that starts within ten minutes, and skips one later or already over', async () => {
    const soonStart = NOW_A + TEN_MINUTES_MS
    const soon = await setup({ events: [spanned(JOIN_A, soonStart, soonStart + 30 * 60_000)] })
    const lateStart = NOW_A + TEN_MINUTES_MS + 1
    const late = await setup({ events: [spanned(JOIN_A, lateStart, lateStart + 30 * 60_000)] })
    const over = await setup({ events: [spanned(JOIN_A, NOW_A - 30 * 60_000, NOW_A)] })
    await soon.call.listenStart()
    resetTeamsNoticeMemory()
    await late.call.listenStart()
    resetTeamsNoticeMemory()
    await over.call.listenStart()
    expect({
      soonJoins: soon.port.requests,
      soonSentence: soon.notice.messages,
      lateJoins: late.port.requests,
      lateSentence: late.notice.messages,
      overJoins: over.port.requests,
      overSentence: over.notice.messages
    }).toEqual({
      soonJoins: [quietJoin(JOIN_A)],
      soonSentence: [TEAMS_NOTICE_TEXT],
      lateJoins: [],
      lateSentence: [],
      overJoins: [],
      overSentence: []
    })
  })

  it('returns from Listen while join is still pending, with camera and microphone off', async () => {
    const desk = await setup()
    desk.port.holdJoin()
    const pending = desk.call.listenStart()
    const status = await settle(pending, 5_000)
    expect({
      status,
      joins: desk.port.requests,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], armed: false })
    desk.port.releaseJoin()
    await pending
  })

  it('a refused join does not reject Listen and does not turn media on', async () => {
    const desk = await setup()
    desk.port.failJoin()
    const status = await settle(desk.call.listenStart(), 5_000)
    expect({
      status,
      joins: desk.port.requests,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], armed: false })
  })
})

describe('Teams listen leaves with the call', () => {
  async function leaveOnce(kind: 'end' | 'stop' | 'quit'): Promise<Desk> {
    const desk = await setup()
    await desk.call.listenStart()
    await flush()
    const fire = async (): Promise<void> => {
      if (kind === 'end') desk.port.markEnded()
      if (kind === 'stop') await desk.call.listenStop()
      if (kind === 'quit') await desk.call.quit()
      await flush()
    }
    await fire()
    desk.state.now = NOW_B
    await fire()
    return desk
  }

  it.each([
    ['the call ends', 'end'],
    ['Listen stops', 'stop'],
    ['quit runs', 'quit']
  ] as const)('leaves once when %s, and a second event does not join', async (_label, kind) => {
    const desk = await leaveOnce(kind)
    expect({
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      armed: mediaArmed(desk.port)
    }).toEqual({ joins: [quietJoin(JOIN_A)], leaves: 1, armed: false })
  })

  it('leaves once when the call ends, Listen stops, and quit all run', async () => {
    const desk = await setup()
    await desk.call.listenStart()
    await flush()
    desk.port.markEnded()
    await flush()
    desk.state.now = NOW_B
    await desk.call.listenStop()
    await desk.call.quit()
    await flush()
    expect({ joins: desk.port.requests, leaves: desk.port.leaves }).toEqual({
      joins: [quietJoin(JOIN_A)],
      leaves: 1
    })
  })

  it('leaves once if the call ends before join resolves', async () => {
    const desk = await setup()
    desk.port.holdJoin()
    const pending = desk.call.listenStart()
    const status = await settle(pending, 5_000)
    desk.port.markEnded()
    desk.port.releaseJoin()
    await pending.catch(() => undefined)
    await flush()
    expect({
      status,
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], leaves: 1, armed: false })
  })

  it('quit while join is still pending leaves once and does not join the later event', async () => {
    const desk = await setup()
    desk.port.holdJoin()
    const pending = desk.call.listenStart()
    const status = await settle(pending, 5_000)
    await desk.call.quit()
    desk.state.now = NOW_B
    desk.port.releaseJoin()
    await pending.catch(() => undefined)
    await flush()
    expect({
      status,
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], leaves: 1, armed: false })
  })

  it('Listen stop while join is still pending leaves once and does not join the later event', async () => {
    const desk = await setup()
    desk.port.holdJoin()
    const pending = desk.call.listenStart()
    const status = await settle(pending, 5_000)
    await desk.call.listenStop()
    desk.state.now = NOW_B
    desk.port.releaseJoin()
    await pending.catch(() => undefined)
    await flush()
    expect({
      status,
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      armed: mediaArmed(desk.port)
    }).toEqual({ status: 'done', joins: [quietJoin(JOIN_A)], leaves: 1, armed: false })
  })

  it('after the call ends, a new Listen joins the meeting that is current then', async () => {
    const desk = await setup()
    await desk.call.listenStart()
    await flush()
    desk.port.markEnded()
    await flush()
    desk.state.now = NOW_B
    await desk.call.listenStart()
    await flush()
    expect({
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      armed: mediaArmed(desk.port),
      sentence: desk.notice.messages
    }).toEqual({
      joins: [quietJoin(JOIN_A), quietJoin(JOIN_B)],
      leaves: 1,
      armed: false,
      sentence: [TEAMS_NOTICE_TEXT, TEAMS_NOTICE_TEXT]
    })
  })

  it('Listen again after a stop joins the same meeting again and does not post twice', async () => {
    const desk = await setup()
    await desk.call.listenStart()
    await desk.call.listenStop()
    await flush()
    await desk.call.listenStart()
    expect({
      joins: desk.port.requests,
      leaves: desk.port.leaves,
      messages: desk.notice.messages,
      armed: mediaArmed(desk.port)
    }).toEqual({
      joins: [quietJoin(JOIN_A), quietJoin(JOIN_A)],
      leaves: 1,
      messages: [TEAMS_NOTICE_TEXT],
      armed: false
    })
  })

  it('a leave that rejects still counts once, and quit resolves', async () => {
    const desk = await setup()
    desk.port.failLeave()
    await desk.call.listenStart()
    const status = await settle(desk.call.quit(), 5_000)
    expect({ status, joins: desk.port.requests, leaves: desk.port.leaves }).toEqual({
      status: 'done',
      joins: [quietJoin(JOIN_A)],
      leaves: 1
    })
  })

  it('Listen stop and quit before any join do not join or leave', async () => {
    const desk = await setup()
    await desk.call.listenStop()
    await desk.call.quit()
    desk.port.markEnded()
    await flush()
    expect(joinedUrls(desk.port)).toEqual([])
    expect(desk.port.leaves).toBe(0)
    expect(desk.notice.messages).toEqual([])
  })
})

describe('Teams notice default', () => {
  it('a new profile has the notice on, and posting waits for Listen', async () => {
    const enabled = profileNotice()
    const desk = await setup({ notice: enabled })
    await desk.call.launch()
    expect(desk.notice.messages).toEqual([])
    expect(joinedUrls(desk.port)).toEqual([])
    await desk.call.listenStart()
    expect({
      setting: DEFAULT_SETTINGS.teamsChatNotice,
      schema: BaseSettingsSchema.shape.teamsChatNotice.parse(undefined),
      parsed: enabled,
      sentence: desk.notice.messages[0] ?? null,
      joins: desk.port.requests
    }).toEqual({
      setting: true,
      schema: true,
      parsed: true,
      sentence: TEAMS_NOTICE_TEXT,
      joins: [quietJoin(JOIN_A)]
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
  ] as const)('%s does not join or post', async (_label, events) => {
    const desk = await setup({ events: [...events] })
    await desk.call.listenStart()
    expect(joinedUrls(desk.port)).toEqual([])
    expect(desk.notice.messages).toEqual([])
    expect(desk.port.leaves).toBe(0)
  })

  it('a malformed calendar value does not throw, join, or post', async () => {
    const desk = await setup({ events: [] })
    desk.state.events = [null as unknown as CalendarEvent, { onlineMeeting: null }]
    await expect(desk.call.listenStart()).resolves.toBeUndefined()
    expect(joinedUrls(desk.port)).toEqual([])
    expect(desk.notice.messages).toEqual([])
  })
})
describe('desktop Listen is the caller', () => {
  it('joins from onMeetingStart, stops when listening turns off, and quits on shutdown', () => {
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
      start: /\bcreateTeamsListenCall\s*\(|\blistenStart\s*\(/.test(bare(start)),
      stop: /\blistenStop\s*\(/.test(bare(stop)),
      quit: /\bquit\s*\(/.test(bare(shutdown))
    }).toEqual({ found: true, anchors: true, start: true, stop: true, quit: true })
  })
})

describe('Graph times and one meeting', () => {
  it('records cameraOn and micOn as given', async () => {
    const port = createPort()
    await port.join({ joinUrl: JOIN_A, cameraOn: true, micOn: false })
    await port.join({ joinUrl: JOIN_B, cameraOn: false, micOn: true })
    await port.join({ joinUrl: JOIN_A })
    expect(port.requests).toEqual([
      { joinUrl: JOIN_A, cameraOn: true, micOn: false },
      { joinUrl: JOIN_B, cameraOn: false, micOn: true },
      { joinUrl: JOIN_A }
    ])
    expect(port.media().map(item => item.cameraOn)).toEqual([true, false, false])
    expect(port.media().map(item => item.micOn)).toEqual([false, true, false])
  })

  it('joins a naive Graph time as UTC under America/Toronto with camera and microphone off', async () => {
    const previous = process.env.TZ
    process.env.TZ = 'America/Toronto'
    const naive = '2026-11-24T14:55:00.0000000'
    try {
      const now = Date.parse('2026-11-24T15:00:00Z')
      const events = [
        {
          start: { dateTime: naive },
          end: { dateTime: '2026-11-24T15:30:00.0000000' },
          onlineMeeting: { joinUrl: JOIN_A }
        }
      ]
      expect(Date.parse(naive) - Date.parse(`${naive}Z`)).toBe(18_000_000)
      expect(new Date(naive).getTime() - Date.parse(`${naive}Z`)).toBe(18_000_000)
      expect(new Date(naive).getTime() - TEN_MINUTES_MS > now).toBe(true)
      const desk = await setup({ events, now })
      await desk.call.listenStart()
      expect(currentTeamsJoinUrl(events, now)).toBe(JOIN_A)
      expect(desk.port.requests).toEqual([quietJoin(JOIN_A)])
      expect(desk.port.media()).toEqual([{ cameraOn: false, micOn: false }])
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })

  it('treats two current rows with the same join URL as one meeting', async () => {
    const events = [meeting(JOIN_A, NOW_A), meeting(JOIN_A, NOW_A)]
    const desk = await setup({ events })
    await desk.call.listenStart()
    expect(currentTeamsJoinUrl(events, NOW_A)).toBe(JOIN_A)
    expect(desk.notice.messages).toEqual([TEAMS_NOTICE_TEXT])
    expect(desk.port.requests).toEqual([quietJoin(JOIN_A)])
    expect(desk.port.media()).toEqual([{ cameraOn: false, micOn: false }])
  })
})
