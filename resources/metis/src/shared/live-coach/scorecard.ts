import type { TranscriptLine } from '../transcript-line'
import type { CoachState } from './engine'
import { SCORE_DIMENSIONS, type CaptureItem, type ScoreDimension, type ScoreLevel } from './types'

// Defined beside the other shared types so the copy table can name them without importing this module.
export { SCORE_DIMENSIONS, type ScoreDimension, type ScoreLevel }

export interface ScoreRow {
  id: ScoreDimension
  level: ScoreLevel
  note: string
  evidence: { quote: string; t: number } | null
}

export interface Scorecard {
  rows: ScoreRow[]
  tip: { dimension: ScoreDimension; text: string; evidence: { quote: string; t: number } } | null
  commitments: CaptureItem[]
}

export function buildScorecard(_input: {
  lines: readonly TranscriptLine[]
  meetingStartMs: number
  coach?: Pick<CoachState, 'checklist' | 'captures'>
}): Scorecard {
  return { rows: [], tip: null, commitments: [] }
}
