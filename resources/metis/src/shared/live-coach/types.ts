export const CUE_TYPES = ['pace', 'commitment', 'discovery', 'clarity', 'close', 'next'] as const
export type CueType = (typeof CUE_TYPES)[number]

export const CHECKLIST_ITEMS = ['context', 'pain', 'impact', 'tools', 'stakeholders', 'timeline', 'nextStep'] as const
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number]
export type ChecklistState = 'done' | 'open' | 'unknown'

export const COACH_INTENSITIES = ['calm', 'standard', 'hard'] as const
export type CoachIntensity = (typeof COACH_INTENSITIES)[number]

export interface IntensityConfig {
  /** Fastest: least time between two cues; the arbiter keeps it between MIN_GAP_FLOOR_MS and MAX_GAP_MS. */
  minGapMs: number
  /** Slowest: the longest the coach stays silent before it offers the next line to say. */
  maxSilenceMs: number
  /** Least time between two model checks; the check gate never goes under MIN_GAP_FLOOR_MS. */
  checkEveryMs: number
  monologueMs: number
  shareMax: number
  /** Fraction of the planned meeting time after which an open checklist item may be cued. */
  discoveryAt: number
  shownTypes: readonly CueType[]
}

export const INTENSITY: Record<CoachIntensity, IntensityConfig> = {
  calm: {
    minGapMs: 15_000,
    maxSilenceMs: 60_000,
    checkEveryMs: 15_000,
    monologueMs: 120_000,
    shareMax: 0.7,
    discoveryAt: 0.5,
    shownTypes: ['pace', 'clarity', 'close', 'next']
  },
  standard: {
    minGapMs: 10_000,
    maxSilenceMs: 30_000,
    checkEveryMs: 10_000,
    monologueMs: 90_000,
    shareMax: 0.6,
    discoveryAt: 0.5,
    shownTypes: CUE_TYPES
  },
  hard: {
    minGapMs: 5_000,
    maxSilenceMs: 10_000,
    checkEveryMs: 5_000,
    monologueMs: 60_000,
    shareMax: 0.55,
    discoveryAt: 0.4,
    shownTypes: CUE_TYPES
  }
}

export const CUE_TTL_MS = 20_000
/** No level goes faster than 5 s or slower than 60 s between cues. */
export const MIN_GAP_FLOOR_MS = 5_000
export const MAX_GAP_MS = 60_000

export interface CueLine {
  chip: string
  say: string
  why: string
}

export interface CoachCue extends CueLine {
  id: string
  type: CueType
  key: string
  /** The checklist item the cue asks about: set on discovery cues, and `nextStep` on the close cue. */
  item?: ChecklistItem
  createdAtMs: number
  evidenceT: number | null
  priority: number
}

export interface CaptureItem {
  kind: 'pain' | 'tool' | 'person' | 'commitment'
  text: string
  t: number
  by: 'you' | 'them' | null
  source: 'local' | 'model'
}

export const SCORE_DIMENSIONS = ['framing', 'discovery', 'impact', 'listening', 'stakeholders', 'nextSteps'] as const
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number]
export type ScoreLevel = 'strong' | 'ok' | 'work' | 'none'

export type CoachStatus = 'on' | 'paused-transcript' | 'paused-quiet' | 'paused-user' | 'off'
export type TranscriptHealth = 'ok' | 'unavailable'
