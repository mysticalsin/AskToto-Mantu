import { useEffect, useState } from 'react'
import { isAnonymousSpeakerName } from '@shared/speaker-screen-names'
import { setLiveMeetingAttendees } from './speaker-voice-memory'

const EMPTY_ATTENDEES: readonly string[] = []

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
 * Fetches active calendar meeting attendee display names while `active` is true,
 * syncing them into speaker voice memory for live spoken-address matching and returning
 * a reference-stable array for SpeakerNameChoices.
 */
export function useMeetingAttendeeNames(active: boolean): readonly string[] {
  const [attendees, setAttendees] = useState<readonly string[]>(EMPTY_ATTENDEES)

  useEffect(() => {
    if (!active) return
    if (typeof window === 'undefined') return
    const fetchAttendees = (
      window as unknown as {
        toto?: { meetingActiveAttendees?: () => Promise<{ attendees?: string[] }> }
      }
    ).toto?.meetingActiveAttendees
    if (typeof fetchAttendees !== 'function') return

    let cancelled = false
    void fetchAttendees()
      .then((res) => {
        if (cancelled) return
        const next = cleanAttendeeList(res?.attendees)
        setLiveMeetingAttendees(next)
        setAttendees((prev) => (sameList(prev, next) ? prev : next.length === 0 ? EMPTY_ATTENDEES : next))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [active])

  return attendees
}
