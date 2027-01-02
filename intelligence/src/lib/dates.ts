// The one date style of the dashboard, in local days. A calendar day ("2026-12-21") is read from the string itself:
// going through Date would move it by the time zone. A full timestamp is turned into the person's own day first.
import { localDay } from '../../../src/shared/brain-decision-labels'
import { UNCONFIRMED } from '../../../src/shared/unconfirmed'
import { dueDate } from './spokenDue'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const YMD = /^(\d{4})-(\d{2})-(\d{2})/

/** The local day of a stored date: a UTC day would be one off in the evening. */
export function dayOf(value: string | null | undefined): string {
  const text = value ?? ''
  return text.length > 10 && Number.isFinite(Date.parse(text)) ? localDay(new Date(text)) : text.slice(0, 10)
}

/** "21 Dec", with the year when it is not the current one. '' when there is no readable date. */
export function shortDate(date: string | null | undefined, today: string = localDay()): string {
  const m = YMD.exec(dayOf(date))
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined
  if (!m || !month) return ''
  return `${Number(m[3])} ${month}${today.startsWith(m[1]) ? '' : ` ${m[1]}`}`
}

/** Whole days from a meeting day to today; null when there is no readable date. */
export function daysSince(date: string | null | undefined, today: string = localDay()): number | null {
  const m = YMD.exec(dayOf(date))
  if (!m) return null
  const from = Date.parse(`${m[0]}T00:00:00Z`)
  if (!Number.isFinite(from)) return null
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - from) / 86_400_000))
}

/** A promise's timing: the words as said, then the date they mean when there is only one. */
export function dueText(said: string, meetingDate: string, today: string = localDay(), promise = ''): string {
  if (!said.trim()) return ''
  // A promise a later line disputes keeps its words and gets no firm date.
  const due = promise.includes(UNCONFIRMED) ? '' : dueDate(said, meetingDate)
  const when = due && `${due < today ? 'was due' : 'due'} ${shortDate(due, today)}`
  // A stored calendar date was not "said" that way: show it in the one date style.
  return due === said.trim() ? when : [`said "${said.trim()}"`, when].filter(Boolean).join(', ')
}
