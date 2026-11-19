import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, type CalendarEvent, type CalendarTodayResult } from '@shared/ipc'
import { createMeetingAlert, meetingAlertBody, type MeetingAlertDeps } from './meeting-alert'

function event(subject: string, startMs: number, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject,
    start: new Date(startMs).toISOString(),
    allDay: false,
    online: false,
    attendees: 2,
    ...over
  } as unknown as CalendarEvent
}

function harness(over: Partial<MeetingAlertDeps> = {}) {
  let now = 1_700_000_000_000
  const notify = vi.fn()
  const onEventStart = vi.fn((_ev: CalendarEvent) => true)
  const fetchToday = vi.fn<(tz: string) => Promise<CalendarTodayResult>>()
  const deps: MeetingAlertDeps = {
    now: () => now,
    enabled: () => true,
    requireAuth: () => true,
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
    at: (ms: number) => now + ms
  }
}

describe('meetingAlertBody', () => {
  it('says starts in 1 minute while more than 5 s remain', () => {
    expect(meetingAlertBody(45_000)).toBe('Starts in 1 minute')
    expect(meetingAlertBody(59_999)).toBe('Starts in 1 minute')
  })

  it('says starting now at 5 s or less, including an event that already began', () => {
    expect(meetingAlertBody(5_000)).toBe('Starting now')
    expect(meetingAlertBody(0)).toBe('Starting now')
    expect(meetingAlertBody(-20_000)).toBe('Starting now')
  })
})

describe('createMeetingAlert', () => {
  it('notifies once for an event inside its 60 s window and carries the body', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Sync' }), 'Starts in 1 minute')
  })

  it('says starting now when the first poll finds the start within 5 s', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(5_000))] })
    await h.tick()
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Sync' }), 'Starting now')
  })

  it('does not notify for an all-day event or a solo block with no join link', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [
        event('Holiday', h.at(45_000), { allDay: true }),
        event('Focus', h.at(45_000), { attendees: 0, online: false })
      ]
    })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('notifies for a meeting with a join link and no attendees', async () => {
    const h = harness()
    h.fetchToday.mockResolvedValue({
      ok: true,
      events: [event('Call', h.at(45_000), { attendees: 0, online: true })]
    })
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
  })

  it('drops an alert that falls while quiet, and does not show it later', async () => {
    let quiet = true
    const h = harness({ quiet: () => quiet })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(45_000))] })
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
    quiet = false
    h.advance(10_000)
    await h.tick()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('still starts the meeting while quiet', async () => {
    const h = harness({ autoStartEnabled: () => true, quiet: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(20_000))] })
    await h.tick()
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('does not show the alert when the same first tick also auto starts the meeting', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(3_000))] })
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('still shows the alert when the auto start did not take the meeting', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.onEventStart.mockReturnValue(false)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(3_000))] })
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Sync' }), 'Starting now')
  })

  it('drops the warm cache at once when the seat signs out, and does not show its subject', async () => {
    let signedIn = true
    const h = harness({ requireAuth: () => signedIn })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Secret', h.at(90_000))] })
    await h.tick()
    signedIn = false
    h.advance(10_000)
    await h.tick()
    signedIn = true
    h.advance(1_000)
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
  })

  it('does not alert from the previous owner cache after the session changes', async () => {
    let epoch = 1
    const h = harness({ sessionEpoch: () => epoch })
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('Old', h.at(90_000))] })
    await h.tick()
    epoch = 2
    h.advance(10_000)
    h.fetchToday.mockResolvedValueOnce({ ok: true, events: [event('New', h.at(45_000))] })
    await h.tick()
    expect(h.fetchToday).toHaveBeenCalledTimes(2)
    expect(h.notify).toHaveBeenCalledTimes(1)
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ subject: 'New' }), 'Starts in 1 minute')
  })

  it('alerts a new owner for a meeting the previous owner was already alerted about', async () => {
    let epoch = 1
    const h = harness({ sessionEpoch: () => epoch })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Shared', h.at(75_000))] })
    await h.tick()
    h.advance(20_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(1)
    epoch = 2
    h.advance(1_000)
    await h.tick()
    expect(h.notify).toHaveBeenCalledTimes(2)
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

  it('offers a meeting again on the next poll while the start was not taken, then stops once it is', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.onEventStart.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(20_000))] })
    await h.tick()
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(2)
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(3)
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(3)
  })

  it('stops offering a declined meeting once it is past the five minute grace', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.onEventStart.mockReturnValue(false)
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(3_000))] })
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
    h.advance(6 * 60_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
  })

  it('does not retry a start that threw', async () => {
    const h = harness({ autoStartEnabled: () => true })
    h.onEventStart.mockImplementation(() => {
      throw new Error('boom')
    })
    h.fetchToday.mockResolvedValue({ ok: true, events: [event('Sync', h.at(3_000))] })
    await h.tick()
    h.advance(30_000)
    await h.tick()
    expect(h.onEventStart).toHaveBeenCalledTimes(1)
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
