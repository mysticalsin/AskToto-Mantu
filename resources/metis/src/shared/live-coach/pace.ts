import type { TranscriptLine } from '../transcript-line'

export interface PaceSignals {
  monologueMs: number
  youShare5m: number | null
}

export function paceSignals(_lines: readonly TranscriptLine[], _nowMs: number): PaceSignals {
  return { monologueMs: 0, youShare5m: null }
}
