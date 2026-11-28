import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/u7r-calendar' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const getSettings = vi.hoisted(() => vi.fn(() => ({ asrEntityBias: false })))
const requireAuth = vi.hoisted(() => vi.fn(() => true))
const authSessionGeneration = vi.hoisted(() => vi.fn(() => 1))
const registeredProviders = vi.hoisted(() => [] as { getTerms: () => string[] | Promise<string[]> }[])
const registerAsrVocabularyProvider = vi.hoisted(() =>
  vi.fn((_id: string, provider: { getTerms: () => string[] | Promise<string[]> }) => {
    registeredProviders.push(provider)
  })
)
vi.mock('./store', () => ({ getSettings }))
vi.mock('./asr-vocabulary', () => ({ registerAsrVocabularyProvider }))

const getGraphTokenOutcome = vi.hoisted(() =>
  vi.fn<
    () => Promise<
      | { ok: true; token: string }
      | { ok: false; reason: 'not_configured' | 'no_account' | 'interaction_required' | 'transient' }
    >
  >(async () => ({ ok: true, token: 'graph-token' }))
)
vi.mock('./auth', () => ({
  getGraphToken: vi.fn(async () => 'graph-token'),
  getGraphTokenOutcome,
  requireAuth,
  authSessionGeneration
}))
vi.mock('./logger', () => ({ auditLog: vi.fn() }))

import { calendarToday, calendarTodayForConnector, calendarUpcomingForCoach, safeTimeZone } from './calendar'
import { getGraphToken } from './auth'
import { auditLog } from './logger'
import {
  calendarVocabularyTerms,
  clearCalendarVocabulary,
  configureCalendarVocabulary,
  updateCalendarVocabulary
} from './features/calendar/calendar-vocabulary'

// MQA-026 — "today's agenda" must be the user's LOCAL day. Graph interprets calendarView's
// startDateTime/endDateTime by the offset carried in the value and ignores Prefer: outlook.timezone for
// the request bounds, so naive "YYYY-MM-DDT00:00:00" bounds silently query a UTC day: a Tokyo user loses
// their own morning standup and inherits tomorrow's early meetings. These tests pin the absolute instants.

/** Run calendarToday at a pinned wall clock and return the bounds Graph actually received. */
async function boundsAt(nowIso: string, tz: string): Promise<{ start: string; end: string; prefer: string }> {
  vi.setSystemTime(new Date(nowIso))
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ value: [] }) }))
  vi.stubGlobal('fetch', fetchMock)
  const res = await calendarToday(tz)
  expect(res.ok).toBe(true)
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
  const q = new URL(url).searchParams
  return { start: q.get('startDateTime') || '', end: q.get('endDateTime') || '', prefer: init.headers.Prefer }
}

