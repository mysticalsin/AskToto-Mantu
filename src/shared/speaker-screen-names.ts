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

const FORBIDDEN_NAME_SYMBOL_RE = /[#*|~^=+<>\/\\$%!?@:;_\[\]{}()•▪▸…©®™¥£€¢]/
const OCR_MULTI_UPPER_THEN_LOWER_RE = /\p{Lu}{2,}\p{Ll}/u
const OCR_INTERNAL_UPPER_RE = /\p{Ll}\p{Lu}/u
const KNOWN_CAMEL_SURNAME_RE = /^(?:Mc|Mac|De|Di|Du|Da|La|Le|Van|Von|Fitz|Al|El|Ben|St|O['’]|D['’]|L['’])\p{L}+$/u
const ALL_CAPS_CONSONANT_NOISE_RE = /^[B-DF-HJ-NP-TV-XZ]{3,}$/
const NAME_PARTICLES = new Set([
  'de',
  'la',
  'le',
  'du',
  'des',
  'van',
  'von',
  'da',
  'del',
  'della',
  'di',
  'dos',
  'das',
  'al',
  'el',
  'ben',
  'bin',
  'st',
  'san',
  'santa'
])
const OCR_NON_NAME_WORDS = new Set([
  'of',
  'for',
  'with',
  'from',
  'the',
  'and',
  'or',
  'in',
  'on',
  'at',
  'to',
  'by',
  'is',
  'are',
  'was',
  'has',
  'have',
  'this',
  'that',
  'par',
  'part',
  'descend',
  'descendre',
  'monter',
  'pour',
  'avec',
  'dans',
  'sur',
  'sans',
  'est',
  'sont',
  'les',
  'une',
  'mute',
  'unmute',
  'muted',
  'unmuted',
  'share',
  'sharing',
  'screen',
  'partager',
  'partage',
  'ecran',
  'participants',
  'participant',
  'captions',
  'transcript',
  'transcription',
  'recording',
  'enregistrement',
  'enregistrer',
  'microphone',
  'camera',
  'settings',
  'parametres',
  'reactions',
  'quitter',
  'rejoindre',
  'organisateur',
  'presentateur',
  'externe',
  'invite',
  'muet',
  'micro',
  'video',
  'audio',
  'gallery',
  'galerie',
  'lobby',
  'waiting',
  'attente',
  'conversation',
  'affichage',
  'appel',
  'reunion',
  'speaker',
  'speakers',
  'leave',
  'chat',
  'people',
  'more',
  'view',
  'external',
  'organizer',
  'presenter',
  'attendee',
  'attendees',
  'you',
  'them',
  'unknown'
])

function foldAsciiWord(token: string): string {
  return token
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^[.'’,-]+|[.'’,-]+$/g, '')
}

function isPlausibleNameToken(rawToken: string): boolean {
  const token = rawToken.replace(/^[.,]+|[.,]+$/g, '')
  if (!token || !/\p{L}/u.test(token)) return false
  if (/\d/.test(token)) return false
  if (FORBIDDEN_NAME_SYMBOL_RE.test(token)) return false
  const parts = token.split(/[-'’]/).filter(Boolean)
  if (parts.length === 0) return false
  for (const part of parts) {
    if (OCR_MULTI_UPPER_THEN_LOWER_RE.test(part)) return false
    if (OCR_INTERNAL_UPPER_RE.test(part) && !KNOWN_CAMEL_SURNAME_RE.test(part)) return false
    if (ALL_CAPS_CONSONANT_NOISE_RE.test(part)) return false
  }
  const folded = foldAsciiWord(token)
  if (!folded || OCR_NON_NAME_WORDS.has(folded)) return false
  return true
}

/**
 * True when an unverified OCR string looks like a genuine human display name (not icon/UI noise
 * such as "# XYwp TSP Par of <Name>"). Single-word checks allow roster/first-name matching when
 * `minTokens = 1`; standalone unverified OCR names require `minTokens = 2`.
 */
export function isPlausibleOcrPersonName(raw: string, minTokens = 2): boolean {
  const cleaned = cleanRosterDisplayName(raw)
  if (!cleaned || cleaned.length > 60) return false
  if (/\d/.test(cleaned) || FORBIDDEN_NAME_SYMBOL_RE.test(cleaned)) return false
  if (isAnonymousSpeakerName(cleaned) || isReservedSpeakerName(cleaned)) return false
  const parts = cleaned.split(' ').filter(Boolean)
  const hasParticle = parts.some((part) => NAME_PARTICLES.has(foldAsciiWord(part)))
  const maxTokens = hasParticle ? 5 : 4
  if (parts.length < minTokens || parts.length > maxTokens) return false
  let multiLetterCount = 0
  for (const part of parts) {
    if (!isPlausibleNameToken(part)) return false
    const letters = (part.match(/\p{L}/gu) ?? []).length
    if (letters >= 2) multiLetterCount += 1
  }
  if (multiLetterCount === 0) return false
  return true
}

/**
 * True when a noisy OCR line ends with a clean 2-3 token person name (e.g. "# XYwp TSP Par of Sarah Chen").
 * Used by screen scoring so known Outlook/roster people can still be recovered by `canonicalSpokenName`,
 * while pure icon garbage (e.g. "# XYwp TSP Par of") is dropped immediately before tracking.
 */
export function hasPlausibleTrailingPersonName(raw: string): boolean {
  const cleaned = cleanRosterDisplayName(raw)
  if (!cleaned) return false
  const stripped = cleaned.replace(/(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+\s*$/g, '').trim()
  const parts = stripped.split(' ').filter(Boolean)
  if (parts.length < 2) return false
  for (const tailLen of [2, 3]) {
    if (parts.length < tailLen) continue
    const tail = parts.slice(-tailLen).join(' ')
    if (isPlausibleOcrPersonName(tail, 2)) return true
  }
  return false
}

/**
 * Spelling to keep for an OCR label. Roster wins, then known people, then the cleaned
 * on-screen text when it is a full, plausible human name. One ambiguous roster hit returns nothing.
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
  const stripped = observed.replace(/(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+\s*$/g, '').trim()
  const cleaned = cleanRosterDisplayName(stripped)
  if (!cleaned || isAnonymousSpeakerName(cleaned) || isReservedSpeakerName(cleaned)) return null
  if (canonicalRosterName(cleaned, [cleaned]) === null) return null
  if (!isPlausibleOcrPersonName(cleaned, 2)) return null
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

/** Other real names already on the transcript. One click picks one (a saved meeting asks before two voices become
 *  one). Anonymous labels are not choices. */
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
