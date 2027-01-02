import { Eye, EyeOff, Lock, Pause, Play, Radio, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachMeetingContext } from '@shared/live-coach/meeting-context'
import type { CoachCue, CoachStatus } from '@shared/live-coach/types'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import type { CoachBriefApi } from '../../lib/live-coach/use-coach-brief'
import { CoachBriefCard, CoachBriefView } from './CoachBriefCard'
import { CoachContextBody } from './CoachContextStrip'
import { CoachConsentGate } from './CoachConsentGate'
import { LiveCoachPanel } from './LiveCoachPanel'

export interface LiveCoachMountProps {
  coach: LiveCoachApi
  listening: boolean
  /** Stop was initiated: `listening` stays true while the last audio drains, the coach hides at once. */
  stopping: boolean
  minimized: boolean
  /** The coach window is kept out of screen capture right now. */
  hidden: boolean
  /** Turns that protection on. Absent when the company has locked it off. */
  onHideIt?: () => void
  /** A brief the caller asks for. Without one the card asks main itself. */
  brief?: CoachBriefApi
  /** Account context already loaded by a hook host. This component does not call hooks. */
  context?: CoachMeetingContext | null
  /** Pin the visible cue into the call scratchpad. */
  onPin?: (cue: CoachCue) => void
  /** Expand the visible cue into concrete talking points in Ask. */
  onAskDeeper?: (cue: CoachCue) => void
}

const SMALL_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--color-hair)] bg-[var(--color-chip-wash)] px-3 py-1 text-[12px] font-medium text-[color:var(--color-ink)] transition-colors hover:border-[var(--color-hair-strong)] hover:bg-[var(--color-re-fill-10)]'

/** Words and an icon for each state, so a paused coach is never just a colour. */
const STATUS: Record<Exclude<CoachStatus, 'off'>, { icon: LucideIcon; text: string }> = {
  on: { icon: Radio, text: LIVE_COACH_COPY.settings.title },
  'paused-transcript': { icon: TriangleAlert, text: LIVE_COACH_COPY.paused.transcript },
  'paused-quiet': { icon: EyeOff, text: LIVE_COACH_COPY.paused.quiet },
  'paused-user': { icon: Pause, text: LIVE_COACH_COPY.paused.user }
}

function statusRow(status: Exclude<CoachStatus, 'off'>, coach: LiveCoachApi): JSX.Element {
  const { icon: Icon, text } = STATUS[status]
  const PauseIcon = coach.userPaused ? Play : Pause
  return (
    <div className="flex items-start justify-between gap-3 px-1">
      <div
        aria-live="polite"
        className="flex min-w-0 items-start gap-2 text-[13px] font-medium text-[color:var(--color-ink)]"
      >
        <Icon size={15} role="img" aria-label={LIVE_COACH_COPY.statusIcon[status]} className="mt-px shrink-0" />
        <span>{text}</span>
      </div>
      <button type="button" onClick={() => coach.togglePause()} className={SMALL_BUTTON}>
        <PauseIcon size={13} aria-hidden="true" />
        {coach.userPaused ? LIVE_COACH_COPY.paused.resume : LIVE_COACH_COPY.pauseControl}
      </button>
    </div>
  )
}

function privacyRow(hidden: boolean, onHideIt?: () => void): JSX.Element {
  const Icon = hidden ? Lock : Eye
  return (
    <div className="flex items-center gap-1.5 border-t border-[var(--color-hair-soft)] px-1 pt-2 text-[11px] text-[color:var(--color-ink-3)]">
      <Icon size={12} aria-hidden="true" className="shrink-0" />
      <span>{hidden ? LIVE_COACH_COPY.lock : LIVE_COACH_COPY.unprotected.text}</span>
      {!hidden && onHideIt && (
        <button type="button" onClick={onHideIt} className={`${SMALL_BUTTON} ml-auto`}>
          {LIVE_COACH_COPY.unprotected.button}
        </button>
      )}
    </div>
  )
}

/**
 * State line with Pause, then the one cue card, then the privacy line. The coach window follows Hide from screen
 * capture, so that line says which of the two is true now.
 */
export function LiveCoachMount({
  coach,
  listening,
  stopping,
  minimized,
  hidden,
  onHideIt,
  brief,
  context,
  onPin,
  onAskDeeper
}: LiveCoachMountProps): JSX.Element | null {
  const { state } = coach
  if (minimized) return null
  // Before and after a call the brief takes the same place. It is never rendered while a call is live or stopping.
  if (!(listening || coach.harness === true) && !stopping) {
    if (coach.enabled !== true) return null
    return (
      <>
        {brief ? <CoachBriefView brief={brief} /> : <CoachBriefCard />}
        <CoachContextBody value={context ?? null} />
      </>
    )
  }
  if (stopping) return null
  if (coach.consentNeeded) {
    return (
      <CoachConsentGate
        onAccept={() => coach.answerConsent(true)}
        onRefuse={() => coach.answerConsent(false)}
        onGoal={coach.setGoal}
      />
    )
  }
  if (state.status === 'off') return null
  const nudgeNow = (coach as { nudgeNow?: () => void }).nudgeNow
  return (
    <section
      aria-label={LIVE_COACH_COPY.settings.title}
      data-placement="right"
      className="live-coach-surface no-drag flex w-full flex-col gap-2"
    >
      {statusRow(state.status, coach)}
      <CoachContextBody value={context ?? null} />
      <LiveCoachPanel
        variant="dock"
        state={state}
        aiReady={coach.aiReady}
        reflex={coach.reflex}
        nothingNew={coach.nothingNew}
        actionNotice={coach.actionNotice}
        onDone={coach.done}
        onNotUseful={coach.notUseful}
        {...(coach.confirmAction ? { onAction: coach.confirmAction } : {})}
        {...(nudgeNow ? { onNudgeNow: nudgeNow } : {})}
        {...(onPin ? { onPin } : {})}
        {...(onAskDeeper ? { onAskDeeper } : {})}
      />
      {privacyRow(hidden, onHideIt)}
    </section>
  )
}
