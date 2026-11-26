import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'
import { AUTOSTART_EARLY_MS, AUTOSTART_GRACE_MS } from './meeting-autostart'

const CACHE_TTL_MS = 30_000
const NEGATIVE_TTL_MS = 5 * 60_000
const WINDOW_MS = 60_000
const TOO_LATE_MS = -30_000
const NOW_MS = 5_000

/** The notification body from the real time left (D2-9, D9-5): never a fixed "1 minute". */
export function meetingAlertBody(subject: string, msUntil: number): string {
  return msUntil <= NOW_MS ? `${subject} is starting now` : `${subject} starts in less than a minute`
}

export interface MeetingAlertDeps {
  now: () => number
  /** The meetingNotifications setting and OS support for notifications. */
  enabled: () => boolean
  requireAuth: () => boolean
  /** Main's auth identity generation (auth.ts authSessionGeneration): it moves on every sign-out and sign-in. */
  authGeneration: () => number
  /** The same Graph rate gate the IPC path uses. */
  denyIfLimited: () => boolean
  timeZone: () => string
  fetchToday: (tz: string) => Promise<CalendarTodayResult>
  /** Shows the OS notification; clicking it reveals the overlay and starts nothing. */
  notify: (title: string, body: string) => void
  /** The meetingAutoRecord setting. The tick also runs for it when meeting alerts are off. */
  autoStartEnabled?: () => boolean
  /** Called once per event, on the first poll where its start (within the late-join grace) has been reached. */
  onEventStart?: (ev: CalendarEvent) => void
  warn: (message: string, error?: unknown) => void
}

/**
 * One tick of the meeting notifier, run on main's 30 s interval (the timer stays in index.ts). Owns the
 * agenda cache, the previous-poll edge trigger and the dedupe set, all bound to the auth generation. A consent
 * failure, an error or a thrown fetch is remembered for five minutes, so an unavailable calendar is not
 * re-requested every tick (D9-6).
 */
export function createMeetingAlert(deps: MeetingAlertDeps): () => Promise<void> {
  let cache: { events: CalendarEvent[]; ts: number } | null = null
  let backoffUntil = 0
  let prevPollMs = 0
  let ownerGen: number | null = null
  // Bounded: the notifier polls for the life of the process.
  const notifiedKeys = new BoundedSet<string>(1_000)
  const startedKeys = new BoundedSet<string>(1_000)

  /** Everything remembered here belongs to one owner: a new generation (sign-out, sign-in) starts over. */
  function bindOwner(gen: number): void {
    if (gen === ownerGen) return
    ownerGen = gen
    cache = null
    backoffUntil = 0
    prevPollMs = 0
    notifiedKeys.clear()
  }

  async function todaysEvents(now: number, gen: number): Promise<CalendarEvent[]> {
    if (!deps.requireAuth()) return []
    if (cache && now - cache.ts <= CACHE_TTL_MS) return cache.events
    if (now < backoffUntil || deps.denyIfLimited()) return []
    // The owner may change while the fetch is out; a result from the previous owner is neither kept nor announced.
    try {
      const res = await deps.fetchToday(deps.timeZone())
      if (deps.authGeneration() !== gen) return []
      if (res.ok && res.events) {
        cache = { events: res.events, ts: now }
        return res.events
      }
      backoffUntil = now + NEGATIVE_TTL_MS
    } catch (e) {
      if (deps.authGeneration() !== gen) return []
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
    const gen = deps.authGeneration()
    bindOwner(gen)
    const events = await todaysEvents(now, gen)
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
      if (autoStartOn && inStartWindow && prevMsUntil > AUTOSTART_EARLY_MS) {
        const startKey = `${ev.subject}@${ev.start}`
        if (!startedKeys.has(startKey)) {
          startedKeys.add(startKey)
          try {
            deps.onEventStart?.(ev)
          } catch (e) {
            deps.warn('[meeting-notifier] auto start failed:', e instanceof Error ? e.message : String(e))
          }
        }
      }
      // Edge trigger: fire on the first poll where the 60 s mark has been crossed, whatever the poll jitter.
      if (!alertOn || msUntil < TOO_LATE_MS || msUntil > WINDOW_MS) continue
      if (prevMsUntil <= WINDOW_MS) continue
      const key = `${ev.subject}@${ev.start}`
      if (notifiedKeys.has(key)) continue
      notifiedKeys.add(key)
      deps.notify('Meeting starting soon', meetingAlertBody(ev.subject, msUntil))
    }
  }
}
