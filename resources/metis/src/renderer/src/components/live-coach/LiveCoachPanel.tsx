import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { nextQuestion, visibleCue } from '@shared/live-coach/next-question'
import { CueCard } from './CueCard'

/**
 * The in-call body on the right-edge coach panel.
 * One cue: its priority word, the line, why the engine stored it, and the next question when one exists.
 * No cue: one quiet sentence. No second plate, no invented proof.
 */
export function LiveCoachPanel({
  state,
  onDone,
  onNotUseful,
  onAction,
  actionNotice
}: {
  variant: 'dock'
  /** Main's answer on whether any AI could run the model check. Kept so the mount can pass it. The card does not invent a line from it. */
  aiReady?: boolean | null
  state: CoachState
  onDone(): void
  onNotUseful(): void
  onAction?(): void
  /** Set while a suggested action is waiting on confirm, or after that confirm failed. */
  actionNotice?: 'asking' | 'failed' | null
}): JSX.Element {
  const cue = visibleCue(state)
  const copy = LIVE_COACH_COPY
  if (!cue) {
    return (
      <div data-live-coach-panel className="no-drag flex flex-col px-1 py-1">
        <p data-coach-quiet-line className="text-[13px] leading-snug text-[color:var(--color-ink-2)]">
          {copy.edgeWaiting}
        </p>
      </div>
    )
  }
  const question = nextQuestion(state)
  return (
    <div data-live-coach-panel className="no-drag flex flex-col gap-3 px-1 py-1">
      <CueCard
        key={cue.id}
        cue={cue}
        paused={state.arbiter.pausedAtMs != null}
        onDone={onDone}
        onNotUseful={onNotUseful}
        {...(onAction ? { onAction } : {})}
      />
      <p data-coach-for-you className="text-[12px] leading-snug text-[color:var(--color-ink-2)]">
        {copy.forYou}
      </p>
      {question && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium tracking-wide text-[color:var(--color-ink-2)]">{copy.thenAsk}</span>
          <p className="text-[15px] leading-snug text-[color:var(--color-ink)]">{question}</p>
        </div>
      )}
      {actionNotice && (
        <p role="status" data-live-coach-action-notice className="text-[12px] text-[color:var(--color-ink-2)]">
          {actionNotice === 'failed' ? copy.sources.actionFailed : copy.sources.actionAsked}
        </p>
      )}
    </div>
  )
}
