/**
 * Bind a voice cluster to a name when its segments overlap that name's speaking
 * intervals. Two segments are required. Equal votes go to the later interval.
 */
import { acceptSpeakerCorrection, anonymousSpeakerLabel, canonicalSpokenName } from '@shared/speaker-screen-names'
import type { SpeakerEvent } from './track'

export interface VoiceSegment {
  cluster: string
  startMs: number
  endMs: number
  channel: 'mic' | 'loopback'
}

export interface BindResult {
  names: Record<string, string>
  boundAt: Record<string, number>
  indicator: boolean
}

export const INTERVAL_GAP_MS = 800
export const MIN_OVERLAP_MS = 200
export const BIND_MIN_SEGMENTS = 2
export const BIND_MIN_CONFIDENCE = 0.55

interface Interval {
  name: string
  startMs: number
  endMs: number
  confidence: number
  count: number
}

interface Vote {
  name: string
  weight: number
  segments: number
  confidence: number
  latestEnd: number
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

function overlapOf(interval: Interval, segment: VoiceSegment): number {
  if (interval.endMs === interval.startMs) {
    const inside = interval.startMs >= segment.startMs && interval.startMs <= segment.endMs
    return inside ? MIN_OVERLAP_MS : 0
  }
  const start = Math.max(interval.startMs, segment.startMs)
  const end = Math.min(interval.endMs, segment.endMs)
  return Math.max(0, end - start)
}

export function intervalsFromEvents(events: readonly SpeakerEvent[], gapMs = INTERVAL_GAP_MS): Interval[] {
  const sorted = events
    .filter((event) => Number.isFinite(event.t) && event.name.trim().length > 0)
    .map((event) => ({ t: event.t, name: event.name.trim(), confidence: clamp01(event.confidence) }))
    .sort((a, b) => a.t - b.t || a.name.localeCompare(b.name))
  const open = new Map<string, Interval>()
  const out: Interval[] = []
  for (const event of sorted) {
    const current = open.get(event.name)
    if (current && event.t >= current.endMs && event.t - current.endMs <= gapMs) {
      const count = current.count + 1
      current.confidence = (current.confidence * current.count + event.confidence) / count
      current.count = count
      current.endMs = event.t
      continue
    }
    const next: Interval = {
      name: event.name,
      startMs: event.t,
      endMs: event.t,
      confidence: event.confidence,
      count: 1
    }
    open.set(event.name, next)
    out.push(next)
  }
  return out
}

function votesFor(segments: readonly VoiceSegment[], intervals: readonly Interval[]): Vote[] {
  type Tally = { weight: number; segments: number; overlap: number; weighted: number; latestEnd: number }
  const byName = new Map<string, Tally>()
  for (const segment of segments) {
    const touched = new Map<string, { overlap: number; weighted: number }>()
    for (const interval of intervals) {
      const overlap = overlapOf(interval, segment)
      if (overlap < MIN_OVERLAP_MS) continue
      const prior = touched.get(interval.name) ?? { overlap: 0, weighted: 0 }
      prior.overlap += overlap
      prior.weighted += overlap * interval.confidence
      touched.set(interval.name, prior)
    }
    for (const [name, hit] of touched) {
      const row = byName.get(name) ?? { weight: 0, segments: 0, overlap: 0, weighted: 0, latestEnd: 0 }
      row.weight += hit.weighted
      row.segments += 1
      row.overlap += hit.overlap
      row.weighted += hit.weighted
      row.latestEnd = Math.max(row.latestEnd, segment.endMs)
      byName.set(name, row)
    }
  }
  const votes: Vote[] = []
  for (const [name, row] of byName) {
    votes.push({
      name,
      weight: row.weight,
      segments: row.segments,
      confidence: row.overlap > 0 ? row.weighted / row.overlap : 0,
      latestEnd: row.latestEnd
    })
  }
  return votes
}

function choose(votes: readonly Vote[], reserved: ReadonlySet<string>): Vote | null {
  const ready = votes.filter(
    (vote) =>
      vote.segments >= BIND_MIN_SEGMENTS &&
      vote.confidence >= BIND_MIN_CONFIDENCE &&
      vote.weight > 0 &&
      !reserved.has(vote.name)
  )
  ready.sort((a, b) => b.weight - a.weight || b.latestEnd - a.latestEnd || a.name.localeCompare(b.name))
  return ready[0] ?? null
}

function boundAtFor(name: string, segments: readonly VoiceSegment[], intervals: readonly Interval[]): number | null {
  const ends = segments
    .filter((segment) => {
      return intervals.some((interval) => interval.name === name && overlapOf(interval, segment) >= MIN_OVERLAP_MS)
    })
    .map((segment) => segment.endMs)
    .sort((a, b) => a - b)
  return ends.length >= BIND_MIN_SEGMENTS ? (ends[BIND_MIN_SEGMENTS - 1] ?? null) : null
}

function validSegment(segment: VoiceSegment): boolean {
  return (
    (segment.channel === 'mic' || segment.channel === 'loopback') &&
    segment.cluster.trim().length > 0 &&
    Number.isFinite(segment.startMs) &&
    Number.isFinite(segment.endMs) &&
    segment.endMs > segment.startMs
  )
}

export interface BindInput {
  segments: readonly VoiceSegment[]
  events: readonly SpeakerEvent[]
  roster?: readonly string[]
  people?: readonly string[]
  userName?: string
  corrections?: ReadonlyMap<string, string>
}

/** Full pass. Missing keys stay unnamed so the caller can keep Speaker N. */
export function bindClusters(input: BindInput): BindResult {
  const roster = input.roster ?? []
  const people = input.people ?? []
  const namedEvents: SpeakerEvent[] = []
  for (const event of input.events) {
    const name = canonicalSpokenName(event.name, roster, people)
    if (!name) continue
    namedEvents.push({ t: event.t, name, confidence: event.confidence })
  }
  const intervals = intervalsFromEvents(namedEvents)
  const segments = input.segments.filter(validSegment)
  const groups = new Map<string, VoiceSegment[]>()
  for (const segment of segments) {
    if (segment.channel !== 'loopback') continue
    const list = groups.get(segment.cluster) ?? []
    list.push(segment)
    groups.set(segment.cluster, list)
  }
  const corrections = input.corrections ?? new Map<string, string>()
  const reserved = new Set<string>(corrections.values())
  const chosen = new Map<string, { name: string; weight: number; at: number }>()
  for (const [cluster, list] of groups) {
    if (corrections.has(cluster)) continue
    const choice = choose(votesFor(list, intervals), reserved)
    if (!choice) continue
    const at = boundAtFor(choice.name, list, intervals)
    if (at === null) continue
    chosen.set(cluster, { name: choice.name, weight: choice.weight, at })
  }
  const claimants = new Map<string, string[]>()
  for (const [cluster, row] of chosen) {
    const list = claimants.get(row.name) ?? []
    list.push(cluster)
    claimants.set(row.name, list)
  }
  for (const [name, clusters] of claimants) {
    if (clusters.length < 2) continue
    clusters.sort((a, b) => {
      const left = chosen.get(a)!
      const right = chosen.get(b)!
      return right.weight - left.weight || right.at - left.at || a.localeCompare(b)
    })
    for (const loser of clusters.slice(1)) {
      if (chosen.get(loser)?.name === name) chosen.delete(loser)
    }
  }
  const names: Record<string, string> = {}
  const boundAt: Record<string, number> = {}
  for (const [cluster, name] of corrections) {
    if (cluster.trim() && name) names[cluster] = name
  }
  for (const [cluster, row] of chosen) {
    if (names[cluster]) continue
    names[cluster] = row.name
    boundAt[cluster] = row.at
  }
  const user = acceptSpeakerCorrection(input.userName ?? '')
  if (user) {
    for (const segment of segments) {
      if (segment.channel === 'mic') names[segment.cluster] = user
    }
  }
  const indicator = namedEvents.length > 0
  if (indicator) {
    const order = [...groups.keys()].sort((a, b) => {
      const left = Math.min(...(groups.get(a) ?? []).map((segment) => segment.startMs))
      const right = Math.min(...(groups.get(b) ?? []).map((segment) => segment.startMs))
      return left - right || a.localeCompare(b)
    })
    // The letter is the cluster's place in first-seen order, named or not, so it never re-packs.
    order.forEach((cluster, letter) => {
      if (!names[cluster]) names[cluster] = anonymousSpeakerLabel(letter)
    })
  }
  return { names, boundAt, indicator }
}
