import { useEffect, useState } from 'react'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { setLiveMeetingAttendees } from './speaker-voice-memory'

const EMPTY_ATTENDEES: readonly string[] = []
const REFRESH_INTERVAL_MS = 60_000

function cleanAttendeeList(raw: readonly string[] | undefined): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : ''
    if (!name || isAnonymousSpeakerName(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, idx) => item === right[idx])
}

/**
 * Fetches the invitees of the meeting recorded since `startedAt` (without it, of the meeting running now) while
 * `active` is true,
 * syncing them into speaker voice memory for live spoken-address matching and returning
 * a reference-stable array for SpeakerNameChoices.
 */
export function useMeetingAttendeeNames(active: boolean, startedAt?: number): readonly string[] {
  // Kept with the recording they were asked for: one page shows one meeting after another.
  const [held, setHeld] = useState({ of: startedAt, names: EMPTY_ATTENDEES })

  useEffect(() => {
    if (!active) return
    if (typeof window === 'undefined') return
    const fetchAttendees = (
      window as unknown as {
        toto?: { meetingActiveAttendees?: (startedAt?: number) => Promise<{ attendees?: string[] }> }
      }
    ).toto?.meetingActiveAttendees
    if (typeof fetchAttendees !== 'function') return

    let cancelled = false
    const pull = (): void => {
      void fetchAttendees(startedAt)
        .then((res) => {
          if (cancelled) return
          const next = cleanAttendeeList(res?.attendees)
          setLiveMeetingAttendees(next)
          const names = next.length === 0 ? EMPTY_ATTENDEES : next
          setHeld((prev) => (prev.of === startedAt && sameList(prev.names, next) ? prev : { of: startedAt, names }))
        })
        .catch(() => undefined)
    }
    pull()
    const timer = setInterval(pull, REFRESH_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [active, startedAt])

  return active && held.of === startedAt ? held.names : EMPTY_ATTENDEES
}
