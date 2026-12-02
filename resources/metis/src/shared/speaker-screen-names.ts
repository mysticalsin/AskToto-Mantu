/**
 * Names read off a meeting tile. Roster and known people fix spelling.
 * A name that was not read, not on the roster, and not already known is never created.
 */
import { canonicalRosterName, cleanRosterDisplayName } from './speaker-attribution/roster-names'
import {
  isOverlapSpeakerLabel,
  isReservedSpeakerName,
  isSessionSpeakerLabel,
  isSpeakerSeparationNotice,
  isUnknownSpeakerLabel
} from './speaker-names'

/** A label that is not a person: Speaker N, Speaker A, You, Them, or a separation notice. */
export function isAnonymousSpeakerName(name: string | undefined | null): boolean {
  if (!name?.trim()) return true
  if (isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name)) return true
  if (isSpeakerSeparationNotice(name)) return true
  const lower = name.trim().toLowerCase()
  return (
    lower === 'you' ||
    lower === 'them' ||
    lower === 'me' ||
    lower === 'unknown' ||
    lower === 'speaker' ||
    lower === 'participant' ||
    lower === 'other'
  )
}

/**
 * Spelling to keep for an OCR label. Roster wins, then known people, then the cleaned
 * on-screen text when it is a full name. One ambiguous roster hit returns nothing.
 */
export function canonicalSpokenName(
  observed: string,
  roster: readonly string[],
  people: readonly string[]
): string | null {
  const fromRoster = canonicalRosterName(observed, roster)
  if (fromRoster && !isAnonymousSpeakerName(fromRoster)) return fromRoster
  const fromPeople = canonicalRosterName(observed, people)
  if (fromPeople && !isAnonymousSpeakerName(fromPeople)) return fromPeople
  const cleaned = cleanRosterDisplayName(observed)
  if (!cleaned || isAnonymousSpeakerName(cleaned) || isReservedSpeakerName(cleaned)) return null
  if (canonicalRosterName(cleaned, [cleaned]) === null) return null
  if (cleaned.split(' ').length < 2) return null
  return cleaned
}

/** A name the user clicked or the mic profile may keep. Chrome and session labels are refused. */
export function acceptSpeakerCorrection(raw: string): string | null {
  const cleaned = cleanRosterDisplayName(raw)
  if (!cleaned || isAnonymousSpeakerName(cleaned) || isReservedSpeakerName(cleaned)) return null
  if (canonicalRosterName(cleaned, [cleaned]) === null) return null
  return cleaned
}

/** Speaker A, Speaker B, ... then Speaker 27 once the alphabet is used. */
export function anonymousSpeakerLabel(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  if (index >= 0 && index < letters.length) return `Speaker ${letters[index]}`
  const n = Number.isFinite(index) && index >= letters.length ? Math.floor(index) + 1 : 1
  return `Speaker ${n}`
}

/** Other real names already on the transcript. One click picks one. Anonymous labels are not choices. */
export function speakerChoices(labels: readonly string[], current: string): string[] {
  const skip = current.trim().toLowerCase()
  const out: string[] = []
  for (const label of labels) {
    const name = label.trim()
    if (!name || name.toLowerCase() === skip || isAnonymousSpeakerName(name)) continue
    if (out.some((item) => item.toLowerCase() === name.toLowerCase())) continue
    out.push(name)
    if (out.length >= 4) break
  }
  return out
}

/** Person names for Mantu Intelligence. Role labels and Speaker A/N stay out. */
export function meetingPeople(names: readonly string[]): string[] {
  const out: string[] = []
  for (const name of names) {
    const cleaned = name.trim()
    if (!cleaned || isAnonymousSpeakerName(cleaned)) continue
    if (out.some((item) => item.toLowerCase() === cleaned.toLowerCase())) continue
    out.push(cleaned)
  }
  return out
}

/** Every line of this voice takes the name. A click records nameState; an automatic bind does not. */
export function rewriteSpeakerVoice<T extends { name?: string; nameState?: string }>(
  lines: readonly T[],
  from: string,
  to: string,
  byUser = true
): T[] {
  const source = from.trim()
  const target = acceptSpeakerCorrection(to)
  if (!source || !target || source === target) return lines as T[]
  let changed = false
  const next = lines.map((line) => {
    if (line.name?.trim() !== source) return line
    changed = true
    return byUser ? { ...line, name: target, nameState: 'corrected-by-user' as const } : { ...line, name: target }
  })
  return changed ? next : (lines as T[])
}
