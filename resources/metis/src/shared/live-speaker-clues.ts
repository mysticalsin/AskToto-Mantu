/**
 * Live spoken-address speaker attribution for multi-person meetings.
 *
 * Uses `speaker-name-clues.ts` to bind an unresolved remote session cluster ("Speaker 2", "Speaker B")
 * to a known calendar attendee when a different speaker addresses that attendee (e.g. "Hi Orin",
 * "Thanks Sera", "What do you think, Nia?") and that cluster replies within 2 turns and 20 seconds.
 *
 * Safety invariants:
 * - Only binds unresolved session cluster labels on `speaker === 'them'`.
 * - Never overrides a user-locked cluster (`nameState === 'corrected-by-user'` or `lockedSpeakers`).
 * - Requires a unique match among the known `attendeeNames` (ambiguous first names never guess).
 * - Never steals an attendee name already assigned to a different speaker in the transcript.
 */
import type { TranscriptLine } from './ipc'
import {
  ADDRESS_TIME_WINDOW_MS,
  ADDRESS_TURN_WINDOW,
  addressedPhrases,
  isSpokenNameToken,
  nameAgreement,
  transcriptSpeakerKey
} from './speaker-name-clues'
import { isReservedSpeakerName, isSessionSpeakerLabel, remapTranscriptSpeakerNames } from './speaker-names'
import { isAnonymousSpeakerName } from './speaker-screen-names'

export type LiveSpokenClueLine = Pick<TranscriptLine, 'speaker' | 'text' | 't'> & {
  name?: string
  nameState?: string
  provisional?: boolean
}

const NAME_TOKEN = `([\\p{L}][\\p{L}'-]{1,40})`
const THANKS_RE = new RegExp(
  `(?:^|[\\s.!?])(?:thanks|thank\\s+you)\\b[,!]?\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?`,
  'giu'
)
const TRAILING_VOCATIVE_RE = new RegExp(`,\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?\\s*[?!.]*$`, 'giu')
const LEADING_VOCATIVE_RE = new RegExp(`^\\s*${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?,\\s+`, 'iu')

function extractLiveAddressPhrases(text: string): string[][] {
  const phrases: string[][] = [...addressedPhrases(text)]
  const pushMatch = (firstRaw: string | undefined, secondRaw: string | undefined): void => {
    const first = firstRaw?.trim().toLowerCase() ?? ''
    if (!first || !isSpokenNameToken(first)) return
    const second = secondRaw?.trim().toLowerCase() ?? ''
    if (second && isSpokenNameToken(second)) {
      phrases.push([first, second])
      phrases.push([first])
    } else {
      phrases.push([first])
    }
  }

  for (const match of text.matchAll(THANKS_RE)) pushMatch(match[1], match[2])
  for (const match of text.matchAll(TRAILING_VOCATIVE_RE)) pushMatch(match[1], match[2])
  const leading = LEADING_VOCATIVE_RE.exec(text)
  if (leading) pushMatch(leading[1], leading[2])

  return phrases
}

function uniqueAttendeeMatch(tokens: readonly string[], attendees: readonly string[]): string | null {
  const hits: string[] = []
  for (const attendee of attendees) {
    const agreement = nameAgreement(attendee, tokens)
    if (agreement === 'full' || agreement === 'given' || agreement === 'given-and-family') {
      hits.push(attendee)
    }
  }
  return hits.length === 1 ? (hits[0] ?? null) : null
}

function cleanAttendees(attendeeNames: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of attendeeNames) {
    const name = raw.trim()
    if (!name || isAnonymousSpeakerName(name) || isReservedSpeakerName(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/**
 * Scan committed transcript lines and return a cluster-to-attendee binding map
 * (e.g. `{ 'Speaker 2' => 'Orin Pell' }`) backed by adjacent-turn spoken-address clues.
 */
export function resolveLiveSpokenAttendeeBindings(
  lines: readonly LiveSpokenClueLine[],
  attendeeNames: readonly string[],
  lockedSpeakers: ReadonlySet<string> = new Set()
): Map<string, string> {
  const attendees = cleanAttendees(attendeeNames)
  const bindings = new Map<string, string>()
  if (attendees.length === 0 || lines.length < 2) return bindings

  const committed = lines.filter((line) => line.provisional !== true)
  if (committed.length < 2) return bindings

  const locked = new Set<string>()
  for (const item of lockedSpeakers) {
    const key = item.trim().toLowerCase()
    if (key) locked.add(key)
  }

  const assignedAttendees = new Set<string>()
  for (const line of committed) {
    const label = line.name?.trim() ?? ''
    if (!label) continue
    if (line.nameState === 'corrected-by-user') locked.add(label.toLowerCase())
    if (!isAnonymousSpeakerName(label)) assignedAttendees.add(label.toLowerCase())
  }

  const boundClusters = new Set<string>()
  for (let index = 1; index < committed.length; index++) {
    const here = committed[index]!
    if (here.speaker !== 'them') continue
    const cluster = here.name?.trim() ?? ''
    if (!cluster || !isSessionSpeakerLabel(cluster)) continue
    const clusterKey = cluster.toLowerCase()
    if (locked.has(clusterKey) || boundClusters.has(clusterKey)) continue

    const hereSpeakerKey = transcriptSpeakerKey(here)
    for (let back = 1; back <= ADDRESS_TURN_WINDOW && index - back >= 0; back++) {
      const prior = committed[index - back]!
      const elapsedMs = here.t - prior.t
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > ADDRESS_TIME_WINDOW_MS) continue

      const priorSpeakerKey = transcriptSpeakerKey(prior)
      if (priorSpeakerKey === hereSpeakerKey) continue

      // Verify `here` is the first different speaker after `prior`.
      let firstNextSpeakerKey = hereSpeakerKey
      for (let k = index - back + 1; k <= index; k++) {
        const key = transcriptSpeakerKey(committed[k]!)
        if (key !== priorSpeakerKey) {
          firstNextSpeakerKey = key
          break
        }
      }
      if (firstNextSpeakerKey !== hereSpeakerKey) continue

      const phrases = extractLiveAddressPhrases(prior.text)
      let matchedAttendee: string | null = null
      for (const tokens of phrases) {
        const match = uniqueAttendeeMatch(tokens, attendees)
        if (!match) continue
        if (matchedAttendee && matchedAttendee.toLowerCase() !== match.toLowerCase()) {
          matchedAttendee = null
          break
        }
        matchedAttendee = match
      }
      if (!matchedAttendee) continue
      const attendeeKey = matchedAttendee.toLowerCase()
      if (assignedAttendees.has(attendeeKey)) continue

      bindings.set(cluster, matchedAttendee)
      boundClusters.add(clusterKey)
      assignedAttendees.add(attendeeKey)
      break
    }
  }

  return bindings
}

/** Apply live spoken-address attendee bindings onto transcript lines via remapTranscriptSpeakerNames. */
export function applyLiveSpokenAttendeeBindings<T extends LiveSpokenClueLine>(
  lines: readonly T[],
  attendeeNames: readonly string[],
  lockedSpeakers: ReadonlySet<string> = new Set()
): { lines: T[]; bindings: Map<string, string> } {
  const bindings = resolveLiveSpokenAttendeeBindings(lines, attendeeNames, lockedSpeakers)
  if (bindings.size === 0) return { lines: lines as T[], bindings }
  return { lines: remapTranscriptSpeakerNames(lines, bindings), bindings }
}
