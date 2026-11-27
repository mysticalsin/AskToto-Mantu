import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { createMeetingAlert, type MeetingAlertDeps } from './meeting-alert'

function event(subject: string, startMs: number): CalendarEvent {
  return { subject, start: new Date(startMs).toISOString(), allDay: false, attendees: 0 } as unknown as CalendarEvent
}

function harness(over: Partial<MeetingAlertDeps> = {}) {
  let now = 1_700_000_000_000
  let authed = true
  let gen = 1
  const notify = vi.fn()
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
    warn,
    ...over
  }
  return {
    tick: createMeetingAlert(deps),
    notify,
    warn,
    fetchToday,
    advance: (ms: number) => {
      now += ms
    },
    at: (ms: number) => now + ms,
    signOut: () => {
      authed = false
      gen += 1
    }
  }
}

function pendingResult(): {
  promise: Promise<CalendarTodayResult>
  finish: (value: CalendarTodayResult) => void
} {
  let finish!: (value: CalendarTodayResult) => void
  const promise = new Promise<CalendarTodayResult>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

describe('meeting alert late join', () => {
  it('reminds once for a slow fetch and not for a cold open already past the 30 s grace', async () => {
    const slow = harness()
    const start = slow.at(100_000)
    const gate = pendingResult()
    slow.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    slow.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = slow.tick()
    slow.advance(145_000)
    expect(slow.fetchToday).toHaveBeenCalledTimes(1)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await flight
    expect(slow.notify).toHaveBeenCalledTimes(1)
    expect(slow.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
    expect(slow.warn).not.toHaveBeenCalled()
    slow.advance(20_000)
    await slow.tick()
    expect(slow.notify).toHaveBeenCalledTimes(1)

    const cold = harness()
    const began = cold.at(-45_000)
    cold.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', began)] })
    await cold.tick()
    expect(cold.notify).not.toHaveBeenCalled()
  })

  it('reminds at 60 s after the start and not one millisecond later', async () => {
    const inside = harness()
    const insideStart = inside.at(100_000)
    const insideGate = pendingResult()
    inside.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', insideStart)] })
    inside.fetchToday.mockImplementationOnce(() => insideGate.promise)
    const insideFlight = inside.tick()
    inside.advance(160_000)
    await inside.tick()
    insideGate.finish({ ok: true, events: [event('Planning', insideStart)] })
    await insideFlight
    expect(inside.notify).toHaveBeenCalledTimes(1)
    expect(inside.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')

    const outside = harness()
    const outsideStart = outside.at(100_000)
    const outsideGate = pendingResult()
    outside.fetchToday.mockResolvedValue({ ok: true, events: [event('Budget', outsideStart)] })
    outside.fetchToday.mockImplementationOnce(() => outsideGate.promise)
    const outsideFlight = outside.tick()
    outside.advance(160_001)
    await outside.tick()
    outsideGate.finish({ ok: true, events: [event('Budget', outsideStart)] })
    await outsideFlight
    expect(outside.notify).not.toHaveBeenCalled()
  })

  it('treats a landing on the last millisecond of the 30 s grace as inside it', async () => {
    const h = harness()
    const start = h.at(100_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = h.tick()
    h.advance(130_000)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await flight
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
  })

  it('notifies when the landing jumps back into the window and no poll was queued', async () => {
    const h = harness()
    h.advance(120_000)
    const start = h.at(-70_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = h.tick()
    h.advance(-100_000)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await flight
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    h.advance(40_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('classifies a landing that is still inside the window when no poll was', async () => {
    const h = harness()
    const start = h.at(100_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = h.tick()
    h.advance(90_000)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await flight
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
    h.advance(30_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('keeps the in-window body when the fetch then lands after the grace', async () => {
    const h = harness()
    const start = h.at(80_000)
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = h.tick()
    h.advance(30_000)
    await h.tick()
    h.advance(70_000)
    gate.finish({ ok: true, events: [event('Planning', start)] })
    await flight
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning starts in less than a minute')
  })

  it('late-reminds only the meeting whose window the fetch covered', async () => {
    const h = harness()
    const planning = h.at(100_000)
    const budget = h.at(250_000)
    const events = [event('Planning', planning), event('Budget', budget)]
    const drift = { subject: 'Drift', start: 'not-a-date', allDay: false, attendees: 0 } as unknown as CalendarEvent
    const missing = { subject: 'Notes', allDay: false, attendees: 0 } as unknown as CalendarEvent
    const gate = pendingResult()
    h.fetchToday.mockResolvedValue({ ok: true, events })
    h.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = h.tick()
    h.advance(130_001)
    await h.tick()
    gate.finish({ ok: true, events: [events[0], drift, missing, events[1]] })
    await flight
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith('Meeting starting soon', 'Planning is starting now')
    h.advance(80_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenLastCalledWith('Meeting starting soon', 'Budget starts in less than a minute')
  })

  it('does not late-remind a duplicate start, an empty agenda, or a fetch that lands after sign-out', async () => {
    const dup = harness()
    const start = dup.at(100_000)
    const gate = pendingResult()
    const events = [event('Planning', start), event('Planning', start)]
    dup.fetchToday.mockResolvedValue({ ok: true, events })
    dup.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = dup.tick()
    dup.advance(140_000)
    gate.finish({ ok: true, events })
    await flight
    expect(dup.notify).toHaveBeenCalledTimes(1)

    const empty = harness()
    const emptyStart = empty.at(100_000)
    const emptyGate = pendingResult()
    empty.fetchToday.mockResolvedValue({ ok: true, events: [] })
    empty.fetchToday.mockImplementationOnce(() => emptyGate.promise)
    const emptyFlight = empty.tick()
    empty.advance(140_000)
    emptyGate.finish({ ok: true, events: [] })
    await emptyFlight
    expect(empty.notify).not.toHaveBeenCalled()

    const signedOut = harness()
    const signedStart = signedOut.at(100_000)
    const signedGate = pendingResult()
    signedOut.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', signedStart)] })
    signedOut.fetchToday.mockImplementationOnce(() => signedGate.promise)
    const signedFlight = signedOut.tick()
    signedOut.advance(140_000)
    signedOut.signOut()
    signedGate.finish({ ok: true, events: [event('Planning', signedStart)] })
    await signedFlight
    expect(signedOut.notify).not.toHaveBeenCalled()
  })

  it('does not late-remind when the fetch fails or the clock is not finite', async () => {
    const broken = harness()
    const start = broken.at(100_000)
    const gate = pendingResult()
    broken.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', start)] })
    broken.fetchToday.mockImplementationOnce(() => gate.promise)
    const flight = broken.tick()
    broken.advance(140_000)
    gate.finish({ ok: false, error: 'down' })
    await expect(flight).resolves.toBeUndefined()
    expect(broken.notify).not.toHaveBeenCalled()

    let now = Number.NaN
    const h = harness({ now: () => now })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Planning', 1_700_000_100_000)] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    now = 1_700_000_140_000
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })
})
