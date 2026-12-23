import type { CalendarEvent, CalendarTodayResult } from '@shared/ipc'
import { classifyExternalMeeting, type ExternalMeetingInfo } from '@shared/mantu-domains'
import { BoundedSet } from '../bounded-set'
import { AUTOSTART_EARLY_MS, AUTOSTART_GRACE_MS } from './meeting-autostart'
import { isPrivateOrConfidential, noticeSubject } from './notice-subject'

export { bindMeetingAutoStartHost } from './meeting-autostart-host'

const CACHE_TTL_MS = 30_000
const NEGATIVE_TTL_MS = 5 * 60_000
/** After a failed read with a meeting this close, try again after a minute instead of five. */
const NEAR_MEETING_MS = 10 * 60_000
const NEAR_RETRY_MS = 60_000
/** How long the last good read still drives reminders and auto record while Graph cannot be read. */
const STALE_LIMIT_MS = 4 * 60 * 60_000
/** Starting the microphone needs a much fresher answer than a reminder does. */
const AUTO_RECORD_MAX_AGE_MS = 15 * 60_000
/** Fires when the meeting actually starts (T = 0, with a 10 s lead for poll alignment). */
export const START_ALERT_WINDOW_MS = 10_000
const TOO_LATE_MS = -30_000
// A landing past the 30 s grace still reminds until this far past the start, matching late-join recovery.
const LATE_JOIN_MS = 60_000
/** Late-join grace for the interactive "Record this meeting?" prompt when Auto record is off. */
export const RECORD_PROMPT_GRACE_MS = AUTOSTART_GRACE_MS
/** 10-minute external pre-meeting recap lead window (T - 10 min down to T - 1 min), aligned with Coach T-10 brief. */
export const EXTERNAL_PREBRIEF_LEAD_MS = 10 * 60_000
export const EXTERNAL_PREBRIEF_FLOOR_MS = 60_000

const START_ALERT_TITLE = 'Meeting starting now'

let latestCalendarSnapshot: { events: readonly CalendarEvent[]; timeZone: string } | null = null

/** Read-only snapshot of today's cached calendar events for Smart Auto-Stop (zero extra Graph calls). */
export function getLatestMeetingAlertCalendar(): { events: readonly CalendarEvent[]; timeZone: string } | null {
  return latestCalendarSnapshot
}

/** The notification body from the real time left (D2-9, D9-5): says starting now at T = 0. */
export function meetingAlertBody(subject: string, msUntil: number): string {
  return msUntil <= START_ALERT_WINDOW_MS ? `${subject} is starting now` : `${subject} starts in less than a minute`
}

function attendeesForClassification(ev: CalendarEvent): readonly { name?: string; email?: string }[] | undefined {
  if (Array.isArray(ev.attendeeList)) return ev.attendeeList
  if (Array.isArray(ev.attendees)) return ev.attendees as unknown as readonly { name?: string; email?: string }[]
  return undefined
}

const ISO_ZONE_RE = /(?:Z|[+-]\d{2}:\d{2})$/i
const NAIVE_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?$/

function zoneOffsetMs(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(at)
  const num = (type: string): number => Number(parts.find((p) => p.type === type)?.value)
  const wall = Date.UTC(num('year'), num('month') - 1, num('day'), num('hour'), num('minute'), num('second'))
  return Math.round((wall - at.getTime()) / 60_000) * 60_000
}

/** Parse a calendar ISO timestamp in the requested IANA timezone when Graph omits a UTC offset. */
export function parseCalendarStartMs(raw: string, tz: string): number {
  const trimmed = raw.trim()
  if (!trimmed) return Number.NaN
  if (ISO_ZONE_RE.test(trimmed)) return Date.parse(trimmed)
  const m = NAIVE_ISO_RE.exec(trimmed)
  if (!m) return Date.parse(trimmed)
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0
  const wallUtc = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] ?? 0),
    ms
  )
  if (!tz || tz.toUpperCase() === 'UTC') return wallUtc
  try {
    const approx = wallUtc - zoneOffsetMs(tz, new Date(wallUtc))
    return wallUtc - zoneOffsetMs(tz, new Date(approx))
  } catch {
    return Date.parse(trimmed)
  }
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
  /** Signed-in user's own domain(s) considered internal alongside Mantu Group and all its brands. */
  ownDomains?: () => readonly string[]
  /** Fired once at T - 5 min for non-private meetings with external attendees. */
  onExternalPreBrief?: (ev: CalendarEvent, info: ExternalMeetingInfo) => void | Promise<void>
  /** The meetingAutoRecord setting. The tick also runs for it when meeting alerts are off. */
  autoStartEnabled?: () => boolean
  /** Called once per event, on the first poll where its start (within the late-join grace) has been reached. */
  onEventStart?: (ev: CalendarEvent) => void
  /**
   * Called per non-all-day event when Auto record is OFF and Meeting alerts is ON, asking whether to record. `false`
   * means nothing was shown (already recording): the event is not marked, and the plain reminder still goes out.
   */
  onMeetingRecordPrompt?: (ev: CalendarEvent) => boolean | void
  warn: (message: string, error?: unknown) => void
}

