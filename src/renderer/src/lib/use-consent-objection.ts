import { useCallback, useEffect, useState, type MutableRefObject } from 'react'
import { detectSpokenConsentObjection } from '@shared/recording-consent-notice'
import type { StopEnd } from './listen-stop-drain'

/** What the person may do with a recording that a spoken objection stopped. */
export interface ObjectionChoice {
  onDelete: () => void
  onKeep: () => void
}

interface ConsentObjectionDeps {
  listening: boolean
  lines: readonly { text: string }[]
  stopListening: (done: () => void, end?: StopEnd | false) => void
  meetingStartRef: MutableRefObject<number>
  /** A meeting named here is never saved again, by any later save path. */
  discardedRef: MutableRefObject<string | null>
  firedRef: MutableRefObject<boolean>
  stopped: boolean
  setStopped: (stopped: boolean) => void
  /** Cancels work in flight and withdraws the consent, before Listen is stopped. */
  onStopping: () => void
  /** The drain has settled: recording is over. */
  onStopped: () => void
  /** Saves the stopped meeting and opens it. */
  onKeep: () => void
}

/**
 * Stops Listen on a recording objection. A reply in the meeting chat or the button deletes the draft. Words
 * heard in the call may have been about something else, so the draft then stays until the person chooses.
 */
export function useConsentObjection(deps: ConsentObjectionDeps): {
  stopForObjection: () => void
  objectionChoice: ObjectionChoice | undefined
} {
  const { listening, lines, stopListening, meetingStartRef, firedRef, stopped, setStopped } = deps
  const { discardedRef, onStopping, onStopped, onKeep } = deps
  const [held, setHeld] = useState(0)

  const discard = (startedAt: number): void => {
    discardedRef.current = String(startedAt)
    void window.toto.discardDraftTranscript?.(startedAt).catch(() => undefined)
  }

  const stop = useCallback(
    (heard: boolean) => {
      if (!listening || firedRef.current) return
      firedRef.current = true
      setHeld(0)
      onStopping()
      const startedAt = meetingStartRef.current
      // Thrown away at the press, not after the drain: a Quit in between must find nothing to keep.
      if (!heard && startedAt > 0) discard(startedAt)
      // Said at once too: capture has stopped, whatever is still being transcribed.
      setStopped(true)
      void window.toto.notifyConsentRecordingStopped?.()
      stopListening(
        () => {
          onStopped()
          if (!heard) return
          setHeld(startedAt)
          setStopped(true) // the two choices wait for the whole transcript, also when the notice was closed
        },
        heard ? 'objected' : 'discard'
      )
    },
    [listening, stopListening, onStopping, onStopped, meetingStartRef, discardedRef, firedRef, setStopped]
  )
  const stopForObjection = useCallback(() => stop(false), [stop])

  useEffect(() => window.toto.onConsentObjection?.(stopForObjection), [stopForObjection])

  useEffect(() => {
    if (!listening || firedRef.current || lines.length === 0) return
    if (detectSpokenConsentObjection(lines.slice(-4).map((line) => line.text)).objected) stop(true)
  }, [listening, lines, stop, firedRef])

  const objectionChoice =
    stopped && held > 0 && held === meetingStartRef.current
      ? {
          onDelete: () => {
            setHeld(0)
            discard(held)
          },
          onKeep: () => {
            setHeld(0)
            setStopped(false)
            onKeep()
          }
        }
      : undefined

  return { stopForObjection, objectionChoice }
}
