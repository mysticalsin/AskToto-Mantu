import type { CalendarEvent, PermissionStatus } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'

/** How early before its start, and how long after it, a calendar meeting may still auto start. */
export const AUTOSTART_EARLY_MS = 5_000
export const AUTOSTART_GRACE_MS = 5 * 60_000
/** How long a start may take to become an active recording (reveal, grant, renderer) before it counts as lost. */
export const AUTOSTART_CONFIRM_MS = 15_000
/** How long the owner can cancel an automatic start before it runs. */
export const AUTOSTART_COUNTDOWN_MS = 5_000
/**
 * A seat with no keyboard or mouse input for this long counts as unattended, like a locked screen: a display that
 * powered off without locking looks active to the window. Owner decision (2026-11-19): 2 minutes.
 */
export const AUTOSTART_MAX_IDLE_S = 120
/** How long after a countdown nobody saw the meeting is offered once more. */
export const AUTOSTART_UNSEEN_RETRY_MS = 10_000
/** How often the notice checks that auto record is still switched on. */
const COUNTDOWN_WATCH_MS = 1_000
/** Every way a listening start can happen that is not this module's own: each one takes over from a late auto start. */
export const LISTENING_START_ENTRY_POINTS = ['acceptToggle', 'noteStartRequested'] as const

export interface MeetingAutoStartDeps {
  now: () => number
  enabled: () => boolean
  isRecording: () => boolean
  /** A dictation, voice command or conversation lease holds the microphone. */
  isSpeechLeaseActive: () => boolean
  permissions: () => { microphone: PermissionStatus; screenRecording: PermissionStatus; needsScreen: boolean }
  start: () => void
  /** Stops the running recording (the record shortcut path while recording). */
  stop: () => void
  /** One cancellable wakeup (infra/scheduler): bounds the wait for a start to become active. */
  schedule: (run: () => void, delayMs: number) => () => void
  /** The start is confirmed. `stop` ends this auto started recording and nothing else. */
  notifyStarted: (subject: string, stop: () => void) => void
  /**
   * Tells the owner a recording starts in 5 s and hands over Cancel. When given, every automatic start waits that
   * long first; cancelling starts nothing and marks the meeting handled. Cancel after the 5 s ends this meeting's
   * recording. Returns false when the countdown could not be shown at all. Sent is not seen: nothing starts until
   * the overlay confirms it rendered the countdown (noteCountdownShown) within 1 s. Without that the meeting is not
   * marked handled (the next poll offers it again) and notifyNotShown tells the owner once.
   */
  countdown?: (subject: string, cancel: () => void) => boolean
  /** Closes the surfaces of the countdown (overlay, OS notice). Called when it ends for any reason. */
  closeCountdown?: () => void
  /** Tells the owner, once per meeting, that no countdown could be shown and so nothing was recorded. */
  notifyNotShown?: (subject: string) => void
  /**
   * The countdown is still on screen: pinned and the overlay revealed (not hidden, parked or minimized). Checked once a
   * second and when the 5 s end. A countdown the owner dismissed (an explicit Hide) counts as a Cancel.
   */
  stillShown?: () => boolean
  /** The screen is locked or the seat idle: nobody can see a countdown, so none is started (offered again later). */
  screenLocked?: () => boolean
  /** The owner is still signed in. Checked again when the 5 s end. */
  signedIn?: () => boolean
  notifyBlocked: () => void
  warn: (message: string) => void
}

/** A timed meeting with people or a join link: all-day and solo blocks never qualify. */
export function isRealMeeting(ev: CalendarEvent): boolean {
  return !ev.allDay && !(ev.attendees === 0 && !ev.online)
}

/** A real meeting inside the start window. */
export function eligibleForAutoStart(ev: CalendarEvent, now: number): boolean {
  if (!isRealMeeting(ev)) return false
  const msUntil = Date.parse(ev.start) - now
  return msUntil <= AUTOSTART_EARLY_MS && msUntil >= -AUTOSTART_GRACE_MS
}