describe('calendarToday — local-day window (MQA-026)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('queries the Tokyo day, not the UTC day, for a user east of UTC', async () => {
    // 2026-08-08T19:15Z is already 2026-08-09 04:15 JST — the naive bounds asked for 09:00 JST → 09:00 JST.
    const { start, end } = await boundsAt('2026-08-08T19:15:00Z', 'Asia/Tokyo')
    expect(start).toBe('2026-08-08T15:00:00.000Z') // 2026-08-09 00:00 JST
    expect(end).toBe('2026-08-09T15:00:00.000Z') // 2026-08-10 00:00 JST
  })

  it('queries the Los Angeles day, not the UTC day, for a user west of UTC', async () => {
    const { start, end } = await boundsAt('2026-08-08T19:15:00Z', 'America/Los_Angeles')
    expect(start).toBe('2026-08-08T07:00:00.000Z') // 2026-08-08 00:00 PDT
    expect(end).toBe('2026-08-09T07:00:00.000Z') // 2026-08-09 00:00 PDT
  })

  it('carries a real offset for a half-hour zone', async () => {
    const { start, end } = await boundsAt('2026-08-08T19:15:00Z', 'Asia/Kolkata')
    expect(start).toBe('2026-08-08T18:30:00.000Z') // 2026-08-09 00:00 IST (+05:30)
    expect(end).toBe('2026-08-09T18:30:00.000Z')
  })

  it('shortens the window to 23h across a spring-forward DST transition', async () => {
    // 2027-03-14 is the US spring-forward: local midnight is still PST (-08:00), the next one is PDT (-07:00).
    const { start, end } = await boundsAt('2027-03-14T18:00:00Z', 'America/Los_Angeles')
    expect(start).toBe('2027-03-14T08:00:00.000Z')
    expect(end).toBe('2027-03-15T07:00:00.000Z')
    expect(Date.parse(end) - Date.parse(start)).toBe(23 * 3600_000)
  })

  it('sends bounds Graph reads as absolute instants, and still asks for responses in the user zone', async () => {
    const { start, end, prefer } = await boundsAt('2026-08-08T19:15:00Z', 'Asia/Tokyo')
    // A naive bound (no Z / no ±HH:MM) is read as UTC by Graph regardless of the Prefer header.
    for (const bound of [start, end]) expect(bound).toMatch(/(Z|[+-]\d{2}:\d{2})$/)
    expect(prefer).toBe('outlook.timezone="Asia/Tokyo"')
  })

  it('falls back to UTC bounds when no timezone is supplied', async () => {
    const { start, end } = await boundsAt('2026-08-08T19:15:00Z', '')
    expect(start).toBe('2026-08-08T00:00:00.000Z')
    expect(end).toBe('2026-08-09T00:00:00.000Z')
  })
})

describe('calendarTodayForConnector — observed account health signals', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('uses real token and provider outcomes to classify health', async () => {
    getGraphTokenOutcome.mockResolvedValue({ ok: false, reason: 'interaction_required' })
    await expect(calendarTodayForConnector('UTC')).resolves.toMatchObject({
      needsConsent: true,
      healthSignal: 'consent_required'
    })

    getGraphTokenOutcome.mockResolvedValue({ ok: false, reason: 'transient' })
    const transient = await calendarTodayForConnector('UTC')
    expect(transient).toMatchObject({ ok: false, healthSignal: 'transient_failure' })
    expect(transient).not.toHaveProperty('needsConsent')

    getGraphTokenOutcome.mockResolvedValue({ ok: true, token: 'graph-token' })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    )
    await expect(calendarTodayForConnector('UTC')).resolves.toMatchObject({ healthSignal: 'transient_failure' })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) }))
    )
    await expect(calendarTodayForConnector('UTC')).resolves.toMatchObject({ healthSignal: 'consent_required' })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ value: [] }) }))
    )
    await expect(calendarTodayForConnector('UTC')).resolves.toMatchObject({
      ok: true,
      healthSignal: 'operation_succeeded'
    })
  })
})

