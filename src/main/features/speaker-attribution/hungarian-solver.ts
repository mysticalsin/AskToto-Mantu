/**
 * Deterministic O(n^3) Hungarian (Kuhn-Munkres) maximum-weight linear assignment solver.
 * Supports rectangular score matrices (more rows than columns or more columns than rows),
 * non-finite guards, and minimum score threshold filtering.
 */

export interface AssignmentPair {
  row: number
  col: number
  score: number
}

export interface AssignmentResult {
  pairs: AssignmentPair[]
  totalScore: number
  unassignedRows: number[]
  unassignedCols: number[]
}

export interface HungarianOptions {
  /**
   * Minimum score required for an assignment pair to be eligible.
   * When omitted, strictly positive finite scores (> 0) are eligible.
   * When provided, finite scores >= minScore are eligible.
   */
  minScore?: number
}

/**
 * Solves the maximum-weight bipartite matching problem on a rectangular score matrix.
 * Runs in O(max(R, C)^3) time with deterministic tie-breaking by row/column order.
 */
export function solveMaxWeightAssignment(
  scoreMatrix: readonly (readonly number[])[],
  options: HungarianOptions = {}
): AssignmentResult {
  const rowCount = scoreMatrix.length
  const colCount = scoreMatrix.reduce((max, row) => Math.max(max, row.length), 0)

  if (rowCount === 0 || colCount === 0) {
    return {
      pairs: [],
      totalScore: 0,
      unassignedRows: range(rowCount),
      unassignedCols: range(colCount)
    }
  }

  const hasExplicitMin = options.minScore !== undefined && Number.isFinite(options.minScore)
  const minScore = hasExplicitMin ? (options.minScore as number) : 0
  // Leaving a row or column unmatched has weight 0, so only strictly positive eligible edges
  // can improve the raw total weight of a maximum-weight matching.
  const isEligible = (value: number): boolean =>
    Number.isFinite(value) && value > 0 && (hasExplicitMin ? value >= minScore : true)

  let hasAnyEligible = false
  let maxWeight = 0
  const dim = Math.max(rowCount, colCount)
  const rawWeights: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0))

  for (let r = 0; r < rowCount; r += 1) {
    const row = scoreMatrix[r]
    for (let c = 0; c < row.length; c += 1) {
      const raw = row[c]
      if (!isEligible(raw)) continue
      rawWeights[r][c] = raw
      hasAnyEligible = true
      if (raw > maxWeight) maxWeight = raw
    }
  }

  if (!hasAnyEligible || !Number.isFinite(maxWeight) || maxWeight <= 0) {
    return {
      pairs: [],
      totalScore: 0,
      unassignedRows: range(rowCount),
      unassignedCols: range(colCount)
    }
  }

  // Normalize positive weights into [0, 1] so dual potentials stay bounded and never overflow to Infinity/NaN.
  const weights: number[][] = Array.from({ length: dim }, (_, r) => {
    const scaledRow = new Array<number>(dim).fill(0)
    for (let c = 0; c < dim; c += 1) {
      const w = rawWeights[r][c]
      scaledRow[c] = w > 0 ? w / maxWeight : 0
    }
    return scaledRow
  })

  // Convert normalized max-weight [0, 1] to non-negative min-cost [0, 1] for 1-indexed Kuhn-Munkres potentials.
  const u = new Float64Array(dim + 1)
  const v = new Float64Array(dim + 1)
  const p = new Int32Array(dim + 1)
  const way = new Int32Array(dim + 1)

  for (let i = 1; i <= dim; i += 1) {
    p[0] = i
    let j0 = 0
    const minv = new Float64Array(dim + 1)
    minv.fill(Number.POSITIVE_INFINITY)
    const used = new Uint8Array(dim + 1)

    do {
      used[j0] = 1
      const i0 = p[j0]
      let delta = Number.POSITIVE_INFINITY
      let j1 = 0

      for (let j = 1; j <= dim; j += 1) {
        if (used[j]) continue
        const cost = 1 - weights[i0 - 1][j - 1]
        const cur = cost - u[i0] - v[j]
        if (cur < minv[j]) {
          minv[j] = cur
          way[j] = j0
        }
        if (minv[j] < delta) {
          delta = minv[j]
          j1 = j
        }
      }

      if (j1 === 0 || !Number.isFinite(delta)) break

      for (let j = 0; j <= dim; j += 1) {
        if (used[j]) {
          u[p[j]] += delta
          v[j] -= delta
        } else {
          minv[j] -= delta
        }
      }

      j0 = j1
    } while (p[j0] !== 0)

    if (p[j0] !== 0) continue

    do {
      const j1 = way[j0]
      p[j0] = p[j1]
      j0 = j1
    } while (j0 !== 0)
  }

  const assignedRows = new Set<number>()
  const assignedCols = new Set<number>()
  const pairs: AssignmentPair[] = []

  for (let j = 1; j <= dim; j += 1) {
    const row = p[j] - 1
    const col = j - 1
    if (row < 0 || row >= rowCount || col >= colCount) continue
    const raw = scoreMatrix[row]?.[col] ?? Number.NaN
    if (!isEligible(raw)) continue
    pairs.push({ row, col, score: raw })
    assignedRows.add(row)
    assignedCols.add(col)
  }

  pairs.sort((a, b) => a.row - b.row || a.col - b.col)
  const totalScore = pairs.reduce((sum, pair) => sum + pair.score, 0)

  const unassignedRows: number[] = []
  for (let r = 0; r < rowCount; r += 1) {
    if (!assignedRows.has(r)) unassignedRows.push(r)
  }
  const unassignedCols: number[] = []
  for (let c = 0; c < colCount; c += 1) {
    if (!assignedCols.has(c)) unassignedCols.push(c)
  }

  return { pairs, totalScore, unassignedRows, unassignedCols }
}

function range(count: number): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i += 1) out.push(i)
  return out
}
