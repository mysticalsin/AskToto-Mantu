import { useEffect, useState } from 'react'
import { Mic } from 'lucide-react'
import { MEETING_COUNTDOWN_STALE_MS, type MeetingCountdownNotice } from '@shared/meeting-countdown'

type Unsub = () => void

export interface MeetingCountdownState {
  id: string
  subject: string | null
  /** Wall clock time the 5 s run out. */
  endsAt: number
}

export interface MeetingCountdownView {
  /** Null while the screen is shared: no meeting is named. */
  subject: string | null
  secondsLeft: number
}

export interface MeetingCountdownBridge {
  onMeetingCountdown(cb: (notice: MeetingCountdownNotice) => void): Unsub
  onMeetingCountdownEnd(cb: (id: string) => void): Unsub
}

/**
 * Follows the countdown main pushes: sets it on show, with the end time main chose, and clears it when main ends the
 * one with the same id.
 */
export function followMeetingCountdown(
  bridge: MeetingCountdownBridge,
  set: (state: MeetingCountdownState | null) => void
): Unsub {
  let currentId: string | null = null
  const offShow = bridge.onMeetingCountdown((notice) => {
    currentId = notice.id
    set({ id: notice.id, subject: notice.subject, endsAt: notice.endsAt })
  })
  const offEnd = bridge.onMeetingCountdownEnd((id) => {
    if (id !== currentId) return
    currentId = null
    set(null)
  })
  return () => {
    offShow()
    offEnd()
  }
}

/** The countdown to keep: null once `now` is past its end time by MEETING_COUNTDOWN_STALE_MS (a dropped 'end' push). */
export function dropStaleCountdown(state: MeetingCountdownState | null, now: number): MeetingCountdownState | null {
  return state && now > state.endsAt + MEETING_COUNTDOWN_STALE_MS ? null : state
}

/**
 * Runs `ack` once, when the document is visible: now if it is, else when it becomes visible (a window still being
 * revealed paints nothing). A locked screen does not hide the document, so main checks the lock itself. Returns a
 * function that stops waiting. Main gives up after 1 s.
 */
export function ackOnceVisible(
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
  ack: () => void
): Unsub {
  if (doc.visibilityState === 'visible') {
    ack()
    return () => {}
  }
  const onChange = (): void => {
    if (doc.visibilityState !== 'visible') return
    doc.removeEventListener('visibilitychange', onChange)
    ack()
  }
  doc.addEventListener('visibilitychange', onChange)
  return () => doc.removeEventListener('visibilitychange', onChange)
}

/**
 * Runs `onHidden` each time the document turns hidden: a countdown nobody can see is a dismissed one. Harmless but
 * mostly inert: the overlay does not throttle in the background, so its document stays visible when the window hides.
 * Main's window latch (countdown-dismissal.ts) is what catches a hide. Returns a function that stops watching.
 */
export function watchCountdownHidden(
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
  onHidden: () => void
): Unsub {
  const onChange = (): void => {
    if (doc.visibilityState === 'hidden') onHidden()
  }
  doc.addEventListener('visibilitychange', onChange)
  return () => doc.removeEventListener('visibilitychange', onChange)
}

/**
 * The auto record countdown on the overlay. Main only starts the recording after this reports (ack) that the
 * countdown is on screen, so a hidden OS notification can never leave the owner without a Cancel.
 */
export function useMeetingCountdown(): { countdown: MeetingCountdownView | null; cancel: () => void } {
  const [state, setState] = useState<MeetingCountdownState | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // A toast must never take the overlay down: a missing bridge just means no countdown.
    try {
      return followMeetingCountdown(window.toto, setState)
    } catch {
      return undefined
    }
  }, [])
  const id = state?.id
  useEffect(() => {
    if (!id) return
    const stopWaiting = ackOnceVisible(document, () => void window.toto.meetingCountdownAck(id).catch(() => {}))
    const stopHidden = watchCountdownHidden(document, () => {
      void window.toto.meetingCountdownHidden(id).catch(() => {})
      setState(null)
    })
    setNow(Date.now())
    const timer = setInterval(() => {
      const t = Date.now()
      setNow(t)
      setState((s) => dropStaleCountdown(s, t))
    }, 250)
    return () => {
      stopWaiting()
      stopHidden()
      clearInterval(timer)
    }
  }, [id])
  return {
    countdown: state
      ? { subject: state.subject, secondsLeft: Math.max(0, Math.ceil((state.endsAt - now) / 1000)) }
      : null,
    cancel: () => {
      if (!state) return
      void window.toto.meetingCountdownCancel(state.id).catch(() => {})
      setState(null)
    }
  }
}

export interface MeetingCountdownToastProps {
  countdown: MeetingCountdownView | null
  onCancel: () => void
}

/** Non-modal and never takes focus: a status with the one action that matters. */
export function MeetingCountdownToast({ countdown, onCancel }: MeetingCountdownToastProps): JSX.Element | null {
  if (!countdown) return null
  const title = countdown.subject
    ? `Recording starts in ${countdown.secondsLeft} s: ${countdown.subject}`
    : `Recording starts in ${countdown.secondsLeft} s`
  return (
    <div role="status" aria-live="polite" className="fade-up glass-strong rounded-[14px] px-3.5 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)]">
          <Mic size={14} className="text-[var(--color-accent-text)]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[color:var(--color-ink)]">{title}</div>
          <div className="text-[11px] leading-snug text-[color:var(--color-ink-2)]">Cancel to skip this meeting.</div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="no-drag focus-ring shrink-0 rounded-lg bg-[var(--color-accent)] px-2.5 py-1 text-[12px] font-medium text-white hover:brightness-110"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
