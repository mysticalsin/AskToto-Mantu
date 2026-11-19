/**
 * Speaker-name remapping helpers for multi-speaker transcripts.
 *
 * Live diarization labels unknown voices as "Speaker N" (session clusters). At meeting end a merge
 * pass may collapse over-split clusters (Speaker 3 → Speaker 1). Users can also rename a cluster to
 * a real person. Both paths produce a from→to map applied to TranscriptLine.name without touching
 * the channel enum (you / them / unknown).
 */
import type { TranscriptLine } from './ipc'

/** Session cluster labels look like "Speaker 1", "Speaker 12". Enrolled names do not. */
export function isSessionSpeakerLabel(name: string | undefined | null): boolean {
  if (!name) return false
  return /^Speaker \d+$/i.test(name.trim())
}

/** Shown after a voice-derived label the app is not sure of: "Speaker 2 (not sure)". */
export const UNSURE_SUFFIX = ' (not sure)'

export function withUnsureSuffix(name: string, unsure: boolean | undefined): string {
  return unsure && name && !name.endsWith(UNSURE_SUFFIX) ? `${name}${UNSURE_SUFFIX}` : name
}

/** Inverse of withUnsureSuffix: the label without the suffix, and whether it carried one. */
export function splitUnsureSuffix(label: string): { name: string; unsure: boolean } {
  if (!label.endsWith(UNSURE_SUFFIX)) return { name: label, unsure: false }
  return { name: label.slice(0, -UNSURE_SUFFIX.length), unsure: true }
}

/** The line without its `unsure` mark: a confirmed person name is no longer a guess. */
export function clearUnsure<T extends object>(line: T): T {
  const { unsure: _unsure, ...rest } = line as T & { unsure?: boolean }
  return rest as T
}

/**
 * Apply a from→to speaker-name map to transcript lines. Lines without a name, or whose name is not
 * a key in the map, are unchanged. Empty / identity maps are a no-op (same array reference).
 */
export function remapTranscriptSpeakerNames<T extends Pick<TranscriptLine, 'name'>>(
  lines: readonly T[],
  mapping: ReadonlyMap<string, string> | Record<string, string>
): T[] {
  const map =
    mapping instanceof Map
      ? mapping
      : new Map(Object.entries(mapping).filter(([from, to]) => from && to && from !== to))
  if (map.size === 0) return lines as T[]
  let changed = false
  const out = lines.map((line) => {
    const from = line.name?.trim()
    if (!from) return line
    const to = map.get(from)
    if (!to || to === from) return line
    changed = true
    const renamed = { ...line, name: to }
    return isSessionSpeakerLabel(to) || isUnknownSpeakerLabel(to) ? renamed : clearUnsure(renamed)
  })
  return changed ? out : (lines as T[])
}

/** Collect distinct session cluster labels currently present on a transcript. */
export function sessionSpeakerLabels(lines: readonly Pick<TranscriptLine, 'name'>[]): string[] {
  const seen = new Set<string>()
  for (const line of lines) {
    const n = line.name?.trim()
    if (n && isSessionSpeakerLabel(n)) seen.add(n)
  }
  return [...seen].sort((a, b) => {
    const na = Number(a.replace(/\D/g, '')) || 0
    const nb = Number(b.replace(/\D/g, '')) || 0
    return na - nb || a.localeCompare(b)
  })
}

/** Honest visible labels when identity is unresolved or overlapping. */
export const UNKNOWN_SPEAKER_PREFIX = 'Unknown speaker'
export const OVERLAP_SPEAKER_LABEL = 'Overlapping speakers'

export function unknownSpeakerLabel(ordinal: number): string {
  const n = Number.isFinite(ordinal) && ordinal >= 1 ? Math.floor(ordinal) : 1
  return `${UNKNOWN_SPEAKER_PREFIX} ${n}`
}

export function isUnknownSpeakerLabel(name: string | undefined | null): boolean {
  if (!name) return false
  return new RegExp(`^${UNKNOWN_SPEAKER_PREFIX} \\d+$`, 'i').test(name.trim())
}

export function isOverlapSpeakerLabel(name: string | undefined | null): boolean {
  if (!name) return false
  return name.trim().toLowerCase() === OVERLAP_SPEAKER_LABEL.toLowerCase()
}