function remindLateJoin(
  events: CalendarEvent[],
  flightStart: number,
  landed: number,
  tz: string,
  notifiedKeys: BoundedSet<string>,
  notify: MeetingAlertDeps['notify']
): void {
  if (!Number.isFinite(flightStart) || !Number.isFinite(landed) || landed <= flightStart) return
  for (const ev of events) {
    if (!ev.start) continue
    const startMs = parseCalendarStartMs(ev.start, tz)
    if (!Number.isFinite(startMs)) continue
    const lateBy = landed - startMs
    const pastGrace = -TOO_LATE_MS
    if (lateBy <= pastGrace || lateBy > LATE_JOIN_MS) continue
    // Landing is already past the grace, so this only keeps a fetch that started before the grace closed.
    if (flightStart >= startMs + pastGrace) continue
    const key = `${ev.subject}@${ev.start}`
    if (notifiedKeys.has(key)) continue
    notifiedKeys.add(key)
    notify(START_ALERT_TITLE, meetingAlertBody(noticeSubject(ev), startMs - landed))
  }
}

/**
 * One tick of the meeting notifier, run on main's 30 s interval (the timer stays in index.ts). Owns the
 * agenda cache, the previous-poll edge trigger and the dedupe sets, all bound to the auth generation.
 * Dual-stage schedule:
 *  - T - 5 min (300 s down to 60 s): external-only pre-meeting recap via `onExternalPreBrief`.
 *  - T = 0 (10 s lead down to 30 s grace + 60 s in-flight late-join): "Meeting starting now" alert for all meetings.
 */
