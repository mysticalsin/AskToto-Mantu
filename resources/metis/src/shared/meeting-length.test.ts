import { describe, expect, it } from 'vitest'
import { formatDuration } from '../renderer/src/components/review/review-format'
import { meetingDurationMinutes, reviewDurationSeconds } from './meeting-duration'
import { meetingLengthLabel, storedMeetingDurationMs } from './meeting-length'

describe('Review and History describe the same meeting length', () => {
  it('a 7 second meeting is 0:07 in both views', () => {
    const started = 1_700_000_000_000
    const lines = [{ t: started + 500 }]
    const endedAt = started + 7_000
    const durationMs = storedMeetingDurationMs(started, lines, endedAt)
    const review = formatDuration(reviewDurationSeconds({ lines, startedAt: started, endedAt, isPastMeeting: false }))
    const history = meetingLengthLabel({
      durationMs,
      durationMin: meetingDurationMinutes({ durationMs, lines })
    })
    expect(review).toBe('0:07')
    expect(history).toBe(review)
  })

  it('a longer measured meeting uses that same seconds label in History', () => {
    const lines = [{ t: 0 }]
    const review = formatDuration(
      reviewDurationSeconds({ durationMs: 150_000, lines, endedAt: 0, isPastMeeting: true })
    )
    expect(
      meetingLengthLabel({ durationMs: 150_000, durationMin: meetingDurationMinutes({ durationMs: 150_000, lines }) })
    ).toBe(review)
    expect(review).toBe('2:30')
  })

  it('a meeting saved before measured milliseconds still shows its minute length', () => {
    expect(meetingLengthLabel({ durationMin: 3 })).toBe('3m')
    expect(meetingLengthLabel({ durationMin: 90 })).toBe('1h 30m')
    expect(meetingLengthLabel({ durationMin: 0 })).toBe('<1m')
  })
})
