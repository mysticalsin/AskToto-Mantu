import type { TranscriptLine } from './ipc'
import { clearUnsure, isReservedSpeakerName } from './speaker-names'
import { addressCandidates, transcriptSpeakerKey } from './speaker-name-clues'
import {
  addressIsIndependent,
  correctSpeakerName,
  lifecycleFromLine,
  persistedNameState,
  suggestionNameWasReplaced,
  transitionSpeakerName
} from './speaker-name-confirmation'

/**
 * Speaker Intelligence (Phases A/B) — pure helpers for turning a Microsoft Teams meeting transcript into
 * resolved human names on Métis's own local transcript lines.
 *
 * Two independent pieces live here, both pure (no I/O, no Date.now(), fully unit-testable):
 *   - parseTeamsVtt: turns the raw WebVTT text Graph returns (see main/graph-transcript.ts) into a flat
 *     list of {name, text, tSec} cues. A plain string→data parser has no need for Node/Electron APIs, so
 *     it lives here rather than duplicated in (or awkwardly re-exported from) the main-only network module.
 *   - applySpeakerNames: aligns those cues against Métis's OWN transcript lines (captured live, per audio
 *     channel — mic vs. system audio) by text-overlap + time proximity, and layers a resolved `name` on
 *     top. It NEVER touches `speaker` (them/you/unknown) — that side-attribution is already trustworthy
 *     (it comes from which channel captured the line); `name` is additive context only.
 */

/** One cue parsed out of a Teams transcript VTT file. `tSec` is whatever time base the caller's cues use
 *  — parseTeamsVtt returns cue-relative seconds (WebVTT's own convention); main/graph-transcript.ts shifts
 *  them onto the same absolute epoch-seconds base as TranscriptLine.t before calling applySpeakerNames. */
export interface VttEntry {
  name: string
  text: string
  tSec: number
}

const TIMESTAMP_RE = /(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})\.(\d{3})/
// Teams' <v Display Name>text</v> "voice span" tag (WebVTT spec). The closing tag is technically optional
// in WebVTT itself; tolerate its absence rather than dropping the cue.
const VOICE_TAG_CLOSED_RE = /^<v\s+([^>]+)>([\s\S]*?)<\/v>\s*$/i
const VOICE_TAG_OPEN_RE = /^<v\s+([^>]+)>([\s\S]*)$/i

function timestampToSeconds(h: string, m: string, s: string, ms: string): number {
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000
}

/**
 * Parse a WebVTT transcript (Graph's `/transcripts/{id}/content?$format=text/vtt`) into cues. Tolerant by
 * design — cue identifier lines (Graph prefixes every cue with a GUID), a missing closing `</v>` tag, and
 * a cue with no voice tag at all (name '') are all handled without throwing; a malformed block is simply
 * skipped rather than aborting the whole parse. Never throws; '' / non-string input yields [].
 */
export function parseTeamsVtt(vtt: string): VttEntry[] {
  const entries: VttEntry[] = []
  if (!vtt || typeof vtt !== 'string') return entries

  // WebVTT cues are separated by a blank line. Splitting on that boundary first, then looking for the
  // timestamp line WITHIN each block, sidesteps the "WEBVTT" header (+ optional metadata) and any "NOTE"
  // blocks entirely — neither ever contains a "-->" line, so both fall through the guard below for free.
  const blocks = vtt.replace(/\r\n/g, '\n').split(/\n\s*\n/)
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    if (!lines.length) continue

    const tsIndex = lines.findIndex((l) => TIMESTAMP_RE.test(l))
    if (tsIndex === -1) continue // header/NOTE/malformed block — nothing to parse here

    const m = TIMESTAMP_RE.exec(lines[tsIndex])
    if (!m) continue
    const tSec = timestampToSeconds(m[1], m[2], m[3], m[4])

    const payload = lines
      .slice(tsIndex + 1)
      .join(' ')
      .trim()
    if (!payload) continue

    const voiceMatch = VOICE_TAG_CLOSED_RE.exec(payload) || VOICE_TAG_OPEN_RE.exec(payload)
    if (voiceMatch) {
      entries.push({ name: voiceMatch[1].trim(), text: voiceMatch[2].trim(), tSec })
    } else {
      entries.push({ name: '', text: payload, tSec })
    }
  }
  return entries
}

// --- Alignment ---------------------------------------------------------------------------------------

