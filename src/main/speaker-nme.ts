/**
 * The first pass of speaker clustering (NME-SC spectral clustering, or average-linkage for short input), and the
 * step runner that lets a long clustering share the main process. Used by speaker-vbx.ts.
 */
import { cosineSimilarity } from './speaker-cluster'

/** A computation that yields where the caller may pause it. */
export type Steps<T> = Generator<void, T, void>

export function runNow<T>(steps: Steps<T>): T {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

export async function runInTurns<T>(steps: Steps<T>): Promise<T> {
  let step = steps.next()
  while (!step.done) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    step = steps.next()
  }
  return step.value
}

export type NmeResult = { labels: number[]; speakerCount: number; optimalP: number }

export function l2Normalize(v: Float32Array): Float32Array {
  let sq = 0
  for (let i = 0; i < v.length; i++) sq += v[i] * v[i]
  const norm = Math.sqrt(sq)
  if (!Number.isFinite(norm) || norm <= 1e-12) return new Float32Array(v.length)
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm
  return out
}

/**
 * Average-linkage Agglomerative Hierarchical Clustering (UPGMA) on L2-normalized embeddings
 * using cosine distance `1 - cos(a, b)`.
 */
export function agglomerativeCluster(embeddings: readonly Float32Array[], distanceThreshold = 0.5): number[] {
  const n = embeddings.length
  if (n === 0) return []
  if (n === 1) return [0]

  const normed = embeddings.map(l2Normalize)
  // Pairwise cosine distance matrix
  const dist: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = 1 - cosineSimilarity(normed[i], normed[j])
      dist[i][j] = d
      dist[j][i] = d
    }
  }

  const active: Array<{ members: number[] }> = Array.from({ length: n }, (_, i) => ({ members: [i] }))

  while (active.length > 1) {
    let bi = -1
    let bj = -1
    let bestDist = Infinity
    for (let i = 0; i < active.length; i++) {
      const mi = active[i].members
      for (let j = i + 1; j < active.length; j++) {
        const mj = active[j].members
        let sum = 0
        for (const a of mi) {
          for (const b of mj) sum += dist[a][b]
        }
        const avg = sum / (mi.length * mj.length)
        if (avg < bestDist) {
          bestDist = avg
          bi = i
          bj = j
        }
      }
    }
    if (bi < 0 || bestDist > distanceThreshold) break
    active[bi].members.push(...active[bj].members)
    active.splice(bj, 1)
  }

  // Order clusters deterministically by earliest member index
  active.sort((a, b) => Math.min(...a.members) - Math.min(...b.members))
  const labels = new Array<number>(n).fill(0)
  for (let c = 0; c < active.length; c++) {
    for (const idx of active[c].members) labels[idx] = c
  }
  return labels
}

/** Exact symmetric Jacobi eigensolver for small N x N Laplacians (zero native deps, <10ms for N<=64). */
function jacobiEigen(matrix: readonly Float64Array[]): Array<{ val: number; vec: Float64Array }> {
  const n = matrix.length
  const A = matrix.map((row) => Float64Array.from(row))
  const V = Array.from({ length: n }, (_, i) => {
    const r = new Float64Array(n)
    r[i] = 1
    return r
  })
  for (let sweep = 0; sweep < 45; sweep++) {
    let maxOff = 0
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = Math.abs(A[p][q])
        if (apq > maxOff) maxOff = apq
      }
    }
    if (maxOff < 1e-8) break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = A[p][q]
        if (Math.abs(apq) < 1e-10) continue
        const diff = A[q][q] - A[p][p]
        let t: number
        if (Math.abs(apq) < Math.abs(diff) * 1e-18) {
          t = apq / diff
        } else {
          const phi = diff / (2 * apq)
          t = 1 / (Math.abs(phi) + Math.sqrt(phi * phi + 1))
          if (phi < 0) t = -t
        }
        const c = 1 / Math.sqrt(1 + t * t)
        const s = t * c
        const tau = s / (1 + c)
        A[p][p] -= t * apq
        A[q][q] += t * apq
        A[p][q] = 0
        A[q][p] = 0
        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue
          const arp = A[r][p]
          const arq = A[r][q]
          A[r][p] = arp - s * (arq + tau * arp)
          A[p][r] = A[r][p]
          A[r][q] = arq + s * (arp - tau * arq)
          A[q][r] = A[r][q]
        }
        for (let r = 0; r < n; r++) {
          const vrp = V[r][p]
          const vrq = V[r][q]
          V[r][p] = vrp - s * (vrq + tau * vrp)
          V[r][q] = vrq + s * (vrp - tau * vrq)
        }
      }
    }
  }
  const pairs = Array.from({ length: n }, (_, i) => ({
    val: A[i][i],
    vec: Float64Array.from({ length: n }, (__, r) => V[r][i])
  }))
  pairs.sort((a, b) => a.val - b.val)
  return pairs
}

/**
 * NVIDIA NeMo Auto-Tuning Normalized Maximum Eigengap Spectral Clustering (Park et al., ICASSP 2020).
 * Finds both optimal neighborhood size p* and exact speaker count K* without relying on a brittle
 * hardcoded cosine threshold. Automatically condenses inputs > 64 frames into super-frames so
 * eigendecomposition stays < 10 ms even on 30-minute meetings.
 */
