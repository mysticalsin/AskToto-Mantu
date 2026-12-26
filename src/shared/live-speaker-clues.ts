/**
 * Live spoken-address & self-intro speaker attribution for multi-person meetings across ALL 72 languages.
 *
 * Uses `speaker-name-clues.ts` and `multilingual-speaker-patterns.ts` to bind an unresolved remote
 * session cluster ("Speaker 2", "Speaker B") to a real human name in real time (0 ms audio latency):
 * - Pass 1: Multilingual self-introductions from Turn 1 (even on ad-hoc calls without calendar invites)
 * - Pass 2: Multilingual direct-address handoffs + universal 72-language roster vocatives within 2 turns & 20s
 * - Pass 3: Live N-1 calendar attendee elimination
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
import {
  extractMultilingualAddressHandoffs,
  extractMultilingualSelfIntro,
  extractRosterMentions,
  isPastThanksPraiseUtterance,
  isSamePersonTokenMatch,
  matchCandidateToRoster,
  normalizeMultilingualToken,
  phoneticNameKey
} from './multilingual-speaker-patterns'

export type LiveSpokenClueLine = Pick<TranscriptLine, 'speaker' | 'text' | 't'> & {
  name?: string
  nameState?: string
  provisional?: boolean
}

/**
 * The pipeline scans the whole meeting after every line, so what one line says is worked out once and kept with that
 * line (lines are replaced, never changed). Entries go when the transcript does.
 */
const perLine = new WeakMap<LiveSpokenClueLine, Map<string, unknown>>()
function once<T>(line: LiveSpokenClueLine, key: string, read: () => T): T {
  let known = perLine.get(line)
  if (!known) {
    known = new Map()
    perLine.set(line, known)
  }
  if (!known.has(key)) known.set(key, read())
  return known.get(key) as T
}

const NAME_TOKEN = `([\\p{L}][\\p{L}'-]{1,40})`
const THANKS_RE = new RegExp(
  `(?:^|[\\s.!?])(?:thanks|thank\\s+you|merci|gracias|danke|grazie|obrigado|obrigada|bedankt|tack|takk|tak|over\\s+to\\s+you|go\\s+ahead|à\\s+toi|a\\s+toi|vas-y)\\b[,!]?\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?`,
  'giu'
)
const TRAILING_VOCATIVE_RE = new RegExp(`,\\s+${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?\\s*[?!.]*$`, 'giu')
const LEADING_VOCATIVE_RE = new RegExp(`^\\s*${NAME_TOKEN}(?:\\s+${NAME_TOKEN})?,\\s+`, 'iu')

const PAST_THANKS_PRAISE_RE =
  /(?:^|[\s,])(?:that was|it was|for the|for sharing|for sending|for covering|for walking|earlier|so much for)\b/iu

function extractLiveAddressPhrases(text: string): string[][] {
  if (isPastThanksPraiseUtterance(text)) return []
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

  for (const match of text.matchAll(THANKS_RE)) {
    const afterMatch = text.slice((match.index ?? 0) + match[0].length)
    if (PAST_THANKS_PRAISE_RE.test(afterMatch)) continue
    pushMatch(match[1], match[2])
  }
  for (const match of text.matchAll(TRAILING_VOCATIVE_RE)) pushMatch(match[1], match[2])
  const leading = LEADING_VOCATIVE_RE.exec(text)
  if (leading) pushMatch(leading[1], leading[2])

  for (const multi of extractMultilingualAddressHandoffs(text)) {
    const parts = multi.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (parts.length > 0) phrases.push(parts)
  }

  return phrases
}

