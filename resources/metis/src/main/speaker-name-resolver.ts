/**
 * speaker-name-resolver.ts — Multi-signal real speaker name fusion engine.
 *
 * Turns clean anonymous voice clusters ("Speaker 1", "Speaker 2", ...) into real human names
 * across an entire meeting transcript in < 1 ms with ZERO live latency and ZERO persistent
 * third-party biometric voiceprints (strictly session-local / GDPR-safe).
 *
 * Fuses 5 independent evidence channels into a global 1-to-1 max-weight assignment:
 *   1. Authoritative / screen-OCR / Teams roster bindings (highest weight)
 *   2. Multilingual self-introductions in the transcript (EN / FR / ES: "I'm Sarah", "Je suis Marc")
 *   3. Direct-address handoff clues ("Thanks David, over to you" -> next responding cluster)
 *   4. Calendar attendee first-name -> full-name expansion ("Sarah" -> "Sarah Chen")
 *   5. 1-on-1 & N-1 calendar attendee elimination (when K-1 of K remote clusters are identified)
 */
import { isReservedSpeakerName } from '@shared/speaker-names'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'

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
  /** Operator's own display name (never assigned to a remote "Speaker N" cluster). */
  operatorName?: string | null
  /** Existing cluster -> name bindings from screen OCR or live Teams roster. */
  knownBindings?: ReadonlyMap<string, string>
}

export interface ResolvedSpeakerNames {
  /** Mapping from anonymous cluster key ("Speaker 1") -> resolved real display name ("Sarah Chen"). */
  mapping: Map<string, string>
  /** Human-readable provenance per resolved cluster ("screen-ocr" | "self-intro" | "address-clue" | "calendar-1on1" | "calendar-elimination"). */
  sources: Map<string, string>
}

const ANON_CLUSTER_RE = /^Speaker\s+\d+$/i
const ADDRESS_WINDOW_MS = 20_000
const ADDRESS_MAX_GAP_TURNS = 2

const STOP_NAMES = new Set([
  'a', 'all', 'an', 'and', 'anybody', 'anyone', 'back', 'bad', 'fine', 'folks', 'glad',
  'going', 'good', 'great', 'guys', 'happy', 'here', 'hey', 'hi', 'in', 'just', 'late',
  'looking', 'not', 'ok', 'okay', 'on', 'out', 'ready', 'really', 'right', 'sharing',
  'sorry', 'still', 'sure', 'talking', 'team', 'that', 'the', 'there', 'thinking', 'this',
  'trying', 'very', 'well', 'working', 'yes', 'you', 'your', 'everyone', 'everybody',
  'bonjour', 'salut', 'merci', 'tout', 'tous', 'bien', 'ici', 'oui', 'non', 'desole', 'pret',
  'hola', 'buenos', 'gracias', 'todos', 'bienvenido', 'aqui', 'listo'
])

