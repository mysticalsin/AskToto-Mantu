import { measuredDurationMs, reviewDurationSeconds } from './meeting-duration'

/** Same m:ss label Review already shows for a duration in seconds. */
export function formatDurationSeconds(sec: number): string {
  const whole = Number.isFinite(sec) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(sec))) : 0
  const minutes = Math.floor(whole / 60)
  const seconds = whole % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

function formatDurationMinutes(min: number): string {
  if (min < 60) return `${min}m`
  const hours = Math.floor(min / 60)
  const minutes = min % 60
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
}

/**
 * The length Review and History both show. A measured duration uses seconds, so a 7s meeting is 0:07.
 * Meetings saved before that measurement still use their minute count.
 */
export function meetingLengthLabel(meeting: { durationMs?: number; durationMin?: number }): string {
  const measured = measuredDurationMs(meeting.durationMs)
  if (measured !== undefined) {
    return formatDurationSeconds(
      reviewDurationSeconds({ durationMs: measured, lines: [], endedAt: 0, isPastMeeting: true })
    )
  }
  const minutes =
    typeof meeting.durationMin === 'number' && Number.isFinite(meeting.durationMin) ? meeting.durationMin : 0
  return minutes > 0 ? formatDurationMinutes(minutes) : '<1m'
}

/** Milliseconds to store so a later read shows the same length Review showed for this live meeting. */
export function storedMeetingDurationMs(startedAt: number, lines: readonly { t: number }[], endedAt: number): number {
  return reviewDurationSeconds({ lines, startedAt, endedAt, isPastMeeting: false }) * 1000
}
