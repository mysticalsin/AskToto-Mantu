/**
 * Live-session roster bindings. The cluster key stays "Speaker n".
 * A roster name, a meeting-window name, or a user correction is a display label for that key.
 * Keyed import sessions never receive a name.
 *
 * Priority when sources disagree: user correction, then the Teams roster while the bot
 * is present, then the meeting-window reader. A disagreement clears the label. It does
 * not replace that label on the same read.
 */
import { acceptSpeakerName, foldSpeakerName } from '@shared/speaker-attribution/names'
import { cleanRosterDisplayName, canonicalRosterName } from '@shared/speaker-attribution/roster-names'

export const LIVE_ROSTER_SESSION = 'roster-live'
const CONFIRMATIONS = 2

export type SpeakerEvidenceSource = 'roster' | 'meeting-ui'

export function keyedRosterSession(sessionKey: string): string {
  return `keyed:${sessionKey}`
}

export interface WindowSpeakerRead {
  sessionId: string
  clusterLabel: string
  windowName: string
  activeAtMs: number
  speechStartMs: number
  speechEndMs: number
  /** Omitted reads are the Teams roster path and bind only a roster candidate. */
  source?: SpeakerEvidenceSource
}

interface StoredName {
  name: string
  source: SpeakerEvidenceSource
}

interface PendingRead {
  name: string
  windows: string[]
  source: SpeakerEvidenceSource
}

interface SessionBindings {
  bound: Map<string, StoredName>
  pending: Map<string, PendingRead>
  corrected: Map<string, string>
}

const sessions = new Map<string, SessionBindings>()
let candidates: string[] = []

export function teamsRosterCandidates(): readonly string[] {
  return [...candidates]
}

export function replaceRosterCandidates(names: readonly string[]): void {
  candidates = [...names]
  const state = sessions.get(LIVE_ROSTER_SESSION)
  if (!state) return
  const present = new Set(candidates)
  for (const [cluster, bound] of state.bound) {
    if (bound.source === 'meeting-ui') {
      if (candidates.length === 0) continue
      const canonical = canonicalRosterName(bound.name, candidates)
      if (!canonical || nameTaken(state, canonical, cluster)) {
        state.bound.delete(cluster)
        continue
      }
      state.bound.set(cluster, { name: canonical, source: 'roster' })
      continue
    }
    if (!present.has(bound.name)) state.bound.delete(cluster)
  }
  for (const [cluster, pending] of state.pending) {
    if (pending.source === 'meeting-ui') {
      if (candidates.length === 0) continue
      const canonical = canonicalRosterName(pending.name, candidates)
      if (!canonical) state.pending.delete(cluster)
      else state.pending.set(cluster, { ...pending, name: canonical, source: 'roster' })
      continue
    }
    if (!present.has(pending.name)) state.pending.delete(cluster)
  }
}

export function clearTeamsRosterBindings(sessionId?: string): void {
  if (sessionId === undefined) {
    sessions.clear()
    return
  }
  sessions.delete(sessionId)
}

export function resetTeamsRosterSession(): void {
  sessions.clear()
  candidates = []
}

export function labelVoiceCluster(sessionId: string, clusterLabel: string): string {
  const state = sessions.get(sessionId)
  if (!state) return clusterLabel
  return state.corrected.get(clusterLabel) ?? state.bound.get(clusterLabel)?.name ?? clusterLabel
}

export function noteRosterCorrection(sessionId: string, clusterLabel: string, name: string): void {
  if (sessionId !== LIVE_ROSTER_SESSION) return
  const cleaned = cleanRosterDisplayName(name)
  if (!cleaned) return
  const state = liveState()
  state.bound.delete(clusterLabel)
  state.pending.delete(clusterLabel)
  state.corrected.set(clusterLabel, cleaned)
}

export function remapRosterBindings(sessionId: string, mapping: ReadonlyMap<string, string>): void {
  if (sessionId !== LIVE_ROSTER_SESSION) return
  const state = sessions.get(sessionId)
  if (!state) return
  state.pending.clear()
  state.bound = remapLabels(state.bound, mapping, false)
  state.corrected = remapLabels(state.corrected, mapping, true)
  for (const label of state.corrected.keys()) state.bound.delete(label)
}