/** How close (in ms) a local line's timestamp must be to a VTT cue's to even be considered a candidate
 *  match. Generous on purpose: the local line's `t` is when Métis's own ASR finished a chunk, the VTT
 *  cue's is Teams' own transcription pipeline — the two can legitimately drift tens of seconds apart on
 *  the very same utterance without either being "wrong". */
const MATCH_WINDOW_MS = 45_000
// A line only needs cues from its own 45s bucket and the buckets on either side.
// Past this many candidates the nested scan stops being the cheap path, so the
// bucket is scored through a token posting list instead. The acceptance rule
// does not change: same window, same overlap, same fail-closed name conflict.
const DIRECT_CANDIDATE_LIMIT = 48

/** Minimum normalized token-overlap (Jaccard) for a candidate to count as a real match. */
const MATCH_THRESHOLD = 0.5
// One- or two-word acknowledgements recur across speakers and are not identity evidence, even when
// their overlap is perfect. Repeated words count once, just as they do in the overlap score.
const MIN_MATCH_TOKENS = 3
const CLUSTER_LABEL_RE = /^Speaker \d+$/

/** Lowercased, punctuation-stripped word set. Unicode-aware (\p{L}/\p{N}) because Métis transcribes any
 *  spoken language, not just English (see ipc.ts's outputLanguage setting). */
function isWordChar(text: string, index: number): { word: boolean; width: number } {
  const code = text.charCodeAt(index)
  // ASCII letters and digits are the common case. Everything else still uses the
  // same Unicode letter/number classes as the old regular expression.
  if (code < 128) return { word: (code >= 48 && code <= 57) || (code >= 97 && code <= 122), width: 1 }
  const point = text.codePointAt(index) ?? code
  const width = point > 0xffff ? 2 : 1
  return { word: /\p{L}|\p{N}/u.test(String.fromCodePoint(point)), width }
}

function tokenize(text: string): Set<string> {
  const lower = text.toLowerCase()
  const out = new Set<string>()
  let start = -1
  for (let i = 0; i < lower.length; ) {
    const char = isWordChar(lower, i)
    if (char.word) {
      if (start < 0) start = i
      i += char.width
      continue
    }
    if (start >= 0) out.add(lower.slice(start, i))
    start = -1
    i += char.width
  }
  if (start >= 0) out.add(lower.slice(start))
  return out
}

/** Jaccard similarity, but no qualifying identity match without enough shared distinct words. */
function matchScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const t of a) if (b.has(t)) intersection++
  if (intersection < MIN_MATCH_TOKENS) return 0
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * Layer resolved human names onto Métis's own transcript lines using a Teams transcript's cues.
 *
 * `speaker` (them/you/unknown) is never read for matching purposes and never written — it is already
 * trustworthy (assigned live from which audio channel captured the line) and comes back exactly as
 * given. `name` is purely additive:
 *
 *  - An existing non-cluster name is preserved, unless it is still a one-clue suggestion. Automatic
 *    matching must not overwrite an established identity or a user's correction.
 *  - An unnamed 'you' line gets `opts.operatorName` directly, with no text matching at all, whenever it's
 *    provided (the signed-in account's own display name, see main/auth.ts's authStatus().name). Local-mic
 *    audio is attributed to the operator. That attribution is not a two-clue confirmation and cannot
 *    override an already named person.
 *  - Every other line (and 'you' lines when no operatorName was given) is matched against `entries` by
 *    normalized-token overlap within a generous time window (see MATCH_WINDOW_MS/MATCH_THRESHOLD above).
 *    A match requires at least three shared distinct words, and all qualifying cues must agree on one
 *    name. Competing names fail closed, regardless of cue order or a slightly higher overlap score.
 *    A cue with an empty/blank name never assigns a name, since there is nothing informative to add.
 *    A cue whose display name folds to the reserved operator voiceprint is treated the same way.
 *  - One agreeing Teams name is a suggestion (`nameState: 'suggestion'`). It becomes `confirmed`, and
 *    may show a review badge, only when a different speaker addresses that name on an adjacent turn
 *    (see speaker-name-confirmation.ts). Two Teams cues are still one kind of clue. A greeting the
 *    matched speaker says, a far greeting, or a surname on its own stays a suggestion.
 *  - A line marked `corrected-by-user`, or a saved suggestion whose name no longer matches the Teams
 *    cue, is a manual correction. Automatic matching does not replace it.
 *  - A line with no qualifying candidate is returned completely untouched — not even a `name: undefined`
 *    key is added — which is the common case for a line whose Teams counterpart wasn't transcribed, or
 *    for a meeting that has no Teams transcript at all (entries === []).
 *
 * Pure and deterministic: no Date.now(), no mutation of the input array or its line objects.
 */