/** Multilingual self-introduction patterns: captures a 1-2 word capitalized person name (case-sensitive on the name!). */
const SELF_INTRO_PATTERNS: readonly RegExp[] = [
  /\b(?:[Hh]i|[Hh]ello|[Hh]ey)[\s,]+(?:[Ee]veryone[\s,]+|[Aa]ll[\s,]+|[Ff]olks[\s,]+)?(?:[Ii]['’]m|[Ii] am|[Tt]his is|[Mm]y name is)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/,
  /\b(?:[Mm]y name is|[Tt]his is)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)\s+(?:speaking|here|from|at|with|joining)\b/,
  /\b([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})\s+here[\s,!.]*(?:[Ii]['’]m|from|on|just|let|wanted|quick)/,
  /\b(?:[Bb]onjour|[Ss]alut|[Bb]onsoir)[\s,]+(?:tous[\s,]+|à tous[\s,]+)?(?:[Jj]e suis|[Jj]e m['’]appelle|[Cc]['’]est|[Ii]ci)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/,
  /\b(?:[Jj]e m['’]appelle|[Jj]e suis)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)(?:[\s,.!?]|$)/,
  /\b(?:[Hh]ola|[Bb]uenos días|[Bb]uenas)[\s,]+(?:soy|me llamo)\s+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)/
]

/** Multilingual direct-address handoff patterns: names the NEXT speaker to respond. */
const ADDRESS_HANDOFF_PATTERNS: readonly RegExp[] = [
  /\b(?:[Tt]hanks|[Tt]hank you|[Oo]ver to you|[Gg]o ahead|[Ww]hat do you think|[Yy]our turn|[Tt]ake it away|[Hh]ey|[Hh]i|[Hh]ello|[Mm]erci|[Àà] toi|[Vv]as-y|[Bb]onjour|[Ss]alut)[\s,]+([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20}(?:\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})?)(?:[\s,?.!]|$)/g,
  /\b([A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{1,20})[\s,]+(?:over to you|go ahead|what do you think|can you|could you|do you|are you|did you|will you|would you|à toi|tu peux|peux-tu|qu['’]en penses)/g
]

function normalizeToken(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function cleanCandidateName(raw: string): string | null {
  const parts = raw
    .trim()
    .replace(/[.,!?;:]+$/, '')
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0 || parts.length > 2) return null
  const first = parts[0]
  if (first.length < 2 || STOP_NAMES.has(normalizeToken(first))) return null
  // Drop trailing stopword if regex captured a second capitalized word like "Sarah Can"
  const kept = parts.length === 2 && STOP_NAMES.has(normalizeToken(parts[1])) ? [parts[0]] : parts
  const joined = kept.join(' ')
  if (isReservedSpeakerName(joined) || isAnonymousSpeakerName(joined)) return null
  return joined
}

/** Phonetic skeleton for real-world ASR first-name drift (e.g. Mark/Marc, Sara/Sarah, Clare/Claire, Sofie/Sophie, Nicolas/Nicholas). */
function phoneticFirstNameKey(token: string): string {
  return normalizeToken(token)
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/ch/g, 'k')
    .replace(/c/g, 'k')
    .replace(/y/g, 'i')
    .replace(/h$/g, '')
    .replace(/(.)\1+/g, '$1')
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let diffs = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
    } else {
      diffs++
      if (diffs > 1) return false
      if (a.length > b.length) i++
      else if (b.length > a.length) j++
      else {
        i++
        j++
      }
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1
}

/** Expand a first name ("Sarah" or ASR-drifted "Mark" -> "Marc Laurent") to the matching calendar attendee when unambiguous. */
function expandAgainstRoster(
  candidate: string,
  attendees: readonly string[],
  operatorName: string | null
): { resolved: string; rosterMatched: boolean } | null {
  const normCand = normalizeToken(candidate)
  if (!normCand) return null

  // Never assign the operator's own name to a remote speaker cluster
  if (operatorName) {
    const opNorm = normalizeToken(operatorName)
    const opFirst = opNorm.split(/\s+/)[0]
    if (normCand === opNorm || (opFirst && normCand === opFirst)) {
      // Only allow if a different attendee explicitly shares that first name
      const otherWithFirst = attendees.filter((a) => normalizeToken(a).split(/\s+/)[0] === normCand)
      if (otherWithFirst.length !== 1) return null
      return { resolved: otherWithFirst[0], rosterMatched: true }
    }
  }

  if (attendees.length === 0) return { resolved: candidate, rosterMatched: false }

  // 1. Exact full-name match
  const exact = attendees.find((a) => normalizeToken(a) === normCand)
  if (exact) return { resolved: exact, rosterMatched: true }

  // 2. Unambiguous exact first-name match
  const candFirst = normCand.split(/\s+/)[0]
  const firstMatches = attendees.filter((a) => normalizeToken(a).split(/\s+/)[0] === candFirst)
  if (firstMatches.length === 1) return { resolved: firstMatches[0], rosterMatched: true }

  // 3. Unambiguous ASR phonetic / edit-distance<=1 first-name match (length >= 4, e.g. "Mark" -> "Marc Laurent")
  if (candFirst.length >= 4 && firstMatches.length === 0) {
    const candPhon = phoneticFirstNameKey(candFirst)
    const fuzzyMatches = attendees.filter((a) => {
      const aFirst = normalizeToken(a).split(/\s+/)[0]
      if (!aFirst || aFirst.length < 4) return false
      return phoneticFirstNameKey(aFirst) === candPhon || (aFirst[0] === candFirst[0] && editDistanceAtMostOne(aFirst, candFirst))
    })
    if (fuzzyMatches.length === 1) return { resolved: fuzzyMatches[0], rosterMatched: true }
  }

  return { resolved: candidate, rosterMatched: false }
}

/** Extract self-introduction name from a single utterance, if any. */
export function extractSelfIntroName(text: string): string | null {
  for (const re of SELF_INTRO_PATTERNS) {
    const m = re.exec(text)
    if (m?.[1]) {
      const cleaned = cleanCandidateName(m[1])
      if (cleaned) return cleaned
    }
  }
  return null
}

/** Extract direct-address handoff names from a single utterance. */
export function extractAddressHandoffNames(text: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  for (const baseRe of ADDRESS_HANDOFF_PATTERNS) {
    const re = new RegExp(baseRe.source, baseRe.flags)
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const cleaned = m[1] ? cleanCandidateName(m[1]) : null
      if (!cleaned) continue
      const key = normalizeToken(cleaned)
      if (!seen.has(key)) {
        seen.add(key)
        found.push(cleaned)
      }
    }
  }
  return found
}

/**
 * Fuse screen OCR bindings, multilingual self-introductions, direct-address handoffs,
 * calendar attendee roster matching, and 1-on-1 / N-1 elimination into a conflict-free
 * cluster -> displayName map.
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
    const expanded = expandAgainstRoster(rawName, attendees, operatorName)
    if (!expanded) return
    // Roster-verified names get a +1.25x confidence bonus
    const finalWeight = expanded.rosterMatched ? weight * 1.25 : weight
    const normKey = normalizeToken(expanded.resolved)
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

  // Signal 2 & 3: Scan transcript for self-introductions and direct-address handoffs
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    const cluster = turn.name?.trim()
    const isAnon = Boolean(cluster && anonClusters.has(cluster))

    // Self-intro on an anonymous cluster directly names THIS cluster
    if (isAnon && cluster) {
      const intro = extractSelfIntroName(turn.text)
      if (intro) addVote(cluster, intro, 3.8, 'self-intro')
    }

    // Direct-address handoff from ANY speaker (including "you") names the NEXT distinct anonymous cluster
    const addressed = extractAddressHandoffNames(turn.text)
    if (addressed.length > 0) {
      for (let j = i + 1; j < turns.length && j <= i + ADDRESS_MAX_GAP_TURNS; j++) {
        const next = turns[j]
        if (next.t - turn.t > ADDRESS_WINDOW_MS) break
        const nextCluster = next.name?.trim()
        if (!nextCluster || !anonClusters.has(nextCluster)) continue
        if (nextCluster === cluster) continue
        for (const targetName of addressed) {
          addVote(nextCluster, targetName, 2.6, 'address-clue')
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

  // Signal 4 & 5: Calendar 1-on-1 & N-1 elimination
  const unresolvedClusters = [...anonClusters].filter((c) => !mapping.has(c))
  const remainingAttendees = attendees.filter((a) => !usedNames.has(normalizeToken(a)))

  if (unresolvedClusters.length === 1 && remainingAttendees.length === 1) {
    const soleCluster = unresolvedClusters[0]
    const soleAttendee = remainingAttendees[0]
    if (anonClusters.size === 1) {
      mapping.set(soleCluster, soleAttendee)
      sources.set(soleCluster, 'calendar-1on1')
    } else if (mapping.size >= 1) {
      // Exact N-1 elimination: every other attendee in this meeting is already matched!
      mapping.set(soleCluster, soleAttendee)
      sources.set(soleCluster, 'calendar-elimination')
    }
  }

  return { mapping, sources }
}
