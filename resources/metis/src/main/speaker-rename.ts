/**
 * Naming the voices of one live meeting. The user renames "Speaker 2" to a person; every later window of that voice
 * comes back under the name, for this meeting only. A name never becomes a saved voiceprint: only the owner's own
 * voice is ever learned, and that happens elsewhere (speaker-id.ts), never from a rename.
 * Pure over a session's maps.
 */
import { validateSpeakerName } from '@shared/speaker-identity-ipc'
import type { SpeakerRenameOutcome, SpeakerSessionPrint } from './speaker-id-types'
import type { MergeableSession } from './speaker-session-merge'

export interface RenamableSession extends MergeableSession {
  /** Surviving cluster label -> the name the user gave that voice in this meeting. */
  aliases: Map<string, string>
}

export const newRenameState = (): Pick<RenamableSession, 'aliases'> => ({
  aliases: new Map()
})

export function clearRenameState(session: RenamableSession): void {
  session.aliases.clear()
}

/** What a cluster label is shown as: the name the user gave it, else the label. */
export const displayName = (session: RenamableSession, label: string): string => session.aliases.get(label) ?? label

/** The cluster a `from` points at: a cluster label (an absorbed one resolves to its survivor) or a name given to one. */
function clusterLabelFor(session: RenamableSession, from: string): string | null {
  const label = session.merged.get(from) ?? from
  if (session.clusterer.centroid(label)) return label
  for (const [key, name] of session.aliases) if (name === from) return key
  return null
}

/**
 * After clusters merged, names move with them: a name given to an absorbed cluster passes to its survivor unless the
 * survivor has one. Returns every line label that must now read differently (absorbed label -> what it is shown as,
 * plus a survivor that just took a name -> that name).
 */
export function carryNamesOver(session: RenamableSession, absorbed: ReadonlyMap<string, string>): Map<string, string> {
  const moves = new Map<string, string>()
  for (const [from, into] of absorbed) {
    const name = session.aliases.get(from)
    session.aliases.delete(from)
    if (name && !session.aliases.has(into)) {
      session.aliases.set(into, name)
      moves.set(into, name)
    }
    moves.set(from, displayName(session, into))
  }
  return moves
}

/** Copies of what the session heard behind each label, under the names the saved transcript will carry. */
export function exportPrints(session: RenamableSession): SpeakerSessionPrint[] {
  const prints: SpeakerSessionPrint[] = []
  for (const [label, embeddings] of session.clusterEmbeddings) {
    if (embeddings.length === 0) continue
    prints.push({
      label: displayName(session, label),
      windows: embeddings.length,
      embeddings: embeddings.map((embedding) => Float32Array.from(embedding))
    })
  }
  return prints
}

/** Name a voice for this meeting. `wantRemember` is answered, never honoured: another person is not saved. */
export function renameSpeaker(
  session: RenamableSession,
  from: string,
  to: string,
  wantRemember: boolean
): SpeakerRenameOutcome {
  const name = validateSpeakerName(to)
  if (!name) return { ok: false, remembered: false, reason: 'invalid-name' }
  const label = clusterLabelFor(session, from)
  if (!label) return { ok: false, remembered: false, reason: 'unknown-speaker' }
  session.aliases.set(label, name)
  return wantRemember
    ? { ok: true, remembered: false, reason: 'others-not-remembered' }
    : { ok: true, remembered: false }
}