describe('calendarUpcomingForCoach', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  const NOW = Date.parse('2026-11-19T15:00:00Z')
  const GRAPH_EVENT = {
    subject: 'Acme weekly sync',
    start: { dateTime: '2026-11-19T15:08:00.0000000' },
    end: { dateTime: '2026-11-19T15:38:00.0000000' },
    isAllDay: false,
    sensitivity: 'confidential',
    attendees: [
      { emailAddress: { address: 'Dana@Mail.Acme.com', name: 'Dana Reyes' } },
      { emailAddress: { address: 'someone@gmail.com' } },
      { emailAddress: { address: 'lee@acme.com' } },
      { emailAddress: { address: 'not-an-address' } }
    ]
  }

  function stubFetch(body: unknown, ok = true) {
    const fetchMock = vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('asks Graph for the sensitivity label, in UTC, over the next day', async () => {
    const fetchMock = stubFetch({ value: [] })
    await calendarUpcomingForCoach(NOW)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    const q = new URL(url).searchParams
    expect(q.get('$select')).toContain('sensitivity')
    expect(q.get('startDateTime')).toBe('2026-11-19T15:00:00.000Z')
    expect(q.get('endDateTime')).toBe('2026-11-20T15:00:00.000Z')
    expect(init.headers.Prefer).toBe('outlook.timezone="UTC"')
  })

  it('returns times in epoch milliseconds, the sensitivity, and only the organisation of each attendee', async () => {
    stubFetch({ value: [GRAPH_EVENT] })
    const events = await calendarUpcomingForCoach(NOW)
    expect(events).toEqual([
      {
        subject: 'Acme weekly sync',
        startMs: Date.parse('2026-11-19T15:08:00Z'),
        endMs: Date.parse('2026-11-19T15:38:00Z'),
        allDay: false,
        sensitivity: 'confidential',
        attendeeOrgs: ['acme']
      }
    ])
    expect(JSON.stringify(events)).not.toMatch(/dana|reyes|@/i)
  })

  it('asks for the cancelled flag and the response, and skips cancelled and declined events', async () => {
    const fetchMock = stubFetch({
      value: [
        { ...GRAPH_EVENT, subject: 'Cancelled', isCancelled: true },
        { ...GRAPH_EVENT, subject: 'Declined', responseStatus: { response: 'declined' } },
        { ...GRAPH_EVENT, subject: 'Accepted', responseStatus: { response: 'accepted' } },
        { ...GRAPH_EVENT, subject: 'Organiser', isCancelled: false, responseStatus: { response: 'organizer' } },
        { ...GRAPH_EVENT, subject: 'Tentative', responseStatus: { response: 'tentativelyAccepted' } },
        { ...GRAPH_EVENT, subject: 'Unanswered' }
      ]
    })
    const events = await calendarUpcomingForCoach(NOW)
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    const select = new URL(url).searchParams.get('$select') ?? ''
    expect(select).toContain('isCancelled')
    expect(select).toContain('responseStatus')
    expect(events?.map((e) => e.subject)).toEqual(['Accepted', 'Organiser', 'Tentative', 'Unanswered'])
  })

  it('the agenda read asks for cancellation and response, and still returns the agenda shape', async () => {
    const fetchMock = stubFetch({ value: [{ ...GRAPH_EVENT, isCancelled: true }] })
    const result = await calendarToday('UTC')
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    const select = new URL(url).searchParams.get('$select') ?? ''
    expect(select).toContain('isCancelled')
    expect(select).toContain('responseStatus')
    expect(result.events).toHaveLength(1)
    expect(result.events?.[0]).not.toHaveProperty('isCancelled')
    expect(result.events?.[0]).not.toHaveProperty('responseStatus')
    expect(JSON.stringify(result.events)).not.toMatch(/Dana|Reyes|@/i)
  })

  it('an event with no usable times is left out', async () => {
    stubFetch({ value: [{ subject: 'Broken', start: {}, end: {} }, GRAPH_EVENT] })
    expect((await calendarUpcomingForCoach(NOW))?.map((e) => e.subject)).toEqual(['Acme weekly sync'])
  })

  it('is null without a token or when Graph fails', async () => {
    stubFetch({}, false)
    expect(await calendarUpcomingForCoach(NOW)).toBeNull()
    stubFetch({ value: [GRAPH_EVENT] })
    const { getGraphToken } = await import('./auth')
    vi.mocked(getGraphToken).mockResolvedValueOnce(null as never)
    expect(await calendarUpcomingForCoach(NOW)).toBeNull()
  })

  it('the agenda still answers with the same event shape, without the sensitivity', async () => {
    stubFetch({ value: [GRAPH_EVENT] })
    const result = await calendarToday('UTC')
    expect(result.ok).toBe(true)
    expect(result.events?.[0]).not.toHaveProperty('sensitivity')
    expect(result.events?.[0]?.attendees).toBe(4)
  })
})

