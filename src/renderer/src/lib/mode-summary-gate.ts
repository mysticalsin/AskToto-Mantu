import { useCallback, useRef } from 'react'
import { canonicalizeModeId } from '@shared/meeting-mode'

/**
 * Which end-of-meeting block may render. The only input is the mode the user picked for that meeting
 * (saved on the meeting, or frozen when the live meeting stops). A call-type label, a transcript keyword,
 * or the mode selected later in Settings does not count.
 * Live Coach is a separate switch and is not a mode block.
 */

/** A picked mode id. Labels, call-type paths, and whitespace are not one. */
export function explicitMeetingMode(mode: string | null | undefined): string | null {
  if (typeof mode !== 'string') return null
  const id = mode.trim()
  if (!id || /[\s/\\:]/.test(id)) return null
  return id
}

/** True when this meeting's mode is exactly `block`. */
export function modeBlockSelected(meetingMode: string | null | undefined, block: string): boolean {
  const mode = explicitMeetingMode(meetingMode)
  const wanted = explicitMeetingMode(block)
  return mode !== null && wanted !== null && mode === wanted
}

/** True only for a meeting the user ran in Cold call mode. */
export function coldCallSummarySelected(meetingMode: string | null | undefined): boolean {
  return modeBlockSelected(meetingMode, 'cold-call')
}

/**
 * The mode Review and the recap prompt use.
 * A past meeting uses the mode saved on that file. A live meeting uses the mode it ran in.
 */
export function reviewModeFor(
  past: boolean,
  savedMode: string | null | undefined,
  ranMode: string | null | undefined
): string {
  const picked = explicitMeetingMode(past ? savedMode : ranMode)
  if (!picked) return 'general'
  return canonicalizeModeId(picked) || 'general'
}

/** Keep the mode sampled while the session phase is live. Stop, review, idle, and retired do not move it. */
export function freezeMeetingMode(current: string, next: string, live: boolean): string {
  return live ? next : current
}

/** The mode this meeting ran in. Stable reader; the value updates only while the phase is live. */
export function useMeetingRunMode(mode: string, live: boolean): () => string {
  const ref = useRef(mode)
  ref.current = freezeMeetingMode(ref.current, mode, live)
  return useCallback(() => ref.current, [])
}
