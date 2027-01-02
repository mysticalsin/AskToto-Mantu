import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({
  authStatus: vi.fn(() => ({ configured: true, signedIn: true, enforced: false })),
  getGraphTokenOutcome: vi.fn(async () => ({ ok: false, reason: 'no_account' }))
}))
vi.mock('./brain/ingest', () => ({ enqueueIngest: vi.fn() }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./store', () => ({ getSettings: vi.fn() }))
vi.mock('./transcripts', () => ({ saveMeeting: vi.fn() }))
const quitHandlers = vi.hoisted(() => [] as Array<() => void>)
vi.mock('electron', () => ({
  app: {
    on: (event: string, handler: () => void) => {
      if (event === 'will-quit') quitHandlers.push(handler)
    }
  }
}))

import { DEFAULT_SETTINGS, type SaveMeeting } from '@shared/ipc'
import { configureMemoryPartitions, resetMemoryAccessForTests } from './memory-partition/memory-access'
import type { MemoryPartitions } from './memory-partition/memory-partitions'
import { pullTeamsTranscripts, type TeamsTranscriptSyncDeps } from './teams-transcript-sync'

const temps: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'teams-sync-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
  temps.length = 0
})

const SAMPLE_VTT = [
  'WEBVTT',
  '',
  '00:00:02.000 --> 00:00:06.500',
  '<v Alex Doe>Welcome everyone, let us review the Q3 AI roadmap.</v>',
  '',
  '00:00:07.000 --> 00:00:12.000',
  '<v Alice Martin>Sounds good. We need the compact installer ready by Friday.</v>',
  ''
].join('\n')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

