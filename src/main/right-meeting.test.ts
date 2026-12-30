import { afterEach, describe, expect, it, vi } from 'vitest'

const shown = vi.hoisted(() => [] as { title: string; body: string }[])

vi.mock('electron', () => {
  class FakeNotification {
    static isSupported = (): boolean => true
    constructor(private readonly options: { title: string; body: string }) {}
    on(): this {
      return this
    }
    show(): void {
      shown.push(this.options)
    }
  }
  return {
    Notification: FakeNotification,
    app: { isPackaged: false, getPath: () => '/tmp', getLocale: () => 'en-US' },
    BrowserWindow: { getAllWindows: () => [] }
  }
})
vi.mock('./auth', () => ({
  getGraphToken: vi.fn(async () => 'graph-token'),
  getGraphTokenOutcome: vi.fn(async () => ({ ok: true, token: 'graph-token' })),
  authStatus: () => ({})
}))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  setAuditActor: vi.fn()
}))

import { DEFAULT_SETTINGS, type CalendarEvent, type CalendarTodayResult } from '@shared/ipc'
import { DEFAULT_MEETING_DETECTION_CONFIG } from '@shared/meeting-workflows'
import { calendarTodayForAlert, type CalendarEventWithAttendees } from './calendar'
import { createMeetingAlert, type MeetingAlertDeps } from './calendar/meeting-alert'
import { createMeetingAutoStart } from './calendar/meeting-autostart'
import { sendMeetingRecordPrompt } from './calendar/meeting-record-prompt'
import { agendaEventId } from './brain/agenda-match'
import { noteRecording } from './features/live-coach/recording-session'
import { composeSavedMeeting } from './features/meetings/compose-saved-meeting'
import { evaluateMeetingAutoStopStep, createInitialAutoStopState } from './features/meetings/meeting-auto-stop'
import { readMeetingFields } from './features/meetings/meeting-document'
import { mainLog } from './logger'
import { bookedEvent } from './recording-invite'
import { createSmartAutoStopController } from './features/meetings/smart-auto-stop-controller'
import {
  getActiveMeetingContext,
  refreshActiveMeetingAttendees,
  selectActiveCalendarMeeting
} from './features/speaker-attribution/meeting-attendees-context'
import { installScreenShareReader } from './quiet-policy'
import { configureQuietOutput, readQuietPolicy } from './quiet-output'
import { resetTeamsNoticeMemory, tellTeamsMeetingChat, type TeamsNoticeDeps } from './teams-meeting-notice'

const MIN = 60_000
const T0 = Date.parse('2026-11-30T09:00:00Z')

function invite(subject: string, startMs: number, endMs: number, person: string): CalendarEventWithAttendees {
  return { subject, startMs, endMs, allDay: false, online: true, attendees: [{ name: person }] }
}

function event(subject: string, startMs: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject,
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + 30 * MIN).toISOString(),
    allDay: false,
    online: true,
    attendees: 3,
    ...extra
  }
}

function alertHarness(over: Partial<MeetingAlertDeps> = {}) {
  let now = T0
  const notify = vi.fn<(title: string, body: string) => void>()
  const onEventStart = vi.fn()
  const fetchToday = vi.fn<(tz: string) => Promise<CalendarTodayResult>>()
  const tick = createMeetingAlert({
    now: () => now,
    enabled: () => true,
    requireAuth: () => true,
    authGeneration: () => 1,
    denyIfLimited: () => false,
    timeZone: () => 'UTC',
    fetchToday,
    notify,
    onEventStart,
    warn: vi.fn(),
    ...over
  })
  const tickAt = async (ms: number): Promise<void> => {
    now = ms
    await tick()
  }
  return { tickAt, notify, onEventStart, fetchToday }
}

const promptHost = () => ({
  isRecording: () => false,
  getWindow: () => null,
  onboardingDone: () => true,
  startRecording: vi.fn(),
  reveal: vi.fn()
})

