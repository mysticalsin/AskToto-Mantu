import type { PublicSettings } from '@shared/ipc'
import { type CoachState, initialCoachState } from '@shared/live-coach/engine'
import type { TranscriptLine } from '@shared/transcript-line'

type CoachSettings = Pick<PublicSettings, 'liveCoach' | 'liveCoachIntensity'>

export interface LiveCoachApi {
  state: CoachState
  done(): void
  notUseful(): void
  togglePause(): void
  userPaused: boolean
}

export interface LiveCoachInput {
  lines: readonly TranscriptLine[]
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  meetingStartMs: number
  plannedEndMs: number | null
  settings: CoachSettings | null
  orgCoachingOff: boolean
}

export function coachEnabled(_settings: Pick<PublicSettings, 'liveCoach'> | null, _orgCoachingOff: boolean): boolean {
  return false
}

export function useLiveCoach(_i: LiveCoachInput): LiveCoachApi {
  return { state: initialCoachState(), done: () => {}, notUseful: () => {}, togglePause: () => {}, userPaused: false }
}
