/**
 * Naming the voices of one live meeting. The user renames "Speaker 2" to a person; every later window of that voice
 * comes back under the name, and with "remember" on the voice becomes a saved voiceprint. The tick is the user's consent for that one voice: it needs no
 * global save opt-in and never switches that opt-in on, unless a managed lock holds saving off: then the lock wins.
 * Pure over a session's maps: persistence and the opt-in come in through `RenameDeps`.
 */
import { validateSpeakerName } from '@shared/speaker-identity-ipc'
import { meanEmbedding } from './speaker-cluster'
import type { SpeakerRenameOutcome, SpeakerSessionPrint } from './speaker-id-types'
import type { MergeableSession } from './speaker-session-merge'

/** A voice needs this many windows behind it before it becomes a voiceprint. Never fewer. */
export const REMEMBER_MIN_WINDOWS = 2

export interface RenamableSession extends MergeableSession {
  /** Surviving cluster label -> the name the user gave that voice in this meeting. */
  aliases: Map<string, string>
  /** Labels whose "remember this voice" waits for a second window (label -> name). */
  queued: Map<string, string>
}

export interface RenameDeps {
  /** Saves one voice the user explicitly ticked "Remember this voice" for, whatever the global save setting is. */
  enroll(name: string, embeddings: readonly Float32Array[]): boolean
  /** True while a managed lock holds saving off: the tick then saves nothing and is not queued. */
  rememberBlocked(): boolean
  /** True when this voice already matches a saved profile under a different name. */
  matchesOtherProfile(embedding: Float32Array, name: string): boolean
}

export const newRenameState = (): Pick<RenamableSession, 'aliases' | 'queued'> => ({
  aliases: new Map(),
  queued: new Map()
})

export function clearRenameState(session: RenamableSession): void {
  session.aliases.clear()
  session.queued.clear()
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
    const queued = session.queued.get(from)
    session.aliases.delete(from)
    session.queued.delete(from)
    if (name && !session.aliases.has(into)) {
      session.aliases.set(into, name)
      moves.set(into, name)
    }
    if (queued && !session.queued.has(into)) session.queued.set(into, queued)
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

/** Enrol the cluster's buffer under `name` when it is deep enough and the voice is not someone else's. */
function remember(session: RenamableSession, deps: RenameDeps, label: string, name: string): SpeakerRenameOutcome {
  if (deps.rememberBlocked()) {
    session.queued.delete(label)
    return { ok: true, remembered: false, reason: 'saving-off' }
  }
  const embeddings = session.clusterEmbeddings.get(label) ?? []
  if (embeddings.length < REMEMBER_MIN_WINDOWS) {
    session.queued.set(label, name)
    return { ok: true, remembered: false, reason: 'need-more-speech' }
  }
  session.queued.delete(label)
  const centroid = meanEmbedding(embeddings)
  if (!centroid || deps.matchesOtherProfile(centroid, name)) return { ok: true, remembered: false }
  return { ok: true, remembered: deps.enroll(name, embeddings) }
}

export function renameSpeaker(
  session: RenamableSession,
  deps: RenameDeps,
  from: string,
  to: string,
  wantRemember: boolean
): SpeakerRenameOutcome {
  const name = validateSpeakerName(to)
  if (!name) return { ok: false, remembered: false, reason: 'invalid-name' }
  const label = clusterLabelFor(session, from)
  if (!label) return { ok: false, remembered: false, reason: 'unknown-speaker' }
  session.aliases.set(label, name)
  session.queued.delete(label)
  if (!wantRemember) return { ok: true, remembered: false }
  return remember(session, deps, label, name)
}

/** At close: voices the user asked to remember that reached the minimum since. Fewer windows enrol nothing. */
export function enrollQueued(session: RenamableSession, deps: RenameDeps): void {
  for (const [label, name] of session.queued) {
    if ((session.clusterEmbeddings.get(label)?.length ?? 0) >= REMEMBER_MIN_WINDOWS)
      remember(session, deps, label, name)
  }
  session.queued.clear()
}