afterEach(() => {
  installScreenShareReader(null)
  configureQuietOutput({})
  noteRecording(false)
  resetTeamsNoticeMemory()
  shown.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('N1: a recording keeps the meeting it started in', () => {
  const events = [
    invite('Acme review', T0, T0 + 60 * MIN, 'Sera Voss'),
    invite('Northwind planning', T0 + 75 * MIN, T0 + 135 * MIN, 'Orin Pell')
  ]
  const refreshAt = (nowMs: number, calendar = events) =>
    refreshActiveMeetingAttendees({
      now: () => nowMs,
      force: true,
      readAuth: () => ({}),
      readProfileName: () => 'Quinn Host',
      readBrainNames: async () => [],
      fetchCalendarEvents: async () => calendar,
      applyScreenUserName: () => {},
      applyScreenPeople: () => {}
    })
  const meeting = (startedAt: number) => ({
    title: 'Budget talk',
    mode: 'meeting',
    startedAt,
    lines: [{ speaker: 'you' as const, text: 'Hello.', t: startedAt }],
    recap: ''
  })

  it('keeps title and invitees through an overrun, and hands neither to a later import', async () => {
    noteRecording(true, T0, T0)
    await refreshAt(T0)
    await refreshAt(T0 + 62 * MIN)
    expect(getActiveMeetingContext().attendees).toEqual(['Sera Voss'])
    noteRecording(false)
    expect(getActiveMeetingContext().attendees).toEqual([])

    const saved = await composeSavedMeeting(DEFAULT_SETTINGS, meeting(T0))
    expect(saved.title).toBe('Acme review')
    expect(saved.document).toContain('Sera Voss')
    expect(saved.document).not.toContain('Orin Pell')
    expect(readMeetingFields(saved.document).calendar_event).toBe(agendaEventId(events[0]!))
    expect(bookedEvent(agendaEventId(events[0]!))).toEqual({ event: events[0], at: T0 })

    const imported = await composeSavedMeeting(DEFAULT_SETTINGS, meeting(T0 - 24 * 60 * MIN))
    expect(imported.title).toBe('Budget talk')
    expect(imported.document).not.toContain('Sera Voss')
    expect(imported.document).not.toContain('calendar_event')
  })

  it.each([
    ['in the middle of a meeting', 30, true],
    ['when the next one begins within minutes', 57, false]
  ])('ties a recording to its calendar event, but not when it may be either of two: %s', async (_when, minute, tied) => {
    const at = T0 + 7 * 24 * 60 * MIN
    const backToBack = [
      invite('Acme review', at, at + 60 * MIN, 'Sera Voss'),
      invite('Northwind planning', at + 60 * MIN, at + 120 * MIN, 'Orin Pell'),
      // Nobody else is in it: no meeting that could be meant.
      { ...invite('Lunch', at + 31 * MIN, at + 50 * MIN, ''), attendees: [] }
    ]
    const began = at + minute * MIN
    noteRecording(true, began, began)
    await refreshAt(began, backToBack)
    const saved = await composeSavedMeeting(DEFAULT_SETTINGS, meeting(began))
    expect(saved.title).toBe('Acme review')
    expect(readMeetingFields(saved.document).calendar_event).toBe(tied ? agendaEventId(backToBack[0]!) : undefined)
  })

  it('picks the meeting about to start over the one ending at that instant', () => {
    const backToBack = [
      invite('Acme review', T0, T0 + 60 * MIN, 'Sera Voss'),
      invite('Northwind planning', T0 + 60 * MIN, T0 + 120 * MIN, 'Orin Pell')
    ]
    expect(selectActiveCalendarMeeting(backToBack, T0 + 60 * MIN - 5_000)?.subject).toBe('Northwind planning')
  })
})

describe('N2 and N13: the day read for reminders and auto record', () => {
  const row = (subject: string, extra: object = {}) => ({
    subject,
    start: { dateTime: '2026-11-30T09:00:00.0000000' },
    end: { dateTime: '2026-11-30T09:30:00.0000000' },
    ...extra
  })
  const page = (value: unknown[], next?: string) => ({
    ok: true,
    status: 200,
    json: async () => ({ value, ...(next ? { '@odata.nextLink': next } : {}) })
  })

  it('leaves out cancelled and declined meetings', async () => {
    const fetchMock = vi.fn(async () =>
      page([
        row('Cancelled', { isCancelled: true }),
        row('Declined', { responseStatus: { response: 'declined' } }),
        row('Accepted', { responseStatus: { response: 'accepted' } })
      ])
    )
    vi.stubGlobal('fetch', fetchMock)
    const result = await calendarTodayForAlert('UTC')
    expect(result.events?.map((e) => e.subject)).toEqual(['Accepted'])
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(new URL(url).searchParams.get('$select')).toContain('isCancelled,responseStatus')
  })

  it('follows the next page, and never sends the token anywhere else', async () => {
    const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=25'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          Array.from({ length: 25 }, (_, i) => row(`Meeting ${i}`)),
          next
        )
      )
      .mockResolvedValueOnce(page([row('Late meeting')], 'https://example.test/steal'))
    vi.stubGlobal('fetch', fetchMock)
    const result = await calendarTodayForAlert('UTC')
    expect(result.events).toHaveLength(26)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('N6: a closed window never stops a meeting people are still speaking in', () => {
  it('waits for speech to go quiet before stopping', async () => {
    let now = T0
    let titles = ['Chat | Microsoft Teams', 'Weekly sync | Microsoft Teams']
    const stopListening = vi.fn()
    const controller = createSmartAutoStopController({
      getConfig: () => ({
        ...DEFAULT_MEETING_DETECTION_CONFIG,
        smartAutoStop: true,
        silenceStopMinutes: 15,
        rejoinGraceSeconds: 90
      }),
      isListening: () => true,
      probeOpenWindowTitles: () => titles,
      stopListening,
      now: () => now
    })
    controller.noteListeningChange(true, now)
    await controller.poll()
    titles = ['Chat | Microsoft Teams']
    for (let i = 0; i < 20; i++) {
      now += 10_000
      controller.noteSpeechActivity(now)
      await controller.poll()
    }
    expect(stopListening).not.toHaveBeenCalled()
    now += 2 * MIN
    await controller.poll()
    expect(stopListening).toHaveBeenCalledWith('call_window_closed')
  })
})

describe('N7: a failed calendar read', () => {
  const meetingAt = T0 + 10 * MIN

  it('still reminds and records from the last good read, and retries within a minute', async () => {
    const h = alertHarness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Sync', meetingAt)] })
    h.fetchToday.mockResolvedValue({ ok: false, error: 'offline' })
    await h.tickAt(meetingAt - 3 * MIN)
    await h.tickAt(meetingAt - 2 * MIN)
    await h.tickAt(meetingAt - 45_000)
    expect(h.fetchToday).toHaveBeenCalledTimes(3)
    await h.tickAt(meetingAt)
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('stops using a read that is many hours old', async () => {
    const later = T0 + 6 * 60 * MIN
    const h = alertHarness()
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Sync', later)] })
    h.fetchToday.mockResolvedValue({ ok: false, error: 'offline' })
    await h.tickAt(T0)
    await h.tickAt(later - MIN)
    await h.tickAt(later)
    expect(h.notify).not.toHaveBeenCalled()
  })
})

describe('N8: the next meeting while a recording runs', () => {
  it('gets the plain reminder when the record prompt was not shown', async () => {
    const h = alertHarness({ onMeetingRecordPrompt: () => false as unknown as void })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Next call', T0 + MIN)] })
    await h.tickAt(T0)
    await h.tickAt(T0 + MIN)
    await h.tickAt(T0 + MIN + 10_000)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls[0]?.[1]).toContain('Next call')
  })
})

describe('N10: no private title in a notice', () => {
  const secret = event('Restructuring talk', T0, { isPrivate: true })

  it('hides it in the reminder, the record prompt and the auto record notice', async () => {
    const h = alertHarness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [secret] })
    await h.tickAt(T0)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify.mock.calls[0]?.[1]).not.toContain('Restructuring')

    sendMeetingRecordPrompt(secret, promptHost())
    expect(shown).toHaveLength(1)
    expect(shown[0]?.body).not.toContain('Restructuring')

    const notifyStarted = vi.fn()
    const auto = createMeetingAutoStart({
      now: () => T0,
      enabled: () => true,
      isRecording: () => false,
      isSpeechLeaseActive: () => false,
      permissions: () => ({ microphone: 'granted', screenRecording: 'granted', needsScreen: false }),
      start: () => {},
      stop: () => {},
      schedule: () => () => {},
      notifyStarted,
      notifyBlocked: vi.fn(),
      warn: vi.fn()
    })
    auto.onEventStart(secret)
    auto.noteRecording()
    expect(notifyStarted).toHaveBeenCalledTimes(1)
    expect(notifyStarted.mock.calls[0]?.[0]).not.toContain('Restructuring')
  })

  it('hides every title while a screen share is reported', async () => {
    installScreenShareReader(() => ({ available: true, state: 'sharing' }))
    const h = alertHarness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Pricing for Acme', T0)] })
    await h.tickAt(T0)
    expect(h.notify.mock.calls[0]?.[1]).not.toContain('Acme')
  })
})

describe('N11: a held starting-now notice', () => {
  it.each([
    [MIN, 1],
    [15 * MIN, 0]
  ])('released after %i ms shows %i times', (heldMs, times) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    let sharing = true
    configureQuietOutput({
      readScreenShare: () => ({ available: true, state: sharing ? 'sharing' : 'not-sharing' })
    })
    sendMeetingRecordPrompt(event('Sync', T0), promptHost())
    expect(shown).toHaveLength(0)
    vi.setSystemTime(T0 + heldMs)
    sharing = false
    readQuietPolicy()
    expect(shown).toHaveLength(times)
  })
})

describe('N12: two Teams meetings at once', () => {
  it('posts nothing and says so in one line', async () => {
    const teams = (thread: string) => ({
      start: { dateTime: '2026-11-30T09:00:00' },
      end: { dateTime: '2026-11-30T10:00:00' },
      onlineMeeting: { joinUrl: `https://teams.microsoft.com/l/meetup-join/19%3a${thread}%40thread.v2/0` }
    })
    const lines: string[] = []
    const fetchMock = vi.fn()
    const deps: TeamsNoticeDeps = {
      now: () => T0,
      getToken: async () => 'token',
      fetch: fetchMock as unknown as typeof fetch,
      log: () => {},
      notify: (line) => void lines.push(line),
      knownEvents: () => [teams('meeting_a'), teams('meeting_b')]
    }
    await tellTeamsMeetingChat(true, deps)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/two teams meetings/i)
  })
})