export function applySpeakerNames(
  lines: TranscriptLine[],
  entries: VttEntry[],
  opts?: { operatorName?: string }
): { lines: TranscriptLine[]; named: number } {
  const requestedOperator = opts?.operatorName ?? ''
  const operatorName =
    requestedOperator.trim() && !isReservedSpeakerName(requestedOperator) ? requestedOperator.trim() : ''
  let named = 0

  const items = entries.map((entry) => {
    const tokens = tokenize(entry.text)
    return { entry, tokens, size: tokens.size, name: entry.name.trim(), tMs: entry.tSec * 1000 }
  })
  const buckets = new Map<number, number[]>()
  for (let index = 0; index < items.length; index++) {
    const key = Math.floor((items[index]!.entry.tSec * 1000) / MATCH_WINDOW_MS)
    const list = buckets.get(key)
    if (list) list.push(index)
    else buckets.set(key, [index])
  }
  const tokenId = new Map<string, number>()
  const intern = (token: string): number => {
    let id = tokenId.get(token)
    if (id === undefined) tokenId.set(token, (id = tokenId.size))
    return id
  }
  const itemIds: number[][] = []
  const idsOf = (index: number): number[] => {
    const cached = itemIds[index]
    if (cached) return cached
    const ids: number[] = []
    for (const token of items[index]!.tokens) ids.push(intern(token))
    itemIds[index] = ids
    return ids
  }
  const postingCache = new Map<number, number[][]>()
  const counts = new Uint16Array(items.length)
  const touched = new Int32Array(items.length)

  const nearby = (lineBucket: number): number[] => {
    const out: number[] = []
    for (const key of [lineBucket - 1, lineBucket, lineBucket + 1]) {
      const list = buckets.get(key)
      if (list) out.push(...list)
    }
    return out
  }

  const postingsFor = (lineBucket: number): number[][] => {
    const cached = postingCache.get(lineBucket)
    if (cached) return cached
    const postings: number[][] = []
    for (const key of [lineBucket - 1, lineBucket, lineBucket + 1]) {
      const list = buckets.get(key)
      if (!list) continue
      for (let n = 0; n < list.length; n++) {
        const index = list[n]!
        const ids = idsOf(index)
        for (let t = 0; t < ids.length; t++) {
          const id = ids[t]!
          let arr = postings[id]
          if (!arr) postings[id] = arr = []
          arr.push(index)
        }
      }
    }
    postingCache.set(lineBucket, postings)
    return postings
  }

  const result = lines.map((line, index) => {
    const lifecycle = lifecycleFromLine(line)
    if (lifecycle === 'corrected-by-user') return line

    const existingName = line.name?.trim() ?? ''
    if (existingName && !CLUSTER_LABEL_RE.test(existingName) && lifecycle !== 'suggested') return line

    if (line.speaker === 'you' && operatorName) {
      // A mic line that already carries a room voice stays that voice. Only the owner's own line takes the typed name.
      if (existingName && existingName !== 'You') return line
      named++
      if (line.nameState === undefined) return { ...line, name: operatorName }
      const { nameState: _drop, ...rest } = line
      return { ...rest, name: operatorName }
    }

    let matchedName: string | null = null
    const lineTokens = tokenize(line.text)
    const lineBucket = Math.floor(line.t / MATCH_WINDOW_MS)
    const candidates = nearby(lineBucket)
    // Ordinary letters and spaces cannot be the reserved operator key. The full fold stays for
    // underscores and non-ASCII confusables, which is what the reserved-name tests use.
    const usable = (name: string): boolean => {
      if (name.length === 0) return false
      for (let i = 0; i < name.length; i++) {
        const code = name.charCodeAt(i)
        if (code === 95 || code > 127) return !isReservedSpeakerName(name)
      }
      return true
    }
    const accept = (index: number, score: number): boolean => {
      if (score < MATCH_THRESHOLD) return false
      const item = items[index]!
      if (!usable(item.name)) return false // blank, or the reserved operator key
      if (Math.abs(item.tMs - line.t) > MATCH_WINDOW_MS) return false
      if (matchedName && item.name !== matchedName) return true
      matchedName = item.name
      return false
    }

    if (candidates.length <= DIRECT_CANDIDATE_LIMIT) {
      for (const index of candidates) {
        if (accept(index, matchScore(lineTokens, items[index]!.tokens))) return line
      }
    } else {
      const postings = postingsFor(lineBucket)
      const lineIds: number[] = []
      for (const token of lineTokens) lineIds.push(intern(token))
      let nTouch = 0
      for (let t = 0; t < lineIds.length; t++) {
        const list = postings[lineIds[t]!]
        if (!list) continue
        for (let p = 0; p < list.length; p++) {
          const index = list[p]!
          if (counts[index]++ === 0) touched[nTouch++] = index
        }
      }
      let conflict = false
      const lineSize = lineTokens.size
      for (let i = 0; i < nTouch; i++) {
        const index = touched[i]!
        const intersection = counts[index] ?? 0
        counts[index] = 0
        if (conflict || intersection < MIN_MATCH_TOKENS) continue
        const item = items[index]!
        const union = lineSize + item.size - intersection
        if (union === 0 || intersection / union < MATCH_THRESHOLD) continue
        if (!usable(item.name) || Math.abs(item.tMs - line.t) > MATCH_WINDOW_MS) continue
        if (matchedName && item.name !== matchedName) {
          conflict = true
          continue
        }
        matchedName = item.name
      }
      if (conflict) return line
    }
    if (!matchedName) return line
    if (
      lifecycle === 'suggested' &&
      existingName &&
      !CLUSTER_LABEL_RE.test(existingName) &&
      suggestionNameWasReplaced(existingName, matchedName)
    ) {
      named++
      return correctSpeakerName(line, existingName)
    }
    named++
    const independentAddress = addressIsIndependent(
      matchedName,
      transcriptSpeakerKey(line),
      addressCandidates(lines, index)
    )
    const next = transitionSpeakerName(lifecycle === 'suggested' ? 'suggested' : 'unknown', {
      type: 'observe',
      displayName: true,
      independentAddress
    })
    const state = persistedNameState(next)
    const namedLine = { ...line, name: matchedName, ...(state ? { nameState: state } : {}) }
    // A confirmed person name is no longer a voice guess. A one-clue suggestion keeps the unsure mark.
    return state === 'confirmed' ? clearUnsure(namedLine) : namedLine
  })

  return { lines: result, named }
}

