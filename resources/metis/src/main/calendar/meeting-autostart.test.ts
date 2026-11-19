import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import {
  AUTOSTART_COUNTDOWN_MS,
  createMeetingAutoStart,
  eligibleForAutoStart,
  isRealMeeting,
  type MeetingAutoStartDeps
} from './meeting-autostart'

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

describe('isRealMeeting', () => {
  it('rejects all-day events and solo blocks with no join link', () => {
    expect(isRealMeeting(event(0, { allDay: true }))).toBe(false)
    expect(isRealMeeting(event(0, { attendees: 0, online: false }))).toBe(false)
  })

  it('accepts attendees, or a join link without attendees', () => {
    expect(isRealMeeting(event(0, { attendees: 0, online: true }))).toBe(true)
    expect(isRealMeeting(event(0, { attendees: 3 }))).toBe(true)
  })
})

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
  const stop = vi.fn()
  const warn = vi.fn()
  const notifyStarted = vi.fn()
  const notifyBlocked = vi.fn()
  let recording = false
  let now = NOW
  let timers: Array<{ run: () => void; cancelled: boolean; delayMs: number }> = []
  const deps: MeetingAutoStartDeps = {
    now: () => now,
    enabled: () => true,
    isRecording: () => recording,
    isSpeechLeaseActive: () => false,
    permissions: () => ({ microphone: 'granted', screenRecording: 'granted', needsScreen: false }),
    start,
    stop,
    schedule: (run, delayMs) => {
      const t = { run, cancelled: false, delayMs }
      timers.push(t)
      return () => {
        t.cancelled = true
      }
    },
    warn,
    notifyStarted,
    notifyBlocked,
    ...over
  }
  return {
    ctl: createMeetingAutoStart(deps),
    start,
    stop,
    warn,
    notifyStarted,
    notifyBlocked,
    /** The recording becomes active, as setListeningActive(true) reports it. */
    becomeActive(ctl: ReturnType<typeof createMeetingAutoStart>) {
      recording = true
      ctl.noteRecording()
    },
    setNow(ms: number) {
      now = ms
    },
    /** The 5 s notice runs out. */
    fireCountdown() {
      const due = timers.filter((t) => !t.cancelled && t.delayMs === AUTOSTART_COUNTDOWN_MS)
      for (const t of due) {
        t.cancelled = true
        t.run()
      }
    },
    /** The 1 s check for auto record being switched off runs. */
    fireWatch() {
      for (const t of timers.filter((x) => !x.cancelled && x.delayMs === 1_000)) {
        t.cancelled = true
        t.run()
      }
    },
    /** The bounded wait for a start to become active runs out. */
    expireWait() {
      const due = timers.filter((t) => !t.cancelled)
      timers = []
      for (const t of due) t.run()
    }
  }
}

const keyOf = (ev: CalendarEvent): string => `${ev.subject}@${ev.start}`

