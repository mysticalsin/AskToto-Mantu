import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { type CoachState, coachFeedback, coachStep, initialCoachState } from '@shared/live-coach/engine'
import { CHECKLIST_ITEMS } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { transcriptHealth } from './transcript-health'

const TICK_MS = 1000

type CoachSettings = Pick<PublicSettings, 'liveCoach' | 'liveCoachIntensity'>

export interface LiveCoachApi {
  state: CoachState
  done(): void
  notUseful(): void
  togglePause(): void
  userPaused: boolean
}

export interface LiveCoachInput {
  lines: readonly TranscriptLine[]
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  meetingStartMs: number
  plannedEndMs: number | null
  settings: CoachSettings | null
  orgCoachingOff: boolean
}

/** No settings, no coach. The person's switch and the organisation's switch must both allow it. */
export function coachEnabled(settings: Pick<PublicSettings, 'liveCoach'> | null, orgCoachingOff: boolean): boolean {
  return settings !== null && settings.liveCoach && !orgCoachingOff
}

/** What the screen shows. A tick that changes none of it must not re-render the overlay. */
function shown(s: CoachState): string {
  const checks = CHECKLIST_ITEMS.map((item) => s.checklist[item]).join()
  const share = s.youShare === null ? -1 : Math.round(s.youShare * 100)
  const f = s.arbiter.feedback
  return [
    s.status,
    s.arbiter.visible?.id ?? '',
    checks,
    s.captures.length,
    share,
    f.done,
    f.notUseful,
    f.timedOut
  ].join('|')
}

/** Runs the coach engine once a second while recording. Local rules only: no model call, nothing leaves the window. */
export function useLiveCoach(i: LiveCoachInput): LiveCoachApi {
  const [state, setState] = useState<CoachState>(initialCoachState)
  const [userPaused, setUserPaused] = useState(false)
  const input = useRef(i)
  input.current = i
  const current = useRef(state)
  const paused = useRef(false)
  const quiet = useRef(true)
  const offered = useRef(false)
  const startedAt = useRef(0)

  const publish = useCallback((next: CoachState): void => {
    const changed = shown(next) !== shown(current.current)
    current.current = next
    if (changed) setState(next)
  }, [])

  const step = useCallback((): void => {
    const cur = input.current
    const now = Date.now()
    const next = coachStep(current.current, {
      lines: cur.lines,
      nowMs: now,
      meetingStartMs: cur.meetingStartMs || startedAt.current,
      plannedEndMs: cur.plannedEndMs,
      intensity: cur.settings?.liveCoachIntensity ?? 'standard',
      enabled: coachEnabled(cur.settings, cur.orgCoachingOff),
      quiet: quiet.current,
      userPaused: paused.current,
      health: transcriptHealth({
        listening: cur.listening,
        capturing: cur.capturing,
        paused: cur.paused,
        error: cur.error,
        recognizerFailed: false,
        listeningForMs: now - startedAt.current
      })
    })
    publish(next)
    // A cue the arbiter is holding because of Quiet mode is offered to Quiet mode once per quiet period.
    if (next.status !== 'paused-quiet') offered.current = false
    else if (next.arbiter.queue.length > 0 && !offered.current) {
      offered.current = true
      void window.toto.quietOutputOffer('coachCue').catch(() => {})
    }
  }, [publish])

  useEffect(() => {
    if (!i.listening) return
    const fresh = initialCoachState()
    current.current = fresh
    setState(fresh)
    paused.current = false
    setUserPaused(false)
    quiet.current = true
    offered.current = false
    startedAt.current = Date.now()
    let live = true
    const readQuiet = (): void => {
      void window.toto
        .getQuietPolicy()
        .then((policy) => {
          if (live) quiet.current = policy.coachCue !== 'allow'
        })
        .catch(() => {})
    }
    readQuiet()
    const timer = setInterval(() => {
      readQuiet()
      step()
    }, TICK_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [i.listening, step])

  const feedback = useCallback(
    (verdict: 'done' | 'not-useful'): void => {
      const intensity = input.current.settings?.liveCoachIntensity ?? 'standard'
      publish(coachFeedback(current.current, verdict, Date.now(), intensity))
    },
    [publish]
  )
  const done = useCallback((): void => feedback('done'), [feedback])
  const notUseful = useCallback((): void => feedback('not-useful'), [feedback])
  const togglePause = useCallback((): void => {
    paused.current = !paused.current
    setUserPaused(paused.current)
    step()
  }, [step])

  return useMemo(
    () => ({ state, done, notUseful, togglePause, userPaused }),
    [state, done, notUseful, togglePause, userPaused]
  )
}
