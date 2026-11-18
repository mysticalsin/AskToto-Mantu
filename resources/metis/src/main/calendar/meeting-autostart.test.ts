import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import { createMeetingAutoStart, eligibleForAutoStart, type MeetingAutoStartDeps } from './meeting-autostart'

const NOW = 1_700_000_000_000

function event(startOffsetMs: number, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    subject: 'Sync',
    start: new Date(NOW + startOffsetMs).toISOString(),
    end: new Date(NOW + startOffsetMs + 1_800_000).toISOString(),
    allDay: false,
    online: false,
    attendees: 2,
    ...over
  }
}

describe('eligibleForAutoStart', () => {
  it('skips all-day events', () => {
    expect(eligibleForAutoStart(event(0, { allDay: true }), NOW)).toBe(false)
  })

  it('skips an event with neither attendees nor a join link', () => {
    expect(eligibleForAutoStart(event(0, { attendees: 0, online: false }), NOW)).toBe(false)
  })

  it('accepts attendees, or a join link without attendees', () => {
    expect(eligibleForAutoStart(event(0, { attendees: 2 }), NOW)).toBe(true)
    expect(eligibleForAutoStart(event(0, { attendees: 0, online: true }), NOW)).toBe(true)
  })

  it('accepts from 5 s before the start to 5 minutes after, and nothing outside', () => {
    expect(eligibleForAutoStart(event(-6 * 60_000), NOW)).toBe(false)
    expect(eligibleForAutoStart(event(10_000), NOW)).toBe(false)
    expect(eligibleForAutoStart(event(3_000), NOW)).toBe(true)
    expect(eligibleForAutoStart(event(-4 * 60_000), NOW)).toBe(true)
  })

  it('rejects an unreadable start', () => {
    expect(eligibleForAutoStart(event(0, { start: 'not a date' }), NOW)).toBe(false)
  })
})

function harness(over: Partial<MeetingAutoStartDeps> = {}) {
  const start = vi.fn()
  const notifyStarted = vi.fn()
  const notifyBlocked = vi.fn()
  const deps: MeetingAutoStartDeps = {
    now: () => NOW,
    enabled: () => true,
    isRecording: () => false,
    isSpeechLeaseActive: () => false,
    permissions: () => ({ microphone: 'granted', screenRecording: 'granted', needsScreen: false }),
    start,
    stop: vi.fn(),
    schedule: () => () => {},
    warn: vi.fn(),
    notifyStarted,
    notifyBlocked,
    ...over
  }
  return { ctl: createMeetingAutoStart(deps), start, notifyStarted, notifyBlocked }
}

describe('createMeetingAutoStart', () => {
  it('starts once and names the meeting', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledWith('Sync', expect.any(Function))
  })

  it('does nothing when the setting is off', () => {
    const h = harness({ enabled: () => false })
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('does nothing while a recording is running', () => {
    const h = harness({ isRecording: () => true })
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does nothing while a dictation or command lease is active', () => {
    const h = harness({ isSpeechLeaseActive: () => true })
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does nothing for an ineligible event', () => {
    const h = harness()
    h.ctl.onEventStart(event(0, { allDay: true }))
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not start the same event twice', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.onEventStart(event(0))
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('does not restart an event after the recording was stopped', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteStopped()
    h.ctl.onEventStart(event(0))
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('with the microphone denied never starts and says so once per run', () => {
    const h = harness({ permissions: () => ({ microphone: 'denied', screenRecording: 'granted', needsScreen: false }) })
    h.ctl.onEventStart(event(0))
    h.ctl.onEventStart(event(0, { subject: 'Review' }))
    expect(h.start).not.toHaveBeenCalled()
    expect(h.notifyBlocked).toHaveBeenCalledTimes(1)
  })

  it('needs screen access only when system audio is on', () => {
    const denied = { microphone: 'granted', screenRecording: 'denied' } as const
    const mic = harness({ permissions: () => ({ ...denied, needsScreen: false }) })
    mic.ctl.onEventStart(event(0))
    expect(mic.start).toHaveBeenCalledTimes(1)
    const both = harness({ permissions: () => ({ ...denied, needsScreen: true }) })
    both.ctl.onEventStart(event(0))
    expect(both.start).not.toHaveBeenCalled()
    expect(both.notifyBlocked).toHaveBeenCalledTimes(1)
  })

  it('does not start when a permission is not decided yet', () => {
    const h = harness({
      permissions: () => ({ microphone: 'unknown', screenRecording: 'granted', needsScreen: false })
    })
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
  })
})
