/**
 * The calendar day behind timing words as they were said ("by Friday", "avant fin janvier"), counted from the day
 * of the MEETING. Fixed rules, no model. A date is given only when the whole phrase has one reading; anything else
 * keeps just the words.
 */
import { localDay } from '../../../src/shared/brain-decision-labels'

/** How far ahead a month or a date said without a year can plausibly lie. Further is more likely the past. */
const MONTHS_AHEAD = 6

const WEEKDAYS: Record<string, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 0,
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
  dimanche: 0
}
const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  janvier: 1,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  decembre: 12
}
const WEEKDAY = `(${Object.keys(WEEKDAYS).join('|')})`
const MONTH = `(${Object.keys(MONTHS).join('|')})`

/** Words that only say "no later than": they change nothing about which day is meant. */
const LEAD = /^(?:by|before|on|until|due|for|no later than|at the latest|d'ici(?: a)?|avant|pour|au plus tard|a)\s+/
/** A time of day within the date. */
const TAIL =
  /\s+(?:morning|afternoon|evening|eod|end of (?:the )?day|at noon|cob|at the latest|matin|apres-midi|soir|(?:en )?fin de journee|au plus tard)$/

const utc = (year: number, month: number, day: number): Date => new Date(Date.UTC(year, month - 1, day))
const iso = (date: Date): string => date.toISOString().slice(0, 10)
const addDays = (date: Date, n: number): string => iso(new Date(date.getTime() + n * 86_400_000))
/** Day 0 of the following month. */
const monthEnd = (year: number, month: number): string => iso(utc(year, month + 1, 0))

function normalise(said: string): string {
  let text = said
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u2019\u2018]/g, "'")
    .replace(/[.,;!?"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  for (let before = ''; before !== text; ) {
    before = text
    text = text.replace(LEAD, '').replace(TAIL, '')
  }
  return text
}

/** The year of a month said without one, or null when it is so far ahead that the past may be meant. */
function yearOf(month: number, met: Date): number | null {
  const ahead = (month - (met.getUTCMonth() + 1) + 12) % 12
  if (ahead > MONTHS_AHEAD) return null
  return met.getUTCFullYear() + (month < met.getUTCMonth() + 1 ? 1 : 0)
}

function weekday(name: string, qualifier: 'next' | 'this' | '', met: Date): string {
  const wanted = WEEKDAYS[name]!
  const ahead = (wanted - met.getUTCDay() + 7) % 7
  // Weeks run Monday to Sunday: is that day still to come in the meeting's own week?
  const thisWeek = ((wanted + 6) % 7) - ((met.getUTCDay() + 6) % 7)
  if (qualifier === 'next') {
    if (ahead === 0) return addDays(met, 7)
    // "next Friday" on a Wednesday can mean in two days or in nine; on a Friday "next Monday" cannot.
    return thisWeek < 0 ? addDays(met, ahead) : ''
  }
  // "by Friday" said on a Friday can mean today or in a week.
  if (ahead === 0 || (qualifier === 'this' && thisWeek < 0)) return ''
  return addDays(met, ahead)
}

function calendarDay(
  day: number,
  month: number,
  year: string | undefined,
  dayName: string | undefined,
  met: Date
): string {
  const y = year ? Number(year) : yearOf(month, met)
  if (y === null) return ''
  const date = utc(y, month, day)
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return ''
  // Earlier in the meeting's own month: a year later or a slip, not certain either way.
  if (!year && date < met) return ''
  if (dayName && date.getUTCDay() !== WEEKDAYS[dayName]) return ''
  return iso(date)
}

type Rule = [RegExp, (m: RegExpExecArray, met: Date) => string]

const rule = (pattern: string, read: Rule[1]): Rule => [new RegExp(`^(?:${pattern})$`), read]

const RULES: Rule[] = [
  rule("today|tonight|eod|end of (?:the )?day|aujourd'hui|ce soir|(?:la )?fin de (?:la )?journee", (_m, met) =>
    iso(met)
  ),
  rule('tomorrow|demain', (_m, met) => addDays(met, 1)),
  rule('(?:the )?day after tomorrow|apres-demain', (_m, met) => addDays(met, 2)),
  rule(`(next |this |ce )?${WEEKDAY}`, (m, met) => weekday(m[2]!, m[1] === 'next ' ? 'next' : m[1] ? 'this' : '', met)),
  rule(`${WEEKDAY} prochain`, (m, met) => weekday(m[1]!, 'next', met)),
  rule(
    '(?:the )?end of (?:the |this )?month|month(?: |-)end|(?:la )?fin (?:du|de ce) mois|(?:a la )?fin du mois',
    (_m, met) => monthEnd(met.getUTCFullYear(), met.getUTCMonth() + 1)
  ),
  rule('(?:the )?end of next month|(?:a )?(?:la )?fin du mois prochain', (_m, met) =>
    monthEnd(met.getUTCFullYear(), met.getUTCMonth() + 2)
  ),
  rule("(?:the )?end of (?:the |this )?year|year(?: |-)end|(?:la )?fin (?:de l'|d')annee", (_m, met) =>
    monthEnd(met.getUTCFullYear(), 12)
  ),
  rule(`(?:(?:the )?end of|(?:a )?(?:la )?fin(?: de| d')?) ?${MONTH}(?: (\\d{4}))?`, (m, met) => {
    const month = MONTHS[m[1]!]!
    const year = m[2] ? Number(m[2]) : yearOf(month, met)
    return year === null ? '' : monthEnd(year, month)
  }),
  rule(`(?:${WEEKDAY} )?${MONTH} (\\d{1,2})(?:st|nd|rd|th)?(?: (\\d{4}))?`, (m, met) =>
    calendarDay(Number(m[3]), MONTHS[m[2]!]!, m[4], m[1], met)
  ),
  rule(`(?:${WEEKDAY} )?(?:the |le )?(\\d{1,2})(?:st|nd|rd|th|er)? (?:of )?${MONTH}(?: (\\d{4}))?`, (m, met) =>
    calendarDay(Number(m[2]), MONTHS[m[3]!]!, m[4], m[1], met)
  ),
  // A day of the month needs "the 15th" or "le 15": a bare number is not a date.
  rule('the (\\d{1,2})(?:st|nd|rd|th)|le (\\d{1,2})(?:er)?', (m, met) => {
    const day = Number(m[1] ?? m[2])
    if (day === met.getUTCDate() || day < 1 || day > 31) return ''
    const date = utc(met.getUTCFullYear(), met.getUTCMonth() + (day > met.getUTCDate() ? 1 : 2), day)
    return date.getUTCDate() === day ? iso(date) : ''
  }),
  rule('(?:within|in|dans|sous) (\\d{1,3}) (?:days?|jours?)', (m, met) => addDays(met, Number(m[1])))
]

/** '' when the words hold no certain date. `meetingDate` is the meeting's day or timestamp. */
export function dueDate(said: string, meetingDate: string): string {
  const exact = said.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(exact)) return Number.isFinite(Date.parse(exact)) ? exact : ''
  const stamp = Date.parse(meetingDate)
  if (!/^\d{4}-\d{2}-\d{2}/.test(meetingDate) || !Number.isFinite(stamp)) return ''
  const day = meetingDate.length > 10 ? localDay(new Date(stamp)) : meetingDate
  const met = new Date(`${day}T00:00:00Z`)
  const text = normalise(said)
  for (const [pattern, read] of RULES) {
    const match = pattern.exec(text)
    if (match) return read(match, met)
  }
  return ''
}