// --- Auto-enrollment flywheel join (P2, SPEAKER-INTELLIGENCE-PLAN §3.4) -----------------------------

/**
 * The pure diff behind the Teams-VTT auto-enrollment flywheel: a THEM line's `name` field holds a live
 * SESSION cluster label ("Speaker N", from speaker-id.ts's labelWindow) BEFORE applySpeakerNames runs.
 * If VTT alignment just resolved that same line to a real name, the pairing (clusterLabel -> name) is
 * exactly the evidence needed to fold that cluster's buffered embeddings into a permanent voiceprint —
 * "Speaker N in THIS session IS Jane Doe" — with zero user effort (main/index.ts's backfillSpeakerNames
 * feeds the result to speaker-id.ts's autoEnrollFromLabeledWindows).
 *
 * Pure and index-aligned: `before`/`after` must be the SAME lines array before/after an applySpeakerNames
 * call (same length, same order — applySpeakerNames never reorders or drops lines). Restricted to
 * `speaker === 'them'`: 'you' lines get the operator's name directly (no clustering ever happened for
 * them), so a 'you' line's pre-existing name is never a cluster label. A cluster contributes one pairing
 * only when all resolved names agree. A one-clue suggestion, a manual correction, a reserved operator
 * name, or conflicting evidence must never become a permanent voiceprint.
 */
export function clusterNamePairsFromAlignment(
  before: readonly TranscriptLine[],
  after: readonly TranscriptLine[]
): { clusterLabel: string; name: string }[] {
  const resolved = new Map<string, string | null>()
  const len = Math.min(before.length, after.length)
  for (let i = 0; i < len; i++) {
    const prior = before[i]
    const next = after[i]
    if (prior.speaker !== 'them') continue
    const priorLabel = prior.name
    if (!priorLabel || !CLUSTER_LABEL_RE.test(priorLabel)) continue
    const name = next.name?.trim()
    if (
      !name ||
      CLUSTER_LABEL_RE.test(name) ||
      isReservedSpeakerName(name) ||
      next.nameState === 'suggestion' ||
      next.nameState === 'corrected-by-user'
    )
      continue
    if (!resolved.has(priorLabel)) resolved.set(priorLabel, name)
    else if (resolved.get(priorLabel) !== name) resolved.set(priorLabel, null)
  }
  return Array.from(resolved).flatMap(([clusterLabel, name]) => (name ? [{ clusterLabel, name }] : []))
}
