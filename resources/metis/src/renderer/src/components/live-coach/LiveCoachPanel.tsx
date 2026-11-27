import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { followUpCount, nextQuestion, visibleCue } from '@shared/live-coach/next-question'
import { CoachStatusLines, coachStatusFlags } from './CoachStatusLines'
import { CueCard } from './CueCard'

/**
 * The in-call body: the one cue card, the next question, and a quiet line for the follow-ups saved for after the call.
 * The dock variant sits in the overlay column on the right edge. The checklist, the talk ratio and the captured items
 * pick the next line but are never shown here. It is never blank: a calm line shows while it waits. Once a model check was tried and cannot run, it says so.
 */
export function LiveCoachPanel({
  state,
  aiReady,
  onDone,
  onNotUseful,
  onAction,
  actionNotice
}: {
  variant: 'dock'
  /** Main's answer on whether any AI could run the model check. Null or absent means not asked yet. */
  aiReady?: boolean | null
  state: CoachState
  onDone(): void
  onNotUseful(): void
  onAction?(): void
  /** Set while a suggested action is waiting on confirm, or after that confirm failed. */
  actionNotice?: 'asking' | 'failed' | null
}): JSX.Element {
  const cue = visibleCue(state)
  const question = nextQuestion(state)
  const followUps = followUpCount(state)
  const listening = state.status === 'on' && !cue
  const flags = coachStatusFlags(state, aiReady)
  // Main said no AI is ready: that is the reason, so the "checks are off" line (a check was tried and failed) stays out.
  const modelOff = state.modelAttempted && !state.modelAvailable && !flags.noAi
  const copy = LIVE_COACH_COPY
  return (
    <div data-live-coach-panel className="no-drag flex flex-col gap-3 rounded-[14px] px-4 py-3.5">
      {cue && (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <CueCard
              key={cue.id}
              cue={cue}
              paused={state.arbiter.pausedAtMs != null}
              onDone={onDone}
              onNotUseful={onNotUseful}
              {...(onAction ? { onAction } : {})}
            />
          </div>
          {state.arbiter.queue.length > 0 && (
            <span data-coach-queue-count className="shrink-0 text-[11px] font-medium text-[color:var(--color-ink-2)]">
              +{state.arbiter.queue.length}
            </span>
          )}
        </div>
      )}
      {cue && (
        <p data-coach-for-you className="text-[12px] leading-snug text-[color:var(--color-ink-2)]">
          {copy.forYou}
        </p>
      )}
      {listening && <p className="text-[12px] text-[color:var(--color-ink-2)]">{copy.idle}</p>}
      {!cue && !question && followUps === 0 && !listening && (
        <p className="text-[12px] text-[color:var(--color-ink-2)]">{copy.waiting}</p>
      )}
      <CoachStatusLines state={state} aiReady={aiReady} />
      {question && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium tracking-wide text-[color:var(--color-ink-2)]">
            {cue ? copy.thenAsk : copy.nextLabel}
          </span>
          <p className="text-[15px] leading-snug text-[color:var(--color-ink)]">{question}</p>
        </div>
      )}
      {followUps > 0 && (
        <p className="text-[12px] text-[color:var(--color-ink-2)]">
          {followUps === 1 ? copy.followUpsOne : copy.followUps.replace('{n}', String(followUps))}
        </p>
      )}
      {modelOff && (
        <p data-live-coach-model-off className="text-[12px] text-[color:var(--color-ink-2)]">
          {copy.modelOff}
        </p>
      )}
      {actionNotice && (
        <p role="status" data-live-coach-action-notice className="text-[12px] text-[color:var(--color-ink-2)]">
          {actionNotice === 'failed' ? copy.sources.actionFailed : copy.sources.actionAsked}
        </p>
      )}
    </div>
  )
}
