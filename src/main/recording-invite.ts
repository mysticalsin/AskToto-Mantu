/**
 * What each recording was booked as: the calendar title and invitees chosen when listening started, keyed by the
 * recording's start time. It sits outside features so the calendar read that chooses and the save that writes it can
 * both reach it. Nothing else inherits it: an import or a pulled transcript has no entry.
 */
export { onRecordingEnded, recordingMeetingStart } from './features/live-coach/recording-session'

export interface RecordingInvite {
  operatorName: string | null
  attendees: string[]
  subject: string | null
}

const INVITE_CAP = 50
const invites = new Map<number, RecordingInvite>()
let epoch = 0

/** Moves each time everything is forgotten, so a calendar answer asked for before then is not kept. */
export function recordingInviteEpoch(): number {
  return epoch
}

/** Sign-out, account change and "Delete all": nobody's names stay in memory. */
export function clearRecordingInvites(): void {
  epoch += 1
  invites.clear()
}

/** The first choice wins: a meeting that overruns keeps its own title and invitees. */
export function pinRecordingInvite(startedAt: number, invite: RecordingInvite): void {
  if (invites.has(startedAt)) return
  const subject = (invite.subject ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  invites.set(startedAt, {
    operatorName: invite.operatorName,
    attendees: [...invite.attendees],
    subject: subject && !/^\(no subject\)$/i.test(subject) ? subject.slice(0, 120) : null
  })
  while (invites.size > INVITE_CAP) invites.delete(invites.keys().next().value!)
}

export function recordingInvite(startedAt: number): RecordingInvite | null {
  return invites.get(startedAt) ?? null
}
