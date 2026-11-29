import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { BoundedSet } from '../bounded-set'
import { AUTOSTART_EARLY_MS, AUTOSTART_GRACE_MS } from './meeting-autostart'

export { bindMeetingAutoStartHost } from './meeting-autostart-host'

const CACHE_TTL_MS = 30_000
const NEGATIVE_TTL_MS = 5 * 60_000
const WINDOW_MS = 60_000
const TOO_LATE_MS = -30_000
// A landing past the 30 s grace still reminds until this far past the start, matching the early window.
const LATE_JOIN_MS = 60_000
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

function remindLateJoin(
  events: CalendarEvent[],
  flightStart: number,
  landed: number,
  notifiedKeys: BoundedSet<string>,
  notify: MeetingAlertDeps['notify']
): void {
  if (!Number.isFinite(flightStart) || !Number.isFinite(landed) || landed <= flightStart) return
  for (const ev of events) {
    if (!ev.start) continue
    const startMs = Date.parse(ev.start)
    if (!Number.isFinite(startMs)) continue
    const lateBy = landed - startMs
    const pastGrace = -TOO_LATE_MS
    if (lateBy <= pastGrace || lateBy > LATE_JOIN_MS) continue
    // Landing is already past the grace, so this only keeps a fetch that started before the grace closed.
    if (flightStart >= startMs + pastGrace) continue
    const key = `${ev.subject}@${ev.start}`
    if (notifiedKeys.has(key)) continue
    notifiedKeys.add(key)
    notify('Meeting starting soon', meetingAlertBody(ev.subject, startMs - landed))
  }
}

/**
 * One tick of the meeting notifier, run on main's 30 s interval (the timer stays in index.ts). Owns the
 * agenda cache, the previous-poll edge trigger and the dedupe set, all bound to the auth generation. A consent
 * failure, an error or a thrown fetch is remembered for five minutes, so an unavailable calendar is not
 * re-requested every tick (D9-6). A same-owner tick that starts during the fetch returns without a second
 * request. Its poll time is applied only if that owner still holds the result, and the poll clock only
 * moves forward. A fetch that was already in flight across the alert window still shows one late-join
 * reminder when it lands more than 30 s after the start, and not after 60 s.
 */
export function createMeetingAlert(deps: MeetingAlertDeps): () => Promise<void> {
  let cache: { events: CalendarEvent[]; ts: number } | null = null
  let backoffUntil = 0
  let prevPollMs = 0
  let ownerGen: number | null = null
  // Bounded: the notifier polls for the life of the process.
  const notifiedKeys = new BoundedSet<string>(1_000)
  const startedKeys = new BoundedSet<string>(1_000)
  // One fetch at a time per owner. 0 means idle. A newer owner may run beside an older fetch.
  let activeFlight = 0
  let nextFlight = 0
  let queuedFlight = 0
  let queuedNows: number[] = []

  /** Everything remembered here belongs to one owner: a new generation (sign-out, sign-in) starts over. */
  function bindOwner(gen: number): void {
    if (gen === ownerGen) return
    ownerGen = gen
    cache = null
    backoffUntil = 0
    prevPollMs = 0
    notifiedKeys.clear()
    startedKeys.clear()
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

  function rememberPoll(flight: number, at: number): void {
    if (queuedFlight !== flight) {
      queuedFlight = flight
      queuedNows = []
    }
    queuedNows.push(at)
  }

  function takeQueued(flight: number): number[] {
    if (queuedFlight !== flight || queuedNows.length === 0) return []
    const taken = queuedNows
    queuedNows = []
    return taken
  }

  function announce(events: CalendarEvent[], now: number, prev: number): void {
    if (!Number.isFinite(now)) return
    const alertOn = deps.enabled()
    const autoStartOn = deps.autoStartEnabled?.() === true
    for (const ev of events) {
      if (!ev.start) continue
      const startMs = Date.parse(ev.start)
      if (!Number.isFinite(startMs)) continue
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

  return async () => {
    const alertOn = deps.enabled()
    const autoStartOn = deps.autoStartEnabled?.() === true
    if (!alertOn && !autoStartOn) return
    const now = deps.now()
    const gen = deps.authGeneration()
    // Same owner, fetch already out: keep this poll time and do not hit Graph again.
    if (activeFlight !== 0 && ownerGen !== null && gen === ownerGen) {
      rememberPoll(activeFlight, now)
      return
    }

    const flight = ++nextFlight
    try {
      bindOwner(gen)
      // Captured before the await so a later poll cannot classify this crossing as already seen.
      const prevAtStart = prevPollMs
      activeFlight = flight
      queuedFlight = flight
      queuedNows = []
      const events = await todaysEvents(now, gen)
      const sameOwner = (): boolean => activeFlight === flight && deps.authGeneration() === gen
      if (!sameOwner()) return
      const landed = deps.now()
      const times = [now, ...takeQueued(flight)]
      if (Number.isFinite(landed) && !times.includes(landed)) times.push(landed)
      times.sort((a, b) => a - b)
      const seen = new Set<number>()
      let prev = prevAtStart
      for (const pollNow of times) {
        if (!Number.isFinite(pollNow) || seen.has(pollNow)) continue
        seen.add(pollNow)
        if (!sameOwner()) return
        const edgePrev = prev
        prev = Math.max(prev, pollNow)
        prevPollMs = Math.max(prevPollMs, pollNow)
        announce(events, pollNow, edgePrev)
        if (!sameOwner()) return
      }
      if (!sameOwner()) return
      if (deps.enabled()) remindLateJoin(events, now, landed, notifiedKeys, deps.notify)
    } finally {
      if (activeFlight === flight) {
        activeFlight = 0
        if (queuedFlight === flight) {
          queuedFlight = 0
          queuedNows = []
        }
      }
    }
  }
}
