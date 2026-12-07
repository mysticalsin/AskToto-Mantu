import { describe, expect, it } from 'vitest'
import { translationWaits } from './translation-waits'

describe('translation queue meter', () => {
  it('waits zero for 8 finals at 25 per minute', async () => {
    const waits = await translationWaits(25, 8)
    expect(waits).toHaveLength(8)
    expect(waits.every((wait) => wait === 0)).toBe(true)
  })

  it('absorbs 8 finals every 500 ms across 2 concurrent slots and records positive wait above slot capacity', async () => {
    const withinCapacity = await translationWaits(120, 8)
    expect(withinCapacity).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    const overloaded = await translationWaits(240, 8)
    expect(overloaded).toHaveLength(8)
    expect(overloaded.slice(0, 2)).toEqual([0, 0])
    expect(overloaded.slice(2).some((wait) => wait > 0)).toBe(true)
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