export function nmeSpectralCluster(embeddings: readonly Float32Array[], maxSpeakers = 10): NmeResult {
  return runNow(nmeSteps(embeddings, maxSpeakers))
}

/** The same clustering in steps: each eigendecomposition is one, so the caller can give the event loop a turn. */
export function* nmeSteps(embeddings: readonly Float32Array[], maxSpeakers = 10): Steps<NmeResult> {
  const n = embeddings.length
  if (n === 0) return { labels: [], speakerCount: 0, optimalP: 0 }
  if (n === 1) return { labels: [0], speakerCount: 1, optimalP: 1 }

  const normed = embeddings.map(l2Normalize)

  // Condense to ~48-64 balanced super-frames when N > 64 for bounded O(N^3) latency (< 10 ms)
  let workVecs: Float32Array[] = normed
  let memberMap: number[][] = normed.map((_, i) => [i])
  if (normed.length > 64) {
    const dim = normed[0].length
    const maxGroupSize = Math.max(2, Math.ceil(normed.length / 48))
    const groups: Array<{ sum: Float32Array; unit: Float32Array; members: number[] }> = []
    for (let i = 0; i < normed.length; i++) {
      const prev = groups[groups.length - 1]
      if (prev && prev.members.length < maxGroupSize && cosineSimilarity(prev.unit, normed[i]) >= 0.78) {
        for (let d = 0; d < dim; d++) prev.sum[d] += normed[i][d]
        prev.unit = l2Normalize(prev.sum)
        prev.members.push(i)
      } else {
        groups.push({ sum: Float32Array.from(normed[i]), unit: normed[i], members: [i] })
      }
    }
    yield
    // If still > 64, merge closest adjacent pairs until <= 64
    // Only the two pairs beside a merge change, so each neighbour similarity is computed once.
    const near = groups.slice(1).map((group, g) => cosineSimilarity(groups[g].unit, group.unit))
    while (groups.length > 64) {
      let bestIdx = 0
      let bestSim = -Infinity
      for (let g = 0; g < near.length; g++) {
        if (near[g] > bestSim) {
          bestSim = near[g]
          bestIdx = g
        }
      }
      const a = groups[bestIdx]
      const b = groups[bestIdx + 1]
      for (let d = 0; d < dim; d++) a.sum[d] += b.sum[d]
      a.unit = l2Normalize(a.sum)
      a.members.push(...b.members)
      groups.splice(bestIdx + 1, 1)
      near.splice(bestIdx, 1)
      if (bestIdx > 0) near[bestIdx - 1] = cosineSimilarity(groups[bestIdx - 1].unit, a.unit)
      if (bestIdx < near.length) near[bestIdx] = cosineSimilarity(a.unit, groups[bestIdx + 1].unit)
    }
    workVecs = groups.map((g) => g.unit)
    memberMap = groups.map((g) => g.members)
  }

  yield
  const m = workVecs.length
  if (m < 6) {
    const ahc = agglomerativeCluster(workVecs, 0.5)
    const expanded = new Array<number>(n).fill(0)
    for (let g = 0; g < m; g++) {
      for (const origIdx of memberMap[g]) expanded[origIdx] = ahc[g]
    }
    return { labels: expanded, speakerCount: new Set(expanded).size, optimalP: 0 }
  }
  const S: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m))
  const offVals: number[] = []
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      const c = cosineSimilarity(workVecs[i], workVecs[j])
      S[i][j] = c
      S[j][i] = c
      offVals.push(c)
    }
  }
  offVals.sort((a, b) => a - b)
  const p10 = offVals[Math.floor(offVals.length * 0.1)] ?? 1
  const median = offVals[Math.floor(offVals.length * 0.5)] ?? 1
  if (p10 >= 0.56 && median >= 0.68) {
    return { labels: new Array<number>(n).fill(0), speakerCount: 1, optimalP: 0 }
  }

  const pMin = Math.min(m - 1, m >= 12 ? Math.max(3, Math.floor(m * 0.1)) : Math.max(2, Math.floor(m * 0.06)))
  const pMax = Math.max(pMin, Math.min(18, Math.ceil(m * 0.35), m - 1))
  const kMax = Math.min(maxSpeakers, Math.max(2, Math.floor(m / 2)))

  // Pre-sort neighbor indices per row once outside the p loop (S does not depend on p)
  // and reuse A / L matrices across iterations to eliminate repeated allocations and O(m^2 log m) sorts.
  const sortedNeighbors: Int32Array[] = new Array(m)
  for (let i = 0; i < m; i++) {
    const idxs: number[] = []
    for (let j = 0; j < m; j++) if (j !== i) idxs.push(j)
    idxs.sort((a, b) => S[i][b] - S[i][a])
    sortedNeighbors[i] = Int32Array.from(idxs)
  }
  const A: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m))
  const L: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m))

  let bestRatio = Infinity
  let bestK = 2
  let bestP = pMin
  let bestEigen: Array<{ val: number; vec: Float64Array }> | null = null

  for (let p = pMin; p <= pMax; p++) {
    yield
    for (let i = 0; i < m; i++) {
      A[i].fill(0)
      const nbrs = sortedNeighbors[i]
      const limit = Math.min(p, nbrs.length)
      for (let t = 0; t < limit; t++) {
        const j = nbrs[t]
        if (S[i][j] > 0) A[i][j] = 1
      }
    }
    for (let i = 0; i < m; i++) {
      let deg = 0
      for (let j = 0; j < m; j++) {
        if (i === j) continue
        const w = 0.5 * (A[i][j] + A[j][i])
        L[i][j] = -w
        deg += w
      }
      L[i][i] = deg
    }
    const eigen = jacobiEigen(L)
    const maxEig = Math.max(eigen[m - 1].val, 1e-9)
    let maxGap = -1
    let gapK = 1
    for (let k = 1; k <= kMax && k < m; k++) {
      const gap = (eigen[k].val - eigen[k - 1].val) / maxEig
      if (gap > maxGap) {
        maxGap = gap
        gapK = k
      }
    }
    if (maxGap > 1e-6) {
      const ratio = p / maxGap
      if (ratio < bestRatio) {
        bestRatio = ratio
        bestK = gapK
        bestP = p
        bestEigen = eigen
      }
    }
  }

  if (!bestEigen || bestK <= 1) {
    return { labels: new Array<number>(n).fill(0), speakerCount: 1, optimalP: bestP }
  }

  const U: Float32Array[] = Array.from({ length: m }, (_, i) => {
    const row = new Float32Array(bestK)
    for (let k = 0; k < bestK; k++) row[k] = bestEigen![k].vec[i]
    return l2Normalize(row)
  })

  // Deterministic furthest-point K-means on spectral rows
  const centers: Float32Array[] = [U[0]]
  while (centers.length < bestK) {
    let bestIdx = 0
    let bestMinDist = -1
    for (let i = 0; i < m; i++) {
      let minDist = Infinity
      for (const c of centers) {
        const d = 1 - cosineSimilarity(U[i], c)
        if (d < minDist) minDist = d
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist
        bestIdx = i
      }
    }
    centers.push(U[bestIdx])
  }

  const workLabels = new Array<number>(m).fill(0)
  for (let iter = 0; iter < 30; iter++) {
    let changed = false
    for (let i = 0; i < m; i++) {
      let bestC = 0
      let bestSim = -Infinity
      for (let c = 0; c < bestK; c++) {
        const s = cosineSimilarity(U[i], centers[c])
        if (s > bestSim) {
          bestSim = s
          bestC = c
        }
      }
      if (workLabels[i] !== bestC) {
        workLabels[i] = bestC
        changed = true
      }
    }
    if (!changed) break
    for (let c = 0; c < bestK; c++) {
      const sum = new Float32Array(bestK)
      let cnt = 0
      for (let i = 0; i < m; i++) {
        if (workLabels[i] !== c) continue
        cnt++
        for (let d = 0; d < bestK; d++) sum[d] += U[i][d]
      }
      if (cnt > 0) centers[c] = l2Normalize(sum)
    }
  }

  // Absorb singleton micro-frame noise clusters (cnt === 1 when m >= 8 and bestK > 2) into their
  // nearest real speaker cluster in original embedding space so a 0.4s trailing noise segment
  // cannot invent a phantom speaker.
  if (bestK > 2 && m >= 8) {
    const dim = workVecs[0].length
    const counts = new Int32Array(bestK)
    for (let i = 0; i < m; i++) counts[workLabels[i]]++
    const multiClusters: Array<{ id: number; vec: Float32Array }> = []
    for (let c = 0; c < bestK; c++) {
      if (counts[c] < 2) continue
      const sum = new Float32Array(dim)
      for (let i = 0; i < m; i++) {
        if (workLabels[i] !== c) continue
        for (let d = 0; d < dim; d++) sum[d] += workVecs[i][d]
      }
      multiClusters.push({ id: c, vec: l2Normalize(sum) })
    }
    if (multiClusters.length >= 2) {
      for (let i = 0; i < m; i++) {
        if (counts[workLabels[i]] >= 2) continue
        let nearestId = multiClusters[0].id
        let nearestSim = -Infinity
        for (const mc of multiClusters) {
          const sim = cosineSimilarity(workVecs[i], mc.vec)
          if (sim > nearestSim) {
            nearestSim = sim
            nearestId = mc.id
          }
        }
        workLabels[i] = nearestId
      }
    }
  }

  const expanded = new Array<number>(n).fill(0)
  for (let g = 0; g < m; g++) {
    for (const origIdx of memberMap[g]) expanded[origIdx] = workLabels[g]
  }
  const remap = new Map<number, number>()
  const dense = expanded.map((l) => {
    let mapped = remap.get(l)
    if (mapped === undefined) {
      mapped = remap.size
      remap.set(l, mapped)
    }
    return mapped
  })
  return { labels: dense, speakerCount: remap.size, optimalP: bestP }
}
