import type { CalendarEvent, PermissionStatus } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'

/** How early before its start, and how long after it, a calendar meeting may still auto start. */
export const AUTOSTART_EARLY_MS = 5_000
export const AUTOSTART_GRACE_MS = 5 * 60_000
/** How long a start may take to become an active recording (reveal, grant, renderer) before it counts as lost. */
export const AUTOSTART_CONFIRM_MS = 15_000
/** How long the owner can cancel an automatic start before it runs. */
export const AUTOSTART_COUNTDOWN_MS = 5_000
/** How often the notice checks that auto record is still switched on. */
const COUNTDOWN_WATCH_MS = 1_000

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
   * recording. Returns false when the notice did not reach the screen: then nothing starts.
   */
  countdown?: (subject: string, cancel: () => void) => boolean
  /** Closes the surfaces of the countdown (overlay, OS notice). Called when it ends for any reason. */
  closeCountdown?: () => void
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
  // The 5 s notice before an automatic start: the meeting it announces, the wakeup that ends it and the
  // wakeup that watches the switch.
  let counting: { key: string; cancelTimer: () => void; cancelWatch: () => void } | null = null

  /** Ends the notice without starting. The meeting counts as handled when the owner (or a manual start) chose that. */
  function endCountdown(markHandled: boolean): void {
    if (!counting) return
    if (markHandled) handled.add(counting.key)
    counting.cancelTimer()
    counting.cancelWatch()
    counting = null
  }

  /** Turning auto record off while the notice is up ends it, so the notice never promises a recording that will not come. */
  function watchSwitch(key: string): void {
    if (counting?.key !== key) return
    counting.cancelWatch = deps.schedule(() => {
      if (counting?.key !== key) return
      if (deps.enabled()) watchSwitch(key)
      else endCountdown(false)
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
    if (activeKey === keyOf(p.ev)) activeKey = null
    deps.warn('[meeting-autostart] the recording did not become active after the start request')
    // A start already delivered or under way may only be slow: a second toggle would stop it.
    if (
      p.retried ||
      p.delivered ||
      p.rendererStarting ||
      p.cancelRequested ||
      !deps.enabled() ||
      deps.isSpeechLeaseActive()
    )
      return
    if (eligibleForAutoStart(p.ev, deps.now())) begin(p.ev, true)
  }

  const api = {
    onEventStart(ev: CalendarEvent): boolean {
      if (!deps.enabled() || !eligibleForAutoStart(ev, deps.now())) return false
      if (handled.has(keyOf(ev)) || counting || pending || deps.isRecording() || deps.isSpeechLeaseActive())
        return false
      const p = deps.permissions()
      if (missing(p.microphone) || (p.needsScreen && missing(p.screenRecording))) {
        if (!blockedNotified) {
          blockedNotified = true
          deps.notifyBlocked()
        }
        return false
      }
      if (!deps.countdown) {
        begin(ev, false)
        return false
      }
      const key = keyOf(ev)
      const cancelTimer = deps.schedule(() => {
        counting?.cancelWatch()
        counting = null
        handled.add(key)
        // The owner may have changed their mind, signed out or started a recording while the notice was up.
        if (!deps.enabled() || (deps.signedIn && !deps.signedIn()) || !eligibleForAutoStart(ev, deps.now())) return
        if (pending || deps.isRecording() || deps.isSpeechLeaseActive()) return
        begin(ev, false)
      }, AUTOSTART_COUNTDOWN_MS)
      counting = { key, cancelTimer, cancelWatch: () => {} }
      watchSwitch(key)
      const shown = deps.countdown(ev.subject, () => {
        // After the 5 s the recording is running or starting: Cancel then ends this meeting's recording.
        if (counting?.key === key) endCountdown(true)
        else api.stopIfAuto(key)
      })
      if (!shown) {
        endCountdown(true)
        deps.warn('[meeting-autostart] the countdown notice was not shown, so the recording was not started')
      }
      return false
    },
    /** The overlay reports the countdown is on screen. */
    noteCountdownShown(): void {},
    /** The recording ended. A start still pending is not touched: it has not become a recording yet. */
    noteStopped(): void {
      if (pending) return
      if (activeKey) handled.add(activeKey)
      activeKey = null
    },
    /** The recording became active (setListeningActive(true)): settles the pending start. */
    noteRecording(): void {
      const p = pending
      if (!p) return
      pending = null
      p.cancel()
      confirm(p)
    },
    /** The renderer's own start is under way: hold off auto starts until it settles, and never retry over it. */
    noteStartRequested(): void {
      endCountdown(true)
      if (pending) pending.rendererStarting = true
      else hold(null, true).rendererStarting = true
    },
    /**
     * A record shortcut toggle asks to start. False while an auto start is pending (it would stop that start);
     * otherwise it is latched like a manual start and may go ahead.
     */
    acceptToggle(): boolean {
      if (sending) return true
      if (pending?.ev) return false
      endCountdown(true)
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
