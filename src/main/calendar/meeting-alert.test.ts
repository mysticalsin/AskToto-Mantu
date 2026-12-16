import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, type CalendarEvent, type CalendarTodayResult } from '@shared/ipc'
import {
  createMeetingAlert,
  EXTERNAL_PREBRIEF_FLOOR_MS,
  EXTERNAL_PREBRIEF_LEAD_MS,
  meetingAlertBody,
  parseCalendarStartMs,
  START_ALERT_WINDOW_MS,
  type MeetingAlertDeps
} from './meeting-alert'

function event(subject: string, startMs: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject,
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + 30 * 60_000).toISOString(),
    allDay: false,
    online: true,
    attendees: extra.attendeeList?.length ?? 0,
    ...extra
  }
}

function harness(over: Partial<MeetingAlertDeps> = {}) {
  let now = 1_700_000_000_000
  let authed = true
  let gen = 1
  const notify = vi.fn()
  const onEventStart = vi.fn()
  const onExternalPreBrief = vi.fn()
  const warn = vi.fn()
  const fetchToday = vi.fn<(tz: string) => Promise<CalendarTodayResult>>()
  const deps: MeetingAlertDeps = {
    now: () => now,
    enabled: () => true,
    requireAuth: () => authed,
    authGeneration: () => gen,
    denyIfLimited: () => false,
    timeZone: () => 'UTC',
    fetchToday,
    notify,
    onEventStart,
    onExternalPreBrief,
    warn,
    ...over
  }
  return {
    tick: createMeetingAlert(deps),
    notify,
    onEventStart,
    onExternalPreBrief,
    warn,
    fetchToday,
    advance: (ms: number) => {
      now += ms
    },
    at: (ms: number) => now + ms,
    signOut: () => {
      authed = false
      gen += 1
    },
    signIn: () => {
      authed = true
      gen += 1
    }
  }
}

describe('meetingAlertBody (D2-9, D9-5)', () => {
  it('says starting now inside the 10 s start window and for events that already began', () => {
    expect(START_ALERT_WINDOW_MS).toBe(10_000)
    expect(meetingAlertBody('Sync', 10_000)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', 5_000)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', 0)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', -20_000)).toBe('Sync is starting now')
  })

  it('states remaining time when called ahead of the start window', () => {
    expect(meetingAlertBody('Sync', 45_000)).toBe('Sync starts in less than a minute')
  })
})

describe('createMeetingAlert', () => {
  it('notifies once when the meeting starts (T = 0 inside 10 s window) and not 45 s early', async () => {
    const h = harness()
    const start = h.at(45_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    h.advance(40_000) // 5 s before start
    await h.tick()
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Sync is starting now')
  })

  it('does nothing when disabled, signed out or rate limited', async () => {
    for (const over of [{ enabled: () => false }, { requireAuth: () => false }, { denyIfLimited: () => true }]) {
      const h = harness(over)
      h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(5_000))] })
      await h.tick()
      expect(h.fetchToday).not.toHaveBeenCalled()
      expect(h.notify).not.toHaveBeenCalled()
    }
  })

  it('backs off for five minutes after a consent failure, then tries again', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: false, needsConsent: true })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 9; i += 1) {
      h.advance(30_000)
      await h.tick()
    }
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(30_001)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('backs off after a thrown or error result too', async () => {
    const h = harness()
    h.fetchToday.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ok: false, error: 'x' })
    await expect(h.tick()).resolves.toBeUndefined()
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('reuses a warm 30 s cache instead of calling Graph again', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(10_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('still polls and starts meetings when alerts are off but auto record is on, without notifying', async () => {
    const h = harness({ enabled: () => false, autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(-10_000))] })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('starts a meeting once over the ticks that cross its start', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(20_000))] })
    await h.tick()
    expect(h.onEventStart).not.toHaveBeenCalled()
    h.advance(30_000)
    await h.tick()
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.onEventStart.mock.calls[0]?.[0]).toMatchObject({ subject: 'Sync' })
  })

  it('does not start a meeting that began more than five minutes before the first poll', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(-6 * 60_000))] })
    await h.tick()
    expect(h.onEventStart).not.toHaveBeenCalled()
  })

  it('does not start meetings when auto record is off', async () => {
    const h = harness({ autoStartEnabled: () => false })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(-10_000))] })
    await h.tick()
    expect(h.onEventStart).not.toHaveBeenCalled()
  })

  it('does not start a meeting for stored settings that have no auto record key', async () => {
    const { meetingAutoRecord: _omitted, ...saved } = DEFAULT_SETTINGS
    const h = harness({ autoStartEnabled: () => BaseSettingsSchema.parse(saved).meetingAutoRecord })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(-10_000))] })
    await h.tick()
    expect(h.onEventStart).not.toHaveBeenCalled()
  })
})