export function createMeetingAlert(deps: MeetingAlertDeps): () => Promise<void> {
  let cache: { events: CalendarEvent[]; ts: number; tz: string } | null = null
  let failedAt: number | null = null
  let prevPollMs = 0
  let ownerGen: number | null = null
  // Bounded: the notifier polls for the life of the process.
  const notifiedKeys = new BoundedSet<string>(1_000)
  const startedKeys = new BoundedSet<string>(1_000)
  const preBriefKeys = new BoundedSet<string>(1_000)
  const promptedKeys = new BoundedSet<string>(1_000)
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
    latestCalendarSnapshot = null
    failedAt = null
    prevPollMs = 0
    notifiedKeys.clear()
    startedKeys.clear()
    preBriefKeys.clear()
    promptedKeys.clear()
  }

  function lastGood(now: number): CalendarEvent[] {
    return cache && now - cache.ts <= STALE_LIMIT_MS ? cache.events : []
  }

  function meetingNear(events: CalendarEvent[], now: number, tz: string): boolean {
    return events.some((ev) => {
      const msUntil = parseCalendarStartMs(ev.start ?? '', tz) - now
      return msUntil <= NEAR_MEETING_MS && msUntil >= -AUTOSTART_GRACE_MS
    })
  }

  function dropCache(): void {
    cache = null
    latestCalendarSnapshot = null
  }

  async function todaysEvents(now: number, gen: number, tz: string): Promise<CalendarEvent[]> {
    if (!deps.requireAuth()) return []
    // Times without an offset were read in the old zone: after travel they would be hours off.
    if (cache && cache.tz !== tz) {
      dropCache()
      failedAt = null
    }
    if (cache && now - cache.ts <= CACHE_TTL_MS) return cache.events
    // A failed or skipped read keeps the last good one: a reminder must not vanish with one dropped request.
    const kept = lastGood(now)
    if (failedAt !== null) {
      const wait = meetingNear(kept, now, tz) ? NEAR_RETRY_MS : NEGATIVE_TTL_MS
      if (now - failedAt < wait) return kept
    }
    if (deps.denyIfLimited()) return kept
    // The owner may change while the fetch is out; a result from the previous owner is neither kept nor announced.
    try {
      const res = await deps.fetchToday(tz)
      if (deps.authGeneration() !== gen) return []
      if (res.ok && res.events) {
        failedAt = null
        cache = { events: res.events, ts: now, tz }
        latestCalendarSnapshot = { events: res.events, timeZone: tz }
        return res.events
      }
      failedAt = now
      // Access refused or withdrawn is an answer, not a dropped request: nothing cached may act any more.
      if (res.needsConsent) dropCache()
    } catch (e) {
      if (deps.authGeneration() !== gen) return []
      failedAt = now
      deps.warn('[meeting-notifier] tick failed:', e instanceof Error ? e.message : String(e))
    }
    return lastGood(now)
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

  function announce(events: CalendarEvent[], now: number, prev: number, tz: string): void {
    if (!Number.isFinite(now)) return
    const alertOn = deps.enabled()
    const autoStartOn = deps.autoStartEnabled?.() === true
    const mayStartRecording = autoStartOn && cache !== null && now - cache.ts <= AUTO_RECORD_MAX_AGE_MS
    for (const ev of events) {
      if (!ev.start) continue
      const startMs = parseCalendarStartMs(ev.start, tz)
      if (!Number.isFinite(startMs)) continue
      const msUntil = startMs - now
      const prevMsUntil = prev > 0 ? startMs - prev : Number.POSITIVE_INFINITY
      const key = `${ev.subject}@${ev.start}`

      // Stage 1: T - 5 min external-only pre-meeting recap (skips internal and private/confidential events).
      if (
        alertOn &&
        deps.onExternalPreBrief &&
        msUntil <= EXTERNAL_PREBRIEF_LEAD_MS &&
        msUntil > EXTERNAL_PREBRIEF_FLOOR_MS &&
        !ev.allDay &&
        !isPrivateOrConfidential(ev) &&
        !preBriefKeys.has(key)
      ) {
        const info = classifyExternalMeeting(attendeesForClassification(ev), deps.ownDomains?.())
        if (info.isExternal) {
          preBriefKeys.add(key)
          try {
            const pending = deps.onExternalPreBrief(ev, info)
            if (pending && typeof (pending as Promise<void>).catch === 'function') {
              void (pending as Promise<void>).catch((e) =>
                deps.warn('[meeting-notifier] external pre-brief failed:', e instanceof Error ? e.message : String(e))
              )
            }
          } catch (e) {
            deps.warn('[meeting-notifier] external pre-brief failed:', e instanceof Error ? e.message : String(e))
          }
        }
      }

      // Auto-record edge at meeting start.
      const inStartWindow = msUntil <= AUTOSTART_EARLY_MS && msUntil >= -AUTOSTART_GRACE_MS
      if (mayStartRecording && inStartWindow && prevMsUntil > AUTOSTART_EARLY_MS) {
        if (!startedKeys.has(key)) {
          startedKeys.add(key)
          try {
            deps.onEventStart?.(ev)
          } catch (e) {
            deps.warn('[meeting-notifier] auto start failed:', e instanceof Error ? e.message : String(e))
          }
        }
      }

      // Interactive "Record this meeting?" prompt when Auto record is OFF and Meeting alerts is ON.
      if (
        alertOn &&
        !autoStartOn &&
        deps.onMeetingRecordPrompt &&
        !ev.allDay &&
        msUntil <= START_ALERT_WINDOW_MS &&
        msUntil >= -RECORD_PROMPT_GRACE_MS &&
        !promptedKeys.has(key)
      ) {
        let shown = false
        try {
          shown = deps.onMeetingRecordPrompt(ev) !== false
        } catch (e) {
          deps.warn('[meeting-notifier] record prompt failed:', e instanceof Error ? e.message : String(e))
        }
        if (shown) {
          promptedKeys.add(key)
          notifiedKeys.add(key)
          continue
        }
      }

      // Stage 2: T = 0 start alert (edge trigger on first poll crossing START_ALERT_WINDOW_MS).
      if (!alertOn || ev.allDay || msUntil < TOO_LATE_MS || msUntil > START_ALERT_WINDOW_MS) continue
      if (prevMsUntil <= START_ALERT_WINDOW_MS) continue
      if (notifiedKeys.has(key)) continue
      notifiedKeys.add(key)
      deps.notify(START_ALERT_TITLE, meetingAlertBody(noticeSubject(ev), msUntil))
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
      const tz = deps.timeZone()
      const events = await todaysEvents(now, gen, tz)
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
        announce(events, pollNow, edgePrev, tz)
        if (!sameOwner()) return
      }
      if (!sameOwner()) return
      if (deps.enabled()) remindLateJoin(events, now, landed, tz, notifiedKeys, deps.notify)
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