/**
 * Whether a live line name is still unresolved and may be upgraded by voiceprint / embed.
 * Confirmed person names must never be overwritten; session/unknown placeholders may.
 */
export function canUpgradeSpeakerLabel(name: string | undefined | null): boolean {
  if (!name?.trim()) return true
  return isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name)
}

/**
 * Mic-side ("you") label from the Métis user profile (name filled in onboarding/settings).
 * Name stays primary; when role (or title) is set, append as `Name · role`. Honest fallback
 * when empty — never invent a person name.
 */
export function micSpeakerLabel(
  profile?: { name?: string | null; role?: string | null; title?: string | null } | null
): string {
  const name = profile?.name?.trim() ?? ''
  if (!name) return 'You'
  const role = (profile?.role ?? profile?.title)?.trim() ?? ''
  if (role) return `${name} · ${role}`
  return name
}

/**
 * Map a cloud diarization cluster id to a session label ("Speaker N").
 * Provider ids are opaque clusters, not people — never invent a confirmed name here.
 * Numeric ids are shown 1-based (Deepgram 0 → Speaker 1; Soniox 1 → Speaker 2) so 0- and
 * 1-based providers never collide when both appear in one meeting timeline.
 */
export function sessionLabelFromCloudCluster(cluster: string | null | undefined): string {
  const raw = (cluster ?? '').trim()
  if (!raw || raw.toLowerCase() === 'unknown') return unknownSpeakerLabel(1)
  if (isSessionSpeakerLabel(raw) || isUnknownSpeakerLabel(raw) || isOverlapSpeakerLabel(raw)) {
    return raw
  }
  if (/^\d+$/.test(raw)) {
    const n = parseInt(raw, 10)
    return `Speaker ${n + 1}`
  }
  // Opaque non-numeric cluster — keep honest session shape, do not treat as a person.
  return `Speaker ${raw}`
}

/**
 * Primary visible label for a transcript line.
 * Confirmed name wins; session cluster stays "Speaker N"; unknown/overlap stay honest;
 * bare you/them roles are never invented as person names.
 * Optional youLabel (from micSpeakerLabel / profile) replaces generic "You" when set.
 */
export function transcriptDisplayName(
  line: Pick<{ name?: string; speaker: string; overlap?: boolean }, 'name' | 'speaker'> & {
    overlap?: boolean
    unsure?: boolean
  },
  opts?: { youLabel?: string | null }
): string {
  if (line.overlap || isOverlapSpeakerLabel(line.name)) return OVERLAP_SPEAKER_LABEL
  const name = line.name?.trim()
  if (name) return withUnsureSuffix(name, line.speaker !== 'you' && line.unsure)
  if (line.speaker === 'you') {
    const you = opts?.youLabel?.trim()
    return you || 'You'
  }
  if (line.speaker === 'them') return 'Them'
  return unknownSpeakerLabel(1)
}

/**
 * Apply confirmed participant names onto lines. Unmapped clusters become Unknown speaker N
 * (stable by cluster ordinal) rather than inventing a person. Overlap lines stay overlapping.
 */
export function applyConfirmedSpeakerNames<
  T extends { name?: string; speaker: string; overlap?: boolean }
>(
  lines: readonly T[],
  confirmed: ReadonlyMap<string, string> | Record<string, string>
): T[] {
  const map =
    confirmed instanceof Map
      ? confirmed
      : new Map(Object.entries(confirmed).filter(([from, to]) => from && to && from !== to))
  let unknownOrdinal = 0
  const clusterToUnknown = new Map<string, string>()
  return lines.map((line) => {
    if (line.overlap) return { ...line, name: OVERLAP_SPEAKER_LABEL }
    const from = line.name?.trim()
    if (from && map.has(from)) {
      const to = map.get(from)!
      return to === from ? line : { ...line, name: to }
    }
    if (from && !isSessionSpeakerLabel(from) && !isUnknownSpeakerLabel(from)) {
      return line // already a confirmed/enrolled-looking name
    }
    const key = from || `∅:${line.speaker}`
    let label = clusterToUnknown.get(key)
    if (!label) {
      unknownOrdinal += 1
      label = unknownSpeakerLabel(unknownOrdinal)
      clusterToUnknown.set(key, label)
    }
    if (line.name === label) return line
    return { ...line, name: label }
  })
}