describe('createMeetingAlert 5-minute external pre-brief', () => {
  const externalAttendees = [
    { name: 'Tony', email: 'tony@amaris.com' },
    { name: 'Alice', email: 'alice@acme.com' }
  ]

  it('fires onExternalPreBrief once at T - 10 min for external meetings, then fires start alert at T = 0', async () => {
    expect(EXTERNAL_PREBRIEF_LEAD_MS).toBe(600_000)
    expect(EXTERNAL_PREBRIEF_FLOOR_MS).toBe(60_000)
    const h = harness({ ownDomains: () => ['amaris.com'] })
    const start = h.at(10 * 60_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [event('Acme Discovery', start, { attendeeList: externalAttendees })]
    })

    // T - 10 min: external pre-brief fires, T=0 start alert does NOT.
    await h.tick()
    expect(h.onExternalPreBrief).toHaveBeenCalledTimes(1)
    expect(h.onExternalPreBrief.mock.calls[0]?.[1]).toMatchObject({
      isExternal: true,
      externalDomains: ['acme.com']
    })
    expect(h.notify).not.toHaveBeenCalled()

    // T - 9 min: deduped, does not fire pre-brief again.
    h.advance(60_000)
    await h.tick()
    expect(h.onExternalPreBrief).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()

    // T = 0: start alert fires cleanly.
    h.advance(9 * 60_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Acme Discovery is starting now')
  })

  it('never fires onExternalPreBrief for internal Mantu/brand meetings, but still fires T = 0 alert', async () => {
    const h = harness({ ownDomains: () => ['custom-own.io'] })
    const start = h.at(4 * 60_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [
        event('Mantu Internal Sync', start, {
          attendeeList: [
            { name: 'Tony', email: 'tony@amaris.com' },
            { name: 'Marie', email: 'marie@littlebigconnection.com' },
            { name: 'Owner', email: 'owner@custom-own.io' }
          ]
        })
      ]
    })

    await h.tick()
    expect(h.onExternalPreBrief).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()

    h.advance(4 * 60_000)
    await h.tick()
    expect(h.onExternalPreBrief).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Mantu Internal Sync is starting now')
  })

  it('skips private and confidential external events', async () => {
    const h = harness()
    const start = h.at(4 * 60_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [
        event('Private Call', start, { attendeeList: externalAttendees, isPrivate: true }),
        {
          ...event('Confidential Review', start, { attendeeList: externalAttendees }),
          sensitivity: 'confidential'
        } as unknown as CalendarEvent
      ]
    })
    await h.tick()
    expect(h.onExternalPreBrief).not.toHaveBeenCalled()
  })

  it('does not fire pre-brief inside the final 60 s floor or before T - 10 min', async () => {
    const h = harness()
    const tooEarly = h.at(10 * 60_000 + 1_000)
    const tooLate = h.at(60_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [
        event('Early', tooEarly, { attendeeList: externalAttendees }),
        event('Late', tooLate, { attendeeList: externalAttendees })
      ]
    })
    await h.tick()
    expect(h.onExternalPreBrief).not.toHaveBeenCalled()
  })

  it('clears preBriefKeys on auth generation switch and isolates callback errors', async () => {
    const onExternalPreBrief = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('sync boom')
      })
      .mockRejectedValueOnce(new Error('async boom'))
    const h = harness({ onExternalPreBrief })
    const start = h.at(4 * 60_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [event('Acme Sync', start, { attendeeList: externalAttendees })]
    })

    await expect(h.tick()).resolves.toBeUndefined()
    expect(onExternalPreBrief).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalled()

    // New owner generation clears preBriefKeys and retries cleanly without crashing.
    h.signOut()
    h.signIn()
    h.advance(1_000)
    await expect(h.tick()).resolves.toBeUndefined()
    await Promise.resolve()
    expect(onExternalPreBrief).toHaveBeenCalledTimes(2)
    expect(h.warn).toHaveBeenCalledTimes(2)
  })
})