describe('N1: only a meeting that is running, or about to, names a recording', () => {
  const day = 24 * 60 * MIN
  const acme = (start: number) => invite('Acme review', start, start + 60 * MIN, 'Sera Voss')
  const north = (start: number) => invite('Northwind planning', start, start + 60 * MIN, 'Orin Pell')

  /** Records at `at`, reads that calendar, stops, and saves. */
  async function savedAt(at: number, events: CalendarEventWithAttendees[]) {
    noteRecording(true, at, at)
    const live = await refreshActiveMeetingAttendees({
      now: () => at,
      force: true,
      readAuth: () => ({}),
      readProfileName: () => 'Quinn Host',
      readBrainNames: async () => [],
      fetchCalendarEvents: async () => events,
      applyScreenUserName: () => {},
      applyScreenPeople: () => {}
    })
    noteRecording(false)
    const saved = await composeSavedMeeting(DEFAULT_SETTINGS, {
      title: 'Budget talk',
      mode: 'meeting',
      startedAt: at,
      lines: [{ speaker: 'you', text: 'Hello.', t: at }],
      recap: ''
    })
    return { live: live.attendees, title: saved.title, document: saved.document }
  }

  async function expectNoMeeting(at: number, events: CalendarEventWithAttendees[]) {
    const got = await savedAt(at, events)
    expect(got.title).toBe('Budget talk')
    expect(got.document).not.toContain('Sera Voss')
    expect(got.document).not.toContain('Orin Pell')
    expect(got.document).not.toContain('calendar_event')
    expect(got.live).toEqual([])
  }

  it('a call just after a meeting ended takes nothing from it', async () => {
    const start = T0 + day
    await expectNoMeeting(start + 65 * MIN, [acme(start)])
  })

  it('a call 15 minutes before a meeting takes nothing from it', async () => {
    const start = T0 + 2 * day
    await expectNoMeeting(start - 15 * MIN, [acme(start)])
  })

  it('an overrun with the next meeting 12 minutes away takes neither', async () => {
    const start = T0 + 3 * day
    await expectNoMeeting(start + 63 * MIN, [acme(start), north(start + 75 * MIN)])
  })

  it('two meetings with people at once give no name', async () => {
    const start = T0 + 4 * day
    await expectNoMeeting(start + 10 * MIN, [acme(start), north(start + 5 * MIN)])
  })

  it('a running block wins over a meeting that has not started', async () => {
    const start = T0 + 5 * day
    const block: CalendarEventWithAttendees = { ...acme(start), subject: 'Focus block', attendees: [] }
    const got = await savedAt(start + 57 * MIN, [block, north(start + 60 * MIN)])
    expect(got.title).toBe('Focus block')
    expect(got.document).not.toContain('Orin Pell')
  })

  it('a block nobody else is in, with no call link, does not title a call taken during it', async () => {
    const start = T0 + 6 * day
    const block: CalendarEventWithAttendees = { ...acme(start), subject: 'Focus block', attendees: [], online: false }
    await expectNoMeeting(start + 10 * MIN, [block])
  })
})

