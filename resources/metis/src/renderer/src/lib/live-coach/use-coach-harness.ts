import type { TranscriptLine } from '@shared/transcript-line'

/** A meeting the QA harness started: its start time and the lines fed so far. */
export interface CoachHarnessMeeting {
  startMs: number
  lines: TranscriptLine[]
}

/** Not wired yet: no harness meeting ever exists. */
export function useCoachHarness(): CoachHarnessMeeting | null {
  return null
}

/** Not wired yet. */
export function harnessInput<I>(real: I, _meeting: CoachHarnessMeeting): I {
  return real
}