describe('createMeetingAlert owner binding (T44)', () => {
  it('drops an agenda that lands after sign-out and announces nothing from it', async () => {
    const h = harness()
    let settle!: (r: CalendarTodayResult) => void
    h.fetchToday.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve
        })
    )
    const pending = h.tick()
    h.signOut()
    settle({ ok: true, events: [event('Quarterly numbers', h.at(5_000))] })
    await pending
    expect(h.notify).not.toHaveBeenCalled()
    h.signIn()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('does not serve the warm cache once signed out', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(25_000))] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    h.signOut()
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it("a new owner gets a fresh fetch, not the previous owner's 30 s cache", async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(10_000)
    h.signOut()
    h.signIn()
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it("a new owner is not held by the previous owner's back-off", async () => {
    const h = harness()
    h.fetchToday.mockResolvedValueOnce({ ok: false, needsConsent: true }).mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(30_000)
    h.signOut()
    h.signIn()
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('a new owner starts with a clean edge trigger and dedupe', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(5_000))] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    h.signOut()
    h.signIn()
    h.advance(5_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(2)
  })

  it('a fetch that fails after an owner switch does not back off the next owner', async () => {
    const h = harness()
    let fail!: (e: Error) => void
    h.fetchToday.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        })
    )
    const pending = h.tick()
    h.signOut()
    h.signIn()
    fail(new Error('network'))
    await expect(pending).resolves.toBeUndefined()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })
})

