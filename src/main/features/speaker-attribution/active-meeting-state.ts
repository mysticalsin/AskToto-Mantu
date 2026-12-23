/**
 * Pure in-memory state for the active calendar meeting's attendees and operator identity.
 * Kept free of auth/calendar/logger imports so speaker-id.ts can read 1-on-1 attendee state
 * without pulling Electron auth or logger side effects into unit tests.
 */
import { cleanRosterDisplayName } from '@shared/speaker-attribution/roster-names'
import { isReservedSpeakerName } from '@shared/speaker-names'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import {
  clearRecordingInvites,
  hasRecordingInvite,
  recordingInvite,
  recordingMeetingStart
} from '../../recording-invite'

export interface ActiveMeetingAttendeesSnapshot {
  operatorName: string | null
  attendees: string[]
  /** Set only for a recording whose call window showed the invited meeting. */
  callMatched?: boolean
}

export const RESOURCE_NAME_RE =
  /\b(?:conf(?:erence)?\s*room|meeting\s*room|board\s*room|zoom\s*room|teams\s*room|notetaker|note\s*taker|recorder|meeting\s*bot|calendar\s*resource)\b/i

let activeContext: ActiveMeetingAttendeesSnapshot = { operatorName: null, attendees: [] }

/** Strip trailing qualifiers like "(External)", "(Company)", "[Guest]" and flip "Last, First" -> "First Last". */
export function normalizeAttendeeDisplayName(raw: string): string | null {
  let text = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text || text.includes('@')) return null
  text = text
    .replace(/(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+\s*$/g, '')
    .replace(/\s+-\s+(?:external|guest|externe|invit[ée])\s*$/i, '')
    .trim()
  if (!text) return null
  if (RESOURCE_NAME_RE.test(text)) return null
  const commaParts = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (commaParts.length === 2 && commaParts[0] && commaParts[1]) {
    text = `${commaParts[1]} ${commaParts[0]}`
  }
  const cleaned = cleanRosterDisplayName(text)
  if (!cleaned) return null
  if (isAnonymousSpeakerName(cleaned) || isReservedSpeakerName(cleaned)) return null
  if (RESOURCE_NAME_RE.test(cleaned)) return null
  return cleaned
}

export function setActiveMeetingContext(context: ActiveMeetingAttendeesSnapshot): void {
  const operatorName =
    typeof context.operatorName === 'string' && context.operatorName.trim() ? context.operatorName.trim() : null
  const attendees: string[] = []
  const seen = new Set<string>()
  for (const item of context.attendees) {
    const cleaned = typeof item === 'string' ? normalizeAttendeeDisplayName(item) : null
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    attendees.push(cleaned)
  }
  activeContext = { operatorName, attendees }
}

/** The invite of that recording, for work that follows it (speaker naming). Never another recording's. */
export function recordingContext(startedAt: number): ActiveMeetingAttendeesSnapshot {
  const invite = recordingInvite(startedAt)
  return {
    operatorName: invite?.operatorName ?? null,
    attendees: [...(invite?.attendees ?? [])],
    callMatched: invite?.callMatched === true
  }
}

/** The live invitees, or nobody once the running recording's call window ruled the invite out. */
function liveAttendees(): string[] {
  const meeting = recordingMeetingStart()
  if (meeting !== null && hasRecordingInvite(meeting) && !recordingInvite(meeting)) return []
  return activeContext.attendees
}

export function getActiveMeetingContext(): ActiveMeetingAttendeesSnapshot {
  return {
    operatorName: activeContext.operatorName,
    attendees: [...liveAttendees()]
  }
}

export function clearActiveMeetingState(): void {
  activeContext = { operatorName: null, attendees: [] }
}

/** The owner left or erased their data: the live people and every recording's invite go. */
export function forgetMeetingPeople(): void {
  clearRecordingInvites()
  clearActiveMeetingState()
}

/**
 * The sole invitee of a 1-on-1, only while the recording's call window shows that meeting: an invite alone does not
 * say who is on the line.
 */
export function activeSingleAttendeeName(): string | null {
  const meeting = recordingMeetingStart()
  if (meeting === null || !recordingInvite(meeting)?.callMatched) return null
  return activeContext.attendees.length === 1 ? (activeContext.attendees[0] ?? null) : null
}

/**
 * 1-on-1 live cluster fallback: resolves `Speaker 1` to the sole human attendee ONLY while the
 * loopback session has at most one distinct voice cluster. The moment a second distinct voice
 * cluster appears (`clusterCount > 1`), this returns null so multi-person calls never misattribute.
 */
export function resolveSingleAttendeeForLiveCluster(clusterLabel: string, clusterCount: number): string | null {
  if (clusterCount > 1) return null
  if (clusterLabel.trim() !== 'Speaker 1') return null
  return activeSingleAttendeeName()
}

/** Merge live Teams roster names with active Outlook invitation attendees without duplicates. */
export function mergeRosterWithActiveAttendees(roster: readonly string[]): string[] {
  const attendees = liveAttendees()
  if (attendees.length === 0) return [...roster]
  if (roster.length === 0) return [...attendees]
  return [...new Set([...roster, ...attendees])]
}
