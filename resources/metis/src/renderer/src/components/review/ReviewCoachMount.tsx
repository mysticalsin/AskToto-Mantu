import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import type { TranscriptLine } from '@shared/transcript-line'
import { ReviewCoachSection } from './ReviewCoachSection'
import { useCoachActions } from './useCoachActions'

/** What Review needs to know about the coach: whether it may show anything, and the snapshot of a live call. */
export interface ReviewCoachInput {
  enabled: boolean
  snapshot: Pick<CoachState, 'checklist' | 'captures'> | null
}

/** Review's slot for the call scorecard: connects the section to Outlook drafts, the meeting record and the transcript. */
export function ReviewCoachMount(p: {
  lines: readonly TranscriptLine[]
  startedAt: number
  savedPath: string | null
  meetingTitle: string | null
  coach: ReviewCoachInput | undefined
  farSideCaptured?: boolean
  onOpenTranscript(): void
}): JSX.Element | null {
  const active = p.coach?.enabled === true
  const actions = useCoachActions({ savedPath: p.savedPath, startedAt: p.startedAt, active })
  if (!p.coach) return null
  const jump = (t: number): void => {
    p.onOpenTranscript()
    setTimeout(() => {
      if (typeof document !== 'undefined')
        document.querySelector(`[data-t="${t}"]`)?.scrollIntoView({ block: 'center' })
    }, 50)
  }
  return (
    <ReviewCoachSection
      lines={p.lines}
      startedAt={p.startedAt}
      savedPath={p.savedPath}
      meetingTitle={p.meetingTitle}
      coach={p.coach.snapshot}
      enabled={p.coach.enabled}
      farSideCaptured={p.farSideCaptured}
      youLabel={LIVE_COACH_COPY.actions.byYou}
      canDraftEmail={actions.canDraftEmail}
      onDraftEmail={actions.onDraftEmail}
      onSaveAction={actions.onSaveAction}
      onJumpTo={jump}
    />
  )
}
