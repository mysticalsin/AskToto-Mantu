import type { TranscriptLine } from './ipc'
import {
  SPEAKER_SEPARATION_UNAVAILABLE,
  SPEAKER_SEPARATION_WARMING,
  isSessionSpeakerLabel,
  isSpeakerSeparationNotice
} from './speaker-names'

const UNKNOWN_PLACEHOLDERS = new Set(['unknown', 'unknown speaker', 'them', 'speaker'])
const LETTER_CLUSTER_RE = /^speaker ([a-z])$/
const NUMBER_CLUSTER_RE = /^speaker (\d+)$/

/** Canonicalize anonymous cluster labels so `Speaker A` and `Speaker 1` never double-count. */
function canonicalSpeakerKey(normalized: string): string {
  const letter = LETTER_CLUSTER_RE.exec(normalized)
  if (letter) {
    const idx = letter[1].charCodeAt(0) - 96 // a -> 1
    return `speaker ${idx}`
  }
  const num = NUMBER_CLUSTER_RE.exec(normalized)
  if (num) return `speaker ${Number(num[1])}`
  return normalized
}

function wordCount(text: string): number {
  const trimmed = text.trim()
  return trimmed ? trimmed.split(/\s+/).length : 0
}

/** MQA-312: audio sides are not people. Unidentified mixed speech can establish only a lower bound. */
export function reviewSpeakerLabel(lines: readonly TranscriptLine[]): string {
  const stats = new Map<
    string,
    { anonymous: boolean; lines: number; words: number; channels: Set<TranscriptLine['speaker']> }
  >()
  const unnamed = new Set<TranscriptLine['speaker']>()
  let separationUnavailable = false
  let separationWarming = false
  let totalSpeechLines = 0

  for (const line of lines) {
    if (line.provisional || !line.text.trim()) continue
    if (line.speaker === 'unknown' && line.name === 'Note') continue // the app's own note, not a person
    totalSpeechLines += 1
    if (isSpeakerSeparationNotice(line.name)) {
      if (line.name?.trim() === SPEAKER_SEPARATION_UNAVAILABLE) separationUnavailable = true
      else separationWarming = true
      unnamed.add(line.speaker)
      continue
    }
    const raw =
      line.name
        ?.normalize('NFC')
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() ?? ''
    const lower = raw.toLowerCase()
    if (!lower || UNKNOWN_PLACEHOLDERS.has(lower)) {
      unnamed.add(line.speaker)
      continue
    }
    const key = canonicalSpeakerKey(lower)
    const anonymous = isSessionSpeakerLabel(raw) || LETTER_CLUSTER_RE.test(lower) || NUMBER_CLUSTER_RE.test(lower)
    const entry = stats.get(key) ?? {
      anonymous,
      lines: 0,
      words: 0,
      channels: new Set<TranscriptLine['speaker']>()
    }
    entry.lines += 1
    entry.words += wordCount(line.text)
    entry.channels.add(line.speaker)
    if (!anonymous) entry.anonymous = false
    stats.set(key, entry)
  }

  // On real multi-turn meetings (>= 15 speech lines), filter phantom single-utterance anonymous
  // micro-clusters (<= 3 words) spawned by streaming diarization crosstalk/noise so 4 real
  // speakers never inflate into 16. Named human speakers and small transcripts are never pruned.
  const establishedCount = [...stats.values()].filter((s) => !s.anonymous || s.lines >= 2 || s.words > 3).length
  const prunePhantomAnonymous = totalSpeechLines >= 15 && establishedCount >= 2

  const names = new Set<string>()
  const named = { you: new Set<string>(), them: new Set<string>(), unknown: new Set<string>() }
  for (const [key, entry] of stats) {
    if (prunePhantomAnonymous && entry.anonymous && entry.lines === 1 && entry.words <= 3) {
      continue
    }
    names.add(key)
    for (const ch of entry.channels) named[ch].add(key)
  }

  if ((separationUnavailable || separationWarming) && named.them.size === 0 && named.unknown.size === 0) {
    return separationUnavailable ? SPEAKER_SEPARATION_UNAVAILABLE : SPEAKER_SEPARATION_WARMING
  }

  let count = names.size
  const unnamedYou = unnamed.has('you') && named.you.size === 0
  const unnamedThem = unnamed.has('them') && named.them.size === 0
  // Mic speech establishes You separately from named remote speakers (and vice versa), but an
  // identity on a mixed/unknown channel could already be that person. Never add it twice by guessing.
  if (unnamedYou) count = Math.max(count, named.them.size + 1)
  if (unnamedThem) count = Math.max(count, named.you.size + 1)
  if (unnamedYou && unnamedThem) count = Math.max(count, 2)
  if (count === 0) return 'Speakers not yet identified'

  const uncertain = unnamed.has('them') || unnamed.has('unknown') || (unnamedYou && named.unknown.size > 0)
  return `${uncertain ? 'At least ' : ''}${count} speaker${count === 1 ? '' : 's'}`
}
