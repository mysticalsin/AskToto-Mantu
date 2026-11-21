import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'
import { AUTOSTART_EARLY_MS, AUTOSTART_GRACE_MS, isRealMeeting } from './meeting-autostart'

const CACHE_TTL_MS = 30_000
const NEGATIVE_TTL_MS = 5 * 60_000
const WINDOW_MS = 60_000
const TOO_LATE_MS = -30_000
const NOW_MS = 5_000

/** The notification body from the real time left; the title is neutral. */
export function meetingAlertBody(msUntil: number): string {
  return msUntil <= NOW_MS ? 'Starting now' : 'Starts in 1 minute'
}

export interface MeetingAlertDeps {
  now: () => number
  /** The meetingNotifications setting and OS support for notifications. */
  enabled: () => boolean
  requireAuth: () => boolean
  /** Advances when the signed-in session changes: the cache and the dedupe sets belong to one owner. */
  sessionEpoch?: () => number
  /** The same Graph rate gate the IPC path uses. */
  denyIfLimited: () => boolean
  timeZone: () => string
  fetchToday: (tz: string) => Promise<CalendarTodayResult>
  /** Shows the OS notification (neutral title, never the subject); clicking it starts nothing. */
  notify: (ev: CalendarEvent, body: string) => void
  /** A recording runs or only just stopped: an alert is dropped, not deferred. */
  quiet?: () => boolean
  /** The meetingAutoRecord setting. The tick also runs for it when meeting alerts are off. */
  autoStartEnabled?: () => boolean
  /** Called once per event, on the first poll where its start (within the late-join grace) has been reached. */
  onEventStart?: (ev: CalendarEvent) => boolean
  warn: (message: string, error?: unknown) => void
}

/**
 * One tick of the meeting notifier, run on main's 30 s interval (the timer stays in index.ts). Owns the
 * agenda cache, the previous-poll edge trigger and the dedupe set. A consent failure, an error or a thrown
 * fetch is remembered for five minutes, so an unavailable calendar is not re-requested every tick (D9-6).
 */
export function createMeetingAlert(deps: MeetingAlertDeps): () => Promise<void> {
  let cache: { events: CalendarEvent[]; ts: number } | null = null
  let backoffUntil = 0
  let prevPollMs = 0
  let seenEpoch: number | undefined
  // Bounded: the notifier polls for the life of the process.
  const notifiedKeys = new BoundedSet<string>(1_000)
  const startedKeys = new BoundedSet<string>(1_000)
  // Meetings whose start was offered and not taken (busy, no permission): offered again while in the window.
  const declinedKeys = new BoundedSet<string>(1_000)

  async function todaysEvents(now: number): Promise<CalendarEvent[]> {
    // Auth first: a signed-out seat never gets the previous owner's meetings from the cache.
    if (!deps.requireAuth()) {
      cache = null
      return []
    }
    if (cache && now - cache.ts <= CACHE_TTL_MS) return cache.events
    if (now < backoffUntil || deps.denyIfLimited()) return []
    try {
      const res = await deps.fetchToday(deps.timeZone())
      if (res.ok && res.events) {
        cache = { events: res.events, ts: now }
        return res.events
      }
      backoffUntil = now + NEGATIVE_TTL_MS
    } catch (e) {
      backoffUntil = now + NEGATIVE_TTL_MS
      deps.warn('[meeting-notifier] tick failed:', e instanceof Error ? e.message : String(e))
    }
    return []
  }

  return async () => {
    const alertOn = deps.enabled()
    const autoStartOn = !!deps.onEventStart && deps.autoStartEnabled?.() === true
    if (!alertOn && !autoStartOn) return
    const now = deps.now()
    const epoch = deps.sessionEpoch?.()
    if (epoch !== seenEpoch) {
      // A new owner starts clean: nothing carried over from the last one, and its first poll is a first poll.
      seenEpoch = epoch
      cache = null
      backoffUntil = 0
      prevPollMs = 0
      notifiedKeys.clear()
      startedKeys.clear()
      declinedKeys.clear()
    }
    const events = await todaysEvents(now)
    const prev = prevPollMs
    prevPollMs = now
    for (const ev of events) {
      if (!ev.start) continue
      const startMs = Date.parse(ev.start)
      if (Number.isNaN(startMs)) continue
      const msUntil = startMs - now
      const prevMsUntil = prev > 0 ? startMs - prev : Number.POSITIVE_INFINITY
      // A second edge, at the start itself: the first poll that reaches it (or finds it within the late-join grace).
      const inStartWindow = msUntil <= AUTOSTART_EARLY_MS && msUntil >= -AUTOSTART_GRACE_MS
      const startKey = `${ev.subject}@${ev.start}`
      if (autoStartOn && inStartWindow && (prevMsUntil > AUTOSTART_EARLY_MS || declinedKeys.has(startKey))) {
        if (!startedKeys.has(startKey)) {
          // Started only once the start took the meeting; a declined one is offered again on the next poll.
          try {
            if (deps.onEventStart?.(ev)) startedKeys.add(startKey)
            else declinedKeys.add(startKey)
          } catch (e) {
            startedKeys.add(startKey)
            deps.warn('[meeting-notifier] auto start failed:', e instanceof Error ? e.message : String(e))
          }
        }
      }
      // Edge trigger: fire on the first poll where the 60 s mark has been crossed, whatever the poll jitter.
      if (!alertOn || msUntil < TOO_LATE_MS || msUntil > WINDOW_MS) continue
      // A meeting the auto record path took is announced by its own notice, not by this alert; one it declined is not.
      if (autoStartOn && inStartWindow && startedKeys.has(startKey)) continue
      if (prevMsUntil <= WINDOW_MS || !isRealMeeting(ev) || deps.quiet?.()) continue
      const key = `${ev.subject}@${ev.start}`
      if (notifiedKeys.has(key)) continue
      notifiedKeys.add(key)
      deps.notify(ev, meetingAlertBody(msUntil))
    }
  }
}
