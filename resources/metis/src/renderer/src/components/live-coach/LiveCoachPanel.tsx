import { Newspaper, Sparkles } from 'lucide-react'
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
  onNudgeNow,
  actionNotice
}: {
  variant: 'dock'
  /** Main's answer on whether any AI could run the model check. Null or absent means not asked yet. */
  aiReady?: boolean | null
  state: CoachState
  onDone(): void
  onNotUseful(): void
  onAction?(): void
  /** Manual trigger for an immediate contextual check while active with AI ready. */
  onNudgeNow?(): void
  /** Set while a suggested action is waiting on confirm, or after that confirm failed. */
  actionNotice?: 'asking' | 'failed' | null
}): JSX.Element {
  const cue = visibleCue(state)
  const isIntelCue = Boolean(cue && cue.type === 'context' && cue.key.startsWith('intel:'))
  const intelOutlet = isIntelCue && cue ? (cue.citation || cue.why.split(':')[0]?.trim() || '') : ''
  const displayCue =
    isIntelCue && cue && !cue.citation && intelOutlet ? { ...cue, citation: intelOutlet.slice(0, 56) } : cue
  const question = nextQuestion(state)
  const followUps = followUpCount(state)
  const listening = state.status === 'on' && !cue
  const canNudge = state.status === 'on' && aiReady === true && Boolean(onNudgeNow)
  const flags = coachStatusFlags(state, aiReady)
  // Main said no AI is ready: that is the reason, so the "checks are off" line (a check was tried and failed) stays out.
  const modelOff = state.modelAttempted && !state.modelAvailable && !flags.noAi
  const copy = LIVE_COACH_COPY
  return (
    <div
      data-live-coach-panel
      className="no-drag flex flex-col gap-3 rounded-[12px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash-quiet)] px-3.5 py-3"
    >
      {displayCue && (
        <div className="flex flex-col gap-1.5">
          {isIntelCue && (
            <div
              data-coach-intel-cue
              className="flex items-center gap-1.5 px-0.5 text-[11px] font-medium text-[color:var(--color-ink-2)]"
            >
              <Newspaper size={12} aria-hidden="true" className="shrink-0 text-[color:var(--color-ink-3)]" />
              <span className="uppercase tracking-wider text-[color:var(--color-ink-3)]">{copy.intel.title}</span>
              {intelOutlet && (
                <span
                  data-coach-intel-outlet
                  className="rounded-full border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-1.5 py-px text-[10px] font-medium text-[color:var(--color-ink)]"
                >
                  {intelOutlet}
                </span>
              )}
            </div>
          )}
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <CueCard
                key={displayCue.id}
                cue={displayCue}
                paused={state.arbiter.pausedAtMs != null}
                onDone={onDone}
                onNotUseful={onNotUseful}
                {...(onAction ? { onAction } : {})}
              />
            </div>
            {state.arbiter.queue.length > 0 && (
              <span
                data-coach-queue-count
                className="shrink-0 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[color:var(--color-ink-2)]"
              >
                +{state.arbiter.queue.length}
              </span>
            )}
          </div>
        </div>
      )}
      {listening && <p className="text-[12px] leading-relaxed text-[color:var(--color-ink-2)]">{copy.idle}</p>}
      {canNudge && (
        <div className="flex items-center">
          <button
            type="button"
            data-coach-nudge-now
            onClick={onNudgeNow}
            className="coach-nudge-btn no-drag cl-focus inline-flex w-fit items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium"
          >
            <Sparkles size={13} aria-hidden="true" />
            {copy.nudgeNow}
          </button>
        </div>
      )}
      {!cue && !question && followUps === 0 && !listening && (
        <p className="text-[12px] leading-relaxed text-[color:var(--color-ink-2)]">{copy.waiting}</p>
      )}
      <CoachStatusLines state={state} aiReady={aiReady} />
      {question && (
        <div className="flex flex-col gap-1 rounded-[10px] border border-[var(--color-hair-soft)] bg-[var(--color-chip-wash)] px-3 py-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-3)]">
            {cue ? copy.thenAsk : copy.nextLabel}
          </span>
          <p className="text-[13px] font-medium leading-snug text-[color:var(--color-ink)]">{question}</p>
        </div>
      )}
      {followUps > 0 && (
        <p className="text-[11px] text-[color:var(--color-ink-3)]">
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