function uniqueAttendeeMatch(
  tokens: readonly string[],
  attendees: readonly string[],
  operatorName: string | null = null
): string | null {
  const joined = tokens.join(' ').trim()
  if (joined) {
    const matched = matchCandidateToRoster(joined, attendees, operatorName)
    if (matched === null) return null
    if (matched.rosterMatched) return matched.resolved
  }

  const hits: string[] = []
  for (const attendee of attendees) {
    if (operatorName && normalizeMultilingualToken(attendee) === normalizeMultilingualToken(operatorName)) continue
    const agreement = nameAgreement(attendee, tokens)
    if (agreement === 'full' || agreement === 'given' || agreement === 'given-and-family') {
      hits.push(attendee)
    }
  }
  if (hits.length === 1) return hits[0] ?? null
  if (hits.length > 1) return null

  const first = tokens[0] ?? ''
  if (first.length >= 4 && tokens.length === 1) {
    const key = phoneticNameKey(first)
    const fuzzy: string[] = []
    for (const attendee of attendees) {
      if (operatorName && normalizeMultilingualToken(attendee) === normalizeMultilingualToken(operatorName)) continue
      const aFirst = attendee.trim().split(/\s+/)[0] ?? ''
      if (aFirst.length >= 4 && phoneticNameKey(aFirst) === key) fuzzy.push(attendee)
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
    const key = normalizeMultilingualToken(name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

const mentioned = (line: LiveSpokenClueLine, names: readonly string[], operatorName: string | null): string[] =>
  once(line, JSON.stringify([names, operatorName]), () => extractRosterMentions(line.text, names, operatorName))

/**
 * Scan committed transcript lines and return a cluster-to-attendee binding map
 * (e.g. `{ 'Speaker 2' => 'Orin Pell' }`) backed by self-intros, adjacent-turn spoken-address
 * clues across all 72 languages, and live N-1 calendar elimination.
 */
export function resolveLiveSpokenAttendeeBindings(
  lines: readonly LiveSpokenClueLine[],
  attendeeNames: readonly string[],
  lockedSpeakers: ReadonlySet<string> = new Set(),
  operatorName: string | null = null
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
    if (!once(line, 'anonymous', () => isAnonymousSpeakerName(label)))
      assignedAttendees.add(once(line, 'label', () => normalizeMultilingualToken(label)))
    else if (line.speaker === 'them' && once(line, 'session', () => isSessionSpeakerLabel(label)))
      allAnonClusters.add(label)
  }

  const boundClusters = new Set<string>()

  // Pass 1: Multilingual self-introductions (works from Turn 1, even on ad-hoc calls without calendar attendees).
  for (const line of committed) {
    if (line.speaker !== 'them') continue
    const cluster = line.name?.trim() ?? ''
    if (!cluster || !once(line, 'session', () => isSessionSpeakerLabel(cluster))) continue
    const clusterKey = cluster.toLowerCase()
    if (locked.has(clusterKey) || boundClusters.has(clusterKey)) continue

    const intro = once(line, 'intro', () => extractMultilingualSelfIntro(line.text))
    if (!intro) continue
    const tokens = intro.toLowerCase().split(/\s+/).filter(Boolean)
    let resolvedName: string | null = null
    if (attendees.length > 0) {
      resolvedName = uniqueAttendeeMatch(tokens, attendees, operatorName)
      if (!resolvedName) {
        const firstToken = tokens[0]
        const collisions = attendees.filter((a) => nameAgreement(a, [firstToken]) !== 'none')
        // A full name whose namesake is invited is still the name that was said.
        if (tokens.length > 1 || collisions.length === 0) resolvedName = intro
      }
    } else {
      resolvedName = intro
    }
    // A similar spelling on the invite is not the name that was said.
    if (resolvedName && !isSamePersonTokenMatch(resolvedName, intro)) resolvedName = intro
    if (!resolvedName) continue
    const nameKey = normalizeMultilingualToken(resolvedName)
    if (assignedAttendees.has(nameKey)) continue
    bindings.set(cluster, resolvedName)
    boundClusters.add(clusterKey)
    assignedAttendees.add(nameKey)
  }

  // Pass 2: Adjacent-turn spoken-address handoffs + universal 72-language roster vocatives.
  if (attendees.length > 0 && committed.length >= 2) {
    for (let index = 1; index < committed.length; index++) {
      const here = committed[index]!
      if (here.speaker !== 'them') continue
      const cluster = here.name?.trim() ?? ''
      if (!cluster || !once(here, 'session', () => isSessionSpeakerLabel(cluster))) continue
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

        const phrases = once(prior, 'phrases', () => extractLiveAddressPhrases(prior.text))
        let matchedAttendee: string | null = null
        for (const tokens of phrases) {
          const match = uniqueAttendeeMatch(tokens, attendees, operatorName)
          if (!match) continue
          if (matchedAttendee && normalizeMultilingualToken(matchedAttendee) !== normalizeMultilingualToken(match)) {
            matchedAttendee = null
            break
          }
          matchedAttendee = match
        }

        // Universal 72-language roster vocative fallback when no explicit phrase fired
        if (!matchedAttendee) {
          const priorIntro = once(prior, 'intro', () => extractMultilingualSelfIntro(prior.text))
          const mentions = mentioned(prior, attendees, operatorName).filter((m) => {
            if (!priorIntro) return true
            return !isSamePersonTokenMatch(m, priorIntro)
          })
          if (mentions.length === 1) matchedAttendee = mentions[0]
        }

        if (!matchedAttendee) continue
        const attendeeKey = normalizeMultilingualToken(matchedAttendee)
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
    const remainingAttendees = attendees.filter((a) => !assignedAttendees.has(normalizeMultilingualToken(a)))
    // Being invited is not being there: the remaining name must have been said to someone else.
    const saidAloud = (name: string, cluster: string): boolean =>
      committed.some((line) => line.name?.trim() !== cluster && mentioned(line, [name], operatorName).length > 0)
    if (
      remainingClusters.length === 1 &&
      remainingAttendees.length === 1 &&
      saidAloud(remainingAttendees[0]!, remainingClusters[0]!)
    ) {
      bindings.set(remainingClusters[0], remainingAttendees[0])
    }
  }

  return bindings
}

/** Apply live spoken-address attendee bindings onto transcript lines via remapTranscriptSpeakerNames. */
export function applyLiveSpokenAttendeeBindings<T extends LiveSpokenClueLine>(
  lines: readonly T[],
  attendeeNames: readonly string[],
  lockedSpeakers: ReadonlySet<string> = new Set(),
  operatorName: string | null = null
): { lines: T[]; bindings: Map<string, string> } {
  const bindings = resolveLiveSpokenAttendeeBindings(lines, attendeeNames, lockedSpeakers, operatorName)
  if (bindings.size === 0) return { lines: lines as T[], bindings }
  return { lines: remapTranscriptSpeakerNames(lines, bindings), bindings }
}
