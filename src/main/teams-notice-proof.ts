/**
 * Which calendar meeting the running call is shown to be, from window titles. The notice is written in the person's
 * name, so a meeting merely being on the calendar proves nothing: many recordings are calls nobody scheduled.
 */
import { hasActiveCallWindow } from './features/meetings/smart-auto-stop-controller'
import type { TeamsMeeting } from './teams-notice-calendar'

/** Subjects too plain to tell one call from another. */
const PLAIN_SUBJECTS = new Set(['meeting', 'call', 'sync', 'chat', 'calendar', 'réunion', 'appel', '(no subject)'])
const NAMED_CALL = /^(?:call with|meeting with|appel avec|réunion avec) /

const normalize = (raw: string): string => raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/** A Teams window named for the meeting itself. "Chat | subject | ..." is only its chat being read. */
function showsSubject(title: string, subject: string): boolean {
  const bare = title.replace(/^\(\d+\) /, '').replace(/^(?:meeting compact view|vue compacte de la réunion) \| /, '')
  return bare.startsWith(`${subject} |`) && bare.includes('teams')
}

/** The one meeting a window shows, with no window of another call open beside it. Otherwise null. */
export function meetingShownByCall(titles: readonly string[], meetings: readonly TeamsMeeting[]): TeamsMeeting | null {
  const open = titles.map(normalize)
  const shown = meetings.filter((meeting) => {
    const subject = normalize(meeting.subject)
    return subject.length >= 4 && !PLAIN_SUBJECTS.has(subject) && open.some((title) => showsSubject(title, subject))
  })
  if (shown.length !== 1) return null
  const subject = normalize(shown[0].subject)
  // Beside the idle main window, a second named Teams window may be the call actually running (a one to one call
  // is titled with the other person's name), so it counts as another call.
  const otherCall = open.some((title) => {
    if (showsSubject(title, subject)) return false
    return NAMED_CALL.test(title) || hasActiveCallWindow(['Microsoft Teams', title.replace(/^\(\d+\) /, '')])
  })
  return otherCall ? null : shown[0]
}
