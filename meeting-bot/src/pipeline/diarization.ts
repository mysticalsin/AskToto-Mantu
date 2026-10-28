import type { Participant } from '../core/types'

interface Interval {
  id: string
  startMs: number
  endMs: number | null
}

/** Active-speaker events turned into intervals. `mark(null)` closes the current speaker. */
export class ActiveSpeakerTimeline {
  private readonly intervals: Interval[] = []
  private open: Interval | null = null

  mark(participantId: string | null, atMs: number): void {
    if (this.open) {
      if (this.open.id === participantId) return
      this.open.endMs = atMs
      this.open = null
    }
    if (participantId !== null) {
      this.open = { id: participantId, startMs: atMs, endMs: null }
      this.intervals.push(this.open)
    }
  }

  /** The participant whose indicator covers most of [startMs, endMs], or null when nobody covers any of it. */
  dominant(startMs: number, endMs: number): string | null {
    const overlap = new Map<string, number>()
    for (const iv of this.intervals) {
      const e = iv.endMs ?? Number.POSITIVE_INFINITY
      const ms = Math.min(e, endMs) - Math.max(iv.startMs, startMs)
      if (ms > 0) overlap.set(iv.id, (overlap.get(iv.id) ?? 0) + ms)
    }
    let best: string | null = null
    let bestMs = 0
    for (const [id, ms] of overlap) {
      if (ms > bestMs) {
        best = id
        bestMs = ms
      }
    }
    return best
  }

  clear(): void {
    this.intervals.length = 0
    this.open = null
  }
}

/**
 * Name resolution. A per-participant stream names its speaker from the roster; a mixed stream uses the
 * active-speaker timeline; otherwise "Speaker n" with a number that is stable per meeting.
 */
export class Diarizer {
  private readonly names = new Map<string, string>()
  private readonly anonymous = new Map<string, number>()

  constructor(private readonly timeline: ActiveSpeakerTimeline) {}

  setRoster(roster: Participant[]): void {
    for (const p of roster) if (!p.isBot) this.names.set(p.id, p.name)
  }

  private nameOf(id: string): string {
    const known = this.names.get(id)
    if (known) return known
    let n = this.anonymous.get(id)
    if (n === undefined) {
      n = this.anonymous.size + 1
      this.anonymous.set(id, n)
    }
    return `Speaker ${n}`
  }

  /** `streamSpeakerId` is set for per-participant streams, null for mixed. */
  speakerFor(streamSpeakerId: string | null, startMs: number, endMs: number): string {
    if (streamSpeakerId !== null) return this.nameOf(streamSpeakerId)
    const dom = this.timeline.dominant(startMs, endMs)
    if (dom !== null) return this.nameOf(dom)
    return this.nameOf('__unattributed__')
  }
}