export function attributeWindowSpeaker(read: WindowSpeakerRead): string {
  const cluster = read.clusterLabel
  if (read.sessionId !== LIVE_ROSTER_SESSION) return cluster
  const state = liveState()
  const corrected = state.corrected.get(cluster)
  if (corrected) return corrected
  const current = state.bound.get(cluster)
  if (!overlaps(read)) return current?.name ?? cluster
  const proposed = resolveProposed(read)
  if (!proposed) return current?.name ?? cluster
  const key = speechWindowKey(read)
  if (current && !samePerson(current.name, proposed.name)) {
    state.bound.delete(cluster)
    if (nameTaken(state, proposed.name, cluster)) {
      state.pending.delete(cluster)
      return cluster
    }
    state.pending.set(cluster, { name: proposed.name, windows: [key], source: proposed.source })
    return cluster
  }
  if (nameTaken(state, proposed.name, cluster)) return current?.name ?? cluster
  if (current && samePerson(current.name, proposed.name)) return current.name
  const prior = state.pending.get(cluster)
  const same = prior !== undefined && samePerson(prior.name, proposed.name)
  const seen = same && prior ? prior.windows : []
  if (seen.includes(key)) return current?.name ?? cluster
  const windows = [...seen, key]
  const name = same && prior ? prior.name : proposed.name
  if (windows.length >= CONFIRMATIONS) {
    state.bound.set(cluster, { name, source: proposed.source })
    state.pending.delete(cluster)
    return name
  }
  state.pending.set(cluster, { name, windows, source: proposed.source })
  return cluster
}

function resolveProposed(read: WindowSpeakerRead): StoredName | null {
  const requested = read.source ?? 'roster'
  if (requested === 'meeting-ui' && candidates.length === 0) {
    const name = acceptSpeakerName(read.windowName, [])
    return name ? { name, source: 'meeting-ui' } : null
  }
  const canonical = canonicalRosterName(read.windowName, candidates)
  return canonical ? { name: canonical, source: 'roster' } : null
}

function liveState(): SessionBindings {
  let state = sessions.get(LIVE_ROSTER_SESSION)
  if (!state) {
    state = { bound: new Map(), pending: new Map(), corrected: new Map() }
    sessions.set(LIVE_ROSTER_SESSION, state)
  }
  return state
}

function samePerson(a: string, b: string): boolean {
  return foldSpeakerName(a) === foldSpeakerName(b)
}

function nameTaken(state: SessionBindings, name: string, cluster: string): boolean {
  for (const [label, bound] of state.bound) {
    if (label !== cluster && samePerson(bound.name, name)) return true
  }
  for (const [label, corrected] of state.corrected) {
    if (label !== cluster && samePerson(corrected, name)) return true
  }
  return false
}

function speechWindowKey(read: WindowSpeakerRead): string {
  return `${read.speechStartMs}\u0000${read.speechEndMs}`
}

function overlaps(read: WindowSpeakerRead): boolean {
  const { activeAtMs, speechStartMs, speechEndMs } = read
  if (!Number.isFinite(activeAtMs) || !Number.isFinite(speechStartMs) || !Number.isFinite(speechEndMs)) return false
  if (speechEndMs < speechStartMs) return false
  return activeAtMs >= speechStartMs && activeAtMs <= speechEndMs
}

function remapLabels<T extends string | StoredName>(
  source: Map<string, T>,
  mapping: ReadonlyMap<string, string>,
  keepSurvivor: boolean
): Map<string, T> {
  const groups = new Map<string, { name: string; old: string; value: T }[]>()
  for (const [oldLabel, value] of source) {
    const finalLabel = mapping.get(oldLabel) ?? oldLabel
    const list = groups.get(finalLabel) ?? []
    list.push({ name: labelOf(value), old: oldLabel, value })
    groups.set(finalLabel, list)
  }
  const next = new Map<string, T>()
  for (const [label, list] of groups) {
    const names = new Set(list.map((item) => item.name))
    if (names.size === 1) {
      next.set(label, list[0].value)
      continue
    }
    if (!keepSurvivor) continue
    const survivor = list.find((item) => item.old === label)
    if (survivor) next.set(label, survivor.value)
  }
  return next
}

function labelOf(value: string | StoredName): string {
  return typeof value === 'string' ? value : value.name
}