function pendingResult(): {
  promise: Promise<CalendarTodayResult>
  finish: (result: CalendarTodayResult) => void
} {
  let finish!: (result: CalendarTodayResult) => void
  const promise = new Promise<CalendarTodayResult>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

function pendingRejection(): {
  promise: Promise<CalendarTodayResult>
  fail: (error: Error) => void
} {
  let fail!: (error: Error) => void
  const promise = new Promise<CalendarTodayResult>((_resolve, reject) => {
    fail = reject
  })
  return { promise, fail }
}

describe('meeting alert poll overlap (MF-23)', () => {
  it('does not move prevPollMs backward when an older tick finishes last', async () => {
    const h = harness()
    const gate = pendingResult()
    // The older tick is outside the 10 s window; the newer one is already inside it.
    const newer = h.at(50_000)
    const start = newer + 5_000
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(50_000)
    await h.tick()
    gate.finish({ ok: true, events: [] })
    await slow
    // Past the 30 s cache, still inside the 30 s grace (5 s early minus 30 s = -25 s). A cursor
    // rewound to the older poll sits before the window and would notify.
    h.advance(30_001)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('notifies a crossing edge once when that tick finishes after a later one', async () => {
    const h = harness()
    const start = h.at(5_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    // 5 s before start, then 40 s later: the second poll is past the 30 s grace.
    h.advance(40_000)
    await h.tick()
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('does not fetch when a tick is already running', async () => {
    const h = harness()
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const running = h.tick()
    h.advance(30_000)
    await h.tick()
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [] })
    await running
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('does not fetch for a second tick after the cache window has elapsed', async () => {
    const h = harness()
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const running = h.tick()
    h.advance(90_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [] })
    await running
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('does not re-arm the edge when the clock jumps backward', async () => {
    const h = harness()
    h.advance(100_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    await h.tick()
    h.advance(-40_000)
    await h.tick()
    const start = h.at(45_000)
    // Cache from the forward poll is 30 s stale, and this instant is still inside the grace.
    h.advance(70_001)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('still notifies when a later tick crosses while an earlier tick is in flight', async () => {
    const h = harness()
    // 25 s out is outside the 10 s window. 20 s later is inside it, and still inside the 30 s cache.
    const start = h.at(25_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const early = h.tick()
    h.advance(20_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await early
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('notifies the crossing tick once when it finishes after a later too-late tick', async () => {
    const h = harness()
    const start = h.at(40_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    h.advance(35_000)
    const gate = pendingResult()
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    // 5 s before the start, then 40 s later: 35 s past the start, beyond the 30 s grace.
    h.advance(40_000)
    await h.tick()
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('does not let a stale in-flight tick rewind a new owner into a second reminder', async () => {
    const h = harness()
    const start = h.at(40_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const stale = h.tick()
    h.signOut()
    h.signIn()
    h.advance(35_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await stale
    expect(h.notify).toHaveBeenCalledTimes(1)
    // Another meeting is already inside the new owner's 10 s window.
    const follow = h.at(8_000)
    h.advance(35_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [event('Planning', start), event('Budget', follow)]
    })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('notifies a skipped crossing at that poll time when the fetch returns too late', async () => {
    const h = harness()
    // 35 s out is outside the 10 s window. 30 s later is inside it. The fetch then lands past the grace.
    const start = h.at(35_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(30_000)
    await h.tick()
    h.advance(40_000)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('folds several overlapping ticks into one flight and notifies the crossing once', async () => {
    const h = harness()
    const start = h.at(25_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(10_000)
    await h.tick()
    h.advance(10_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
    h.advance(5_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('ignores a missing or unparseable start and still notifies the crossing once', async () => {
    const h = harness()
    const start = h.at(5_000)
    const gate = pendingResult()
    const events = [
      { subject: 'Notes', allDay: false, attendees: 0 } as unknown as CalendarEvent,
      event('Planning', start),
      { subject: 'Drift', start: 'not-a-date', allDay: false, attendees: 0 } as unknown as CalendarEvent
    ]
    h.fetchToday.mockResolvedValue({ ok: true, events })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    h.advance(40_000)
    await h.tick()
    gate.finish({ ok: true, events })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('notifies the in-window poll when a later overlapping poll is already too late', async () => {
    const h = harness()
    const start = h.at(35_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(30_000)
    await h.tick()
    h.advance(40_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('keeps the crossing poll body when a later poll is still inside the grace', async () => {
    const h = harness()
    const start = h.at(8_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    h.advance(20_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('treats exactly 10 seconds before the start as inside the window', async () => {
    const h = harness()
    const start = h.at(40_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(30_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('notifies every event that crosses on the same coalesced poll', async () => {
    const h = harness()
    const planning = h.at(25_000)
    const budget = h.at(28_000)
    const events = [event('Planning', planning), event('Budget', budget)]
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(20_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Budget is starting now')
  })

  it('notifies each event from the poll that crossed it', async () => {
    const h = harness()
    const planning = h.at(5_000)
    const budget = h.at(55_000)
    const events = [event('Planning', planning), event('Budget', budget)]
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(50_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenNthCalledWith(1, 'Meeting starting now', 'Planning is starting now')
    expect(h.notify).toHaveBeenNthCalledWith(2, 'Meeting starting now', 'Budget is starting now')
  })

  it('drops a poll queued before sign-out and still alerts the next owner', async () => {
    const h = harness()
    const start = h.at(25_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(20_000)
    await h.tick()
    h.signOut()
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.signIn()
    h.advance(1_000)
    const budget = h.at(5_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Budget', budget)] })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Budget is starting now')
  })

  it('does not let an overlapping tick fetch when the in-flight fetch fails', async () => {
    const h = harness()
    const start = h.at(5_000)
    const gate = pendingRejection()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.fail(new Error('network'))
    await expect(slow).resolves.toBeUndefined()
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(5 * 60_000)
    const budget = h.at(5_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Budget', budget)] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Budget is starting now')
  })

  it('notifies from an earlier poll that arrives while a too-late fetch is in flight', async () => {
    const h = harness()
    h.advance(120_000)
    const start = h.at(-95_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(-100_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('still notifies at the last millisecond of the 30 s grace', async () => {
    const h = harness()
    const start = h.at(100_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(130_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
  })

  it('shows one late-join reminder when the fetch lands one millisecond after the 30 s grace', async () => {
    const h = harness()
    const start = h.at(100_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(130_001)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting now', 'Planning is starting now')
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })
})

describe('meeting record prompt when Auto record meetings is OFF', () => {
  it('parses naive Graph calendar timestamps accurately in the requested IANA timezone', () => {
    expect(parseCalendarStartMs('2026-12-16T15:00:00.0000000', 'Europe/Paris')).toBe(
      Date.parse('2026-12-16T14:00:00.000Z')
    )
    expect(parseCalendarStartMs('2026-12-16T10:00:00.0000000', 'America/Toronto')).toBe(
      Date.parse('2026-12-16T15:00:00.000Z')
    )
    expect(parseCalendarStartMs('2026-12-16T14:00:00.000Z', 'Europe/Paris')).toBe(
      Date.parse('2026-12-16T14:00:00.000Z')
    )
  })

  it('fires onMeetingRecordPrompt once when auto record is off, including 2-minute late-join, and skips duplicate plain notify', async () => {
    const onMeetingRecordPrompt = vi.fn()
    const h = harness({ autoStartEnabled: () => false, onMeetingRecordPrompt })
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [
        event('Q4 Review', h.at(-120_000)),
        event('All Day Offsite', h.at(-10_000), { allDay: true })
      ]
    })
    await h.tick()
    await h.tick()
    expect(onMeetingRecordPrompt).toHaveBeenCalledTimes(1)
    expect(onMeetingRecordPrompt.mock.calls[0]?.[0]).toMatchObject({ subject: 'Q4 Review' })
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('does not fire onMeetingRecordPrompt when Auto record meetings is ON', async () => {
    const onMeetingRecordPrompt = vi.fn()
    const h = harness({ autoStartEnabled: () => true, onMeetingRecordPrompt })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Standup', h.at(5_000))] })
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(onMeetingRecordPrompt).not.toHaveBeenCalled()
  })
})
