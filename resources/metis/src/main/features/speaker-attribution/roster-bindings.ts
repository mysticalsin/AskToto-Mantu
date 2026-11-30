/**
 * Live-session roster bindings. The cluster key stays "Speaker n".
 * A roster name or a user correction is a display label for that key.
 * Keyed import sessions never receive a roster name.
 */
import { cleanRosterDisplayName, canonicalRosterName } from '@shared/speaker-attribution/roster-names'

export const LIVE_ROSTER_SESSION = 'roster-live'
const CONFIRMATIONS = 2

export function keyedRosterSession(sessionKey: string): string {
  return `keyed:${sessionKey}`
}

/** True for the unkeyed live session and every keyed live meeting (`live:<startedAt>` / `keyed:live:<startedAt>`). */
export function isLiveRosterSessionId(id: string): boolean {
  return id === LIVE_ROSTER_SESSION || id.startsWith('live:') || id.startsWith('keyed:live:')
}

export interface WindowSpeakerRead {
  sessionId: string
  clusterLabel: string
  windowName: string
  activeAtMs: number
  speechStartMs: number
  speechEndMs: number
}

interface PendingRead {
  name: string
  windows: string[]
}

interface SessionBindings {
  bound: Map<string, string>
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
  const present = new Set(candidates)
  for (const [id, state] of sessions) {
    if (!isLiveRosterSessionId(id)) continue
    for (const [cluster, name] of state.bound) {
      if (!present.has(name)) state.bound.delete(cluster)
    }
    for (const [cluster, pending] of state.pending) {
      if (!present.has(pending.name)) state.pending.delete(cluster)
    }
  }
}

export function clearTeamsRosterBindings(sessionId?: string): void {
  if (sessionId === undefined) {
    sessions.clear()
    return
  }
  if (sessionId === LIVE_ROSTER_SESSION) {
    for (const id of [...sessions.keys()]) {
      if (isLiveRosterSessionId(id)) sessions.delete(id)
    }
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
  const own = state?.corrected.get(clusterLabel) ?? state?.bound.get(clusterLabel)
  if (own) return own
  if (isLiveRosterSessionId(sessionId) && sessionId !== LIVE_ROSTER_SESSION) {
    const shared = sessions.get(LIVE_ROSTER_SESSION)
    return shared?.corrected.get(clusterLabel) ?? shared?.bound.get(clusterLabel) ?? clusterLabel
  }
  return clusterLabel
}

export function noteRosterCorrection(sessionId: string, clusterLabel: string, name: string): void {
  if (!isLiveRosterSessionId(sessionId)) return
  const cleaned = cleanRosterDisplayName(name)
  if (!cleaned) return
  const state = liveState(sessionId)
  state.bound.delete(clusterLabel)
  state.pending.delete(clusterLabel)
  state.corrected.set(clusterLabel, cleaned)
}

export function noteLiveRosterCorrectionForAll(clusterLabel: string, name: string): void {
  const cleaned = cleanRosterDisplayName(name)
  if (!cleaned) return
  const targets = new Set<string>([LIVE_ROSTER_SESSION])
  for (const id of sessions.keys()) {
    if (isLiveRosterSessionId(id)) targets.add(id)
  }
  for (const id of targets) {
    const state = liveState(id)
    state.bound.delete(clusterLabel)
    state.pending.delete(clusterLabel)
    state.corrected.set(clusterLabel, cleaned)
  }
}

export function remapRosterBindings(sessionId: string, mapping: ReadonlyMap<string, string>): void {
  if (!isLiveRosterSessionId(sessionId)) return
  const state = sessions.get(sessionId)
  if (!state) return
  state.pending.clear()
  state.bound = remapLabels(state.bound, mapping, false)
  state.corrected = remapLabels(state.corrected, mapping, true)
  for (const label of state.corrected.keys()) state.bound.delete(label)
}

export function attributeWindowSpeaker(read: WindowSpeakerRead): string {
  const cluster = read.clusterLabel
  if (!isLiveRosterSessionId(read.sessionId)) return cluster
  const state = liveState(read.sessionId)
  const corrected = state.corrected.get(cluster)
  if (corrected) return corrected
  const current = state.bound.get(cluster)
  if (!overlaps(read)) return current ?? cluster
  const canonical = canonicalRosterName(read.windowName, candidates)
  if (!canonical) return current ?? cluster
  const key = speechWindowKey(read)
  if (current && current !== canonical) {
    state.bound.delete(cluster)
    if (nameTaken(state, canonical, cluster)) {
      state.pending.delete(cluster)
      return cluster
    }
    state.pending.set(cluster, { name: canonical, windows: [key] })
    return cluster
  }
  if (nameTaken(state, canonical, cluster)) return current ?? cluster
  if (current === canonical) return canonical
  const prior = state.pending.get(cluster)
  const seen = prior?.name === canonical ? prior.windows : []
  if (seen.includes(key)) return current ?? cluster
  const windows = [...seen, key]
  if (windows.length >= CONFIRMATIONS) {
    state.bound.set(cluster, canonical)
    state.pending.delete(cluster)
    return canonical
  }
  state.pending.set(cluster, { name: canonical, windows })
  return cluster
}

function liveState(sessionId: string = LIVE_ROSTER_SESSION): SessionBindings {
  let state = sessions.get(sessionId)
  if (!state) {
    state = { bound: new Map(), pending: new Map(), corrected: new Map() }
    sessions.set(sessionId, state)
  }
  return state
}

function nameTaken(state: SessionBindings, name: string, cluster: string): boolean {
  for (const [label, bound] of state.bound) {
    if (label !== cluster && bound === name) return true
  }
  for (const [label, bound] of state.corrected) {
    if (label !== cluster && bound === name) return true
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

function remapLabels(
  source: Map<string, string>,
  mapping: ReadonlyMap<string, string>,
  keepSurvivor: boolean
): Map<string, string> {
  const groups = new Map<string, { name: string; old: string }[]>()
  for (const [oldLabel, name] of source) {
    const finalLabel = mapping.get(oldLabel) ?? oldLabel
    const list = groups.get(finalLabel) ?? []
    list.push({ name, old: oldLabel })
    groups.set(finalLabel, list)
  }
  const next = new Map<string, string>()
  for (const [label, list] of groups) {
    const names = new Set(list.map((item) => item.name))
    if (names.size === 1) {
      next.set(label, list[0].name)
      continue
    }
    if (!keepSurvivor) continue
    const survivor = list.find((item) => item.old === label)
    if (survivor) next.set(label, survivor.name)
  }
  return next
}
