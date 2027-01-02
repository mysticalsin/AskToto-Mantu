import { useEffect } from 'react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { coachMeetingFileOk } from '@shared/live-coach/meeting-context'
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
  /** The name of a meeting opened from History, else null: main then links the call under way. It matches a
   *  name against the calendar only, so a saved or summary title must not be passed here. */
  meetingTitle: string | null
  /** The name drafts carry, when the page knows one. */
  sentTitle?: string | null
  coach: ReviewCoachInput | undefined
  onOpenTranscript(): void
}): JSX.Element | null {
  const active = p.coach?.enabled === true
  const actions = useCoachActions({ savedPath: p.savedPath, startedAt: p.startedAt, active })
  const savedPath = p.savedPath
  const meetingTitle = p.meetingTitle
  useEffect(() => {
    if (!active || !savedPath) return undefined
    const file = savedPath.split(/[/\\]/).pop() ?? ''
    if (!coachMeetingFileOk(file)) return undefined
    let live = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const title = meetingTitle
    const ask = (): void => {
      const link = window.toto?.liveCoach?.contextLink
      if (!link) return
      const again = (): void => {
        if (!live || title !== null || retry) return
        retry = setTimeout(() => {
          if (!live) return
          void link({ file, title: null }).catch(() => undefined)
        }, 2_000)
      }
      void link({ file, title }).then(
        (reply) => {
          if (reply?.ok === false) again()
        },
        () => again()
      )
    }
    ask()
    return () => {
      live = false
      if (retry) clearTimeout(retry)
    }
  }, [active, savedPath, meetingTitle])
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
      meetingTitle={p.sentTitle ?? p.meetingTitle}
      coach={p.coach.snapshot}
      enabled={p.coach.enabled}
      youLabel={LIVE_COACH_COPY.actions.byYou}
      canDraftEmail={actions.canDraftEmail}
      onDraftEmail={actions.onDraftEmail}
      onSaveAction={actions.onSaveAction}
      onJumpTo={jump}
    />
  )
}
