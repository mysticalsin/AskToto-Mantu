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
  `(?:^|[\\s.!?])(?:thanks|thank\\s+you|merci|over\\s+to\\s+you|go\\s+ahead|à\\s+toi|a\\s+toi|vas-y)\\b[,!]?\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?`,
  'giu'
)
const TRAILING_VOCATIVE_RE = new RegExp(`,\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?\\s*[?!.]*$`, 'giu')
const LEADING_VOCATIVE_RE = new RegExp(`^\\s*${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?,\\s+`, 'iu')

const SELF_INTRO_PATTERNS: readonly RegExp[] = [
  /\b(?:[Hh]i|[Hh]ello|[Hh]ey)[\s,]+(?:[Ee]veryone[\s,]+|[Aa]ll[\s,]+|[Ff]olks[\s,]+)?(?:[Ii]['’]m|[Ii] am|[Tt]his is|[Mm]y name is)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/,
  /\b(?:[Mm]y name is|[Tt]his is)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)\s+(?:speaking|here|from|at|with|joining)\b/,
  /\b(?:[Bb]onjour|[Ss]alut|[Bb]onsoir)[\s,]+(?:tous[\s,]+|à tous[\s,]+)?(?:[Jj]e suis|[Jj]e m['’]appelle|[Cc]['’]est|[Ii]ci)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/,
  /\b(?:[Jj]e m['’]appelle|[Jj]e suis)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)(?:[\s,.!?]|$)/,
  /\b(?:[Hh]ola|[Bb]uenos días|[Bb]uenas)[\s,]+(?:soy|me llamo)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/
]

const INTRO_STOP_WORDS = new Set([
  'here', 'ready', 'back', 'glad', 'happy', 'sorry', 'sure', 'fine', 'good', 'great', 'going',
  'looking', 'talking', 'working', 'sharing', 'joining', 'calling', 'online', 'muted', 'late',
  'ici', 'pret', 'prêt', 'desole', 'désolé', 'content', 'ravi', 'bien', 'listo', 'aqui', 'aquí'
])

function extractLiveSelfIntro(text: string): string | null {
  for (const re of SELF_INTRO_PATTERNS) {
    const m = re.exec(text)
    if (!m?.[1]) continue
    const parts = m[1]
      .trim()
      .replace(/[.,!?;:]+$/, '')
      .split(/\s+/)
      .filter(Boolean)
    if (parts.length === 0 || parts.length > 2) continue
    const firstLower = parts[0].toLowerCase()
    if (!isSpokenNameToken(firstLower) || INTRO_STOP_WORDS.has(firstLower)) continue
    const kept =
      parts.length === 2 && (INTRO_STOP_WORDS.has(parts[1].toLowerCase()) || !isSpokenNameToken(parts[1].toLowerCase()))
        ? [parts[0]]
        : parts
    const candidate = kept.join(' ')
    if (isReservedSpeakerName(candidate) || isAnonymousSpeakerName(candidate)) continue
    return candidate
  }
  return null
}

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

function phoneticFirstKey(token: string): string {
  return token
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/ch/g, 'k')
    .replace(/c/g, 'k')
    .replace(/y/g, 'i')
    .replace(/h$/g, '')
    .replace(/(.)\1+/g, '$1')
}

function uniqueAttendeeMatch(tokens: readonly string[], attendees: readonly string[]): string | null {
  const hits: string[] = []
  for (const attendee of attendees) {
    const agreement = nameAgreement(attendee, tokens)
    if (agreement === 'full' || agreement === 'given' || agreement === 'given-and-family') {
      hits.push(attendee)
    }
  }
  if (hits.length === 1) return hits[0] ?? null
  if (hits.length > 1) return null

  // Phonetic fallback for single-letter ASR spelling drift (e.g. "Mark" -> "Marc Laurent", "Sara" -> "Sarah Chen")
  const first = tokens[0] ?? ''
  if (first.length >= 4) {
    const key = phoneticFirstKey(first)
    const fuzzy: string[] = []
    for (const attendee of attendees) {
      const aFirst = attendee.trim().split(/\s+/)[0] ?? ''
      if (aFirst.length >= 4 && phoneticFirstKey(aFirst) === key) fuzzy.push(attendee)
    }
    if (fuzzy.length === 1) return fuzzy[0] ?? null
  }
  return null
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
  if (lines.length === 0) return bindings

  const committed = lines.filter((line) => line.provisional !== true)
  if (committed.length === 0) return bindings

  const locked = new Set<string>()
  for (const item of lockedSpeakers) {
    const key = item.trim().toLowerCase()
    if (key) locked.add(key)
  }

  const assignedAttendees = new Set<string>()
  const allAnonClusters = new Set<string>()
  for (const line of committed) {
    const label = line.name?.trim() ?? ''
    if (!label) continue
    if (line.nameState === 'corrected-by-user') locked.add(label.toLowerCase())
    if (!isAnonymousSpeakerName(label)) assignedAttendees.add(label.toLowerCase())
    else if (line.speaker === 'them' && isSessionSpeakerLabel(label)) allAnonClusters.add(label)
  }

  const boundClusters = new Set<string>()

  // Pass 1: Multilingual self-introductions (works from Turn 1, even on ad-hoc calls without calendar attendees).
  for (const line of committed) {
    if (line.speaker !== 'them') continue
    const cluster = line.name?.trim() ?? ''
    if (!cluster || !isSessionSpeakerLabel(cluster)) continue
    const clusterKey = cluster.toLowerCase()
    if (locked.has(clusterKey) || boundClusters.has(clusterKey)) continue

    const intro = extractLiveSelfIntro(line.text)
    if (!intro) continue
    const tokens = intro.toLowerCase().split(/\s+/).filter(Boolean)
    let resolvedName: string | null = null
    if (attendees.length > 0) {
      resolvedName = uniqueAttendeeMatch(tokens, attendees)
      // If calendar attendees exist and two share the given name, do not guess ambiguously
      if (!resolvedName) {
        const firstToken = tokens[0]
        const collisions = attendees.filter((a) => nameAgreement(a, [firstToken]) !== 'none')
        if (collisions.length === 0) resolvedName = intro
      }
    } else {
      resolvedName = intro
    }
    if (!resolvedName) continue
    const nameKey = resolvedName.toLowerCase()
    if (assignedAttendees.has(nameKey)) continue
    bindings.set(cluster, resolvedName)
    boundClusters.add(clusterKey)
    assignedAttendees.add(nameKey)
  }

  // Pass 2: Adjacent-turn spoken-address handoffs (EN/FR/ES against known attendees).
  if (attendees.length > 0 && committed.length >= 2) {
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
  }

  // Pass 3: Live N-1 calendar attendee elimination (when K-1 of K attendees are already bound/assigned
  // and exactly 1 unlocked anonymous cluster remains).
  if (attendees.length >= 2 && (bindings.size > 0 || assignedAttendees.size > 0)) {
    const remainingClusters = [...allAnonClusters].filter(
      (c) => !boundClusters.has(c.toLowerCase()) && !locked.has(c.toLowerCase())
    )
    const remainingAttendees = attendees.filter((a) => !assignedAttendees.has(a.toLowerCase()))
    if (remainingClusters.length === 1 && remainingAttendees.length === 1) {
      bindings.set(remainingClusters[0], remainingAttendees[0])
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
