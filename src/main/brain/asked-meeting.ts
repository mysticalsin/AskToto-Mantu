import { slugInText, tokenString } from './name-in-text'

/** How a typed question names a saved meeting: by its title, or by a week or a date. English and French. */

/** Local days, both ends included, as YYYY-MM-DD. */
export interface AskedDays {
  from: string
  to: string
}

const MONTHS = [
  'jan(?:uary|vier)?',
  'feb(?:ruary)?|fevr(?:ier)?',
  'mar(?:ch|s)?',
  'apr(?:il)?|avr(?:il)?',
  'may|mai',
  'june?|juin',
  'july?|juil(?:let)?',
  'aug(?:ust)?|aout',
  'sep(?:t(?:ember|embre)?)?',
  'oct(?:ober|obre)?',
  'nov(?:ember|embre)?',
  'dec(?:ember|embre)?'
]
const MONTH = `(${MONTHS.join('|')})`
const MONTH_THEN_DAY = new RegExp(String.raw`\b${MONTH}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?`)
const DAY_THEN_MONTH = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th|er)?\s+(?:of\s+)?${MONTH}\b\.?(?:\s+(\d{4}))?`)
const WEEKDAYS = [
  'sunday|dimanche',
  'monday|lundi',
  'tuesday|mardi',
  'wednesday|mercredi',
  'thursday|jeudi',
  'friday|vendredi',
  'saturday|samedi'
]

const dayOf = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const shifted = (d: Date, days: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days)
const one = (d: Date): AskedDays => ({ from: dayOf(d), to: dayOf(d) })

/** A date without a year is the latest one that is not in the future. A day no month has is no date. */
function calendarDay(now: Date, month: number, day: number, year?: string): AskedDays | null {
  let d = new Date(year ? Number(year) : now.getFullYear(), month, day)
  if (!year && d > now) d = new Date(d.getFullYear() - 1, month, day)
  return d.getMonth() === month && d.getDate() === day ? one(d) : null
}

const monthIndex = (word: string): number => MONTHS.findIndex((m) => new RegExp(`^(?:${m})$`).test(word))

/** `words` are lower case with their accents removed. */
export function askedDays(words: string, now: Date): AskedDays | null {
  const iso = words.match(/\b(\d{4})-(\d{2})-(\d{2})\b/)
  if (iso) return calendarDay(now, Number(iso[2]) - 1, Number(iso[3]), iso[1])
  const first = words.match(DAY_THEN_MONTH)
  if (first) return calendarDay(now, monthIndex(first[2]!), Number(first[1]), first[3])
  const then = words.match(MONTH_THEN_DAY)
  if (then) return calendarDay(now, monthIndex(then[1]!), Number(then[2]), then[3])
  // Weeks start on Monday.
  const monday = shifted(now, -((now.getDay() + 6) % 7))
  if (/\blast\s+week\b|\bsemaine\s+(?:derniere|passee)\b/.test(words))
    return { from: dayOf(shifted(monday, -7)), to: dayOf(shifted(monday, -1)) }
  if (/\bthis\s+week\b|\bcette\s+semaine\b/.test(words)) return { from: dayOf(monday), to: dayOf(now) }
  for (const [weekday, names] of WEEKDAYS.entries()) {
    const named = words.match(new RegExp(String.raw`\b(last\s+|next\s+)?(?:${names})(\s+(?:dernier|prochain))?\b`))
    if (!named) continue
    const [, before, after] = named
    if (before?.startsWith('next') || after?.endsWith('prochain')) return null
    const back = (now.getDay() - weekday + 7) % 7
    return one(shifted(now, -(back === 0 && (before || after) ? 7 : back)))
  }
  return null
}

/** Words that say the question is about what happened. Without one, or a day, no stored meeting is opened to compare. */
const ABOUT_A_MEETING =
  /\b(?:decid\w*|decision\w*|agree\w*|said|say|discuss\w*|talk\w*|recap\w*|summar\w*|sum up|notes?|actions?|next steps?|open questions?|follow[- ]?ups?|happen\w*|came|come out|promis\w*|owes?|outcomes?|minutes|meetings?|calls?|syncs?|reunions?|appels?|rencontres?|decide\w*|convenu\w*|dit|discute\w*|resume\w*|compte rendu|points?|retenu\w*)\b/

export const asksWhatHappened = (words: string): boolean => ABOUT_A_MEETING.test(words)

/**
 * A day alone names a meeting only when the words look back: "propose a call on Tuesday" is one still to come, and no
 * stored notes belong in it.
 */
const LOOKS_BACK =
  /\b(?:did|was|were|had|decided|decisions?|agreed|said|discussed|talked|happened|came (?:up|out)|went|promised|recap\w*|summar\w*|sum up|notes?|minutes|outcomes?|action items?|next steps?|open questions?|decidee?s?|convenu\w*|dit|discutee?s?|parle|resume\w*|compte rendu|retenu\w*|s'est|a-t-on|avons[- ]nous|ont[- ]ils)\b/

export const looksBack = (words: string): boolean => LOOKS_BACK.test(words)

/** A title made only of these names no meeting by itself. */
const GENERIC = new Set(
  (
    'meeting meetings call calls sync weekly daily monthly review follow up followup catch catchup team standup stand ' +
    'check in one on internal general sales client project status update the a of and reunion reunions appel point ' +
    'hebdo hebdomadaire mensuel mensuelle suivi revue equipe de du la le d l 1'
  ).split(' ')
)

/** Do the words of a meeting's title stand together in the question? */
export function titleInQuestion(title: string, words: string): boolean {
  const tokens = tokenString(title).trim().split(' ')
  return !tokens.every((word) => GENERIC.has(word)) && slugInText(tokens.join('-'), tokenString(words))
}
