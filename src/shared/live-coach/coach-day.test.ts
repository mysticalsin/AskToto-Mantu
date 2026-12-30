import { afterEach, describe, expect, it } from 'vitest'
import { coachDay, daysForTimestamps } from './coach-day'

describe('the day of a saved timestamp', () => {
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  it.each([
    ['America/Toronto', '2026-06-01'],
    ['Asia/Ho_Chi_Minh', '2026-06-02']
  ])('is the one the person lived, in %s', (tz, day) => {
    process.env.TZ = tz
    expect(coachDay('2026-06-02T01:30:00.000Z')).toBe(day)
    expect(daysForTimestamps('"Pilot" (2026-06-02T01:30:00.000Z), [Pilot, 2026-06-02T01:30:00.000Z]')).toBe(
      `"Pilot" (${day}), [Pilot, ${day}]`
    )
  })

  it('leaves a plain day and a moment that somebody wrote as they are', () => {
    process.env.TZ = 'America/Toronto'
    expect(coachDay('2026-06-02')).toBe('2026-06-02')
    const typed = 'Rotate it before 2026-06-02T01:30:00Z, see export-2026-06-02T01:30:00+00:00.csv'
    expect(daysForTimestamps(typed)).toBe(typed)
  })
})
