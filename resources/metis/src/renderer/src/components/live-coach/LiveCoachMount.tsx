import { EyeOff, Lock, Pause, Play, Radio, TriangleAlert } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import type { CoachStatus } from '@shared/live-coach/types'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import type { CoachBriefApi } from '../../lib/live-coach/use-coach-brief'
import { CoachBriefCard, CoachBriefView } from './CoachBriefCard'
import { CoachConsentGate } from './CoachConsentGate'
import { LiveCoachPanel } from './LiveCoachPanel'
import { LiveCoachStrip } from './LiveCoachStrip'

export interface LiveCoachMountProps {
  coach: LiveCoachApi
  listening: boolean
  /** Stop was initiated: `listening` stays true while the last audio drains, the coach hides at once. */
  stopping: boolean
  placement: 'right' | 'top'
  minimized: boolean
  contentProtection: boolean
  /** The "Hide it" button: turns content protection on. */
  onOpenPrivacySettings(): void
  /** A brief the caller asks for. Without one the card asks main itself. */
  brief?: CoachBriefApi
}

const SMALL_BUTTON =
  'no-drag cl-focus inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[13px] font-medium text-[color:var(--color-ink)] hover:bg-white/15'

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

function privacyRow(contentProtection: boolean, onHide: () => void): JSX.Element {
  if (contentProtection) {
    return (
      <div className="flex items-center gap-2 px-1 text-[12px] text-[color:var(--color-ink-2)]">
        <Lock size={13} aria-hidden="true" className="shrink-0" />
        <span>{LIVE_COACH_COPY.lock}</span>
      </div>
    )
  }
  return (
    <div className="flex items-start justify-between gap-3 px-1 text-[12px] text-[color:var(--color-ink)]">
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert size={13} aria-hidden="true" className="mt-px shrink-0" />
        <span>{LIVE_COACH_COPY.unprotected.text}</span>
      </div>
      <button type="button" onClick={onHide} className={SMALL_BUTTON}>
        {LIVE_COACH_COPY.unprotected.button}
      </button>
    </div>
  )
}

/**
 * The coach surface in the overlay column: state line with Pause, then the panel (right edge: the one cue card, the
 * next question and the follow-ups line) or the one-line strip (top), then the privacy line. It is part of the overlay window, so it follows content protection.
 */
export function LiveCoachMount({
  coach,
  listening,
  stopping,
  placement,
  minimized,
  contentProtection,
  onOpenPrivacySettings,
  brief
}: LiveCoachMountProps): JSX.Element | null {
  const { state } = coach
  if (minimized) return null
  // Before and after a call the brief takes the same place. It is never rendered while a call is live or stopping.
  if (!(listening || coach.harness === true) && !stopping) {
    if (coach.enabled !== true || placement !== 'right') return null
    return brief ? <CoachBriefView brief={brief} /> : <CoachBriefCard />
  }
  if (stopping) return null
  if (coach.consentNeeded) {
    return <CoachConsentGate onAccept={() => coach.answerConsent(true)} onRefuse={() => coach.answerConsent(false)} />
  }
  if (state.status === 'off') return null
  return (
    <section
      aria-label={LIVE_COACH_COPY.settings.title}
      className="live-coach-surface no-drag flex w-full flex-col gap-2"
    >
      {statusRow(state.status, coach)}
      {placement === 'top' ? (
        <LiveCoachStrip
          state={state}
          aiReady={coach.aiReady}
          onDone={coach.done}
          onNotUseful={coach.notUseful}
          {...(coach.confirmAction ? { onAction: coach.confirmAction } : {})}
        />
      ) : (
        <LiveCoachPanel
          variant="dock"
          state={state}
          aiReady={coach.aiReady}
          onDone={coach.done}
          onNotUseful={coach.notUseful}
          {...(coach.confirmAction ? { onAction: coach.confirmAction } : {})}
        />
      )}
      {privacyRow(contentProtection, onOpenPrivacySettings)}
    </section>
  )
}