// MQA-189 — the Graph call must carry a deadline. A proxy or captive portal that completes the TLS
// handshake and then silently drops leaves an unbounded fetch waiting on undici's 300 s default, and
// nothing above calendarToday bounds it (the IPC handler, preload and AgendaView all just await), so the
// tray panel sits on "Loading agenda…" for five minutes with no error and no cancel. The already-written
// "Calendar unavailable — try again." branch can only fire if something makes the fetch reject.
describe('calendarToday — bounded Graph fetch (MQA-189)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('MQA-189 aborts a black-holed Graph request and reports it as unavailable instead of spinning', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const stall = new AbortController()
    timeoutSpy.mockReturnValue(stall.signal)

    // The black-holing proxy: the response never arrives, so the signal is the ONLY thing that can end
    // this call — exactly as undici behaves, rejecting with a TimeoutError DOMException on abort.
    const fetchMock = vi.fn(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
          )
        })
    )
    vi.stubGlobal('fetch', fetchMock)

    const pending = calendarToday('Europe/Paris')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { signal?: AbortSignal }]

    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(timeoutSpy).toHaveBeenCalledWith(10_000) // the same bound license.ts:25 uses for its own POST

    stall.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    await expect(pending).resolves.toEqual({ ok: false, error: 'Calendar unavailable — try again.' })
  })
})

describe('calendarToday — join URL allow-list', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('keeps an https Teams join URL and drops javascript:/file: payloads', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          value: [
            {
              subject: 'Standup',
              start: { dateTime: '2026-08-08T10:00:00' },
              end: { dateTime: '2026-08-08T10:30:00' },
              onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/abc' }
            },
            {
              subject: 'Evil',
              start: { dateTime: '2026-08-08T11:00:00' },
              end: { dateTime: '2026-08-08T11:30:00' },
              onlineMeeting: { joinUrl: 'javascript:alert(1)' }
            }
          ]
        })
      }))
    )
    const res = await calendarToday('UTC')
    expect(res.ok).toBe(true)
    expect(res.events?.[0]?.joinUrl).toMatch(/^https:\/\/teams\.microsoft\.com\//)
    expect(res.events?.[1]?.joinUrl).toBeUndefined()
  })
})

describe('calendarToday — renderer-supplied zone never reaches the Prefer header unchecked', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('safeTimeZone keeps IANA names and falls back to UTC for anything else', () => {
    expect(safeTimeZone('Europe/Brussels')).toBe('Europe/Brussels')
    expect(safeTimeZone('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires')
    expect(safeTimeZone('Etc/GMT+3')).toBe('Etc/GMT+3')
    expect(safeTimeZone('UTC')).toBe('UTC')
    expect(safeTimeZone('Not/AZone')).toBe('UTC')
    expect(safeTimeZone('Europe/Brussels"\r\nX-Injected: 1')).toBe('UTC')
    expect(safeTimeZone('Europe/Brussels" ; evil')).toBe('UTC')
    expect(safeTimeZone('a'.repeat(200))).toBe('UTC')
    expect(safeTimeZone('')).toBe('UTC')
    expect(safeTimeZone(42)).toBe('UTC')
    expect(safeTimeZone(undefined)).toBe('UTC')
  })

  it('a header-shaped zone is replaced by UTC in the request', async () => {
    const { prefer } = await boundsAt('2026-08-08T19:15:00Z', 'Europe/Brussels"\r\nX-Injected: 1')
    expect(prefer).toBe('outlook.timezone="UTC"')
  })

  it('a valid zone still goes through untouched', async () => {
    const { prefer } = await boundsAt('2026-08-08T19:15:00Z', 'Asia/Tokyo')
    expect(prefer).toBe('outlook.timezone="Asia/Tokyo"')
  })
})

