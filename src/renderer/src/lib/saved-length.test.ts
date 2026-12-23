import { describe, expect, it } from 'vitest'
import { freshMeetingPauseClock, savedLengthMs } from './meeting-clock'

const lines = [{ t: 20_000 }, { t: 92_000 }]

describe('the saved length is the meeting, not the span of its lines', () => {
  it('counts from the start to Stop, without pauses, whenever the save happens', () => {
    const clock = { ...freshMeetingPauseClock(), pausedMs: 10_000, endedAt: 145_000 }
    expect(savedLengthMs(clock, 10_000, lines, 205_000)).toBe(125_000)
  })

  it('counts to now for a meeting that is saved as it ends, and leaves out a pause still on', () => {
    expect(savedLengthMs({ pausedMs: 0, pausedAt: 100_000 }, 10_000, lines, 130_000)).toBe(90_000)
  })

  it('falls back to the line span when the clock belongs to another meeting', () => {
    expect(savedLengthMs(null, 10_000, lines, 205_000)).toBe(72_000)
  })
})