describe('createMeetingAutoStart', () => {
  it('starts once and names the meeting only after the recording is active', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledWith('Sync', expect.any(Function))
  })

  it('starts once for two events that begin together, with one notification', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.onEventStart(event(0, { subject: 'Focus block', online: true }))
    h.becomeActive(h.ctl)
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
  })

  it('does not toggle while a manual start is still pending', () => {
    const h = harness()
    h.ctl.noteStartRequested()
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not auto start again once a manual start has settled', () => {
    const h = harness()
    h.ctl.noteStartRequested()
    h.becomeActive(h.ctl)
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('stops the recording it started when its notification Stop is used', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.becomeActive(h.ctl)
    const stop = h.notifyStarted.mock.calls[0][1] as () => void
    stop()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('leaves a later manual recording alone when an old notification Stop is used', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.becomeActive(h.ctl)
    const stop = h.notifyStarted.mock.calls[0][1] as () => void
    h.ctl.noteStopped()
    h.ctl.noteStartRequested()
    h.becomeActive(h.ctl)
    stop()
    h.ctl.stopIfAuto(keyOf(event(0)))
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('stops as soon as the recording is active when Stop is used while the start is pending', () => {
    const h = harness()
    const ev = event(0)
    h.ctl.onEventStart(ev)
    h.ctl.stopIfAuto(keyOf(ev))
    expect(h.stop).not.toHaveBeenCalled()
    h.becomeActive(h.ctl)
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('keeps the pending start when a stop signal arrives before it becomes active', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteStopped()
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
  })

  it('does not claim a recording when the start never becomes active, and warns', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.expireWait()
    expect(h.notifyStarted).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
  })

  it('retries one unconfirmed start inside the 5 minute window, and no more', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(2)
    h.setNow(NOW + 40_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('names the meeting when the retry is confirmed', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.expireWait()
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
  })

  it('does not retry an unconfirmed start after the window has closed', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.setNow(NOW + 6 * 60_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('frees the latch after a failed start so a later meeting can start', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.setNow(NOW + 6 * 60_000)
    h.expireWait()
    h.setNow(NOW + 7 * 60_000)
    h.ctl.onEventStart(event(7 * 60_000, { subject: 'Review' }))
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('drops a record shortcut toggle while an auto start is pending, but lets its own start through', () => {
    let own: boolean | null = null
    let ctl: ReturnType<typeof createMeetingAutoStart> | null = null
    const start = vi.fn(() => {
      own = ctl?.acceptToggle() ?? null
    })
    const h = harness({ start })
    ctl = h.ctl
    h.ctl.onEventStart(event(0))
    expect(start).toHaveBeenCalledTimes(1)
    expect(own).toBe(true)
    expect(h.ctl.acceptToggle()).toBe(false)
    h.becomeActive(h.ctl)
    expect(h.ctl.acceptToggle()).toBe(true)
  })

  it('keeps accepting toggles while a manual start is pending, and latches it', () => {
    const h = harness()
    expect(h.ctl.acceptToggle()).toBe(true)
    expect(h.ctl.acceptToggle()).toBe(true)
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not retry when the hotkey was already delivered to the window', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledTimes(1)
  })

  it('does not retry while a start from the renderer is in progress', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteStartRequested()
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('a renderer started recording blocks an auto start in the gap before it is active', () => {
    const h = harness()
    h.ctl.noteStartRequested()
    h.ctl.onEventStart(event(0))
    expect(h.start).not.toHaveBeenCalled()
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).not.toHaveBeenCalled()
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

/** A countdown notice that reached the screen. */
const delivered = () => vi.fn((_subject: string, _cancel: () => void) => true)

describe('createMeetingAutoStart countdown', () => {
  it('announces the start for 5 s and starts nothing until it runs out', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(1)
    expect(countdown).toHaveBeenCalledWith('Sync', expect.any(Function))
    expect(h.start).not.toHaveBeenCalled()
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(1)
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
  })

  it('announces a meeting once, however often it is offered during the 5 s', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    h.ctl.onEventStart(event(0))
    h.ctl.onEventStart(event(0, { subject: 'Review' }))
    expect(countdown).toHaveBeenCalledTimes(1)
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('Cancel starts nothing and the meeting is handled for good', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    const cancel = countdown.mock.calls[0][1] as () => void
    cancel()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(1)
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not start if auto record was switched off during the 5 s', () => {
    let on = true
    const h = harness({ countdown: delivered(), enabled: () => on })
    h.ctl.onEventStart(event(0))
    on = false
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not start if a recording began during the 5 s', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    h.becomeActive(h.ctl)
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('a manual start during the 5 s replaces the notice', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    expect(h.ctl.acceptToggle()).toBe(true)
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('a late Cancel, after the 5 s ran out, stops this meeting recording', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    const cancel = countdown.mock.calls[0][1]
    h.fireCountdown()
    h.becomeActive(h.ctl)
    cancel()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('a late Cancel while the start is still pending ends it as soon as it is active', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    const cancel = countdown.mock.calls[0][1]
    h.fireCountdown()
    cancel()
    h.becomeActive(h.ctl)
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('a late Cancel never stops a recording this module did not start', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    const cancel = countdown.mock.calls[0][1]
    h.ctl.noteStartRequested()
    h.becomeActive(h.ctl)
    cancel()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('skips the start and warns when the notice was not delivered', () => {
    const countdown = vi.fn(() => false)
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(1)
  })

  it('switching auto record off clears the notice, and switching it on again can offer the meeting', () => {
    let on = true
    const countdown = delivered()
    const h = harness({ countdown, enabled: () => on })
    h.ctl.onEventStart(event(0))
    on = false
    h.fireWatch()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    on = true
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
  })

  it('keeps watching the switch until the 5 s end', () => {
    let on = true
    const h = harness({ countdown: delivered(), enabled: () => on })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    on = false
    h.fireWatch()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not start when the owner signed out during the 5 s', () => {
    let signedIn = true
    const h = harness({ countdown: delivered(), signedIn: () => signedIn })
    h.ctl.onEventStart(event(0))
    signedIn = false
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('does not start when the meeting is no longer in its start window at fire time', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    h.setNow(NOW + 10 * 60_000)
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('a renderer start during the 5 s ends the notice', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    h.ctl.noteStartRequested()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('shows no notice when permission is missing, only the blocked notice', () => {
    const countdown = delivered()
    const h = harness({
      countdown,
      permissions: () => ({ microphone: 'denied', screenRecording: 'granted', needsScreen: false })
    })
    h.ctl.onEventStart(event(0))
    expect(countdown).not.toHaveBeenCalled()
    expect(h.notifyBlocked).toHaveBeenCalledTimes(1)
  })
})
