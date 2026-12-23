// The one date style of the dashboard, in local days. Meeting dates are calendar days ("2026-12-21"), so they are
// read from the string itself: going through Date would move them by the time zone.
import { localDay } from '../../../src/shared/brain-decision-labels'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const YMD = /^(\d{4})-(\d{2})-(\d{2})/

/** "21 Dec", with the year when it is not the current one. '' when there is no readable date. */
export function shortDate(date: string | null | undefined, today: string = localDay()): string {
  const m = YMD.exec(date ?? '')
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined
  if (!m || !month) return ''
  return `${Number(m[3])} ${month}${today.startsWith(m[1]) ? '' : ` ${m[1]}`}`
}

/** Whole days from a meeting day to today; null when there is no readable date. */
export function daysSince(date: string | null | undefined, today: string = localDay()): number | null {
  const m = YMD.exec(date ?? '')
  if (!m) return null
  const from = Date.parse(`${m[0]}T00:00:00Z`)
  if (!Number.isFinite(from)) return null
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - from) / 86_400_000))
}
