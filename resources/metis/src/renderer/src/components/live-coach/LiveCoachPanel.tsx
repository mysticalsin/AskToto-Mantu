import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachState } from '@shared/live-coach/engine'
import { followUpCount, nextQuestion, visibleCue } from '@shared/live-coach/next-question'
import { CueCard } from './CueCard'

/**
 * The in-call body: the one cue card, the next question, and a quiet line for the follow-ups saved for after the call.
 * The dock variant sits in the overlay column on the right edge. The checklist, the talk ratio and the captured items
 * pick the next line but are never shown here. Once a model check was tried and cannot run, it says so.
 */
export function LiveCoachPanel({
  state,
  aiReady,
  onDone,
  onNotUseful
}: {
  variant: 'dock'
  /** Main's answer on whether any AI could run the model check. Null or absent means not asked yet. */
  aiReady?: boolean | null
  state: CoachState
  onDone(): void
  onNotUseful(): void
}): JSX.Element | null {
  const cue = visibleCue(state)
  const question = nextQuestion(state)
  const followUps = followUpCount(state)
  const listening = state.status === 'on' && !cue
  // Main said no AI is ready: that is the reason, so the "checks are off" line (a check was tried and failed) stays out.
  const noAi = aiReady === false
  const modelOff = state.modelAttempted && !state.modelAvailable && !noAi
  const micOnly = state.status === 'on' && !state.farSideHeard
  if (!cue && !question && followUps === 0 && !listening && !modelOff && !noAi && !micOnly) return null
  const copy = LIVE_COACH_COPY
  return (
    <div data-live-coach-panel className="no-drag flex flex-col gap-3 rounded-[14px] px-4 py-3.5">
      {cue && <CueCard key={cue.id} cue={cue} onDone={onDone} onNotUseful={onNotUseful} />}
      {listening && <p className="text-[12px] text-[color:var(--color-ink-2)]">{copy.idle}</p>}
      {micOnly && (
        <p data-live-coach-mic-only className="text-[12px] text-[color:var(--color-ink-2)]">
          {copy.micOnly}
        </p>
      )}
      {question && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium tracking-wide text-[color:var(--color-ink-2)]">
            {cue ? copy.thenAsk : copy.nextLabel}
          </span>
          <p className="text-[14px] leading-snug text-[color:var(--color-ink)]">{question}</p>
        </div>
      )}
      {followUps > 0 && (
        <p className="text-[12px] text-[color:var(--color-ink-2)]">
          {followUps === 1 ? copy.followUpsOne : copy.followUps.replace('{n}', String(followUps))}
        </p>
      )}
      {noAi && (
        <p data-live-coach-no-ai className="text-[12px] text-[color:var(--color-ink-2)]">
          {copy.noAi}
        </p>
      )}
      {modelOff && (
        <p data-live-coach-model-off className="text-[12px] text-[color:var(--color-ink-2)]">
          {copy.modelOff}
        </p>
      )}
    </div>
  )
}
