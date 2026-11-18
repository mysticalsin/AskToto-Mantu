export const CUE_TYPES = ['pace', 'commitment', 'discovery', 'clarity', 'close'] as const
export type CueType = (typeof CUE_TYPES)[number]

export const CHECKLIST_ITEMS = ['context', 'pain', 'impact', 'tools', 'stakeholders', 'timeline', 'nextStep'] as const
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number]
export type ChecklistState = 'done' | 'open' | 'unknown'

export const COACH_INTENSITIES = ['calm', 'standard', 'hard'] as const
export type CoachIntensity = (typeof COACH_INTENSITIES)[number]

export interface IntensityConfig {
  minGapMs: number
  monologueMs: number
  shareMax: number
  /** Fraction of the planned meeting time after which an open checklist item may be cued. */
  discoveryAt: number
  shownTypes: readonly CueType[]
}

export const INTENSITY: Record<CoachIntensity, IntensityConfig> = {
  calm: {
    minGapMs: 180_000,
    monologueMs: 120_000,
    shareMax: 0.7,
    discoveryAt: 0.5,
    shownTypes: ['pace', 'clarity', 'close']
  },
  standard: { minGapMs: 90_000, monologueMs: 90_000, shareMax: 0.6, discoveryAt: 0.5, shownTypes: CUE_TYPES },
  hard: { minGapMs: 90_000, monologueMs: 60_000, shareMax: 0.55, discoveryAt: 0.4, shownTypes: CUE_TYPES }
}

export const CUE_TTL_MS = 20_000
export const MIN_GAP_FLOOR_MS = 90_000

export interface CoachCue {
  id: string
  type: CueType
  key: string
  text: string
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
