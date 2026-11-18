import type { CalendarEvent, PermissionStatus } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'

/** How early before its start, and how long after it, a calendar meeting may still auto start. */
export const AUTOSTART_EARLY_MS = 5_000
export const AUTOSTART_GRACE_MS = 5 * 60_000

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
  notifyBlocked: () => void
  warn: (message: string) => void
}

/** A timed meeting with people or a join link, inside the start window. All-day and solo blocks never qualify. */
export function eligibleForAutoStart(ev: CalendarEvent, now: number): boolean {
  if (ev.allDay) return false
  if (ev.attendees === 0 && !ev.online) return false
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
  onEventStart: (ev: CalendarEvent) => void
  noteStopped: () => void
  noteRecording: () => void
  noteStartRequested: () => void
  stopIfAuto: (key: string) => void
} {
  // Bounded: the notifier runs for the life of the process.
  const handled = new BoundedSet<string>(1_000)
  let activeKey: string | null = null
  let blockedNotified = false

  return {
    onEventStart(ev) {
      if (!deps.enabled() || !eligibleForAutoStart(ev, deps.now())) return
      const key = `${ev.subject}@${ev.start}`
      if (handled.has(key) || deps.isRecording() || deps.isSpeechLeaseActive()) return
      const p = deps.permissions()
      if (missing(p.microphone) || (p.needsScreen && missing(p.screenRecording))) {
        if (!blockedNotified) {
          blockedNotified = true
          deps.notifyBlocked()
        }
        return
      }
      handled.add(key)
      activeKey = key
      deps.start()
      deps.notifyStarted(ev.subject, () => {})
    },
    noteStopped() {
      if (activeKey) handled.add(activeKey)
      activeKey = null
    },
    noteRecording() {},
    noteStartRequested() {},
    stopIfAuto() {}
  }
}
