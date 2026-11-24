import { describe, expect, it } from 'vitest'
import { MEETING_START_GRANT_TTL_MS, startGrantLikelyExpired } from './meeting-start-grant'

describe('meeting-start grant lifetime', () => {
  it('outlives the consent banner, and is treated as spent a second before it really expires', () => {
    expect(MEETING_START_GRANT_TTL_MS).toBe(10_000)
    const edge = MEETING_START_GRANT_TTL_MS - 1_000
    expect(startGrantLikelyExpired(0, edge - 1)).toBe(false)
    expect(startGrantLikelyExpired(0, edge)).toBe(true)
    expect(startGrantLikelyExpired(10_000, 10_100)).toBe(false)
  })
})
