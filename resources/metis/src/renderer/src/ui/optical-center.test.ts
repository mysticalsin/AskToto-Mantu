import { describe, expect, it } from 'vitest'
import { computeAlphaGridCentroid, computeInkCentroid, opticalCenterForMark } from './optical-center'

describe('optical centroid centering (V6)', () => {
  it('returns zero offset for symmetric ink distributions and empty inputs', () => {
    expect(computeInkCentroid([], { width: 20, height: 20 })).toEqual({ dx: 0, dy: 0 })
    expect(
      computeInkCentroid(
        [
          { x: 5, y: 5 },
          { x: 15, y: 5 },
          { x: 5, y: 15 },
          { x: 15, y: 15 }
        ],
        { width: 20, height: 20 }
      )
    ).toEqual({ dx: 0, dy: 0 })
  })

  it('shifts left-heavy ink (such as a right-pointing triangle) to the right to center visual mass', () => {
    // Vertices of a right-pointing triangle inside a 12x12 box: (2,2), (2,10), (10,6) -> centroid x = 4.67 < 6
    const offset = computeInkCentroid(
      [
        { x: 2, y: 2 },
        { x: 2, y: 10 },
        { x: 10, y: 6 }
      ],
      { width: 12, height: 12 }
    )
    expect(offset.dx).toBeGreaterThan(1)
    expect(offset.dy).toBe(0)
  })

  it('clamps extreme offsets to 20% of the disc bounds', () => {
    const offset = computeInkCentroid([{ x: 0, y: 0, weight: 5 }], { width: 20, height: 20 })
    expect(offset).toEqual({ dx: 4, dy: 4 })
  })

  it('computes optical offset from a rasterized alpha grid', () => {
    // 4x4 grid with ink concentrated in left column (x = 0 -> pixel center 0.5, geometric center 2.0)
    const grid = new Uint8Array([
      255, 0, 0, 0,
      255, 0, 0, 0,
      255, 0, 0, 0,
      255, 0, 0, 0
    ])
    const offset = computeAlphaGridCentroid(grid, 4, 4)
    expect(offset.dx).toBe(0.8) // clamped to 20% of width (0.8)
    expect(offset.dy).toBe(0)
  })

  it('provides calibrated disc offsets for standard icon marks', () => {
    expect(opticalCenterForMark('play', 34).dx).toBeGreaterThan(0)
    expect(opticalCenterForMark('chevron-right', 24).dx).toBeGreaterThan(0)
    expect(opticalCenterForMark('mic', 34).dy).toBeGreaterThan(0)
    expect(opticalCenterForMark('dot', 34)).toEqual({ dx: 0, dy: 0 })
    expect(opticalCenterForMark('stop', 34)).toEqual({ dx: 0, dy: 0 })
  })
})
