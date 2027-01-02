/**
 * Speaker-name remapping helpers for multi-speaker transcripts.
 *
 * Live diarization labels unknown voices as "Speaker N" (session clusters). At meeting end a merge
 * pass may collapse over-split clusters (Speaker 3 → Speaker 1). Users can also rename a cluster to
 * a real person. Both paths produce a from→to map applied to TranscriptLine.name without touching
 * the channel enum (you / them / unknown).
 */
import type { TranscriptLine } from './ipc'
import { isReservedSpeakerName } from './speaker-corrections'

export {
  UNKNOWN_SPEAKER_NAME,
  applySpeakerCorrection,
  isReservedSpeakerName,
  type AppliedSpeakerCorrectionState,
  type SpeakerActionItem,
  type SpeakerCorrectionAuditEntry,
  type SpeakerCorrectionError,
  type SpeakerCorrectionOp,
  type SpeakerCorrectionResult,
  type SpeakerCorrectionState
} from './speaker-corrections'

/** Session labels look like "Speaker 1" or "Speaker A". Enrolled names do not. */
export function isSessionSpeakerLabel(name: string | undefined | null): boolean {
  if (!name) return false
  return /^Speaker (?:\d+|[A-Z])$/i.test(name.trim())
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
    if (!to || to === from || isReservedSpeakerName(to)) return line
    changed = true
    return { ...line, name: to }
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
  return new RegExp(`^${UNKNOWN_SPEAKER_PREFIX}(?: \\d+)?$`, 'i').test(name.trim())
}

export function isOverlapSpeakerLabel(name: string | undefined | null): boolean {
  if (!name) return false
  return name.trim().toLowerCase() === OVERLAP_SPEAKER_LABEL.toLowerCase()
}

/** Shown while the embedding model is still loading. A later label may replace it. */
export const SPEAKER_SEPARATION_WARMING = 'Speaker separation is warming up'
/** Shown when speaker identification is on and this window produced no voice label. */
export const SPEAKER_SEPARATION_UNAVAILABLE = 'Speaker separation unavailable'

export function isSpeakerSeparationNotice(name: string | undefined | null): boolean {
  const text = name?.trim()
  return text === SPEAKER_SEPARATION_WARMING || text === SPEAKER_SEPARATION_UNAVAILABLE
}

/**
 * Whether a live line name is still unresolved and may be upgraded by voiceprint / embed.
 * Confirmed person names must never be overwritten; session/unknown placeholders may.
 */
export function canUpgradeSpeakerLabel(name: string | undefined | null): boolean {
  if (!name?.trim()) return true
  if (isSpeakerSeparationNotice(name)) return true
  return isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name)
}

function labelText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Visible name for one system-audio window. Roster display wins over the cluster key. */
export function systemSpeakerFeed(
  label: { name?: string; displayName?: string } | null,
  timedOut: boolean
): { kind: 'name'; name: string } | { kind: 'notice'; name: string; separation: 'warming' | 'unavailable' } {
  const roster = labelText(label?.displayName)
  const cluster = labelText(label?.name)
  const rosterName = roster && !isSpeakerSeparationNotice(roster) ? roster : ''
  const clusterName = cluster && !isSpeakerSeparationNotice(cluster) ? cluster : ''
  const visible = rosterName || clusterName
  if (visible) return { kind: 'name', name: visible }
  if (timedOut) return { kind: 'notice', name: SPEAKER_SEPARATION_WARMING, separation: 'warming' }
  return { kind: 'notice', name: SPEAKER_SEPARATION_UNAVAILABLE, separation: 'unavailable' }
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
 * Numeric ids are shown 1-based (a provider cluster of 0 is Speaker 1).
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
  },
  opts?: { youLabel?: string | null }
): string {
  if (line.overlap || isOverlapSpeakerLabel(line.name)) return OVERLAP_SPEAKER_LABEL
  const name = line.name?.trim()
  if (name) {
    if (isSessionSpeakerLabel(name) || isUnknownSpeakerLabel(name) || isOverlapSpeakerLabel(name)) {
      return name
    }
    return name
  }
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
export function applyConfirmedSpeakerNames<T extends { name?: string; speaker: string; overlap?: boolean }>(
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
      if (!to || to === from || isReservedSpeakerName(to)) return line
      return { ...line, name: to }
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

/**
 * A live name button works on a line that carries a voice label or a name: a press renames that voice's lines. A line
 * without one has nothing to rename, the status words stand for no voice, and the person's own lines are theirs.
 */
export function canNameLiveVoice(line: { speaker: string; name?: string; overlap?: boolean }): boolean {
  const name = line.name?.trim()
  if (line.speaker === 'you' || line.overlap || !name) return false
  return !isOverlapSpeakerLabel(name) && !isSpeakerSeparationNotice(name)
}