/** Offset of `zone` at `at`, in ms east of UTC. Same probe the agenda uses for its request bounds. */
function agendaZoneOffsetMs(zone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(new Date(at))
  const num = (type: string): number => Number(parts.find((part) => part.type === type)?.value)
  const wall = Date.UTC(num('year'), num('month') - 1, num('day'), num('hour'), num('minute'), num('second'))
  return Math.round((wall - at) / 60_000) * 60_000
}

/** UTC ISO with the Z removed and Graph's 7-digit fraction. This is not civil time outside UTC. */
function graphNaiveUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '.0000000')
}

/** Civil time in `zone`, written the way Graph does when Prefer names that zone. */
function graphWall(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(new Date(ms))
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00'
  const date = `${pick('year')}-${pick('month')}-${pick('day')}`
  const time = `${pick('hour')}:${pick('minute')}:${pick('second')}.0000000`
  return `${date}T${time}`
}

/** Absolute ISO instant with an explicit numeric offset. */
function graphWithOffset(ms: number, offsetMs: number): string {
  const sign = offsetMs >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMs)
  const hh = String(Math.floor(abs / 3_600_000)).padStart(2, '0')
  const mm = String(Math.floor((abs % 3_600_000) / 60_000)).padStart(2, '0')
  return new Date(ms + offsetMs).toISOString().replace(/Z$/, `${sign}${hh}:${mm}`)
}

function graphEvent(start: string, end: string, name: string): Record<string, unknown> {
  return {
    subject: 'Sync',
    start: { dateTime: start },
    end: { dateTime: end },
    sensitivity: 'normal',
    isCancelled: false,
    responseStatus: { response: 'accepted' },
    attendees: [{ emailAddress: { name } }]
  }
}

function enableAttendeeNames(): void {
  getSettings.mockReturnValue({ asrEntityBias: true })
  requireAuth.mockReturnValue(true)
  authSessionGeneration.mockReturnValue(4)
  expect(requireAuth()).toBe(true)
  expect(Number.isFinite(authSessionGeneration())).toBe(true)
  clearCalendarVocabulary()
  vi.mocked(auditLog).mockClear()
}

function stubAgenda(value: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ value })
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function expectNamesStayOffTheWire(names: readonly string[], payload: unknown): void {
  const blob = JSON.stringify(payload)
  const logged = vi
    .mocked(auditLog)
    .mock.calls.map((call) => JSON.stringify(call))
    .join('\n')
  for (const name of names) {
    expect(blob).not.toContain(name)
    expect(logged).not.toContain(name)
  }
}

