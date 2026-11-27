import { describe, expect, it } from 'vitest'
import { translationWaits } from './translation-waits'

describe('translation queue meter', () => {
  it('waits zero for 8 finals at 25 per minute', async () => {
    const waits = await translationWaits(25, 8)
    expect(waits).toHaveLength(8)
    expect(waits.every((wait) => wait === 0)).toBe(true)
  })

  it('records a positive wait when 8 finals arrive every 500 ms', async () => {
    const waits = await translationWaits(120, 8)
    expect(waits).toEqual([0, 300, 600, 900, 1200, 1500, 1800, 2100])
  })

  it('keeps the one-minute harness sample at 10 and 25 per minute on zero wait', async () => {
    const slow = await translationWaits(10)
    const busy = await translationWaits(25)
    expect(slow).toHaveLength(10)
    expect(busy).toHaveLength(25)
    expect(slow.every((wait) => wait === 0)).toBe(true)
    expect(busy.every((wait) => wait === 0)).toBe(true)
  })

  it('returns an empty series for an unusable rate or an empty burst', async () => {
    expect(await translationWaits(0, 8)).toEqual([])
    expect(await translationWaits(Number.NaN, 8)).toEqual([])
    expect(await translationWaits(25, 0)).toEqual([])
    expect(await translationWaits(25, -3)).toEqual([])
  })
})
