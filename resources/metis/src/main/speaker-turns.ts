/** Pure turn logic for window analysis: group, cut overlap, slice per-speaker audio, pick the dominant voice. */

import type { SpeakerTurnWire } from './speaker-embedding-protocol'

export interface SpeakerWindowAnalysis {
  turns: SpeakerTurnWire[]
  speakers: Array<{ local: number; speechMs: number; embedding: Float32Array | null }>
}

/** Provisional margins, one place to calibrate (see SPK plan risks). */
export const UNSURE = { minShare: 0.7, minSpeechMs: 1500, clusterMargin: 0.08, profileMargin: 0.05 } as const

export function groupTurns(
  _turns: readonly SpeakerTurnWire[],
  _totalSamples: number
): Array<{ local: number; ranges: Array<[number, number]>; speechMs: number }> {
  return []
}

export function sliceSpeakerAudio(
  _samples: Float32Array,
  _ranges: ReadonlyArray<[number, number]>,
  _minSamples: number
): Float32Array | null {
  return null
}

export function dominantSpeaker(_a: SpeakerWindowAnalysis): { local: number; share: number; speechMs: number } | null {
  return null
}

export function labelConfidence(_i: {
  share: number
  speechMs: number
  similarity: number
  threshold: number
  source: 'profile' | 'cluster'
  isNew: boolean
  forced: boolean
}): 'high' | 'low' {
  return 'high'
}
