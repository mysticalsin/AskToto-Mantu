/** Which calendar event a saved meeting was. */
import type { AgendaMemoryRecord, MeetingExtraction } from '@shared/brain'
import { localDay } from '@shared/brain-decision-labels'
import { coachDay } from '@shared/live-coach/coach-day'
import { normNameKey, tokenize } from './agenda-text'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const MARGIN_MS = HOUR_MS / 4

/** The day of an event as the person's calendar shows it. A whole-day event starts at midnight, but the calendar does not
 *  say in which time zone: thirteen hours later it is that same day in UTC for every zone from Hawaii to New Zealand. */
export function eventDay(ev: { startMs: number; allDay?: boolean }): string {
  if (!ev.allDay) return localDay(new Date(ev.startMs))
  return new Date(ev.startMs + 13 * HOUR_MS).toISOString().slice(0, 10)
}

/** Whether a link to a meeting of this day can be right. The day comes from the file's name, written in the time zone the
 *  person was in then, so two days are allowed. */
export function nearEvent(rec: AgendaMemoryRecord, day: string): boolean {
  const noon = Date.parse(`${day}T12:00:00`)
  return !Number.isFinite(noon) || (noon >= rec.startMs - 2 * DAY_MS && noon <= rec.endMs + 2 * DAY_MS)
}

/** Whether a meeting can have been this event. When the moment it began is known: during the event or within a quarter of
 *  an hour of it, so that an unplanned call with the same people is not taken for it. When only the day is known, and for
 *  a whole-day event: on one of its days. */
function canBe(rec: AgendaMemoryRecord, date: string): boolean {
  const day = coachDay(date)
  if (day !== date && !rec.allDay) {
    const at = Date.parse(date)
    return at >= rec.startMs - MARGIN_MS && at <= rec.endMs + MARGIN_MS
  }
  const last = eventDay(rec.allDay ? { startMs: rec.endMs - DAY_MS, allDay: true } : { startMs: rec.endMs })
  return day >= rec.date && day <= last
}

function scoreExtractionMatch(rec: AgendaMemoryRecord, x: MeetingExtraction): number {
  if (!canBe(rec, x.date ?? '')) return 0
  let score = 3
  let titleHits = 0
  let attendeeHits = 0
  const xTitle = normNameKey(x.title24 || x.source_file || '')
  const rTitle = normNameKey(rec.subject)
  const exactTitle = Boolean(xTitle && rTitle && xTitle === rTitle)
  if (exactTitle) score += 6
  const xTitleTokens = new Set(tokenize(x.title24 || x.source_file || ''))
  const rTitleTokens = tokenize(rec.subject)
  for (const tok of rTitleTokens) {
    if (xTitleTokens.has(tok)) {
      score += 3
      titleHits += 1
    }
  }
  const recPeople = new Set(
    rec.attendees
      .flatMap((a) => [a.name ? normNameKey(a.name) : '', ...(a.name ? tokenize(a.name) : [])])
      .filter(Boolean)
  )
  for (const p of x.people ?? []) {
    const nk = normNameKey(p.name)
    if (nk && recPeople.has(nk)) {
      score += 4
      attendeeHits += 1
    } else {
      for (const tok of tokenize(p.name)) {
        if (recPeople.has(tok)) {
          score += 2
          attendeeHits += 1
          break
        }
      }
    }
  }
  if (x.account?.name) {
    const acc = normNameKey(x.account.name)
    if (rec.orgs.some((o) => normNameKey(o) === acc)) score += 3
  }
  // Prevent false cross-links between unrelated same-day meetings sharing 1 generic title word:
  // require either attendee overlap, an exact normalized title match, or >= 2 distinct shared title tokens.
  if (attendeeHits === 0 && !exactTitle && titleHits < 2) return 0
  return score
}

/** Where the event that this meeting was stands in the list, or -1. Of two that fit alike, the one it began nearest to. */
export function eventOf(records: readonly AgendaMemoryRecord[], x: MeetingExtraction): number {
  const began = Date.parse(x.date ?? '')
  let best = -1
  let bestScore = 0
  records.forEach((rec, i) => {
    const score = scoreExtractionMatch(rec, x)
    if (score < 6 || score < bestScore) return
    if (score === bestScore && Math.abs(rec.startMs - began) >= Math.abs(records[best].startMs - began)) return
    best = i
    bestScore = score
  })
  return best
}
