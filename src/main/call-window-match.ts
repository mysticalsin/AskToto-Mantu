/**
 * Whether the call windows seen during a recording show the meeting it was booked on. Only formats that name the call
 * count against it: a Teams chat window looks like a meeting window, so an unmatched one says nothing.
 */
export type CallWindowVerdict = 'matched' | 'other' | 'unknown'

/** A subject this plain is in too many window titles to mean anything. */
const PLAIN_SUBJECTS = new Set(['meeting', 'call', 'sync', 'chat', 'calendar', 'microsoft teams', 'zoom meeting'])
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/
const NAMED_TEAMS_CALL = /^(?:call with|meeting with|appel avec|réunion avec) (.+?) \|.*teams/
const NAMED_MEET = /^meet [-\u2013\u2014] (.+?)(?: [-\u2013\u2014] .*)?$/

const normalize = (raw: string): string => raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const framed = (raw: string): string =>
  `|${normalize(raw)
    .split(/ *\| *| [-\u2013\u2014] /)
    .join('|')}|`

export function judgeCallWindows(
  titles: Iterable<string>,
  subject: string | null,
  attendees: readonly string[]
): CallWindowVerdict {
  if (!subject) return 'unknown'
  const wanted = normalize(subject)
  const usable = wanted.length >= 4 && !PLAIN_SUBJECTS.has(wanted)
  const people = attendees.map(normalize)
  let other = false
  for (const raw of titles) {
    if (usable && framed(raw).includes(framed(subject))) return 'matched'
    const title = normalize(raw)
    const teams = NAMED_TEAMS_CALL.exec(title)?.[1]
    if (teams && teams !== wanted && !people.some((person) => person.includes(teams) || teams.includes(person))) {
      other = true
    }
    const meet = NAMED_MEET.exec(title)?.[1]
    if (meet && !MEET_CODE.test(meet) && meet !== wanted) other = true
  }
  return other ? 'other' : 'unknown'
}
