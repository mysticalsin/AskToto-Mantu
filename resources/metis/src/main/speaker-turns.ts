/** Pure turn logic for window analysis: group, cut overlap, slice per-speaker audio, pick the dominant voice. */

import { SPEAKER_SAMPLE_RATE, type SpeakerTurnWire } from './speaker-embedding-protocol'

export interface SpeakerWindowAnalysis {
  turns: SpeakerTurnWire[]
  speakers: Array<{ local: number; speechMs: number; embedding: Float32Array | null }>
}

/** Provisional margins, one place to calibrate (see SPK plan risks). A label is "not sure" when the dominant
 *  voice holds under minShare of the speech, there is under minSpeechMs of it, or the match is within a margin
 *  of its threshold. */
export const UNSURE = { minShare: 0.7, minSpeechMs: 1500, clusterMargin: 0.08, profileMargin: 0.05 } as const

type Range = [number, number]

function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out: Range[] = []
  for (const [start, end] of sorted) {
    const last = out[out.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else out.push([start, end])
  }
  return out
}

/** `ranges` minus every part covered by `cut` (both already merged and sorted). */
function subtractRanges(ranges: readonly Range[], cut: readonly Range[]): Range[] {
  const out: Range[] = []
  for (const [start, end] of ranges) {
    let from = start
    for (const [cutStart, cutEnd] of cut) {
      if (cutEnd <= from || cutStart >= end) continue
      if (cutStart > from) out.push([from, cutStart])
      from = Math.max(from, cutEnd)
    }
    if (from < end) out.push([from, end])
  }
  return out
}

/** One entry per local speaker, ranges in samples with every stretch another voice shares removed. `speechMs`
 *  counts the speaker's whole speech, overlap included. Turns are clamped to the window. */
export function groupTurns(
  turns: readonly SpeakerTurnWire[],
  totalSamples: number
): Array<{ local: number; ranges: Array<[number, number]>; speechMs: number }> {
  const byLocal = new Map<number, Range[]>()
  for (const turn of turns) {
    const start = Math.max(0, Math.round(turn.start * SPEAKER_SAMPLE_RATE))
    const end = Math.min(totalSamples, Math.round(turn.end * SPEAKER_SAMPLE_RATE))
    if (!(end > start)) continue
    const list = byLocal.get(turn.local) ?? []
    list.push([start, end])
    byLocal.set(turn.local, list)
  }
  const merged = new Map<number, Range[]>()
  for (const [local, list] of byLocal) merged.set(local, mergeRanges(list))
  return [...merged.keys()]
    .sort((a, b) => a - b)
    .map((local) => {
      const own = merged.get(local) as Range[]
      const others = mergeRanges([...merged].filter(([other]) => other !== local).flatMap(([, list]) => list))
      const samples = own.reduce((sum, [start, end]) => sum + (end - start), 0)
      return {
        local,
        ranges: subtractRanges(own, others),
        speechMs: Math.round((samples * 1000) / SPEAKER_SAMPLE_RATE)
      }
    })
}

/** A copy of the audio inside `ranges`, joined in order, or null when it is shorter than `minSamples`. */
export function sliceSpeakerAudio(
  samples: Float32Array,
  ranges: ReadonlyArray<[number, number]>,
  minSamples: number
): Float32Array | null {
  const bounded = ranges
    .map(([start, end]): Range => [Math.max(0, start), Math.min(samples.length, end)])
    .filter(([start, end]) => end > start)
  const total = bounded.reduce((sum, [start, end]) => sum + (end - start), 0)
  if (total === 0 || total < minSamples) return null
  const out = new Float32Array(total)
  let at = 0
  for (const [start, end] of bounded) {
    out.set(samples.subarray(start, end), at)
    at += end - start
  }
  return out
}

/** The voice with the most speech among those that produced an embedding, and its share of all speech. */
export function dominantSpeaker(a: SpeakerWindowAnalysis): { local: number; share: number; speechMs: number } | null {
  const total = a.speakers.reduce((sum, s) => sum + s.speechMs, 0)
  let best: SpeakerWindowAnalysis['speakers'][number] | null = null
  for (const speaker of a.speakers) {
    if (!speaker.embedding) continue
    if (!best || speaker.speechMs > best.speechMs) best = speaker
  }
  if (!best || total <= 0) return null
  return { local: best.local, share: best.speechMs / total, speechMs: best.speechMs }
}

export function labelConfidence(i: {
  share: number
  speechMs: number
  similarity: number
  threshold: number
  source: 'profile' | 'cluster'
  isNew: boolean
  forced: boolean
}): 'high' | 'low' {
  if (i.forced || i.share < UNSURE.minShare || i.speechMs < UNSURE.minSpeechMs) return 'low'
  if (i.source === 'profile') return i.similarity < i.threshold + UNSURE.profileMargin ? 'low' : 'high'
  return !i.isNew && i.similarity < i.threshold + UNSURE.clusterMargin ? 'low' : 'high'
}
