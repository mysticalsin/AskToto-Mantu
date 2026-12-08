import { describe, expect, it } from 'vitest'
import { solveMaxWeightAssignment } from './hungarian-solver'

describe('solveMaxWeightAssignment', () => {
  it('handles empty matrices cleanly', () => {
    expect(solveMaxWeightAssignment([])).toEqual({
      pairs: [],
      totalScore: 0,
      unassignedRows: [],
      unassignedCols: []
    })
    expect(solveMaxWeightAssignment([[], []])).toEqual({
      pairs: [],
      totalScore: 0,
      unassignedRows: [0, 1],
      unassignedCols: []
    })
  })

  it('finds the globally optimal assignment when greedy fails', () => {
    // Greedy picks (0,0)=10 then (1,1)=1 for total 11.
    // Optimal picks (0,1)=9 and (1,0)=9 for total 18.
    const result = solveMaxWeightAssignment([
      [10, 9],
      [9, 1]
    ])
    expect(result.pairs).toEqual([
      { row: 0, col: 1, score: 9 },
      { row: 1, col: 0, score: 9 }
    ])
    expect(result.totalScore).toBe(18)
    expect(result.unassignedRows).toEqual([])
    expect(result.unassignedCols).toEqual([])
  })

  it('supports rectangular matrices with more columns than rows (more attendees than clusters)', () => {
    const result = solveMaxWeightAssignment([
      [0.2, 0.9, 0.4, 0.1],
      [0.1, 0.3, 0.85, 0.7]
    ])
    expect(result.pairs).toEqual([
      { row: 0, col: 1, score: 0.9 },
      { row: 1, col: 2, score: 0.85 }
    ])
    expect(result.totalScore).toBeCloseTo(1.75, 6)
    expect(result.unassignedRows).toEqual([])
    expect(result.unassignedCols).toEqual([0, 3])
  })

  it('supports rectangular matrices with more rows than columns (more clusters than attendees)', () => {
    const result = solveMaxWeightAssignment([
      [0.1, 0.2],
      [0.9, 0.4],
      [0.5, 0.95]
    ])
    expect(result.pairs).toEqual([
      { row: 1, col: 0, score: 0.9 },
      { row: 2, col: 1, score: 0.95 }
    ])
    expect(result.totalScore).toBeCloseTo(1.85, 6)
    expect(result.unassignedRows).toEqual([0])
    expect(result.unassignedCols).toEqual([])
  })

  it('applies minScore threshold before optimizing so weak edges do not distort assignments', () => {
    // Without threshold filtering before solving, (0,1)=0.4 + (1,0)=0.8 = 1.2 would beat (0,0)=0.9 + (1,1)=0.1.
    // With minScore=0.5, only (0,0)=0.9 and (1,0)=0.8 are eligible, so (0,0)=0.9 must win.
    const result = solveMaxWeightAssignment(
      [
        [0.9, 0.4],
        [0.8, 0.1]
      ],
      { minScore: 0.5 }
    )
    expect(result.pairs).toEqual([{ row: 0, col: 0, score: 0.9 }])
    expect(result.totalScore).toBeCloseTo(0.9, 6)
    expect(result.unassignedRows).toEqual([1])
    expect(result.unassignedCols).toEqual([1])
  })

  it('ignores non-finite scores and returns deterministic output across repeated calls', () => {
    const matrix = [
      [Number.NaN, 0.7, Number.POSITIVE_INFINITY],
      [0.6, Number.NEGATIVE_INFINITY, 0.5],
      [0, 0, 0]
    ]
    const first = solveMaxWeightAssignment(matrix)
    const second = solveMaxWeightAssignment(matrix)
    expect(first).toEqual(second)
    expect(first.pairs).toEqual([
      { row: 0, col: 1, score: 0.7 },
      { row: 1, col: 0, score: 0.6 }
    ])
    expect(first.unassignedRows).toEqual([2])
    expect(first.unassignedCols).toEqual([2])
  })

  it('maximizes raw weight without cardinality bias when minScore <= 0', () => {
    const mixed = solveMaxWeightAssignment(
      [
        [-1, 3],
        [-10, -1]
      ],
      { minScore: -5 }
    )
    expect(mixed.pairs).toEqual([{ row: 0, col: 1, score: 3 }])
    expect(mixed.totalScore).toBe(3)
    expect(mixed.unassignedRows).toEqual([1])
    expect(mixed.unassignedCols).toEqual([0])

    const allNegative = solveMaxWeightAssignment(
      [
        [-1, -5],
        [-2, -3]
      ],
      { minScore: -10 }
    )
    expect(allNegative.pairs).toEqual([])
    expect(allNegative.totalScore).toBe(0)
  })
})