function makeDeps(overrides: Partial<TeamsTranscriptSyncDeps> = {}): {
  deps: TeamsTranscriptSyncDeps
  saved: SaveMeeting[]
  ingested: string[]
  storeDir: string
} {
  const storeDir = makeTempDir()
  const saved: SaveMeeting[] = []
  const ingested: string[] = []
  const deps: TeamsTranscriptSyncDeps = {
    now: () => Date.parse('2026-12-07T15:00:00Z'),
    getTokenOutcome: vi.fn(async () => ({ ok: true as const, token: 'tok-graph' })),
    getUserIdentity: () => ({ name: 'Alex Doe', email: 'alex.doe@example.com' }),
    getSettings: () => ({ ...DEFAULT_SETTINGS, meetingsFolder: storeDir }),
    saveMeeting: vi.fn(async (_settings, meeting) => {
      saved.push(meeting)
      return join(storeDir, `2026-12-07-${saved.length}.md`)
    }),
    enqueueIngest: vi.fn((filePath) => {
      ingested.push(filePath)
    }),
    fetch: vi.fn(async (input) => {
      const url = String(input)
      if (url.includes('/me/calendarView')) {
        return jsonResponse({
          value: [
            {
              subject: 'Q3 AI Roadmap Sync',
              isCancelled: false,
              start: { dateTime: '2026-12-07T10:00:00.0000000' },
              end: { dateTime: '2026-12-07T10:30:00.0000000' },
              onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_1%40thread.v2/0' }
            },
            {
              subject: 'Cancelled Standup',
              isCancelled: true,
              start: { dateTime: '2026-12-07T09:00:00.0000000' },
              end: { dateTime: '2026-12-07T09:15:00.0000000' },
              onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_2%40thread.v2/0' }
            }
          ]
        })
      }
      if (url.includes('/me/onlineMeetings?$filter=')) {
        return jsonResponse({ value: [{ id: 'meeting-graph-id-1' }] })
      }
      if (url.includes('/transcripts/tr-2/content')) {
        return new Response(SAMPLE_VTT, { status: 200, headers: { 'Content-Type': 'text/vtt' } })
      }
      if (url.includes('/transcripts')) {
        return jsonResponse({
          value: [
            { id: 'tr-1', createdDateTime: '2026-12-07T10:25:00Z' },
            { id: 'tr-2', createdDateTime: '2026-12-07T10:32:00Z' }
          ]
        })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch,
    storeDir: () => storeDir,
    log: vi.fn(),
    ...overrides
  }
  return { deps, saved, ingested, storeDir }
}

describe('pullTeamsTranscripts', () => {
  it('pulls Teams transcripts, maps speakers, saves to Métis, indexes brain, and deduplicates repeat pulls', async () => {
    const { deps, saved, ingested, storeDir } = makeDeps()

    const first = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(first.ok).toBe(true)
    expect(first.checked).toBe(1)
    expect(first.imported).toBe(1)
    expect(first.skipped).toBe(0)
    expect(first.meetings).toHaveLength(1)
    expect(first.meetings?.[0].title).toBe('Q3 AI Roadmap Sync')

    expect(saved).toHaveLength(1)
    expect(saved[0].title).toBe('Q3 AI Roadmap Sync')
    expect(saved[0].durationMs).toBe(30 * 60_000)
    expect(saved[0].lines).toHaveLength(2)
    expect(saved[0].lines[0]).toMatchObject({
      speaker: 'you',
      name: 'Alex Doe',
      nameState: 'confirmed',
      text: 'Welcome everyone, let us review the Q3 AI roadmap.'
    })
    expect(saved[0].lines[1]).toMatchObject({
      speaker: 'them',
      name: 'Alice Martin',
      nameState: 'confirmed',
      text: 'Sounds good. We need the compact installer ready by Friday.'
    })
    expect(ingested).toHaveLength(1)

    // Store persists hashed IDs only (no raw Graph IDs on disk).
    const rawStore = readFileSync(join(storeDir, 'teams-transcripts-synced.json'), 'utf8')
    expect(rawStore).not.toContain('meeting-graph-id-1')
    expect(rawStore).not.toContain('tr-2')

    // Second pull skips the already-imported transcript cleanly.
    const second = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(second.ok).toBe(true)
    expect(second.checked).toBe(1)
    expect(second.imported).toBe(0)
    expect(second.skipped).toBe(1)
    expect(saved).toHaveLength(1)
  })

  it('does not count another account’s pull as this account’s', async () => {
    const { deps, saved } = makeDeps()
    await pullTeamsTranscripts({ days: 30 }, deps)
    const other = 'b'.repeat(24)
    configureMemoryPartitions({
      access: () => ({ status: 'ok', partitionId: other, relRoot: `.brain-p-${other}`, legacy: false }),
      activate: async () => ({ status: 'signed-out' }),
      verifiedScope: () => null,
      onChange: () => () => undefined
    } as MemoryPartitions)
    try {
      await expect(pullTeamsTranscripts({ days: 30 }, deps)).resolves.toMatchObject({ imported: 1 })
      expect(saved).toHaveLength(2)
    } finally {
      resetMemoryAccessForTests()
    }
  })

  it('returns needsSignIn when no Microsoft account is connected', async () => {
    const { deps } = makeDeps({
      getTokenOutcome: vi.fn(async () => ({ ok: false as const, reason: 'no_account' as const }))
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsSignIn).toBe(true)
    expect(res.error).toContain('Sign in')
  })

  it('returns needsConsent when transcript permissions are not approved by IT', async () => {
    const { deps } = makeDeps({
      getTokenOutcome: vi.fn(async (scopes) =>
        scopes.includes('Calendars.Read')
          ? { ok: true as const, token: 'cal-tok' }
          : { ok: false as const, reason: 'interaction_required' as const }
      )
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsConsent).toBe(true)
    expect(res.error).toContain('OnlineMeetingTranscript.Read.All')
  })

  it('surfaces needsConsent when Graph returns 403 on onlineMeetings', async () => {
    const { deps } = makeDeps({
      fetch: vi.fn(async (input) => {
        const url = String(input)
        if (url.includes('/me/calendarView')) {
          return jsonResponse({
            value: [
              {
                subject: 'Weekly Review',
                isCancelled: false,
                start: { dateTime: '2026-12-07T10:00:00' },
                end: { dateTime: '2026-12-07T10:30:00' },
                onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting_9%40thread.v2/0' }
              }
            ]
          })
        }
        return new Response('Forbidden', { status: 403 })
      }) as unknown as typeof fetch
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.needsConsent).toBe(true)
    expect(res.checked).toBe(1)
  })
})

interface FakeOccurrence {
  series: string
  day: string
  from?: string
  to?: string
}

const occurrenceRow = ({ series, day, from = '10:00', to = '10:30' }: FakeOccurrence) => ({
  subject: `Sync ${series}`,
  isCancelled: false,
  start: { dateTime: `${day}T${from}:00.0000000` },
  end: { dateTime: `${day}T${to}:00.0000000` },
  onlineMeeting: { joinUrl: `https://teams.example/${series}` }
})

/** One Graph tenant: calendar pages, one online meeting per series, and each series' transcripts. */
function graphFetchFor(options: {
  pages: FakeOccurrence[][]
  transcripts: Record<string, Array<{ id: string; createdDateTime: string; endDateTime?: string }>>
  respond?: (url: string) => Response | undefined
}): typeof fetch {
  return vi.fn(async (input) => {
    const url = decodeURIComponent(String(input))
    const early = options.respond?.(url)
    if (early) return early
    if (url.includes('/me/calendarView')) {
      const page = Number(/skip=(\d+)/.exec(url)?.[1] ?? 0)
      const next = options.pages[page + 1]
        ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/calendarView?skip=${page + 1}` }
        : {}
      return jsonResponse({ value: options.pages[page]!.map(occurrenceRow), ...next })
    }
    const joined = /JoinWebUrl eq 'https:\/\/teams\.example\/([\w-]+)'/.exec(url)
    if (joined) return jsonResponse({ value: [{ id: `meeting-${joined[1]}` }] })
    const content = /transcripts\/([\w-]+)\/content/.exec(url)
    if (content) {
      return new Response(`WEBVTT\n\n00:00:05.000 --> 00:00:09.000\n<v Alice Martin>Notes from ${content[1]}.</v>\n`)
    }
    const listed = /onlineMeetings\/meeting-([\w-]+)\/transcripts/.exec(url)
    if (listed) return jsonResponse({ value: options.transcripts[listed[1]!] ?? [] })
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch
}

const starts = (saved: SaveMeeting[]): string[] => saved.map((m) => new Date(m.startedAt!).toISOString()).sort()

describe('pullTeamsTranscripts: right meeting, right time', () => {
  it('writes line times in milliseconds from the start of the transcription', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ series: 'weekly', day: '2026-12-07' }]],
        transcripts: { weekly: [{ id: 'tr-a', createdDateTime: '2026-12-07T10:02:00Z' }] }
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved[0]!.startedAt).toBe(Date.parse('2026-12-07T10:02:00Z'))
    expect(saved[0]!.lines[0]!.t).toBe(Date.parse('2026-12-07T10:02:05Z'))
  })

  it('saves every occurrence of a series under its own date', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [
          [
            { series: 'weekly', day: '2026-12-07' },
            { series: 'weekly', day: '2026-11-30' },
            { series: 'weekly', day: '2026-11-23' }
          ]
        ],
        transcripts: {
          weekly: [
            { id: 'tr-23', createdDateTime: '2026-11-23T10:01:00Z' },
            { id: 'tr-30', createdDateTime: '2026-11-30T10:01:00Z' }
          ]
        }
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(starts(saved)).toEqual(['2026-11-23T10:01:00.000Z', '2026-11-30T10:01:00.000Z'])
    expect(saved.map((m) => m.lines[0]!.text).sort()).toEqual(['Notes from tr-23.', 'Notes from tr-30.'])
    const again = await pullTeamsTranscripts({}, deps)
    expect(again.imported).toBe(0)
    expect(again.skipped).toBe(2)
  })

  it('reads every calendar page', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ series: 'first', day: '2026-12-07' }], [{ series: 'second', day: '2026-12-01' }]],
        transcripts: {
          first: [{ id: 'tr-1', createdDateTime: '2026-12-07T10:00:00Z' }],
          second: [{ id: 'tr-2', createdDateTime: '2026-12-01T10:00:00Z' }]
        }
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(2)
  })

  it('waits and retries after a 429 with Retry-After', async () => {
    let throttled = 0
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ series: 'weekly', day: '2026-12-07' }]],
        transcripts: { weekly: [{ id: 'tr-a', createdDateTime: '2026-12-07T10:00:00Z' }] },
        respond: (url) =>
          url.includes('JoinWebUrl') && throttled++ === 0
            ? new Response('slow down', { status: 429, headers: { 'Retry-After': '0' } })
            : undefined
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(1)
  })

  it('says so when Graph stays busy, instead of reporting a clean empty pull', async () => {
    const { deps } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ series: 'weekly', day: '2026-12-07' }]],
        transcripts: {},
        respond: (url) =>
          url.includes('JoinWebUrl')
            ? new Response('busy', { status: 503, headers: { 'Retry-After': '0' } })
            : undefined
      })
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('busy')
  })

  it('continues past one refused meeting and names it, without blaming IT consent', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [
          [
            { series: 'locked', day: '2026-12-07' },
            { series: 'open', day: '2026-12-01' }
          ]
        ],
        transcripts: { open: [{ id: 'tr-o', createdDateTime: '2026-12-01T10:00:00Z' }] },
        respond: (url) =>
          url.includes('meeting-locked/transcripts') ? new Response('Forbidden', { status: 403 }) : undefined
      })
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(1)
    expect(res.ok).toBe(true)
    expect(res.needsConsent).toBeUndefined()
    expect(res.error).toContain('No access to the transcript of 1 meeting')
  })
})

const vtt = (...cues: Array<[string, string]>): Response =>
  new Response(
    [
      'WEBVTT',
      '',
      ...cues.flatMap(([at, text]) => [`${at}.000 --> ${at}.900`, `<v Alice Martin>${text}</v>`, ''])
    ].join('\n')
  )
const part = (id: string, from: string, to: string) => ({
  id,
  createdDateTime: `2026-12-07T${from}:00Z`,
  endDateTime: `2026-12-07T${to}:00Z`
})
const today = { series: 'weekly', day: '2026-12-07' }
const throttle = (seconds: number): Response =>
  new Response('slow down', { status: 429, headers: { 'Retry-After': String(seconds) } })
const texts = (saved: SaveMeeting[]): string[][] => saved.map((m) => m.lines.map((line) => line.text))

describe('pullTeamsTranscripts: nothing lost, nothing misplaced', () => {
  afterEach(() => vi.restoreAllMocks())

  it('says so when a recent transcript fits no meeting date on the calendar', async () => {
    const unplanned = { id: 'tr-x', createdDateTime: '2026-12-07T13:00:00Z' }
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: { weekly: [part('tr-a', '10:00', '10:28'), unplanned] }
      })
    })
    const res = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(texts(saved)).toEqual([['Notes from tr-a.']])
    expect(res.error).toContain('1 transcript matched no meeting date')
  })

  it('stays quiet about a transcript older than the days asked for', async () => {
    const old = { id: 'tr-old', createdDateTime: '2026-09-07T10:00:00Z' }
    const { deps } = makeDeps({
      fetch: graphFetchFor({ pages: [[today]], transcripts: { weekly: [part('tr-a', '10:00', '10:28'), old] } })
    })
    const res = await pullTeamsTranscripts({ days: 30 }, deps)
    expect(res.imported).toBe(1)
    expect(res.error).toBeUndefined()
  })

  it('keeps a part restarted after the scheduled end at its own time', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: { weekly: [part('tr-a', '10:00', '10:28'), part('tr-b', '10:32', '10:40')] }
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(texts(saved)).toEqual([['Notes from tr-a.', 'Notes from tr-b.']])
    expect(saved[0]!.lines[1]!.t).toBe(Date.parse('2026-12-07T10:32:05Z'))
  })

  it('counts back from the end when the creation time is when the transcript was finished', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ ...today, to: '11:00' }]],
        transcripts: { weekly: [part('tr-a', '10:45', '10:45')] },
        respond: (url) => (url.includes('/content') ? vtt(['00:40:00', 'Last point.']) : undefined)
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved[0]!.startedAt).toBe(Date.parse('2026-12-07T10:05:00Z'))
    expect(saved[0]!.lines[0]!.t).toBe(Date.parse('2026-12-07T10:45:00Z'))
  })

  it('imports a part whose content was not ready, on a later pull', async () => {
    let missing = 1
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: { weekly: [part('tr-a', '10:00', '10:10'), part('tr-b', '10:12', '10:28')] },
        respond: (url) =>
          url.includes('tr-b/content') && missing-- > 0 ? new Response('not found', { status: 404 }) : undefined
      })
    })
    await pullTeamsTranscripts({}, deps)
    await pullTeamsTranscripts({}, deps)
    expect(texts(saved)).toEqual([['Notes from tr-a.'], ['Notes from tr-b.']])
  })

  it('imports a part that is listed after the first one was saved', async () => {
    const transcripts = { weekly: [part('tr-a', '10:00', '10:10')] }
    const { deps, saved } = makeDeps({ fetch: graphFetchFor({ pages: [[today]], transcripts }) })
    await pullTeamsTranscripts({}, deps)
    transcripts.weekly.push(part('tr-b', '10:12', '10:28'))
    await pullTeamsTranscripts({}, deps)
    expect(texts(saved)).toEqual([['Notes from tr-a.'], ['Notes from tr-b.']])
    expect(saved[1]!.startedAt).toBe(Date.parse('2026-12-07T10:12:00Z'))
  })

  it('waits out a Retry-After that is longer than one request may take', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new Error('request timeout')), 100)
      return controller.signal
    })
    let throttled = 0
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: { weekly: [part('tr-a', '10:00', '10:28')] },
        respond: (url) => (url.includes('JoinWebUrl') && throttled++ === 0 ? throttle(1) : undefined)
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(1)
  })

  it("leaves a running occurrence's transcript for later instead of giving it to the one before", async () => {
    const { deps, saved } = makeDeps({
      now: () => Date.parse('2026-12-07T10:45:00Z'),
      fetch: graphFetchFor({
        pages: [[{ ...today, from: '10:30', to: '11:00' }, today]],
        transcripts: { weekly: [part('tr-running', '10:31', '10:44')] }
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(0)
  })

  it('does not guess between two dates that fit about equally, and says so', async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[{ ...today, from: '10:30', to: '11:00' }, today]],
        transcripts: { weekly: [part('tr-across', '10:20', '10:40')] }
      })
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(0)
    expect(res.error).toContain('more than one')
  })

  it("goes on to older dates when one date's content is refused", async () => {
    const { deps, saved } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today, { series: 'weekly', day: '2026-11-30' }]],
        transcripts: {
          weekly: [part('tr-new', '10:00', '10:28'), { id: 'tr-old', createdDateTime: '2026-11-30T10:00:00Z' }]
        },
        respond: (url) => (url.includes('tr-new/content') ? new Response('broken', { status: 500 }) : undefined)
      })
    })
    await pullTeamsTranscripts({}, deps)
    expect(texts(saved)).toEqual([['Notes from tr-old.']])
  })

  it('does not blame IT alone when every meeting is refused', async () => {
    const { deps } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: {},
        respond: (url) => (url.includes('/transcripts') ? new Response('Forbidden', { status: 403 }) : undefined)
      })
    })
    expect((await pullTeamsTranscripts({}, deps)).error).toContain('invited')
  })

  it('says when the tenant has turned off Graph access to transcripts', async () => {
    const body = { error: { code: 'Forbidden', innerError: { code: 'GraphAccessToTranscriptsDisabled' } } }
    const { deps } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: {},
        respond: (url) => (url.includes('/transcripts') ? jsonResponse(body, 403) : undefined)
      })
    })
    expect((await pullTeamsTranscripts({}, deps)).error).toContain('turned off')
  })

  it('says when the calendar list was cut short', async () => {
    const { deps } = makeDeps({
      fetch: graphFetchFor({
        pages: Array.from({ length: 11 }, () => [today]),
        transcripts: {}
      })
    })
    expect((await pullTeamsTranscripts({}, deps)).error).toContain('cut short')
  })

  it('stops waiting when the person signs out', async () => {
    let signedIn = true
    const { deps, saved } = makeDeps({
      getUserIdentity: () => (signedIn ? { name: 'Alex Doe', email: 'alex.doe@example.com' } : {}),
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: {},
        respond: (url) => {
          if (!url.includes('JoinWebUrl')) return undefined
          setTimeout(() => (signedIn = false), 50)
          return throttle(25)
        }
      })
    })
    const res = await pullTeamsTranscripts({}, deps)
    expect(saved).toHaveLength(0)
    expect(res.error).toContain('signed out')
  })
})

describe('two pulls at once', () => {
  it('imports each transcript once when the button is pressed again before the first pull ended', async () => {
    const { deps, saved } = makeDeps()
    const [first, second] = await Promise.all([
      pullTeamsTranscripts({ days: 30 }, deps),
      pullTeamsTranscripts({ days: 30 }, deps)
    ])
    expect(saved).toHaveLength(1)
    expect(first.imported).toBe(1)
    expect(second).toEqual(first)
  })
})

// Last in the file: quitting is a one-way state for the process.
describe('a pull while the app quits', () => {
  it('stops waiting when the app quits', async () => {
    const { deps } = makeDeps({
      fetch: graphFetchFor({
        pages: [[today]],
        transcripts: {},
        respond: (url) => {
          if (!url.includes('JoinWebUrl')) return undefined
          setTimeout(() => quitHandlers.forEach((handler) => handler()), 50)
          return throttle(25)
        }
      })
    })
    expect((await pullTeamsTranscripts({}, deps)).error).toContain('closing')
  })
})
