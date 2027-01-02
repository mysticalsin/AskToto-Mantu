export const CUE_TYPES = [
  'pace',
  'commitment',
  'discovery',
  'clarity',
  'close',
  'next',
  'reference',
  'context',
  'action',
  'objection',
  'answer',
  'risk',
  'next-move',
  'recap'
] as const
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
  /** Lowest model confidence that may become a grounded insight at this level. */
  minInsightConfidence: number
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
    minInsightConfidence: 0.85,
    shownTypes: ['pace', 'clarity', 'close', 'next', 'reference', 'action', 'answer', 'objection', 'recap']
  },
  standard: {
    minGapMs: 10_000,
    maxSilenceMs: 30_000,
    checkEveryMs: 10_000,
    monologueMs: 90_000,
    shareMax: 0.6,
    discoveryAt: 0.5,
    minInsightConfidence: 0.75,
    shownTypes: CUE_TYPES
  },
  hard: {
    minGapMs: 5_000,
    maxSilenceMs: 10_000,
    checkEveryMs: 5_000,
    monologueMs: 60_000,
    shareMax: 0.55,
    discoveryAt: 0.4,
    minInsightConfidence: 0.65,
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

/**
 * A write the coach suggests, built by this app from your own words (never from a connection's reply). It is only a
 * proposal: nothing is sent until you press its button, and then the existing confirm step in main runs.
 */
export interface CoachActionProposal {
  connectionId: 'bidstack'
  connectionLabel: string
  toolName: string
  args: { title: string; description: string }
  /** Exactly what will be written and where, in one line. */
  preview: string
}

export interface CoachCue extends CueLine {
  id: string
  type: CueType
  key: string
  /** The checklist item the cue asks about: set on discovery cues, and `nextStep` on the close cue. */
  item?: ChecklistItem
  /** Set only on an `action` cue. */
  action?: CoachActionProposal
  /** Code-stamped source, never written by the model. At most 56 characters. */
  citation?: string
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
  /** The words it came from already name a day or date, so nobody is asked for one. */
  due?: boolean
  /** Resolved real speaker name when known (e.g. "Sarah Poncet"), avoiding generic "Them". */
  ownerName?: string
}

export const SCORE_DIMENSIONS = ['framing', 'discovery', 'impact', 'listening', 'stakeholders', 'nextSteps'] as const
export type ScoreDimension = (typeof SCORE_DIMENSIONS)[number]
export type ScoreLevel = 'strong' | 'ok' | 'work' | 'none'

export type CoachStatus = 'on' | 'paused-transcript' | 'paused-quiet' | 'paused-user' | 'off'
export type TranscriptHealth = 'ok' | 'unavailable'