/** An undecided or refused permission blocks the start: a silent start must never raise an OS prompt. */
const missing = (status: PermissionStatus): boolean => status === 'denied' || status === 'unknown'

/**
 * Decides whether a calendar meeting that just began starts a recording. The start itself is the same
 * trusted path as the record shortcut (injected), so the consent reminder and the recording dot show.
 */
export function createMeetingAutoStart(deps: MeetingAutoStartDeps): {
  /** True when the meeting was taken (a countdown or start is under way, or it never needs one). */
  onEventStart: (ev: CalendarEvent) => boolean
  noteCountdownShown: () => void
  noteCountdownLost: () => void
  noteCountdownHidden: () => void
  noteScreenUnavailable: () => void
  noteStopped: () => void
  noteRecording: () => void
  noteStartRequested: () => void
  acceptToggle: () => boolean
  noteDelivered: () => void
  stopIfAuto: (key: string) => void
} {
  // Bounded: the notifier runs for the life of the process.
  const handled = new BoundedSet<string>(1_000)
  let activeKey: string | null = null
  let blockedNotified = false
  // A start that was sent (by this module, or by the record shortcut) and is not active yet. The record shortcut
  // toggles, so while one is pending a second start would stop it: nothing else may start until it settles.
  let pending: Pending | null = null
  // True only inside this module's own start(), so acceptToggle can tell it from a shortcut toggle.
  let sending = false
  // A start that missed the 15 s deadline but was already under way: it may still become active, and then it gets
  // its started notice and honours a late Cancel. Dropped when a manual start takes over or the recording ends.
  // It is confirmed with no clock limit, so it relies on an invariant: every manual listening start goes through
  // acceptToggle (the record shortcut) or noteStartRequested (the renderer's own start). A recording that began any
  // other way would be taken for this late auto start.
  let late: Pending | null = null
  // The 5 s notice before an automatic start: the meeting it announces, whether the overlay confirmed it is on
  // screen, the wakeup that ends it and the wakeup that watches the switch and the confirmation.
  let counting: { key: string; shown: boolean; cancelTimer: () => void; cancelWatch: () => void } | null = null
  // Meetings whose owner was already told that no countdown could be shown: one notice each. A second miss ends the
  // retries, so an overlay that cannot show it is not re-revealed on every poll.
  const unseen = new BoundedSet<string>(1_000)

  /** Ends the notice without starting. The meeting counts as handled when the owner (or a manual start) chose that. */
  function endCountdown(markHandled: boolean): void {
    if (!counting) return
    if (markHandled) handled.add(counting.key)
    counting.cancelTimer()
    counting.cancelWatch()
    counting = null
    deps.closeCountdown?.()
  }

  /**
   * The owner could not have seen the countdown, so nothing starts. The first miss does not mark the meeting handled
   * and the owner hears of it once; the meeting is offered once more, by the poll (`retry` false: the caller reports
   * it was not taken) or after AUTOSTART_UNSEEN_RETRY_MS. The second miss marks it handled, silently.
   */
  function dropUnseen(ev: CalendarEvent, why: string, retry: boolean): void {
    const key = keyOf(ev)
    deps.warn(`[meeting-autostart] ${why}, so the recording was not started`)
    if (unseen.has(key)) {
      handled.add(key)
      return
    }
    unseen.add(key)
    deps.notifyNotShown?.(ev.subject)
    if (retry)
      deps.schedule(() => {
        if (!handled.has(key)) api.onEventStart(ev)
      }, AUTOSTART_UNSEEN_RETRY_MS)
  }

  /**
   * Once a second while the notice is up: turning auto record off ends it, so the notice never promises a recording
   * that will not come, and so does an overlay that has not confirmed the countdown by the first check. A countdown
   * that left the screen after it was confirmed (an explicit Hide) was dismissed: it ends as a Cancel.
   */
  function watchSwitch(ev: CalendarEvent): void {
    const key = keyOf(ev)
    if (counting?.key !== key) return
    counting.cancelWatch = deps.schedule(() => {
      if (counting?.key !== key) return
      if (!deps.enabled()) endCountdown(false)
      else if (!counting.shown) {
        endCountdown(false)
        dropUnseen(ev, 'the overlay did not confirm the countdown', true)
      } else if (deps.stillShown && !deps.stillShown()) endCountdown(true)
      else watchSwitch(ev)
    }, COUNTDOWN_WATCH_MS)
  }

  const keyOf = (ev: CalendarEvent): string => `${ev.subject}@${ev.start}`

  function hold(ev: CalendarEvent | null, retried: boolean): Pending {
    const p: Pending = {
      ev,
      retried,
      cancelRequested: false,
      delivered: false,
      rendererStarting: false,
      cancel: () => {}
    }
    pending = p
    p.cancel = deps.schedule(() => expire(p), AUTOSTART_CONFIRM_MS)
    return p
  }

  function begin(ev: CalendarEvent, retried: boolean): void {
    const key = keyOf(ev)
    handled.add(key)
    activeKey = key
    late = null
    hold(ev, retried)
    sending = true
    try {
      deps.start()
    } finally {
      sending = false
    }
  }

  /** The recording is active: tell the owner, or end it at once when Stop came in while it was starting. */
  function confirm(p: Pending): void {
    const ev = p.ev
    if (!ev) return
    if (p.cancelRequested) deps.stop()
    else deps.notifyStarted(ev.subject, () => api.stopIfAuto(keyOf(ev)))
  }

  function expire(p: Pending): void {
    if (pending !== p) return
    pending = null
    if (deps.isRecording()) {
      confirm(p)
      return
    }
    if (!p.ev) return
    deps.warn('[meeting-autostart] the recording did not become active after the start request')
    // A start already delivered or under way may only be slow: a second toggle would stop it.
    const slow = p.retried || p.delivered || p.rendererStarting || p.cancelRequested
    if (!slow && deps.enabled() && !deps.isSpeechLeaseActive() && eligibleForAutoStart(p.ev, deps.now())) {
      if (activeKey === keyOf(p.ev)) activeKey = null
      // The retry is announced again: the first notice may be long gone by now.
      offer(p.ev, true)
      return
    }
    // activeKey stays: this meeting's late Cancel and Stop still apply if the start becomes active after all.
    late = p
  }

  /** Announces the start for 5 s and begins it when the overlay confirmed the countdown and nothing changed. */
  function offer(ev: CalendarEvent, retried: boolean): boolean {
    if (!deps.countdown) {
      begin(ev, retried)
      return true
    }
    const key = keyOf(ev)
    const cancelTimer = deps.schedule(() => {
      const c = counting
      c?.cancelWatch()
      counting = null
      // Read before closing: closing the countdown releases the pin it is checked against.
      const onScreen = !deps.stillShown || deps.stillShown()
      deps.closeCountdown?.()
      if (!c?.shown) {
        dropUnseen(ev, 'the overlay did not confirm the countdown', true)
        return
      }
      handled.add(key)
      // Hidden, parked or unpinned since it was confirmed: the owner dismissed it, so nothing starts.
      if (!onScreen) return
      // The owner may have changed their mind, signed out or started a recording while the notice was up.
      if (!deps.enabled() || (deps.signedIn && !deps.signedIn()) || !eligibleForAutoStart(ev, deps.now())) return
      if (pending || deps.isRecording() || deps.isSpeechLeaseActive()) return
      begin(ev, retried)
    }, AUTOSTART_COUNTDOWN_MS)
    counting = { key, shown: false, cancelTimer, cancelWatch: () => {} }
    watchSwitch(ev)
    const reached = deps.countdown(ev.subject, () => {
      // After the 5 s the recording is running or starting: Cancel then ends this meeting's recording.
      if (counting?.key === key) endCountdown(true)
      else api.stopIfAuto(key)
    })
    if (!reached) {
      endCountdown(false)
      // Not taken: the poll offers it again, so no retry of its own.
      dropUnseen(ev, 'the countdown notice was not shown', false)
    }
    return reached
  }

  /** A manual start takes over from a slow auto start that missed its deadline. */
  function dropLate(): void {
    if (!late) return
    late = null
    activeKey = null
  }

  const api = {
    onEventStart(ev: CalendarEvent): boolean {
      // Nothing to offer, ever: not a meeting worth recording, or one the owner already decided.
      if (!isRealMeeting(ev)) return true
      if (!deps.enabled() || !eligibleForAutoStart(ev, deps.now())) return false
      if (handled.has(keyOf(ev))) return true
      if (counting || pending || deps.isRecording() || deps.isSpeechLeaseActive()) return false
      if (deps.screenLocked?.()) return false
      const p = deps.permissions()
      if (missing(p.microphone) || (p.needsScreen && missing(p.screenRecording))) {
        if (!blockedNotified) {
          blockedNotified = true
          deps.notifyBlocked()
        }
        return false
      }
      return offer(ev, false)
    },
    /** The overlay reports the countdown is on screen. */
    noteCountdownShown(): void {
      if (counting) counting.shown = true
    },
    /** The overlay that confirmed the countdown reloaded or crashed: it can no longer show or cancel it. */
    noteCountdownLost(): void {
      if (counting) counting.shown = false
    },
    /**
     * The overlay that confirmed the countdown left the screen (hidden, minimized, parked or collapsed): the owner
     * dismissed it. Called the moment the window changes (countdown-dismissal.ts), not by sampling.
     */
    noteCountdownHidden(): void {
      if (counting?.shown) endCountdown(true)
    },
    /** The screen locked or the machine is going to sleep: nobody sees the countdown, so it ends as a Cancel. */
    noteScreenUnavailable(): void {
      endCountdown(true)
    },
    /** The recording ended. A start still pending is not touched: it has not become a recording yet. */
    noteStopped(): void {
      if (pending) return
      if (activeKey) handled.add(activeKey)
      activeKey = null
      late = null
    },
    /** The recording became active (setListeningActive(true)): settles the pending start. */
    noteRecording(): void {
      const p = pending
      if (!p) {
        // A slow start that missed its deadline, active at last: its Cancel still applies and it is announced with
        // Stop, whenever it got there. Dropped by a manual start or the end of the recording, never by the clock.
        const slow = late
        late = null
        if (slow?.ev) confirm(slow)
        return
      }
      pending = null
      p.cancel()
      confirm(p)
    },
    /** The renderer's own start is under way: hold off auto starts until it settles, and never retry over it. */
    noteStartRequested(): void {
      endCountdown(true)
      dropLate()
      if (pending) pending.rendererStarting = true
      else hold(null, true).rendererStarting = true
    },
    /**
     * A record shortcut toggle asks to start. False while an auto start is pending (it would stop that start);
     * otherwise it is latched like a manual start and may go ahead.
     */
    acceptToggle(): boolean {
      if (sending) return true
      if (pending?.ev) {
        // The owner pressed record while the auto start is still coming up: that is a Cancel, not a second start.
        if (activeKey) api.stopIfAuto(activeKey)
        return false
      }
      endCountdown(true)
      dropLate()
      if (!pending) hold(null, true)
      return true
    },
    /** The record shortcut reached the window (the hidden window route delivers it after the reveal). */
    noteDelivered(): void {
      if (pending) pending.delivered = true
    },
    /** Ends the recording only while it is still the one this module started. */
    stopIfAuto(key: string): void {
      if (activeKey !== key) return
      if (pending) pending.cancelRequested = true
      else if (late) late.cancelRequested = true
      else if (deps.isRecording()) deps.stop()
    }
  }
  return api
}

interface Pending {
  /** The meeting being started, or null for a manual start. */
  ev: CalendarEvent | null
  retried: boolean
  cancelRequested: boolean
  /** The record shortcut was sent to the window. */
  delivered: boolean
  /** The renderer reported its own start path running. */
  rendererStarting: boolean
  cancel: () => void
}
