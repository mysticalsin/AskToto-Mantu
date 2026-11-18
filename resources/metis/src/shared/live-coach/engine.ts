import type { TranscriptLine } from '../transcript-line'
import { type ArbiterState, initialArbiter } from './arbiter'
import type {
  CaptureItem,
  ChecklistItem,
  ChecklistState,
  CoachIntensity,
  CoachStatus,
  TranscriptHealth
} from './types'

export interface CoachState {
  status: CoachStatus
  arbiter: ArbiterState
  checklist: Record<ChecklistItem, ChecklistState>
  captures: CaptureItem[]
  youShare: number | null
  monologueMs: number
  /** Lines before this index are final and already read. */
  processedCount: number
  modelAvailable: boolean
}

export interface CoachInput {
  lines: readonly TranscriptLine[]
  nowMs: number
  meetingStartMs: number
  /** Calendar end of the meeting, when known. */
  plannedEndMs: number | null
  intensity: CoachIntensity
  enabled: boolean
  quiet: boolean
  userPaused: boolean
  health: TranscriptHealth
}

export function initialCoachState(): CoachState {
  return {
    status: 'on',
    arbiter: initialArbiter(),
    checklist: {
      context: 'unknown',
      pain: 'unknown',
      impact: 'unknown',
      tools: 'unknown',
      stakeholders: 'unknown',
      timeline: 'unknown',
      nextStep: 'unknown'
    },
    captures: [],
    youShare: null,
    monologueMs: 0,
    processedCount: 0,
    modelAvailable: false
  }
}

export function coachStep(previous: CoachState, _input: CoachInput): CoachState {
  return previous
}

export function coachFeedback(
  state: CoachState,
  _verdict: 'done' | 'not-useful',
  _nowMs: number,
  _intensity: CoachIntensity
): CoachState {
  return state
}
