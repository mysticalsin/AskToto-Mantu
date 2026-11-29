import { useRef } from 'react'
import type { PublicSettings } from '@shared/ipc'
import type { CoachState } from '@shared/live-coach/engine'
import type { ListenApi } from '../listen-api-types'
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
  const coach = useLiveCoach({
    lines: listen.lines,
    listening: listen.listening,
    capturing: listen.capturing,
    paused: listen.paused,
    error: listen.error,
    recognizerLive: listen.ready || listen.loading,
    meetingStartMs: meetingStartRef.current,
    captureDegraded: listen.captureDegraded,
    settings,
    orgCoachingOff
  })
  const snapshotRef = useRef<Pick<CoachState, 'checklist' | 'captures'> | null>(null)
  if (listen.listening) snapshotRef.current = coach.state
  return { coach, coachOn: coachEnabled(settings, orgCoachingOff), orgCoachingOff, snapshotRef }
}
