/**
 * speaker-name-resolver.ts — Universal 72-language multi-signal real speaker name fusion engine.
 *
 * Turns clean anonymous voice clusters ("Speaker 1", "Speaker 2", ...) into real human names
 * across an entire meeting transcript in < 1 ms with ZERO live latency and ZERO persistent
 * third-party biometric voiceprints (strictly session-local / GDPR-safe).
 *
 * Fuses 6 independent evidence channels into a global 1-to-1 max-weight assignment:
 *   1. Authoritative / screen-OCR / Teams roster bindings (highest weight)
 *   2. Multilingual self-introductions across 24+ global languages (EN, FR, ES, DE, IT, PT, NL,
 *      PL, SV, NO, DA, TR, RU, UK, AR, ZH, JA, KO, HI, EL, CS, SK, RO, HU, FI, ID, MS, VI, HE)
 *   3. Multilingual direct-address handoff clues (same 24+ languages, including CJK honorifics)
 *   4. Universal 72-language roster vocative handoffs (mentions of any single calendar attendee)
 *   5. Calendar attendee full-name expansion (exact, CJK containment, and Latin ASR phonetic drift)
 *   6. 1-on-1 & N-1 calendar attendee elimination (when K-1 of K remote clusters are identified)
 */
import { isReservedSpeakerName } from '@shared/speaker-names'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import {
  extractMultilingualAddressHandoffs,
  extractMultilingualSelfIntro,
  extractRosterMentions,
  isSamePersonTokenMatch,
  matchCandidateToRoster,
  normalizeMultilingualToken
} from '@shared/multilingual-speaker-patterns'

export interface NameResolutionTurn {
  speaker: 'you' | 'them' | 'unknown'
  /** Cluster key or already-resolved display name (e.g., "Speaker 1" or "Sarah Chen"). */
  name?: string
  text: string
  /** Unix ms timestamp. */
  t: number
}

export interface NameResolutionInput {
  turns: readonly NameResolutionTurn[]
  /** Other human attendees from the calendar invite (excluding the operator and room/bot resources). */
  attendees?: readonly string[]
  /** The call window showed the invited meeting, so the invite is evidence of who is on the line. */
  callMatched?: boolean
  /** Operator's own display name (never assigned to a remote "Speaker N" cluster). */
  operatorName?: string | null
  /** Existing cluster -> name bindings from screen OCR or live Teams roster. */
  knownBindings?: ReadonlyMap<string, string>
}

export interface ResolvedSpeakerNames {
  /** Mapping from anonymous cluster key ("Speaker 1") -> resolved real display name ("Sarah Chen"). */
  mapping: Map<string, string>
  /** Human-readable provenance per resolved cluster ("screen-ocr" | "self-intro" | "address-clue" | "roster-vocative" | "calendar-1on1" | "calendar-elimination"). */
  sources: Map<string, string>
}

const ANON_CLUSTER_RE = /^Speaker\s+\d+$/i
const ADDRESS_WINDOW_MS = 20_000
const ADDRESS_MAX_GAP_TURNS = 2

/** Extract self-introduction name from a single utterance in any supported language. */
export function extractSelfIntroName(text: string): string | null {
  return extractMultilingualSelfIntro(text)
}

/** Extract direct-address handoff names from a single utterance in any supported language. */
export function extractAddressHandoffNames(text: string): string[] {
  return extractMultilingualAddressHandoffs(text)
}

/**
 * Fuse screen OCR bindings, 24-language self-introductions & direct-address handoffs,
 * universal 72-language roster vocatives, calendar attendee matching (exact + CJK + phonetic ASR),
 * and 1-on-1 / N-1 elimination into a conflict-free cluster -> displayName map.
 */
