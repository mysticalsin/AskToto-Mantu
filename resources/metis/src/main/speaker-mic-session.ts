/**
 * Microphone windows of one live meeting: which voice is the owner, and the label a room voice takes
 * in the same numbering as the loopback. Pure helpers so speaker-id.ts stays under its size cap.
 */
import type { SpeakerLabel } from './speaker-id-types'
import type { ActiveSystemVoice, MicVerdict, OwnerChange } from './speaker-mic-owner'
import { displayName, type RenamableSession } from './speaker-rename'

/** A microphone window is the loopback bleeding back while it was heard this recently. */
export const MIC_ACTIVE_MS = 10_000
/** Same cosine the loopback uses before it calls a window the owner's own voice. */
export const MIC_BLEED_THRESHOLD = 0.7

export function micSpeechMs(sampleCount: number, sampleRate: number): number {
  if (sampleCount <= 0 || sampleRate <= 0) return 0
  return Math.max(1, Math.round((sampleCount * 1000) / sampleRate))
}

/** The cluster label a shown name points at: the label itself, or the voice renamed to that name. */
export function clusterLabelShown(session: RenamableSession, shown: string): string {
  if (session.clusterer.centroid(shown)) return shown
  for (const [key, name] of session.aliases) if (name === shown) return key
  return shown
}

export function shownOwnerChange(session: RenamableSession, change: OwnerChange): OwnerChange {
  return {
    toOwner: change.toOwner ? displayName(session, change.toOwner) : null,
    former: change.former ? displayName(session, change.former) : null
  }
}

/** Give a room voice the next loopback number and remember the embedding behind that label. */
export function assignRoomVoice(session: RenamableSession, embedding: Float32Array, cap: number): string {
  const assigned = session.clusterer.assign(embedding)
  if (!assigned.forced) {
    const buf = session.clusterEmbeddings.get(assigned.label) ?? []
    session.clusterEmbeddings.set(assigned.label, buf)
    buf.push(embedding)
    if (buf.length > cap) buf.shift()
  }
  return assigned.label
}

export function rememberSystemVoice(
  list: ActiveSystemVoice[],
  label: string,
  centroid: Float32Array,
  at: number
): void {
  const next = { label, centroid, lastAt: at }
  const index = list.findIndex((voice) => voice.label === label)
  if (index >= 0) list[index] = next
  else list.push(next)
}

/** The label a microphone window reports. Null when it is the owner or bleed and nothing already shown must move. */
export function micVerdictLabel(
  verdict: MicVerdict,
  change: OwnerChange | null,
  speechMs: number,
  nameOf: (label: string) => string
): SpeakerLabel | null {
  const ownerChange = change ?? undefined
  if (verdict.kind === 'room') {
    return {
      name: nameOf(verdict.label),
      source: 'cluster',
      similarity: 1,
      confidence: 'high',
      speechMs,
      ...(ownerChange ? { ownerChange } : {})
    }
  }
  if (!ownerChange) return null
  return {
    name: '',
    source: 'cluster',
    similarity: 1,
    confidence: 'high',
    speechMs,
    ownerChange
  }
}
