import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, type CalendarEvent, type CalendarTodayResult } from '@shared/ipc'
import { createMeetingAlert, meetingAlertBody, type MeetingAlertDeps } from './meeting-alert'

function event(subject: string, startMs: number): CalendarEvent {
  return { subject, start: new Date(startMs).toISOString(), allDay: false, attendees: 0 } as unknown as CalendarEvent
}

function harness(over: Partial<MeetingAlertDeps> = {}) {
  let now = 1_700_000_000_000
  let authed = true
  let gen = 1
  const notify = vi.fn()
  const onEventStart = vi.fn()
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
    warn: vi.fn(),
    ...over
  }
  return {
    tick: createMeetingAlert(deps),
    notify,
    onEventStart,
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
  it('states the real remaining time instead of a fixed minute', () => {
    expect(meetingAlertBody('Sync', 45_000)).toBe('Sync starts in less than a minute')
    expect(meetingAlertBody('Sync', 59_999)).toBe('Sync starts in less than a minute')
  })

  it('says starting now at 5 s or less, including an event that already began', () => {
    expect(meetingAlertBody('Sync', 5_000)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', 0)).toBe('Sync is starting now')
    expect(meetingAlertBody('Sync', -20_000)).toBe('Sync is starting now')
  })
})

describe('createMeetingAlert', () => {
  it('notifies once for an event inside its 60 s window and carries the body', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Sync starts in less than a minute')
  })

  it('does nothing when disabled, signed out or rate limited', async () => {
    for (const over of [{ enabled: () => false }, { requireAuth: () => false }, { denyIfLimited: () => true }]) {
      const h = harness(over)
      h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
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

  it('crossing the 60 s mark notifies but does not start the meeting', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.onEventStart).not.toHaveBeenCalled()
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
    settle({ ok: true, events: [event('Quarterly numbers', h.at(45_000))] })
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
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(75_000))] })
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
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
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
    // The older tick is outside this window; the newer one is already inside it.
    const newer = h.at(50_000)
    const start = newer + 20_000
    h.fetchToday.mockResolvedValue({ ok: true, events: [] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(50_000)
    await h.tick()
    gate.finish({ ok: true, events: [] })
    await slow
    // Past the 30 s cache, still inside the window (20 s early minus 30 s). A cursor
    // rewound to the older poll sits before the window and would notify.
    h.advance(30_001)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('notifies a crossing edge once when that tick finishes after a later one', async () => {
    const h = harness()
    const start = h.at(45_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    // 45 s before start, then 90 s later: the second poll is past the 30 s grace.
    h.advance(90_000)
    await h.tick()
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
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
    // Catch-up uses the in-flight result. It does not start a second fetch.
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
    const start = h.at(80_000)
    // Cache from the forward poll is 30 s stale, and this instant is still inside the window.
    h.advance(70_001)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('still notifies when a later tick crosses while an earlier tick is in flight', async () => {
    const h = harness()
    // 70 s out is outside the window. 20 s later is inside it, and still inside the 30 s cache.
    const start = h.at(70_000)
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('notifies the crossing tick once when it finishes after a later too-late tick', async () => {
    const h = harness()
    const start = h.at(90_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    h.advance(40_000)
    const gate = pendingResult()
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    // 50 s before the start, then 81 s later: 31 s past the start, beyond the 30 s grace.
    h.advance(81_000)
    await h.tick()
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('does not let a stale in-flight tick rewind a new owner into a second reminder', async () => {
    const h = harness()
    const start = h.at(90_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const stale = h.tick()
    h.signOut()
    h.signIn()
    h.advance(40_000)
    await h.tick()
    // The new owner is not parked behind the previous owner's fetch.
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await stale
    expect(h.notify).toHaveBeenCalledTimes(1)
    // Another meeting is already inside the new owner's window. A cursor pulled back to the
    // stale poll is still before that window and would fire a second reminder.
    const follow = h.at(55_000)
    h.advance(40_000)
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [event('Planning', start), event('Budget', follow)]
    })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('notifies a skipped crossing at that poll time when the fetch returns too late', async () => {
    const h = harness()
    // 80 s out is outside the window. 30 s later is inside it. The fetch then lands past the grace.
    const start = h.at(80_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(30_000)
    await h.tick()
    h.advance(81_000)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('folds several overlapping ticks into one flight and notifies the crossing once', async () => {
    const h = harness()
    const start = h.at(70_000)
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    h.advance(5_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
  })

  it('ignores a missing or unparseable start and still notifies the crossing once', async () => {
    const h = harness()
    const start = h.at(45_000)
    const gate = pendingResult()
    const events = [
      { subject: 'Notes', allDay: false, attendees: 0 } as unknown as CalendarEvent,
      event('Planning', start),
      { subject: 'Drift', start: 'not-a-date', allDay: false, attendees: 0 } as unknown as CalendarEvent
    ]
    h.fetchToday.mockResolvedValue({ ok: true, events })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    h.advance(90_000)
    await h.tick()
    gate.finish({ ok: true, events })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('notifies the in-window poll when a later overlapping poll is already too late', async () => {
    const h = harness()
    const start = h.at(80_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(30_000)
    await h.tick()
    h.advance(81_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('keeps the crossing poll body when a later poll is still inside the grace', async () => {
    const h = harness()
    const start = h.at(40_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const crossing = h.tick()
    h.advance(50_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await crossing
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('uses the coalesced poll clock when that poll is the one that crosses', async () => {
    const h = harness()
    const start = h.at(70_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const slow = h.tick()
    h.advance(68_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await slow
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
  })

  it('treats exactly 60 seconds before the start as inside the window', async () => {
    const h = harness()
    const start = h.at(90_000)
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('notifies every event that crosses on the same coalesced poll', async () => {
    const h = harness()
    const planning = h.at(70_000)
    const budget = h.at(75_000)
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Budget starts in less than a minute')
  })

  it('notifies each event from the poll that crossed it', async () => {
    const h = harness()
    const planning = h.at(50_000)
    const budget = h.at(110_000)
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
    expect(h.notify).toHaveBeenNthCalledWith(1, 'Meeting starting soon', 'Planning starts in less than a minute')
    expect(h.notify).toHaveBeenNthCalledWith(2, 'Meeting starting soon', 'Budget starts in less than a minute')
  })

  it('drops a poll queued before sign-out and still alerts the next owner', async () => {
    const h = harness()
    const start = h.at(70_000)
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
    const budget = h.at(40_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Budget', budget)] })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Budget starts in less than a minute')
  })

  it('does not let an overlapping tick fetch when the in-flight fetch fails', async () => {
    const h = harness()
    const start = h.at(45_000)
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
    const budget = h.at(40_000)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Budget', budget)] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Budget starts in less than a minute')
  })

  it('notifies from an earlier poll that arrives while a too-late fetch is in flight', async () => {
    const h = harness()
    h.advance(120_000)
    const start = h.at(-70_000)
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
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
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
    h.advance(10_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })
})
