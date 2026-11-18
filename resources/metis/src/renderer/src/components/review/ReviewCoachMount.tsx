import type { CoachState } from '@shared/live-coach/engine'
import type { TranscriptLine } from '@shared/transcript-line'

/** What Review needs to know about the coach: whether it may show anything, and the snapshot of a live call. */
export interface ReviewCoachInput {
  enabled: boolean
  snapshot: Pick<CoachState, 'checklist' | 'captures'> | null
}

export function ReviewCoachMount(_p: {
  lines: readonly TranscriptLine[]
  startedAt: number
  savedPath: string | null
  meetingTitle: string | null
  coach: ReviewCoachInput | undefined
  onOpenTranscript(): void
}): JSX.Element | null {
  return null
}
