import type { TranscriptLine } from '@shared/transcript-line'
import { isSessionSpeakerLabel, isUnknownSpeakerLabel } from '@shared/speaker-names'
import { sanitizeSpeakerName, speakerLabel } from './transcript-format'

const CLUSTER_LABEL = /^Speaker \d+$/
/** The saved transcript already has every line. Notes keep the first voices, not a second copy of a long meeting. */
const NOTE_LINE_CAP = 12

/** The name a person sees for one line: a detected voice, a known name, or You / Them. */
export function spokenLineName(line: Pick<TranscriptLine, 'speaker' | 'name'>): string {
  const name = sanitizeSpeakerName(line.name)
  if (name && !isSessionSpeakerLabel(name) && !isUnknownSpeakerLabel(name)) return name
  return speakerLabel(line.speaker)
}

/**
 * Who was in the meeting: the role (You, Them) and any detected name. A meeting with no detected
 * voice stays the role list, so older saves do not grow a new field.
 */
export function meetingParticipants(lines: readonly Pick<TranscriptLine, 'speaker' | 'name'>[]): string[] {
  const roles: string[] = []
  const names: string[] = []
  for (const line of lines) {
    const role = speakerLabel(line.speaker)
    if (!roles.includes(role)) roles.push(role)
    const name = sanitizeSpeakerName(line.name)
    if (
      name &&
      !CLUSTER_LABEL.test(name) &&
      !isUnknownSpeakerLabel(name) &&
      name !== role &&
      !names.includes(name) &&
      !roles.includes(name)
    ) {
      names.push(name)
    }
  }
  return [...roles, ...names]
}

/**
 * Notes for a meeting that has no model summary. Each line stays the words that were said, under the
 * voice that said them. Other people's voices are not stored. A meeting with no detected voice returns
 * nothing, so a failed summary stays an empty notes section.
 */
export function localSpeakerNotes(lines: readonly TranscriptLine[]): string {
  const detected = lines.some((line) => {
    const name = sanitizeSpeakerName(line.name)
    return name.length > 0 && !CLUSTER_LABEL.test(name) && !isUnknownSpeakerLabel(name)
  })
  if (!detected) return ''
  const speakers: string[] = []
  const rows: string[] = []
  for (const line of lines) {
    const who = spokenLineName(line)
    if (!speakers.includes(who)) speakers.push(who)
    const text = line.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    rows.push(`- ${who}: ${text}`)
  }
  if (rows.length === 0) return ''
  const shown = rows.slice(0, NOTE_LINE_CAP)
  const rest = rows.length > shown.length ? '\n\nThe full transcript has the rest.' : ''
  return `Who spoke: ${speakers.join(', ')}.\n\n${shown.join('\n')}${rest}`
}
