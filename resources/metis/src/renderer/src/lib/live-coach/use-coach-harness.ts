import { useEffect, useState } from 'react'
import { QA_EVENT_SOURCE, type QaEvent } from '@shared/live-coach/qa'
import type { TranscriptLine } from '@shared/transcript-line'

/** The recording inputs a harness meeting replaces. The coach's own input type satisfies this. */
interface HarnessedInput {
  lines: readonly TranscriptLine[]
  listening: boolean
  capturing: boolean
  paused: boolean
  error: string | null
  meetingStartMs: number
  recognizerLive?: boolean
}

/** A meeting the QA harness started: its start time and the lines fed so far. */
export interface CoachHarnessMeeting {
  startMs: number
  lines: TranscriptLine[]
}

const isQaEvent = (data: unknown): data is QaEvent =>
  typeof data === 'object' && data !== null && (data as { source?: unknown }).source === QA_EVENT_SOURCE

/**
 * QA only. The preload bridge posts meeting events as window messages, and only a page where main enabled the harness
 * has that bridge, so everywhere else this never reacts: the check is the bridge itself, not the message.
 */
export function useCoachHarness(): CoachHarnessMeeting | null {
  const [meeting, setMeeting] = useState<CoachHarnessMeeting | null>(null)
  useEffect(() => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== window || !(window as { totoQa?: unknown }).totoQa || !isQaEvent(e.data)) return
      const event = e.data
      if (event.type === 'start') setMeeting({ startMs: Date.now(), lines: [] })
      else if (event.type === 'stop') setMeeting(null)
      else setMeeting((m) => (m ? { ...m, lines: event.lines.map((l) => ({ ...l })) } : m))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  return meeting
}

/** The harness meeting stands in for the live recording: same hook, same engine, only these inputs differ. */
export function harnessInput<I extends HarnessedInput>(real: I, meeting: CoachHarnessMeeting): I {
  return {
    ...real,
    lines: meeting.lines,
    listening: true,
    capturing: true,
    paused: false,
    error: null,
    meetingStartMs: meeting.startMs,
    recognizerLive: true
  }
}
