/**
 * Live meeting memory. Frames stop when Teams is hidden. A name already bound stays.
 * The mic channel is the signed-in user's name and is never taken from a tile.
 */
import { acceptSpeakerCorrection, anonymousSpeakerLabel, isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { bindClusters, type BindResult, type VoiceSegment } from './align'
import { acceptScreenLabel } from './fusion'
import { screenSpeakerGate, type GateInput } from './gate'
import { createScoreTracker, type ScoreSample, type SpeakerEvent } from './track'

export type { VoiceSegment } from './align'
export type { GateInput } from './gate'

export interface ScreenScoreInput extends GateInput {
  scores: readonly ScoreSample[]
  at: number
}

export interface ScreenSnapshot {
  indicator: boolean
  names: Readonly<Record<string, string>>
  boundAt: Readonly<Record<string, number>>
}

const EVENT_CAP = 20_000
const SEGMENT_CAP = 4_000
const LIVE_WINDOW_MS = 3_000

const tracker = createScoreTracker()
let events: SpeakerEvent[] = []
let segments: VoiceSegment[] = []
const segmentKeys = new Set<string>()
let roster: string[] = []
let people: string[] = []
let userName = ''
const corrections = new Map<string, string>()
let snapshot: BindResult = { names: {}, boundAt: {}, indicator: false }
/** Letter shown for a voice, fixed at its first publish (arrival order) and only read afterwards. */
const letters = new Map<string, string>()

function recompute(): void {
  const next = bindClusters({ segments, events, roster, people, userName, corrections })
  const fresh = Object.keys(next.names)
    .filter((cluster) => isAnonymousSpeakerName(next.names[cluster]) && !letters.has(cluster))
    .sort((a, b) => (next.names[a] ?? '').localeCompare(next.names[b] ?? ''))
  const taken = new Set(letters.values())
  let index = 0
  for (const cluster of fresh) {
    while (taken.has(anonymousSpeakerLabel(index))) index += 1
    letters.set(cluster, anonymousSpeakerLabel(index))
    taken.add(anonymousSpeakerLabel(index))
  }
  const names = { ...next.names }
  for (const cluster of Object.keys(names)) {
    const letter = letters.get(cluster)
    if (letter && isAnonymousSpeakerName(names[cluster])) names[cluster] = letter
  }
  snapshot = { ...next, names }
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

export function resetScreenSpeakers(): void {
  tracker.reset()
  events = []
  segments = []
  segmentKeys.clear()
  roster = []
  people = []
  userName = ''
  corrections.clear()
  letters.clear()
  snapshot = { names: {}, boundAt: {}, indicator: false }
}

export function screenSpeakerSnapshot(): ScreenSnapshot {
  return {
    indicator: snapshot.indicator,
    names: { ...snapshot.names },
    boundAt: { ...snapshot.boundAt }
  }
}

export function screenSpeakerName(cluster: string): string | null {
  return snapshot.names[cluster] ?? null
}

export function setScreenPeople(names: readonly string[]): void {
  const next = names.filter((name) => typeof name === 'string').slice(0, 500)
  if (sameList(people, next)) return
  people = next
  recompute()
}

export function setScreenUserName(name: string): void {
  userName = typeof name === 'string' ? name : ''
  recompute()
}

export function noteVoiceSegment(segment: VoiceSegment): boolean {
  if (segment.channel !== 'mic' && segment.channel !== 'loopback') return false
  if (!segment.cluster.trim()) return false
  if (!Number.isFinite(segment.startMs) || !Number.isFinite(segment.endMs)) return false
  if (segment.endMs <= segment.startMs) return false
  const key = `${segment.channel}|${segment.cluster}|${segment.startMs}|${segment.endMs}`
  if (segmentKeys.has(key)) return false
  segmentKeys.add(key)
  segments.push(segment)
  if (segments.length > SEGMENT_CAP) {
    const dropped = segments.shift()
    if (dropped) {
      segmentKeys.delete(`${dropped.channel}|${dropped.cluster}|${dropped.startMs}|${dropped.endMs}`)
    }
  }
  recompute()
  return true
}

/** One live loopback window. The roster list is whatever the call feed currently has. */
export function noteLiveCluster(cluster: string, atMs: number, nextRoster: readonly string[] = []): void {
  const names = nextRoster.filter((name) => typeof name === 'string')
  const rosterChanged = !sameList(roster, names)
  if (rosterChanged) roster = names
  const endMs = atMs
  const startMs = Math.max(0, atMs - LIVE_WINDOW_MS)
  const added = noteVoiceSegment({ cluster, startMs, endMs, channel: 'loopback' })
  if (rosterChanged && !added) recompute()
}

export function noteScreenScores(input: ScreenScoreInput): void {
  const gate = screenSpeakerGate(input)
  if (!gate.ok) return
  if (!Number.isFinite(input.at)) return
  const scores: ScoreSample[] = []
  for (const sample of input.scores) {
    if (!sample || typeof sample.name !== 'string' || typeof sample.score !== 'number') continue
    const name = acceptScreenLabel(sample.name)
    if (!name || !Number.isFinite(sample.score)) continue
    scores.push({ name, score: Math.max(0, Math.min(1, sample.score)) })
    if (scores.length >= 16) break
  }
  const fresh = tracker.push(scores, input.at)
  if (fresh.length === 0) return
  events.push(...fresh)
  if (events.length > EVENT_CAP) events = events.slice(events.length - EVENT_CAP)
  recompute()
}

export function correctScreenSpeaker(cluster: string, name: string): boolean {
  const cleaned = acceptSpeakerCorrection(name)
  const key = cluster.trim()
  if (!key || !cleaned) return false
  corrections.set(key, cleaned)
  recompute()
  return true
}

/** What the screen showed, copied before the meeting's session is closed, for a pass that names voices later. */
export interface ScreenEvidence {
  events: SpeakerEvent[]
  people: string[]
}

export function screenSpeakerEvidence(): ScreenEvidence {
  return { events: [...events], people: [...people] }
}

/**
 * Names for voices that were numbered only after Stop, under the live rule: each kept window counts for the same three
 * seconds a live one does, and `bindClusters` needs two of them per voice.
 */
export function screenNamesAfterStop(
  evidence: ScreenEvidence,
  voices: readonly { cluster: string; atMs: number }[],
  attendees: readonly string[]
): Map<string, string> {
  const segments = voices.map(
    ({ cluster, atMs }): VoiceSegment => ({
      cluster,
      startMs: Math.max(0, atMs - LIVE_WINDOW_MS),
      endMs: atMs,
      channel: 'loopback'
    })
  )
  const bound = bindClusters({ segments, events: evidence.events, roster: attendees, people: evidence.people })
  return new Map(Object.entries(bound.names).filter(([, name]) => !isAnonymousSpeakerName(name)))
}
