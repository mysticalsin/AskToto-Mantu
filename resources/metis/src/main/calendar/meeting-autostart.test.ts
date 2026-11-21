import { describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@shared/ipc'
import {
  AUTOSTART_COUNTDOWN_MS,
  AUTOSTART_GRACE_MS,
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

/**
 * `ack: false` leaves the overlay silent. By default the overlay confirms every countdown right after the offer,
 * as the renderer does once it has rendered it.
 */
function harness(over: Partial<MeetingAutoStartDeps> = {}, opts: { ack?: boolean } = {}) {
  const start = vi.fn()
  const stop = vi.fn()
  const warn = vi.fn()
  const notifyStarted = vi.fn()
  const notifyBlocked = vi.fn()
  const closeCountdown = vi.fn()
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
    closeCountdown,
    ...over
  }
  const ctl = createMeetingAutoStart(deps)
  if (deps.countdown && opts.ack !== false) {
    const offer = ctl.onEventStart
    ctl.onEventStart = (ev) => {
      const taken = offer(ev)
      ctl.noteCountdownShown()
      return taken
    }
  }
  return {
    ctl,
    start,
    stop,
    warn,
    notifyStarted,
    notifyBlocked,
    closeCountdown,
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

  it('a slow start that becomes active after the 15 s deadline still gets the started notice with Stop', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledWith('Sync', expect.any(Function))
    const stop = h.notifyStarted.mock.calls[0][1] as () => void
    stop()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('a late Cancel applies to a slow start that becomes active after the deadline', () => {
    const h = harness()
    const ev = event(0)
    h.ctl.onEventStart(ev)
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    h.ctl.stopIfAuto(keyOf(ev))
    expect(h.stop).not.toHaveBeenCalled()
    h.becomeActive(h.ctl)
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('a requested Cancel stops a slow start even when it only becomes active after the meeting window', () => {
    const h = harness()
    const ev = event(0)
    h.ctl.onEventStart(ev)
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    h.ctl.stopIfAuto(keyOf(ev))
    h.setNow(NOW + AUTOSTART_GRACE_MS + 60_000)
    h.becomeActive(h.ctl)
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  it('a slow start with no Cancel that becomes active after the meeting window still gets the started notice', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    h.setNow(NOW + AUTOSTART_GRACE_MS + 60_000)
    h.becomeActive(h.ctl)
    expect(h.notifyStarted).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).toHaveBeenCalledWith('Sync', expect.any(Function))
    expect(h.stop).not.toHaveBeenCalled()
    const stop = h.notifyStarted.mock.calls[0][1] as () => void
    stop()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  it('a manual start after the deadline takes over from the slow auto start', () => {
    const h = harness()
    const ev = event(0)
    h.ctl.onEventStart(ev)
    h.ctl.noteDelivered()
    h.setNow(NOW + 20_000)
    h.expireWait()
    h.ctl.noteStartRequested()
    h.becomeActive(h.ctl)
    h.ctl.stopIfAuto(keyOf(ev))
    expect(h.notifyStarted).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  it('reports that it took the meeting when it starts it, or when there is nothing to offer', () => {
    expect(harness().ctl.onEventStart(event(0))).toBe(true)
    expect(harness().ctl.onEventStart(event(0, { attendees: 0, online: false }))).toBe(true)
    const h = harness()
    h.ctl.onEventStart(event(0))
    expect(h.ctl.onEventStart(event(0))).toBe(true)
  })

  it('reports that it did not take the meeting when something else is in the way', () => {
    const pending = harness()
    pending.ctl.noteStartRequested()
    expect(pending.ctl.onEventStart(event(0))).toBe(false)
    expect(harness({ isRecording: () => true }).ctl.onEventStart(event(0))).toBe(false)
    expect(harness({ isSpeechLeaseActive: () => true }).ctl.onEventStart(event(0))).toBe(false)
    expect(harness({ enabled: () => false }).ctl.onEventStart(event(0))).toBe(false)
    const denied = harness({
      permissions: () => ({ microphone: 'denied', screenRecording: 'granted', needsScreen: false })
    })
    expect(denied.ctl.onEventStart(event(0))).toBe(false)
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

  it('skips the start and warns when the notice was not delivered, and offers the meeting again next poll', () => {
    const countdown = vi.fn(() => false)
    const notifyNotShown = vi.fn()
    const h = harness({ countdown, notifyNotShown })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(notifyNotShown).toHaveBeenCalledWith('Sync')
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
    expect(notifyNotShown).toHaveBeenCalledTimes(1)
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

  it('starts nothing when the notice was accepted but the overlay never confirmed the countdown', () => {
    const h = harness({ countdown: delivered() }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.closeCountdown).toHaveBeenCalledTimes(1)
  })

  it('ends the countdown with a warning when the overlay has not confirmed it after 1 s', () => {
    const h = harness({ countdown: delivered() }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.closeCountdown).toHaveBeenCalledTimes(1)
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('starts when the overlay confirmed the countdown, and the 1 s check stays quiet', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    expect(h.warn).not.toHaveBeenCalled()
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('a confirmation that arrives after the countdown ended starts nothing', () => {
    const h = harness({ countdown: delivered() }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    h.ctl.noteCountdownShown()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('a missing confirmation does not mark the meeting handled: it is offered again, with one notice in all', () => {
    const countdown = delivered()
    const notifyNotShown = vi.fn()
    const h = harness({ countdown, notifyNotShown }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    expect(notifyNotShown).toHaveBeenCalledTimes(1)
    expect(notifyNotShown).toHaveBeenCalledWith('Sync')
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    expect(notifyNotShown).toHaveBeenCalledTimes(1)
  })

  it('an unseen countdown is retried once more, then the meeting is handled: no re-reveal every poll', () => {
    const countdown = delivered()
    const notifyNotShown = vi.fn()
    const h = harness({ countdown, notifyNotShown }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireWatch()
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
    h.fireWatch()
    for (let poll = 0; poll < 5; poll++) expect(h.ctl.onEventStart(event(0))).toBe(true)
    expect(countdown).toHaveBeenCalledTimes(2)
    expect(h.start).not.toHaveBeenCalled()
    expect(notifyNotShown).toHaveBeenCalledTimes(1)
  })

  it('a countdown the notice never reached is retried once more, then the meeting is handled', () => {
    const countdown = vi.fn(() => false)
    const h = harness({ countdown })
    for (let poll = 0; poll < 5; poll++) h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
  })

  it('a confirmation that comes after the 5 s ran out does not mark the meeting handled either', () => {
    const countdown = delivered()
    const notifyNotShown = vi.fn()
    const h = harness({ countdown, notifyNotShown }, { ack: false })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    expect(notifyNotShown).toHaveBeenCalledWith('Sync')
    h.ctl.onEventStart(event(0))
    expect(countdown).toHaveBeenCalledTimes(2)
  })

  it('a countdown whose overlay is lost after the confirmation starts nothing', () => {
    const h = harness({ countdown: delivered() })
    h.ctl.onEventStart(event(0))
    h.ctl.noteCountdownLost()
    h.fireWatch()
    h.fireCountdown()
    expect(h.start).not.toHaveBeenCalled()
    expect(h.closeCountdown).toHaveBeenCalledTimes(1)
  })

  describe('the countdown stays pinned on screen for its whole 5 s', () => {
    it('starts when it is still shown at the 5 s, even though closing it releases the pin', () => {
      let shown = true
      const h = harness({
        countdown: delivered(),
        stillShown: () => shown,
        closeCountdown: () => {
          shown = false
        }
      })
      h.ctl.onEventStart(event(0))
      h.fireWatch()
      h.fireCountdown()
      expect(h.start).toHaveBeenCalledTimes(1)
    })

    it('starts nothing when the owner hides it in the last second, and the meeting is handled', () => {
      let shown = true
      const countdown = delivered()
      const notifyNotShown = vi.fn()
      const h = harness({ countdown, stillShown: () => shown, notifyNotShown })
      h.ctl.onEventStart(event(0))
      shown = false
      h.fireCountdown()
      expect(h.start).not.toHaveBeenCalled()
      expect(h.closeCountdown).toHaveBeenCalledTimes(1)
      expect(notifyNotShown).not.toHaveBeenCalled()
      expect(h.ctl.onEventStart(event(0))).toBe(true)
      expect(countdown).toHaveBeenCalledTimes(1)
    })

    it('ends the countdown at the next 1 s check once it is dismissed, with no unseen notice', () => {
      let shown = true
      const notifyNotShown = vi.fn()
      const h = harness({ countdown: delivered(), stillShown: () => shown, notifyNotShown })
      h.ctl.onEventStart(event(0))
      h.fireWatch()
      expect(h.closeCountdown).not.toHaveBeenCalled()
      shown = false
      h.fireWatch()
      expect(h.closeCountdown).toHaveBeenCalledTimes(1)
      h.fireCountdown()
      expect(h.start).not.toHaveBeenCalled()
      expect(notifyNotShown).not.toHaveBeenCalled()
      expect(h.warn).not.toHaveBeenCalled()
    })

    it('starts nothing when the overlay reports the document hidden after it confirmed the countdown', () => {
      const countdown = delivered()
      const notifyNotShown = vi.fn()
      const h = harness({ countdown, notifyNotShown })
      h.ctl.onEventStart(event(0))
      h.ctl.noteCountdownHidden()
      expect(h.closeCountdown).toHaveBeenCalledTimes(1)
      h.fireCountdown()
      expect(h.start).not.toHaveBeenCalled()
      expect(notifyNotShown).not.toHaveBeenCalled()
      h.ctl.onEventStart(event(0))
      expect(countdown).toHaveBeenCalledTimes(1)
    })

    it('a hidden report before the overlay confirmed anything changes nothing', () => {
      const h = harness({ countdown: delivered() }, { ack: false })
      h.ctl.onEventStart(event(0))
      h.ctl.noteCountdownHidden()
      expect(h.closeCountdown).not.toHaveBeenCalled()
      h.ctl.noteCountdownShown()
      h.fireCountdown()
      expect(h.start).toHaveBeenCalledTimes(1)
    })
  })

  it('a record shortcut toggle during a pending auto start cancels it instead of being swallowed', () => {
    const h = harness()
    h.ctl.onEventStart(event(0))
    expect(h.ctl.acceptToggle()).toBe(false)
    h.becomeActive(h.ctl)
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.notifyStarted).not.toHaveBeenCalled()
  })

  describe('closes the countdown surfaces exactly once when it ends', () => {
    type Run = ReturnType<typeof harness> & { countdown: ReturnType<typeof delivered> }
    const cases: Array<[string, (h: Run, flags: { on: boolean; signedIn: boolean }) => void]> = [
      ['Cancel', (h) => (h.countdown.mock.calls[0][1] as () => void)()],
      [
        'the countdown running out',
        (h) => {
          h.fireCountdown()
        }
      ],
      [
        'auto record switched off',
        (h, flags) => {
          flags.on = false
          h.fireWatch()
        }
      ],
      ['a manual start', (h) => void h.ctl.acceptToggle()],
      ['a start from the renderer', (h) => h.ctl.noteStartRequested()],
      [
        'signing out',
        (h, flags) => {
          flags.signedIn = false
          h.fireCountdown()
        }
      ]
    ]
    it.each(cases)('%s', (_name, end) => {
      const flags = { on: true, signedIn: true }
      const countdown = delivered()
      const h = { ...harness({ countdown, enabled: () => flags.on, signedIn: () => flags.signedIn }), countdown }
      h.ctl.onEventStart(event(0))
      expect(h.closeCountdown).not.toHaveBeenCalled()
      end(h, flags)
      expect(h.closeCountdown).toHaveBeenCalledTimes(1)
    })
  })

  it('retries an unconfirmed start through a fresh countdown, never straight to a start', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(1)
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(h.start).toHaveBeenCalledTimes(1)
    expect(countdown).toHaveBeenCalledTimes(2)
    h.ctl.noteCountdownShown()
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('cancelling the retry countdown starts nothing more', () => {
    const countdown = delivered()
    const h = harness({ countdown })
    h.ctl.onEventStart(event(0))
    h.fireCountdown()
    h.setNow(NOW + 20_000)
    h.expireWait()
    expect(countdown).toHaveBeenCalledTimes(2)
    ;(countdown.mock.calls[1][1] as () => void)()
    h.fireCountdown()
    expect(h.start).toHaveBeenCalledTimes(1)
  })
})
