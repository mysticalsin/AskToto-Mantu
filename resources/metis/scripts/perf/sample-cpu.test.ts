import { describe, expect, it } from 'vitest'
import { DARWIN_PS_ARGS, cpuPercentBetween, parsePsCpuSeconds, rowsFromDarwinPs } from './sample-metis.mjs'

describe('darwin CPU interval', () => {
  it('reads cumulative CPU time, not the decayed pcpu average', () => {
    expect(DARWIN_PS_ARGS.join(' ')).toContain('time=')
    expect(DARWIN_PS_ARGS.join(' ')).not.toContain('pcpu')
    expect(parsePsCpuSeconds('0:00.50')).toBeCloseTo(0.5)
    expect(parsePsCpuSeconds('15:27.86')).toBeCloseTo(15 * 60 + 27.86)
    expect(parsePsCpuSeconds('1:02:03.50')).toBeCloseTo(3_600 + 120 + 3.5)
    expect(cpuPercentBetween(1, 1.5, 1_000)).toBeCloseTo(50)
    expect(cpuPercentBetween(0, 2, 1_000)).toBeCloseTo(200)
    expect(cpuPercentBetween(2, 1, 1_000)).toBe(0)
    expect(cpuPercentBetween(1, 2, 0)).toBe(0)
  })

  it('turns two ps time samples into an interval rate', () => {
    const state = new Map()
    const first = rowsFromDarwinPs('10 1 0:01.00 2048 Metis QA\n', 1_000, state)
    expect(first[0]?.cpuPercent).toBe(0)
    expect(first[0]?.rssBytes).toBe(2048 * 1024)
    const second = rowsFromDarwinPs('10 1 0:01.25 2048 Metis QA\n', 1_500, state)
    expect(second[0]?.cpuPercent).toBeCloseTo(50)
  })

  it('starts again when a pid disappears or its CPU time moves backwards', () => {
    const state = new Map()
    rowsFromDarwinPs('10 1 0:05.00 100 Metis QA\n', 1_000, state)
    rowsFromDarwinPs('11 1 0:00.00 100 other\n', 2_000, state)
    const reused = rowsFromDarwinPs('10 1 0:10.00 100 Metis QA\n', 3_000, state)
    expect(reused[0]?.cpuPercent).toBe(0)
    const dropped = rowsFromDarwinPs('10 1 0:00.10 100 Metis QA\n', 4_000, state)
    expect(dropped[0]?.cpuPercent).toBe(0)
  })
})
