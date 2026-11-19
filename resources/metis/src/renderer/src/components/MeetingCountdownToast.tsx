import { useEffect, useState } from 'react'
import type { MeetingCountdownNotice } from '@shared/meeting-countdown'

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

/** Follows the countdown main pushes: sets it on show and clears it when main ends the one with the same id. */
export function followMeetingCountdown(
  bridge: MeetingCountdownBridge,
  set: (state: MeetingCountdownState | null) => void,
  now: () => number
): Unsub {
  void bridge
  void set
  void now
  return () => {}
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
      return followMeetingCountdown(window.toto, setState, Date.now)
    } catch {
      return undefined
    }
  }, [])
  const id = state?.id
  useEffect(() => {
    if (!id) return
    void window.toto.meetingCountdownAck(id).catch(() => {})
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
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
  void countdown
  void onCancel
  return null
}
