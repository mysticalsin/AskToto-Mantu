/**
 * peek-model.ts — what the Island rest peek shows (G52): one primary state and two always-on badges.
 *
 * Pure: the bridges' snapshots in, one view out. Priority is a live G30 activity, then a waiting confirm card, then
 * listening, then the next calendar item. Quiet mode and the confirm count are badges beside it. The peek is a
 * read-only status inside the frozen 132×15 capsule, so its only dynamic text is a clock time, a minute count, a
 * count and fixed copy: never a calendar subject, location, attendee count, transcript or any bridge `message`.
 */

import type { CalendarTodayResult } from '../../../../shared/ipc'
import type { QuietPolicy } from '../../../../shared/quiet-mode-settings'
import type { VoiceStateSnapshot } from '../../../../shared/voice/voice-turn'
import {
  activityPillView,
  type ActivityGlyph,
  type ActivityInputs,
  type ActivitySource
} from '../voice/activity-pill-model'

export interface PeekInputs {
  activity: ActivityInputs
  listening: boolean
  degraded: boolean
  voice: VoiceStateSnapshot | null
  /** null is unknown and reads as not quiet. */
  quietPolicy: QuietPolicy | null
  calendar: CalendarTodayResult | null
  now: number
}

export type PeekPrimary =
  | { kind: 'activity'; glyph: ActivityGlyph; source: ActivitySource; key: string }
  | { kind: 'confirm' }
  | { kind: 'listening'; degraded: boolean }
  | { kind: 'next'; startsAt: number; inProgress: boolean }
  | { kind: 'idle' }

export interface PeekView {
  primary: PeekPrimary
  quiet: boolean
  pendingConfirms: number
  /** At most PEEK_LABEL_MAX characters. */
  label: string | null
  /** Identity for the cross-fade: primary kind, glyph and label only. */
  key: string
}

export const PEEK_LABEL_MAX = 12
export const PEEK_SOON_MS = 60 * 60_000
export const PEEK_HORIZON_MS = 12 * 60 * 60_000
const LIVE_GLYPHS: ReadonlySet<ActivityGlyph> = new Set(['listening', 'working', 'speaking'])

export function nextCalendarItem(
  r: CalendarTodayResult | null,
  now: number
): { startsAt: number; inProgress: boolean } | null {
  if (!r?.ok || r.needsConsent || !Array.isArray(r.events)) return null
  let best: { startsAt: number; inProgress: boolean } | null = null
  // Only the timing fields are read; subject, location, join link and attendees never enter the model.
  for (const { start, end, allDay } of r.events) {
    if (allDay) continue
    const startsAt = Date.parse(start)
    const endsAt = Date.parse(end)
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= now) continue
    if (startsAt - now > PEEK_HORIZON_MS) continue
    if (!best || startsAt < best.startsAt) best = { startsAt, inProgress: startsAt <= now }
  }
  return best
}

/**
 * Whether the peek needs a running clock. Any upcoming item counts, not only one inside the soon window: the hook
 * reads this with the clock it already has, so a gate that waits for "soon" never opens while that clock stands still.
 */
export function peekClockRuns(calendar: CalendarTodayResult | null, now: number): boolean {
  return nextCalendarItem(calendar, now) !== null
}

/**
 * The hook's clock reading after a source patch. A calendar reload reads the wall clock, so new events are never
 * judged against a reading left behind when the clock last stopped (overnight, or a day's first item beyond the
 * horizon). Every other patch keeps the reading: the 15 s quiet poll must not become a second clock.
 */
export function peekClockReading(patch: object, reading: number, wall: number): number {
  return 'calendar' in patch ? wall : reading
}

function minutesUntil(startsAt: number, now: number): number {
  return Math.max(1, Math.ceil((startsAt - now) / 60_000))
}

function clock(at: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at)
}

function clip(label: string): string {
  return label.length > PEEK_LABEL_MAX ? `${label.slice(0, PEEK_LABEL_MAX - 1)}…` : label
}

function nextLabel(next: { startsAt: number; inProgress: boolean }, now: number): string {
  if (next.inProgress) return 'Now'
  if (next.startsAt - now <= PEEK_SOON_MS) return `in ${minutesUntil(next.startsAt, now)} min`
  return clip(clock(next.startsAt))
}

function primaryOf(i: PeekInputs, pendingConfirms: number): PeekPrimary {
  const activity = activityPillView(i.activity)
  // A terminal hold (done, failed) belongs to the full pill; the peek only mirrors a live activity.
  if (activity && (activity.holdMs === null || LIVE_GLYPHS.has(activity.glyph))) {
    return { kind: 'activity', glyph: activity.glyph, source: activity.source, key: activity.key }
  }
  if (pendingConfirms > 0) return { kind: 'confirm' }
  if (i.listening) return { kind: 'listening', degraded: i.degraded }
  const next = nextCalendarItem(i.calendar, i.now)
  if (next) return { kind: 'next', ...next }
  return { kind: 'idle' }
}

export function peekView(i: PeekInputs): PeekView {
  const pendingConfirms = i.voice?.state === 'confirming' ? 1 : 0
  const quiet = i.quietPolicy ? Object.values(i.quietPolicy).some((action) => action !== 'allow') : false
  const primary = primaryOf(i, pendingConfirms)
  const label = primary.kind === 'listening' ? 'Listening' : primary.kind === 'next' ? nextLabel(primary, i.now) : null
  const glyph =
    primary.kind === 'activity' ? primary.glyph : primary.kind === 'listening' && primary.degraded ? 'degraded' : ''
  return { primary, quiet, pendingConfirms, label, key: `${primary.kind}:${glyph}:${label ?? ''}` }
}

const ACTIVITY_PHRASE: Record<ActivitySource, string> = {
  dictation: 'Dictating.',
  conversation: 'Conversation on.',
  'spoken-reply': 'Speaking.'
}

export function pendingBadge(count: number): string {
  return count > 9 ? '9+' : String(count)
}

/** The button's full VoiceOver sentence. Glyphs stay aria-hidden; this is the only spoken text. */
export function peekAriaLabel(v: PeekView, now = Date.now(), action: 'show' | 'home' = 'show'): string {
  // The label names what a click does: reveal the bar, or open Home when the Home window is available (G51).
  const parts = [action === 'home' ? 'Open Home.' : 'Show Métis.']
  const p = v.primary
  if (p.kind === 'activity') parts.push(ACTIVITY_PHRASE[p.source])
  else if (p.kind === 'confirm') parts.push('Confirmation waiting.')
  else if (p.kind === 'listening') parts.push(p.degraded ? 'Listening, audio degraded.' : 'Listening.')
  else if (p.kind === 'next') {
    if (p.inProgress) parts.push('Meeting in progress.')
    else if (v.label?.startsWith('in ')) {
      const minutes = Number.parseInt(v.label.slice(3), 10) || minutesUntil(p.startsAt, now)
      parts.push(`Next meeting in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`)
    } else parts.push(`Next meeting at ${v.label ?? clock(p.startsAt)}.`)
  }
  if (v.quiet) parts.push('Quiet mode on.')
  if (v.pendingConfirms > 0 && p.kind !== 'confirm') {
    parts.push(
      `${pendingBadge(v.pendingConfirms)} ${v.pendingConfirms === 1 ? 'confirmation' : 'confirmations'} waiting.`
    )
  }
  return parts.join(' ')
}