describe('N7: a calendar answer that may no longer be true', () => {
  const at = T0 + 30 * MIN

  it('is dropped at once when calendar access is refused', async () => {
    const h = alertHarness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Sync', at)] })
    h.fetchToday.mockResolvedValue({ ok: false, needsConsent: true })
    await h.tickAt(at - 3 * MIN)
    await h.tickAt(at - 2 * MIN)
    await h.tickAt(at)
    expect(h.onEventStart).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('reminds but does not start a recording once it is over 15 minutes old', async () => {
    const h = alertHarness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Sync', at)] })
    h.fetchToday.mockResolvedValue({ ok: false, error: 'offline' })
    await h.tickAt(T0)
    await h.tickAt(at - MIN)
    await h.tickAt(at)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.onEventStart).not.toHaveBeenCalled()
  })

  it('is dropped when the time zone changed', async () => {
    let zone = 'UTC'
    const h = alertHarness({ timeZone: () => zone })
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Sync', at)] })
    h.fetchToday.mockResolvedValue({ ok: false, error: 'offline' })
    await h.tickAt(at - 5 * MIN)
    zone = 'Europe/Paris'
    await h.tickAt(at - MIN)
    await h.tickAt(at)
    expect(h.notify).not.toHaveBeenCalled()
  })
})

describe('N6: a window that looks closed', () => {
  it('needs silence of the whole rejoin wait', () => {
    const config = { ...DEFAULT_MEETING_DETECTION_CONFIG, smartAutoStop: true, rejoinGraceSeconds: 90 }
    const snapshot = {
      hadCallWindow: true,
      callWindowOpen: false,
      hadTrackedAudio: false,
      trackedAudioActive: false
    }
    const first = evaluateMeetingAutoStopStep(
      createInitialAutoStopState(),
      { ...snapshot, now: T0, lastSpeechAt: T0 },
      config
    )
    const paused = evaluateMeetingAutoStopStep(
      first.state,
      { ...snapshot, now: T0 + 100_000, lastSpeechAt: T0 + 60_000 },
      config
    )
    expect(paused.evaluation.shouldStop).toBe(false)
    const quiet = evaluateMeetingAutoStopStep(
      paused.state,
      { ...snapshot, now: T0 + 150_000, lastSpeechAt: T0 + 60_000 },
      config
    )
    expect(quiet.evaluation.reason).toBe('call_window_closed')
  })
})

describe('N13: a day with more pages than are read', () => {
  it('logs the cut', async () => {
    const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=25'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ value: [], '@odata.nextLink': next }) }))
    )
    vi.mocked(mainLog.warn).mockClear()
    await calendarTodayForAlert('UTC')
    expect(mainLog.warn).toHaveBeenCalledWith(expect.stringMatching(/calendar.*cut/i))
  })
})