describe('calendar attendee vocabulary', () => {
  afterEach(() => {
    getSettings.mockReturnValue({ asrEntityBias: false })
    requireAuth.mockReturnValue(true)
    authSessionGeneration.mockReturnValue(1)
    clearCalendarVocabulary()
  })

  it('a declined or cancelled Today event adds no attendee name', async () => {
    const now = Date.now()
    getSettings.mockReturnValue({ asrEntityBias: true })
    requireAuth.mockReturnValue(true)
    authSessionGeneration.mockReturnValue(1)
    clearCalendarVocabulary()
    const start = new Date(now).toISOString()
    const end = new Date(now + 30 * 60_000).toISOString()
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        value: [
          {
            subject: 'Live',
            start: { dateTime: start },
            end: { dateTime: end },
            sensitivity: 'normal',
            isCancelled: false,
            responseStatus: { response: 'accepted' },
            attendees: [{ emailAddress: { name: 'Visible Person' } }]
          },
          {
            subject: 'Cancelled',
            start: { dateTime: start },
            end: { dateTime: end },
            sensitivity: 'normal',
            isCancelled: true,
            responseStatus: { response: 'accepted' },
            attendees: [{ emailAddress: { name: 'Cancelled Person' } }]
          },
          {
            subject: 'Declined',
            start: { dateTime: start },
            end: { dateTime: end },
            sensitivity: 'normal',
            isCancelled: false,
            responseStatus: { response: 'declined' },
            attendees: [{ emailAddress: { name: 'Declined Person' } }]
          }
        ]
      })
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await calendarToday('UTC')
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    const select = new URL(url).searchParams.get('$select') ?? ''
    expect(select).toContain('isCancelled')
    expect(select).toContain('responseStatus')
    expect(result.events?.map((event) => event.subject)).toEqual(['Live', 'Cancelled', 'Declined'])
    expect(JSON.stringify(result.events)).not.toMatch(/Visible Person|Cancelled Person|Declined Person/)
    expect(calendarVocabularyTerms(now)).toEqual(['Visible Person'])
  })

  it('sign-out and an account change drop Today names before the next read', async () => {
    const now = Date.now()
    getSettings.mockReturnValue({ asrEntityBias: true })
    requireAuth.mockReturnValue(true)
    authSessionGeneration.mockReturnValue(1)
    clearCalendarVocabulary()
    const start = new Date(now).toISOString()
    const end = new Date(now + 30 * 60_000).toISOString()
    const body = (name: string) => ({
      ok: true,
      status: 200,
      json: async () => ({
        value: [
          {
            subject: 'Live',
            start: { dateTime: start },
            end: { dateTime: end },
            sensitivity: 'normal',
            isCancelled: false,
            responseStatus: { response: 'accepted' },
            attendees: [{ emailAddress: { name } }]
          }
        ]
      })
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body('Visible Person'))
    )
    await calendarToday('UTC')
    expect(calendarVocabularyTerms(now)).toEqual(['Visible Person'])
    const provider = registeredProviders.at(-1)
    if (!provider) throw new Error('calendar vocabulary provider was not registered')
    requireAuth.mockReturnValue(false)
    expect(await provider.getTerms()).toEqual([])
    expect(calendarVocabularyTerms(now)).toEqual([])
    requireAuth.mockReturnValue(true)
    authSessionGeneration.mockReturnValue(2)
    expect(await provider.getTerms()).toEqual([])
    expect(calendarVocabularyTerms(now)).toEqual([])
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => body('Next Person'))
    )
    await calendarToday('UTC')
    expect(calendarVocabularyTerms(now)).toEqual(['Next Person'])
  })

  it('drops in-memory attendee names when Graph access is gone', async () => {
    const now = Date.now()
    configureCalendarVocabulary({
      requireAuth: () => true,
      getSettings: () => ({ asrEntityBias: true }),
      now: () => now
    })
    updateCalendarVocabulary(
      [
        {
          startMs: now,
          endMs: now + 60_000,
          sensitivity: 'normal',
          attendees: [{ emailAddress: { name: 'Priya Nair' } }]
        }
      ],
      now
    )
    expect(calendarVocabularyTerms(now)).toEqual(['Priya Nair'])
    vi.mocked(getGraphToken).mockResolvedValueOnce(null as unknown as string)
    const missing = await calendarToday('UTC')
    expect(missing).toEqual({ ok: false, needsConsent: true })
    expect(calendarVocabularyTerms(now)).toEqual([])
  })

  it('keeps Today names inside the agenda zone window and drops the offset-less clock', async () => {
    const now = Date.now()
    const zone = 'America/Toronto'
    enableAttendeeNames()
    expect(Math.abs(agendaZoneOffsetMs(zone, now))).toBeGreaterThan(75 * 60_000)
    const end = now + 30 * 60_000
    const outsideStart = graphNaiveUtc(now)
    const insideStart = new Date(now).toISOString()
    const fetchMock = stubAgenda([
      graphEvent(outsideStart, graphNaiveUtc(end), 'Outside Person'),
      graphEvent(insideStart, new Date(end).toISOString(), 'Inside Person')
    ])
    const result = await calendarToday(zone)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    expect(init.headers.Prefer).toBe('outlook.timezone="America/Toronto"')
    expect(result.ok).toBe(true)
    expect(result.events?.map((event) => event.start)).toEqual([outsideStart, insideStart])
    expect(result.events?.map((event) => event.attendees)).toEqual([1, 1])
    expectNamesStayOffTheWire(['Outside Person', 'Inside Person'], result.events)
    const terms = calendarVocabularyTerms(Date.now())
    expect(terms).toContain('Inside Person')
    expect(terms).not.toContain('Outside Person')
    expect(terms).toEqual(['Inside Person'])
  })

  it('keeps connector Today names inside the agenda zone window', async () => {
    const now = Date.now()
    const zone = 'America/Toronto'
    enableAttendeeNames()
    expect(Math.abs(agendaZoneOffsetMs(zone, now))).toBeGreaterThan(75 * 60_000)
    const end = now + 30 * 60_000
    stubAgenda([
      graphEvent(graphNaiveUtc(now), graphNaiveUtc(end), 'Outside Person'),
      graphEvent(new Date(now).toISOString(), new Date(end).toISOString(), 'Inside Person')
    ])
    const result = await calendarTodayForConnector(zone)
    expect(result.ok).toBe(true)
    expectNamesStayOffTheWire(['Outside Person', 'Inside Person'], result.events)
    const terms = calendarVocabularyTerms(Date.now())
    expect(terms).toContain('Inside Person')
    expect(terms).not.toContain('Outside Person')
  })

  it('keeps Toronto wall clocks that are actually in the agenda zone window', async () => {
    const now = Date.now()
    const zone = 'America/Toronto'
    enableAttendeeNames()
    const soon = now + 40 * 60_000
    const later = now + 70 * 60_000
    const recentStart = now - 40 * 60_000
    const recentEnd = now - 10 * 60_000
    const offset = agendaZoneOffsetMs(zone, now)
    stubAgenda([
      graphEvent(graphWall(soon, zone), graphWall(soon + 30 * 60_000, zone), 'Soon Person'),
      graphEvent(graphWall(later, zone), graphWall(later + 30 * 60_000, zone), 'Later Person'),
      graphEvent(graphWall(recentStart, zone), graphWall(recentEnd, zone), 'Recent Person'),
      graphEvent(graphWithOffset(now, offset), graphWithOffset(now + 30 * 60_000, offset), 'Offset Person'),
      graphEvent('not-a-clock', graphWall(now + 30 * 60_000, zone), 'Broken Person'),
      graphEvent('', '', 'Blank Person'),
      {
        ...graphEvent(graphWall(now, zone), graphWall(now + 30 * 60_000, zone), 'Zone Field Person'),
        start: { dateTime: graphWall(now, zone), timeZone: 'UTC' },
        end: { dateTime: graphWall(now + 30 * 60_000, zone), timeZone: 'UTC' }
      }
    ])
    const result = await calendarToday(zone)
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result.events)).not.toMatch(/Person/)
    expect(JSON.stringify(vi.mocked(auditLog).mock.calls)).not.toMatch(/Person/)
    expect(calendarVocabularyTerms(Date.now())).toEqual([
      'Soon Person',
      'Recent Person',
      'Offset Person',
      'Zone Field Person'
    ])
  })

  it('keeps a half-hour agenda zone wall clock that is actually in the window', async () => {
    const now = Date.now()
    const zone = 'America/St_Johns'
    enableAttendeeNames()
    expect(Math.abs(agendaZoneOffsetMs(zone, now))).toBeGreaterThan(75 * 60_000)
    const near = now + 20 * 60_000
    const far = now + 70 * 60_000
    stubAgenda([
      graphEvent(graphWall(near, zone), graphWall(near + 20 * 60_000, zone), 'Harbour Person'),
      graphEvent(graphWall(far, zone), graphWall(far + 20 * 60_000, zone), 'Later Person')
    ])
    const result = await calendarToday(zone)
    expect(result.ok).toBe(true)
    expectNamesStayOffTheWire(['Harbour Person', 'Later Person'], result.events)
    const terms = calendarVocabularyTerms(Date.now())
    expect(terms).toContain('Harbour Person')
    expect(terms).not.toContain('Later Person')
  })

  it('keeps a wall clock just after the spring-forward gap in the agenda zone window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2027-03-14T07:30:00.000Z'))
      const now = Date.now()
      const zone = 'America/Toronto'
      enableAttendeeNames()
      stubAgenda([
        graphEvent('2027-03-14T03:10:00.0000000', '2027-03-14T03:40:00.0000000', 'Gap Person'),
        graphEvent(graphNaiveUtc(now), graphNaiveUtc(now + 30 * 60_000), 'Outside Person')
      ])
      const result = await calendarToday(zone)
      expect(result.ok).toBe(true)
      expectNamesStayOffTheWire(['Gap Person', 'Outside Person'], result.events)
      const terms = calendarVocabularyTerms(now)
      expect(terms).toContain('Gap Person')
      expect(terms).not.toContain('Outside Person')
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('coach vocabulary still reads an offset-less clock as UTC', async () => {
    enableAttendeeNames()
    const now = Date.now()
    const end = now + 30 * 60_000
    const later = now + 3 * 60 * 60_000
    const fetchMock = stubAgenda([
      graphEvent(graphNaiveUtc(now), graphNaiveUtc(end), 'Utc Person'),
      graphEvent(
        graphWall(later, 'America/Toronto'),
        graphWall(later + 30 * 60_000, 'America/Toronto'),
        'Wall Person'
      )
    ])
    const events = await calendarUpcomingForCoach(now)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    expect(init.headers.Prefer).toBe('outlook.timezone="UTC"')
    expectNamesStayOffTheWire(['Utc Person', 'Wall Person'], events)
    const terms = calendarVocabularyTerms(now)
    expect(terms).toContain('Utc Person')
    expect(terms).not.toContain('Wall Person')
  })

  it('keeps an all-day agenda zone event whose civil day still contains now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-11-28T02:00:00.000Z'))
      enableAttendeeNames()
      stubAgenda([
        graphEvent('2026-11-27T00:00:00.0000000', '2026-11-28T00:00:00.0000000', 'All Day Person')
      ])
      const result = await calendarToday('America/Toronto')
      expect(result.ok).toBe(true)
      expectNamesStayOffTheWire(['All Day Person'], result.events)
      expect(calendarVocabularyTerms(Date.now())).toEqual(['All Day Person'])
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('keeps a positive half-hour agenda zone wall clock that is in the window', async () => {
    const now = Date.now()
    const zone = 'Asia/Kolkata'
    enableAttendeeNames()
    expect(Math.abs(agendaZoneOffsetMs(zone, now))).toBeGreaterThan(75 * 60_000)
    const near = now + 20 * 60_000
    const far = now + 70 * 60_000
    stubAgenda([
      graphEvent(graphWall(near, zone), graphWall(near + 15 * 60_000, zone), 'Mumbai Person'),
      graphEvent(graphWall(far, zone), graphWall(far + 15 * 60_000, zone), 'Later Person')
    ])
    const result = await calendarToday(zone)
    expect(result.ok).toBe(true)
    expectNamesStayOffTheWire(['Mumbai Person', 'Later Person'], result.events)
    const terms = calendarVocabularyTerms(Date.now())
    expect(terms).toContain('Mumbai Person')
    expect(terms).not.toContain('Later Person')
  })

  it('reads an offset-less Today clock as UTC when the agenda zone is UTC', async () => {
    enableAttendeeNames()
    const now = Date.now()
    const end = now + 30 * 60_000
    const fetchMock = stubAgenda([graphEvent(graphNaiveUtc(now), graphNaiveUtc(end), 'Utc Person')])
    await calendarToday('UTC')
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }]
    expect(init.headers.Prefer).toBe('outlook.timezone="UTC"')
    expect(calendarVocabularyTerms(Date.now())).toEqual(['Utc Person'])
  })
})
