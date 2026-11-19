/**
 * Live label merging for one keyed meeting session. A voice that drifts can open a second cluster ("Speaker 3")
 * for a person already shown as "Speaker 1". Every few windows the session merges clusters that turned out to be
 * one voice, always into the lower number, so no label already on screen is ever renumbered: the absorbed label
 * simply stops being handed out and the renderer is told to move its lines (`relabel`).
 */
import type { SpeakerClusterer } from './speaker-cluster'

/** A live session merges once per this many labelled THEM windows (count based, no timer). */
export const LIVE_MERGE_EVERY = 8
/** Centroid cosine above which two live clusters count as one voice. Provisional, see the SPK plan risks. */
export const LIVE_MERGE_THRESHOLD = 0.6

export interface MergeableSession {
  clusterer: SpeakerClusterer
  clusterEmbeddings: Map<string, Float32Array[]>
  /** Every absorbed -> surviving label this session has produced, chains already resolved. */
  merged: Map<string, string>
}

/** Merge the session's clusters that are one voice and fold the absorbed embedding buffers into their
 *  survivors (newest kept, at most `cap`). Returns this call's absorbed -> survivor entries. */
export function mergeSessionClusters(session: MergeableSession, threshold: number, cap: number): Map<string, string> {
  const absorbed = session.clusterer.mergeStable({ mergeThreshold: threshold })
  for (const [from, into] of absorbed) {
    const moved = session.clusterEmbeddings.get(from) ?? []
    session.clusterEmbeddings.delete(from)
    const folded = [...(session.clusterEmbeddings.get(into) ?? []), ...moved].slice(-cap)
    if (folded.length > 0) session.clusterEmbeddings.set(into, folded)
    // Earlier merges that ended at `from` now end at `into`.
    for (const [key, value] of session.merged) if (value === from) session.merged.set(key, into)
    session.merged.set(from, into)
  }
  return absorbed
}
