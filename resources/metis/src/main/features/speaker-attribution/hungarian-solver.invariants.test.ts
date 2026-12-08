import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { solveMaxWeightAssignment } from './hungarian-solver'

function bruteForceMaxWeight(matrix: readonly (readonly number[])[], minScore?: number): number {
  const rows = matrix.length
  const cols = matrix.reduce((m, r) => Math.max(m, r.length), 0)
  const hasExplicitMin = minScore !== undefined && Number.isFinite(minScore)
  const threshold = hasExplicitMin ? (minScore as number) : 0
  const isEligible = (v: number): boolean =>
    Number.isFinite(v) && (hasExplicitMin ? v >= threshold : v > 0)

  const usedCols = new Array<boolean>(cols).fill(false)
  let best = 0

  const dfs = (r: number, acc: number): void => {
    if (r === rows) {
      if (acc > best) best = acc
      return
    }
    // Option 1: leave row r unmatched (weight 0)
    dfs(r + 1, acc)
    // Option 2: match row r to an unused eligible col
    const row = matrix[r]
    for (let c = 0; c < row.length; c += 1) {
      if (usedCols[c]) continue
      const val = row[c]
      if (!isEligible(val)) continue
      usedCols[c] = true
      dfs(r + 1, acc + val)
      usedCols[c] = false
    }
  }

  dfs(0, 0)
  return best
}

describe('hungarian-solver invariants (fast-check)', () => {
  it('always matches exact brute-force maximum raw weight with disjoint indices across arbitrary minScore', () => {
    const scoreArb = fc.oneof(
      fc.integer({ min: -25, max: 25 }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY)
    )
    const matrixArb = fc
      .tuple(fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 4 }))
      .chain(([r, c]) =>
        fc.array(fc.array(scoreArb, { minLength: c, maxLength: c }), { minLength: r, maxLength: r })
      )
    const minScoreArb = fc.option(fc.integer({ min: -20, max: 20 }), { nil: undefined })

    fc.assert(
      fc.property(matrixArb, minScoreArb, (matrix, minScore) => {
        const result = solveMaxWeightAssignment(matrix, minScore === undefined ? {} : { minScore })
        const rows = matrix.length
        const cols = matrix.reduce((m, row) => Math.max(m, row.length), 0)

        // Disjoint rows & columns and exact unassigned complements
        const seenRows = new Set<number>()
        const seenCols = new Set<number>()
        let sum = 0
        for (const pair of result.pairs) {
          expect(pair.row).toBeGreaterThanOrEqual(0)
          expect(pair.row).toBeLessThan(rows)
          expect(pair.col).toBeGreaterThanOrEqual(0)
          expect(pair.col).toBeLessThan(cols)
          expect(seenRows.has(pair.row)).toBe(false)
          expect(seenCols.has(pair.col)).toBe(false)
          seenRows.add(pair.row)
          seenCols.add(pair.col)
          expect(pair.score).toBe(matrix[pair.row][pair.col])
          expect(Number.isFinite(pair.score)).toBe(true)
          expect(pair.score).toBeGreaterThan(0)
          if (minScore !== undefined) {
            expect(pair.score).toBeGreaterThanOrEqual(minScore)
          }
          sum += pair.score
        }

        expect(result.totalScore).toBeCloseTo(sum, 9)
        expect(seenRows.size + result.unassignedRows.length).toBe(rows)
        expect(seenCols.size + result.unassignedCols.length).toBe(cols)
        for (const r of result.unassignedRows) expect(seenRows.has(r)).toBe(false)
        for (const c of result.unassignedCols) expect(seenCols.has(c)).toBe(false)

        // Exact optimality against brute-force over all valid matchings
        const optimal = bruteForceMaxWeight(matrix, minScore)
        expect(result.totalScore).toBeCloseTo(optimal, 9)

        // Determinism
        const repeat = solveMaxWeightAssignment(matrix, minScore === undefined ? {} : { minScore })
        expect(repeat).toEqual(result)
      }),
      { seed: 20261208, numRuns: 200 }
    )
  })

  it('always terminates cleanly without NaN or infinite loops on extreme floating-point weights', () => {
    const extremeArb = fc.oneof(
      fc.constant(1e308),
      fc.constant(-1e308),
      fc.constant(Number.MAX_VALUE),
      fc.constant(-Number.MAX_VALUE),
      fc.constant(Number.MIN_VALUE),
      fc.constant(0),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
      fc.double({ min: -1e6, max: 1e6, noNaN: false })
    )
    const matrixArb = fc
      .tuple(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 5 }))
      .chain(([r, c]) =>
        fc.array(fc.array(extremeArb, { minLength: c, maxLength: c }), { minLength: r, maxLength: r })
      )

    fc.assert(
      fc.property(matrixArb, extremeArb, (matrix, minScore) => {
        const res = solveMaxWeightAssignment(matrix, { minScore })
        for (const pair of res.pairs) {
          expect(Number.isFinite(pair.score)).toBe(true)
          expect(pair.score).toBeGreaterThan(0)
        }
        expect(Number.isNaN(res.totalScore)).toBe(false)
      }),
      { seed: 20261209, numRuns: 150 }
    )

    // Explicit counterexample from invariant audit
    const counter = solveMaxWeightAssignment([[1e308]], { minScore: -1e308 })
    expect(counter.pairs).toEqual([{ row: 0, col: 0, score: 1e308 }])
    expect(counter.totalScore).toBe(1e308)
  })
})
