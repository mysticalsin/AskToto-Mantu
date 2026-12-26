/**
 * Names the person gave to live voice clusters. The cluster key stays "Speaker n"; a correction is a display
 * label for that key. Keyed import sessions never receive one.
 */
import { cleanRosterDisplayName } from '@shared/speaker-attribution/roster-names'

export const LIVE_ROSTER_SESSION = 'roster-live'

export function keyedRosterSession(sessionKey: string): string {
  return `keyed:${sessionKey}`
}

/** True for the unkeyed live session and every keyed live meeting (`live:<startedAt>` / `keyed:live:<startedAt>`). */
export function isLiveRosterSessionId(id: string): boolean {
  return id === LIVE_ROSTER_SESSION || id.startsWith('live:') || id.startsWith('keyed:live:')
}

/** Cluster label to corrected name, per session. */
const sessions = new Map<string, Map<string, string>>()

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
}

export function labelVoiceCluster(sessionId: string, clusterLabel: string): string {
  const own = sessions.get(sessionId)?.get(clusterLabel)
  if (own) return own
  if (isLiveRosterSessionId(sessionId) && sessionId !== LIVE_ROSTER_SESSION) {
    return sessions.get(LIVE_ROSTER_SESSION)?.get(clusterLabel) ?? clusterLabel
  }
  return clusterLabel
}

export function noteLiveRosterCorrectionForAll(clusterLabel: string, name: string): void {
  const cleaned = cleanRosterDisplayName(name)
  if (!cleaned) return
  const targets = new Set<string>([LIVE_ROSTER_SESSION])
  for (const id of sessions.keys()) {
    if (isLiveRosterSessionId(id)) targets.add(id)
  }
  for (const id of targets) {
    const corrected = sessions.get(id) ?? new Map<string, string>()
    sessions.set(id, corrected.set(clusterLabel, cleaned))
  }
}

/** Clusters were merged or renumbered. Where two names meet, the one whose label survived is kept. */
export function remapRosterBindings(sessionId: string, mapping: ReadonlyMap<string, string>): void {
  if (!isLiveRosterSessionId(sessionId)) return
  const source = sessions.get(sessionId)
  if (!source) return
  const groups = new Map<string, { name: string; old: string }[]>()
  for (const [old, name] of source) {
    const label = mapping.get(old) ?? old
    groups.set(label, [...(groups.get(label) ?? []), { name, old }])
  }
  const next = new Map<string, string>()
  for (const [label, list] of groups) {
    const agreed = new Set(list.map((item) => item.name)).size === 1
    const name = agreed ? list[0].name : list.find((item) => item.old === label)?.name
    if (name) next.set(label, name)
  }
  sessions.set(sessionId, next)
}