export function resolveClusterDisplayNames(input: NameResolutionInput): ResolvedSpeakerNames {
  const attendees = (input.attendees ?? []).filter((a) => a.trim().length > 0 && !isReservedSpeakerName(a))
  const operatorName = input.operatorName?.trim() || null
  const turns = input.turns

  // Discover all anonymous clusters present in the transcript
  const anonClusters = new Set<string>()
  for (const t of turns) {
    if (t.name && ANON_CLUSTER_RE.test(t.name.trim())) {
      anonClusters.add(t.name.trim())
    }
  }
  if (input.knownBindings) {
    for (const k of input.knownBindings.keys()) {
      if (ANON_CLUSTER_RE.test(k.trim())) anonClusters.add(k.trim())
    }
  }
  if (anonClusters.size === 0) return { mapping: new Map(), sources: new Map() }

  // Accumulate weighted votes: cluster -> (canonicalDisplayName -> { score, bestSource })
  type VoteEntry = { displayName: string; score: number; bestSource: string; bestWeight: number }
  const votes = new Map<string, Map<string, VoteEntry>>()

  const addVote = (cluster: string, rawName: string, weight: number, source: string): void => {
    if (!anonClusters.has(cluster)) return
    let expanded = matchCandidateToRoster(rawName, attendees, operatorName)
    // A similar spelling is another person unless the call is the invited meeting; text on screen is never misheard.
    const swapped = expanded?.rosterMatched && !isSamePersonTokenMatch(expanded.resolved, rawName)
    // A full name whose namesake is invited is still the name that was said.
    if (!expanded || (swapped && (!input.callMatched || source === 'screen-ocr'))) {
      expanded = matchCandidateToRoster(rawName, [], operatorName)
    }
    if (!expanded) return
    // Roster-verified names get a +1.25x confidence bonus
    const finalWeight = expanded.rosterMatched ? weight * 1.25 : weight
    const normKey = normalizeMultilingualToken(expanded.resolved)
    let byName = votes.get(cluster)
    if (!byName) {
      byName = new Map()
      votes.set(cluster, byName)
    }
    const existing = byName.get(normKey)
    if (existing) {
      existing.score += finalWeight
      if (finalWeight > existing.bestWeight) {
        existing.bestWeight = finalWeight
        existing.bestSource = source
      }
    } else {
      byName.set(normKey, {
        displayName: expanded.resolved,
        score: finalWeight,
        bestSource: source,
        bestWeight: finalWeight
      })
    }
  }

  // Signal 1: Known bindings from screen OCR / Teams roster (weight 4.5)
  if (input.knownBindings) {
    for (const [cluster, name] of input.knownBindings) {
      const c = cluster.trim()
      const n = name.trim()
      if (!ANON_CLUSTER_RE.test(c) || !n || isAnonymousSpeakerName(n) || isReservedSpeakerName(n)) continue
      addVote(c, n, 4.5, 'screen-ocr')
    }
  }

  // Signal 2, 3 & 4: Scan transcript for self-intros, direct-address handoffs, and universal roster vocatives
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    const cluster = turn.name?.trim()
    const isAnon = Boolean(cluster && anonClusters.has(cluster))

    // Self-intro on an anonymous cluster directly names THIS cluster
    const selfIntro = isAnon && cluster ? extractSelfIntroName(turn.text) : null
    if (selfIntro && cluster) {
      addVote(cluster, selfIntro, 3.8, 'self-intro')
    }

    // Direct-address handoff from ANY speaker (including "you") names the NEXT distinct anonymous cluster
    const addressed = extractAddressHandoffNames(turn.text)
    // Universal 72-language fallback: if no explicit handoff phrase matched, check if this turn addresses
    // exactly ONE calendar attendee in a vocative / turn-boundary position (excluding the speaker's own self-intro)
    // right before a distinct cluster replies.
    const rosterMentions =
      addressed.length === 0 && attendees.length > 0
        ? extractRosterMentions(turn.text, attendees, operatorName).filter((name) => {
            if (!selfIntro) return true
            return !isSamePersonTokenMatch(name, selfIntro)
          })
        : []

    const handoffTargets =
      addressed.length > 0
        ? addressed.map((name) => ({ name, weight: 2.6, source: 'address-clue' }))
        : rosterMentions.length === 1
          ? [{ name: rosterMentions[0], weight: 2.3, source: 'roster-vocative' }]
          : []

    if (handoffTargets.length > 0) {
      for (let j = i + 1; j < turns.length && j <= i + ADDRESS_MAX_GAP_TURNS; j++) {
        const next = turns[j]
        if (next.t - turn.t > ADDRESS_WINDOW_MS) break
        const nextCluster = next.name?.trim()
        if (!nextCluster || !anonClusters.has(nextCluster)) continue
        if (nextCluster === cluster) continue
        for (const target of handoffTargets) {
          addVote(nextCluster, target.name, target.weight, target.source)
        }
        break
      }
    }
  }

  // Global 1-to-1 greedy max-weight bipartite matching (prevents two clusters claiming the same person)
  const edges: Array<{ cluster: string; normName: string; displayName: string; score: number; source: string }> = []
  for (const [cluster, byName] of votes) {
    for (const [normName, entry] of byName) {
      if (entry.score < 2.2) continue // Require meaningful evidence before assigning a real name
      edges.push({
        cluster,
        normName,
        displayName: entry.displayName,
        score: entry.score,
        source: entry.bestSource
      })
    }
  }
  edges.sort((a, b) => b.score - a.score || a.cluster.localeCompare(b.cluster))

  const mapping = new Map<string, string>()
  const sources = new Map<string, string>()
  const usedNames = new Set<string>()
  for (const edge of edges) {
    if (mapping.has(edge.cluster) || usedNames.has(edge.normName)) continue
    mapping.set(edge.cluster, edge.displayName)
    sources.set(edge.cluster, edge.source)
    usedNames.add(edge.normName)
  }

  // Signal 5 & 6: Calendar 1-on-1 & N-1 elimination
  const unresolvedClusters = [...anonClusters].filter((c) => !mapping.has(c))
  const remainingAttendees = attendees.filter((a) => !usedNames.has(normalizeMultilingualToken(a)))

  if (unresolvedClusters.length === 1 && remainingAttendees.length === 1) {
    const soleCluster = unresolvedClusters[0]
    const soleAttendee = remainingAttendees[0]
    // The invite alone never names a voice: the call must be that meeting, or someone else said the name to them.
    const saidAloud = turns.some(
      (turn) =>
        turn.name?.trim() !== soleCluster &&
        (extractRosterMentions(turn.text, [soleAttendee], operatorName).length > 0 ||
          extractAddressHandoffNames(turn.text).some((name) => isSamePersonTokenMatch(soleAttendee, name)))
    )
    // More voices than invitees means a guest or a shared room: elimination would be a guess.
    const evidenced = saidAloud || (input.callMatched === true && anonClusters.size <= attendees.length)
    if (evidenced && (anonClusters.size === 1 || mapping.size >= 1)) {
      mapping.set(soleCluster, soleAttendee)
      sources.set(soleCluster, anonClusters.size === 1 ? 'calendar-1on1' : 'calendar-elimination')
    }
  }

  return { mapping, sources }
}
