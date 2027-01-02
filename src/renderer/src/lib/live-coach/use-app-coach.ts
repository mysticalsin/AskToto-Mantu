import { useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import type { CoachState } from '@shared/live-coach/engine'
import type { ListenApi } from '../listen-api-types'
import { useCoachContext } from './use-coach-context'
import { coachEnabled, useLiveCoach } from './use-live-coach'
import { useOrgCoachingOff } from './use-org-coaching'

/**
 * The overlay's one live-coach hook: the engine, whether the coach is switched on (off by default, and the
 * organisation can switch it off), and the last state while recording, which Review reads after the call.
 */
export function useAppCoach(
  listen: ListenApi,
  settings: PublicSettings | null,
  meetingStartRef: { readonly current: number }
) {
  const orgCoachingOff = useOrgCoachingOff(settings?.liveCoach === true)
  const coachOn = coachEnabled(settings, orgCoachingOff)
  const [contextActive, setContextActive] = useState(false)
  const meetingContext = useCoachContext(contextActive)
  const coach = useLiveCoach({
    lines: listen.lines,
    listening: listen.listening,
    capturing: listen.capturing,
    paused: listen.paused,
    error: listen.error,
    recognizerLive: listen.ready || listen.loading,
    meetingStartMs: meetingStartRef.current,
    captureDegraded: listen.captureDegraded,
    meetingContext,
    settings,
    orgCoachingOff
  })
  const nextContextActive =
    coachOn && (listen.listening || coach.harness === true) && !coach.consentNeeded && coach.state.status !== 'off'
  useEffect(() => {
    setContextActive(nextContextActive)
  }, [nextContextActive])
  const snapshotRef = useRef<Pick<CoachState, 'checklist' | 'captures'> | null>(null)
  // A meeting where the coach did not run keeps none: Review then reads its commitments from the transcript.
  if (listen.listening) snapshotRef.current = coach.state.status === 'off' ? null : coach.state
  return { coach, coachOn, snapshotRef }
}
