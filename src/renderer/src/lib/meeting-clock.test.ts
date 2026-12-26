import { describe, expect, it } from 'vitest'
import { freshMeetingPauseClock, setMeetingPaused, stoppedLengthMs } from './meeting-clock'

describe('meeting pause clock', () => {
  it('retains paused time while the dock is parked and clears it for a new meeting', () => {
    let clock = freshMeetingPauseClock()
    clock = setMeetingPaused(clock, true, 85_000)
    expect(clock).toEqual({ pausedMs: 0, pausedAt: 85_000 })

    // No visible clock needs to be mounted while the meeting remains paused.
    clock = setMeetingPaused(clock, true, 130_000)
    expect(clock).toEqual({ pausedMs: 0, pausedAt: 85_000 })
    clock = setMeetingPaused(clock, false, 140_000)
    expect(clock).toEqual({ pausedMs: 55_000, pausedAt: null })
    clock = setMeetingPaused(clock, false, 150_000)
    expect(clock.pausedMs).toBe(55_000)

    clock = freshMeetingPauseClock()
    expect(clock).toEqual({ pausedMs: 0, pausedAt: null })
  })

  it('ignores non-finite timestamps so NaN can never poison pausedMs', () => {
    let clock = freshMeetingPauseClock()
    clock = setMeetingPaused(clock, true, Number.NaN)
    expect(clock).toEqual({ pausedMs: 0, pausedAt: null })
    clock = setMeetingPaused(clock, true, 10_000)
    clock = setMeetingPaused(clock, false, Number.NaN)
    expect(clock).toEqual({ pausedMs: 0, pausedAt: 10_000 })
    clock = setMeetingPaused(clock, false, Number.POSITIVE_INFINITY)
    expect(clock).toEqual({ pausedMs: 0, pausedAt: 10_000 })
    clock = setMeetingPaused(clock, false, 25_000)
    expect(clock).toEqual({ pausedMs: 15_000, pausedAt: null })
  })
})

describe('length shown right after Stop', () => {
  it('is Start to Stop without the pauses, not first to last line', () => {
    expect(stoppedLengthMs({ pausedMs: 10_000, pausedAt: null, endedAt: 101_000 }, 1_000)).toBe(90_000)
  })

  it('is unknown before Stop or without a start', () => {
    expect(stoppedLengthMs(freshMeetingPauseClock(), 1_000)).toBeUndefined()
    expect(stoppedLengthMs({ pausedMs: 0, pausedAt: null, endedAt: 101_000 }, 0)).toBeUndefined()
  })
})
