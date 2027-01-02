import type { SaveMeeting, Settings } from '@shared/ipc'
import { refuseIfDemoTagged } from '@shared/demo-guard'
import { isSummaryOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { meetingDurationMinutes } from '@shared/meeting-duration'
import { recapStatusValidationError } from '@shared/recap-status'
import { recordingInvite } from '../../recording-invite'
import { parseRecapMarkdown } from '../../transcripts-recap'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { meetingMarksFor, meetingNotesFor } from './meeting-marks-store'
import { speechRouteFor } from './speech-route-store'
import { renderMeetingTranscriptAsync } from './meeting-speech'
import { titleTakenFromSpeech } from './recap-title'
import { refuseReservedSpeechProse } from './speech-provenance'
import { participantsFromLines } from './transcript-format'
import { generatedNotes, micNamed } from './recap-task-owners'
import { cleanTitle } from './transcript-document-format'
import { cutText } from './transcript-format'

function mergeInvitedParticipants(lineParticipants: readonly string[], invitedAttendees: readonly string[]): string[] {
  if (lineParticipants.length === 0 || invitedAttendees.length === 0) return [...lineParticipants]
  const out = [...lineParticipants]
  const existingNames = new Set<string>()
  for (const label of lineParticipants) {
    existingNames.add(label.trim().toLowerCase())
    const paren = /\(([^)]+)\)/.exec(label)
    if (paren?.[1]) existingNames.add(paren[1].trim().toLowerCase())
  }
  for (const raw of invitedAttendees) {
    const oneLine = raw
      .replace(/[,[\]\r\n\x00-\x1f\u0085\u2028\u2029]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const cleaned = cutText(oneLine, 80)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (existingNames.has(key)) continue
    existingNames.add(key)
    out.push(cleaned)
  }
  return out
}

function usableMeetingTitle(raw: string | null | undefined): string {
  const cleaned = cleanTitle(raw || '')
  if (!cleaned) return ''
  // Reject 1-2 character ASR/stream glitches like "W" or "Ok" so they never replace a real meeting title.
  return (cleaned.match(/\p{L}/gu) ?? []).length >= 3 ? cleaned : ''
}

/** Everything saveMeeting and rewriteSavedMeeting share: validate the payload, then build the document. */
export async function composeSavedMeeting(
  settings: Settings,
  m: SaveMeeting,
  invitedAttendees?: readonly string[],
  invitedSubject?: string | null
): Promise<{ started: number; title: string; durMin: number; document: string }> {
  const statusError = recapStatusValidationError(m.recap, m.recapStatus)
  if (statusError) throw new Error(statusError)
  // MQA-278 — refuses Act 2 onboarding-demo-tagged data before touching disk. See @shared/demo-guard.
  refuseIfDemoTagged('saveMeeting', m.title, m.mode)

  // Guard against non-finite/out-of-range values (e.g. Infinity), not just falsy ones: Date's valid
  // range is +/-8.64e15ms from epoch, and anything outside it throws RangeError from toISOString()
  // below with no surrounding try/catch, losing the whole meeting.
  const started =
    m.startedAt && Number.isFinite(m.startedAt) && Math.abs(m.startedAt) <= 8.64e15 ? m.startedAt : Date.now()
  const heuristicTitle = usableMeetingTitle(m.title)
  // Only the invite this very recording was booked as: an import or a pulled transcript has none.
  const invite = recordingInvite(m.startedAt)
  const outlookTitle = usableMeetingTitle(invitedSubject === undefined ? invite?.subject : invitedSubject)

  // Main is the single source of truth for the final title: prefer a valid recap "## Title", then
  // the active Outlook invitation subject, then a substantive transcript heuristic, then `${mode} meeting`.
  const recapParsed = m.recap ? parseRecapMarkdown(m.recap) : null
  const title = usableMeetingTitle(recapParsed?.title24) || outlookTitle || heuristicTitle || `${m.mode} meeting`
  const tags = recapParsed?.tags || []
  refuseReservedSpeechProse(title, m.mode, ...tags)

  const durMin = meetingDurationMinutes(m)
  const lineParticipants = participantsFromLines(m.lines)
  const participants = mergeInvitedParticipants(lineParticipants, invitedAttendees ?? invite?.attendees ?? [])

  // Enterprise-live SUMMARY_ONLY: omit fresh Full transcript section. Never rewrite/delete older files.
  const summaryOnly = isSummaryOnlyProfile(resolveEnterpriseLiveProfile(settings.enterpriseLive ?? settings))
  const transcript = summaryOnly ? '' : await renderMeetingTranscriptAsync(m.lines)

  const notes = m.recapStatus ? generatedNotes(m.recap, micNamed(m.lines, settings.profile?.name)) : null
  const document = buildMeetingSaveDocument({
    meeting: notes ? { ...m, recap: notes.recap } : m,
    // A summary-only meeting keeps no transcript, so its voices are never named afterwards.
    taskLines: summaryOnly ? null : notes?.taskLines,
    title,
    titleFromSpeech: !recapParsed?.title24 && !outlookTitle && titleTakenFromSpeech(title, m.mode, m.lines),
    mode: cleanTitle(m.mode),
    started,
    durationMin: durMin,
    participants,
    tags,
    summaryOnly,
    transcript,
    speechRoute: speechRouteFor(started),
    calendarEvent: invite?.event?.id,
    marks: meetingMarksFor(started),
    notes: meetingNotesFor(started)
  })
  return { started, title, durMin, document }
}
