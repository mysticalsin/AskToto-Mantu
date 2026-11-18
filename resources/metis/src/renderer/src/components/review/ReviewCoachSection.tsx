import type { CoachState } from '@shared/live-coach/engine'
import type { TranscriptLine } from '@shared/transcript-line'

export interface ReviewCoachSectionProps {
  lines: readonly TranscriptLine[]
  startedAt: number
  savedPath: string | null
  meetingTitle: string | null
  coach: Pick<CoachState, 'checklist' | 'captures'> | null
  /** False when the person's coach switch or the organisation's switch is off. */
  enabled: boolean
  youLabel: string
  canDraftEmail: boolean
  onDraftEmail(payload: { subject: string; body: string }): Promise<{ ok: boolean; error?: string }>
  onSaveAction(item: { text: string; owner: string | null; dueText: string | null }): Promise<boolean>
  onJumpTo?(t: number): void
}

export function ReviewCoachSection(_p: ReviewCoachSectionProps): JSX.Element | null {
  return null
}
