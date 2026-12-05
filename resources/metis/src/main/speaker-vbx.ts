/**
 * speaker-vbx.ts — SpeakerKit-inspired Variational Bayes HMM (VBx) speaker clustering,
 * session channel centering/whitening, overlap-masked centroid training, and word/turn-level
 * diarization alignment.
 *
 * Adapted from the MIT-licensed SpeakerKit PyAnnote clustering architecture
 * (argmaxinc/WhisperKit `Sources/SpeakerKit/Pyannote/VBxClustering.swift` & `ClusteringAlgorithms.swift`)
 * and Landini et al. (2022) VBx, generalized to work on 512-dim CAM++ (3D-Speaker ONNX) or any
 * L2-normalizable speaker embedding with zero native dependencies across macOS and Windows.
 */
import type { DiarizationSegment } from './speaker-diarization-offline'
import { cosineSimilarity } from './speaker-cluster'
import { UNICODE_SENTENCE_END_RE, UNICODE_SENTENCE_SPLIT_RE } from '@shared/multilingual-speaker-patterns'

export interface VBxSegmentInput {
  startSec: number
  endSec: number
  speaker: string
  overlap: boolean
  /** Fraction of pure non-overlapping speech in [0, 1]. */
  nonOverlappedRatio?: number
  embedding: Float32Array | null
}

export interface VBxClusteringOptions {
  /** Cosine-distance AHC cutoff in [0, 2]. Default 0.50 (cosine similarity >= 0.50). */
  ahcDistanceThreshold?: number
  /** VBx acoustic scaling factor Fa (higher = sharper likelihoods, favors more speakers). Default 0.07. */
  speakerRelevanceFactorA?: number
  /** VBx speaker-prior regularization Fb (higher = collapses redundant phantom clusters). Default 0.85. */
  speakerRelevanceFactorB?: number
  /** Softmax temperature for initializing VBx responsibilities from AHC clusters. Default 7.0. */
  initialSmoothingFactor?: number
  /** Maximum VBx EM iterations. Default 20. */
  maxIterations?: number
  /** HMM self-transition persistence probability P_loop in [0, 0.99] (BUTSpeechFIT/VBx). Default 0.72. */
  loopProb?: number
  /** Minimum speaker prior mass to survive pruning. Default 0.015. */
  speakerResponsibilityThreshold?: number
  /** Minimum pure non-overlapping frame ratio to participate in VBx/centroid training. Default 0.45. */
  minActiveRatio?: number
  /** Minimum pure non-overlapping speech duration (seconds) to train/birth a speaker cluster. Default 1.0. */
  minTrainableSec?: number
  /** Post-VBx centroid merge floor (cosine similarity on raw L2 embeddings). Default 0.56. */
  postMergeCosine?: number
  /** Merge adjacent same-speaker segments separated by <= this gap (seconds). Default 0.35. */
  mergeGapSec?: number
  /** Session channel centering blend in [0, 0.85]. Auto-ramps with sample count when omitted. */
  centerStrength?: number
  /** Enable NVIDIA NeMo NME-SC spectral initialization when trainable segments >= 12. Default true. */
  useNmeSc?: boolean
  /** Upper bound on speakers for NME-SC eigengap search. Default 10. */
  maxSpeakers?: number
}

export interface VBxRefinedResult {
  segments: DiarizationSegment[]
  /** Dense speaker label -> L2-normalized centroid (from trainable non-overlapped segments). */
  centroids: Map<string, Float32Array>
  /** Number of distinct surviving speakers. */
  speakerCount: number
}

export interface TranscriptWordSpan {
  text: string
  startSec: number
  endSec: number
}

export interface TranscriptTurnInput {
  startSec: number
  endSec: number
  text: string
  speaker?: string
  words?: readonly TranscriptWordSpan[]
}

export interface AlignedTranscriptTurn {
  startSec: number
  endSec: number
  text: string
  speaker: string
  overlap: boolean
}

function l2Normalize(v: Float32Array): Float32Array {
  let sq = 0
  for (let i = 0; i < v.length; i++) sq += v[i] * v[i]
  const norm = Math.sqrt(sq)
  if (!Number.isFinite(norm) || norm <= 1e-12) return new Float32Array(v.length)
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm
  return out
}

function logSumExp(values: readonly number[]): number {
  let max = -Infinity
  for (const v of values) if (v > max) max = v
  if (!Number.isFinite(max)) return -Infinity
  let sum = 0
  for (const v of values) sum += Math.exp(v - max)
  return max + Math.log(sum)
}

/**
 * Session-level channel centering + mild diagonal whitening.
 * Removes common VoIP/Teams codec spectral offset across a multi-turn call while keeping small
 * sessions safe via automatic shrinkage (0 when <= 3 samples, ramping smoothly up to 0.60).
 */
export function centerAndWhitenEmbeddings(
  embeddings: readonly Float32Array[],
  explicitCenterStrength?: number
): Float32Array[] {
  if (embeddings.length === 0) return []
  const dim = embeddings[0].length
  const normed = embeddings.map(l2Normalize)
  if (normed.length < 3) return normed

  const autoStrength = Math.min(0.6, Math.max(0, (normed.length - 3) / 14) * 0.6)
  const strength =
    typeof explicitCenterStrength === 'number' && Number.isFinite(explicitCenterStrength)
      ? Math.max(0, Math.min(0.85, explicitCenterStrength))
      : autoStrength
  if (strength <= 1e-6) return normed

  const mean = new Float64Array(dim)
  for (const e of normed) {
    for (let d = 0; d < dim; d++) mean[d] += e[d]
  }
  for (let d = 0; d < dim; d++) mean[d] /= normed.length

  // Stabilized diagonal variance scaling (only activates when we have enough turns to estimate variance).
  const invStd = new Float64Array(dim)
  if (normed.length >= 8) {
    const variance = new Float64Array(dim)
    for (const e of normed) {
      for (let d = 0; d < dim; d++) {
        const diff = e[d] - mean[d]
        variance[d] += diff * diff
      }
    }
    let avgVar = 0
    for (let d = 0; d < dim; d++) {
      variance[d] /= normed.length
      avgVar += variance[d]
    }
    avgVar = Math.max(avgVar / dim, 1e-6)
    for (let d = 0; d < dim; d++) {
      // Gentle shrinkage toward isotropic (0.75 * avgVar + 0.25 * var[d]) so noisy dimensions never explode.
      const stab = 0.75 * avgVar + 0.25 * variance[d]
      invStd[d] = 1 / Math.sqrt(Math.max(stab, 1e-6))
    }
  } else {
    invStd.fill(1)
  }

  return normed.map((e) => {
    const centered = new Float32Array(dim)
    for (let d = 0; d < dim; d++) {
      centered[d] = (e[d] - strength * mean[d]) * invStd[d]
    }
    return l2Normalize(centered)
  })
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
export function nmeSpectralCluster(
  embeddings: readonly Float32Array[],
  maxSpeakers = 10
): { labels: number[]; speakerCount: number; optimalP: number } {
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
    // If still > 64, merge closest adjacent pairs until <= 64
    while (groups.length > 64) {
      let bestIdx = 0
      let bestSim = -Infinity
      for (let g = 0; g < groups.length - 1; g++) {
        const sim = cosineSimilarity(groups[g].unit, groups[g + 1].unit)
        if (sim > bestSim) {
          bestSim = sim
          bestIdx = g
        }
      }
      const a = groups[bestIdx]
      const b = groups[bestIdx + 1]
      for (let d = 0; d < dim; d++) a.sum[d] += b.sum[d]
      a.unit = l2Normalize(a.sum)
      a.members.push(...b.members)
      groups.splice(bestIdx + 1, 1)
    }
    workVecs = groups.map((g) => g.unit)
    memberMap = groups.map((g) => g.members)
  }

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
  if (p10 >= 0.65 && median >= 0.75) {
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

/**
 * Log-space Forward-Backward HMM smoother (BUTSpeechFIT/VBx).
 * Transition probability from speaker j to speaker k:
 *   T[j -> k] = loopProb * I(j == k) + (1 - loopProb) * pi[k]
 * When loopProb === 0, reduces identically to independent mixture posteriors.
 */
export function forwardBackwardHmm(
  emissionLogLik: readonly (readonly number[])[],
  priors: readonly number[],
  loopProb: number
): { gamma: number[][]; totalLogLik: number } {
  const T = emissionLogLik.length
  const K = priors.length
  if (T === 0 || K === 0) return { gamma: [], totalLogLik: 0 }

  const pLoop = Math.max(0, Math.min(0.99, loopProb))
  const logPriors = priors.map((p) => (p > 1e-12 ? Math.log(p) : -Infinity))

  // Fast i.i.d. path when HMM persistence is off or single frame
  if (pLoop <= 1e-6 || T === 1) {
    let total = 0
    const gamma: number[][] = new Array(T)
    for (let t = 0; t < T; t++) {
      const logJoint = new Array<number>(K)
      for (let k = 0; k < K; k++) logJoint[k] = emissionLogLik[t][k] + logPriors[k]
      const m = logSumExp(logJoint)
      total += Number.isFinite(m) ? m : 0
      const row = new Array<number>(K)
      if (Number.isFinite(m)) {
        for (let k = 0; k < K; k++) row[k] = Math.exp(logJoint[k] - m)
      } else {
        row.fill(1 / K)
      }
      gamma[t] = row
    }
    return { gamma, totalLogLik: total }
  }

  // Precompute log transition matrix logTrans[j][k]
  const logTrans: number[][] = Array.from({ length: K }, (_, j) =>
    Array.from({ length: K }, (_, k) => {
      const prob = (j === k ? pLoop : 0) + (1 - pLoop) * priors[k]
      return prob > 1e-12 ? Math.log(prob) : -Infinity
    })
  )

  // Reuse scratch array across all T*K forward/backward/posterior evaluations (zero inner GC).
  const scratch = new Array<number>(K)

  // Forward pass alpha[t][k] in log-space
  const alpha: number[][] = Array.from({ length: T }, () => new Array<number>(K).fill(-Infinity))
  for (let k = 0; k < K; k++) alpha[0][k] = logPriors[k] + emissionLogLik[0][k]
  for (let t = 1; t < T; t++) {
    for (let k = 0; k < K; k++) {
      for (let j = 0; j < K; j++) scratch[j] = alpha[t - 1][j] + logTrans[j][k]
      alpha[t][k] = logSumExp(scratch) + emissionLogLik[t][k]
    }
  }
  const totalLogLik = logSumExp(alpha[T - 1])

  // Backward pass beta[t][k] in log-space
  const beta: number[][] = Array.from({ length: T }, () => new Array<number>(K).fill(0))
  for (let t = T - 2; t >= 0; t--) {
    for (let j = 0; j < K; j++) {
      for (let k = 0; k < K; k++) scratch[k] = logTrans[j][k] + emissionLogLik[t + 1][k] + beta[t + 1][k]
      beta[t][j] = logSumExp(scratch)
    }
  }

  // Combine alpha + beta -> normalized responsibilities gamma[t][k]
  const gamma: number[][] = new Array(T)
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < K; k++) scratch[k] = alpha[t][k] + beta[t][k]
    const norm = logSumExp(scratch)
    const row = new Array<number>(K)
    if (Number.isFinite(norm)) {
      for (let k = 0; k < K; k++) row[k] = Math.exp(scratch[k] - norm)
    } else {
      row.fill(1 / K)
    }
    gamma[t] = row
  }

  return { gamma, totalLogLik: Number.isFinite(totalLogLik) ? totalLogLik : 0 }
}

/**
 * Diagonal-covariance Variational Bayes Hidden Markov Model (VBx) clustering.
 * Direct adaptation of MIT SpeakerKit's `VariationalBayesHiddenMarkovModel.vbx` +
 * BUTSpeechFIT/VBx forward-backward HMM temporal persistence, generalized for
 * arbitrary embedding dimensions (e.g., 512-dim CAM++).
 */
export function runVbxEm(
  ahcClusters: readonly number[],
  embeddings: readonly Float32Array[],
  opts: {
    speakerRelevanceFactorA?: number
    speakerRelevanceFactorB?: number
    maxIterations?: number
    initialSmoothingFactor?: number
    loopProb?: number
  } = {}
): { responsibilities: number[][]; priors: number[] } {
  const n = embeddings.length
  if (n === 0 || ahcClusters.length !== n) return { responsibilities: [], priors: [] }

  const dim = embeddings[0].length
  let numClusters = 0
  for (const c of ahcClusters) if (c + 1 > numClusters) numClusters = c + 1
  if (numClusters <= 1) {
    return {
      responsibilities: Array.from({ length: n }, () => [1]),
      priors: [1]
    }
  }

  const fa = opts.speakerRelevanceFactorA ?? 0.85
  const fb = opts.speakerRelevanceFactorB ?? 0.35
  const maxIterations = opts.maxIterations ?? 20
  const initSmooth = opts.initialSmoothingFactor ?? 7.0
  // Gentle HMM persistence (0.35 default for turn-level sequences where turns frequently alternate;
  // callers with dense sub-second frames can pass 0.85).
  const loopProb = opts.loopProb ?? 0.35
  const relevanceScale = fa / fb

  // Dimension-invariant PLDA-equivalent Gaussian scaling: map L2-normalized embeddings onto a
  // fixed effective degrees-of-freedom sphere (effDim = 24) and concentrate diagonal between-class
  // covariance (mean = 1.0, sum = effDim) so VBx behaves identically across 64-dim, 256-dim WeSpeaker,
  // and 512-dim CAM++ embeddings for both short (2-turn) and long (200-turn) meetings.
  const effDim = 24
  const scaleToGaussian = Math.sqrt(effDim)
  const pldaEmb: Float64Array[] = embeddings.map((e) => {
    const u = l2Normalize(e)
    const out = new Float64Array(dim)
    for (let d = 0; d < dim; d++) out[d] = u[d] * scaleToGaussian
    return out
  })

  // Estimate diagonal between-class covariance from initial AHC centroids, scaled so
  // sum(covDiag) === effDim (keeps complexity penalty O(effDim) independent of raw dim).
  const clusterSums = Array.from({ length: numClusters }, () => new Float64Array(dim))
  const clusterCounts = new Float64Array(numClusters)
  const globalMean = new Float64Array(dim)
  for (let i = 0; i < n; i++) {
    const c = ahcClusters[i]
    clusterCounts[c] += 1
    for (let d = 0; d < dim; d++) {
      clusterSums[c][d] += pldaEmb[i][d]
      globalMean[d] += pldaEmb[i][d]
    }
  }
  for (let d = 0; d < dim; d++) globalMean[d] /= n

  const rawCov = new Float64Array(dim)
  let rawCovSum = 0
  for (let d = 0; d < dim; d++) {
    let between = 0
    for (let k = 0; k < numClusters; k++) {
      if (clusterCounts[k] <= 0) continue
      const diff = clusterSums[k][d] / clusterCounts[k] - globalMean[d]
      between += (clusterCounts[k] / n) * diff * diff
    }
    rawCov[d] = 0.25 + between * 2.5
    rawCovSum += rawCov[d]
  }
  const covScale = rawCovSum > 1e-9 ? effDim / rawCovSum : 1
  const covDiag = new Float64Array(dim)
  for (let d = 0; d < dim; d++) {
    covDiag[d] = Math.max(0.02, Math.min(4.0, rawCov[d] * covScale))
  }

  // Note: because sum(covDiag) = effDim while dim can be 512, we weight the per-dimension precision
  // term using normalized cov weights so posterior precision spi stays O(1 / (1 + relevanceScale * N_k)).
  const normFactor = dim / effDim
  const sqrtCov = new Float64Array(dim)
  for (let d = 0; d < dim; d++) sqrtCov[d] = Math.sqrt(covDiag[d] * normFactor)

  const scaledEmb: Float64Array[] = pldaEmb.map((e) => {
    const out = new Float64Array(dim)
    for (let d = 0; d < dim; d++) out[d] = e[d] * sqrtCov[d]
    return out
  })

  const perEmbConst = new Float64Array(n)
  const dimLogTwoPi = effDim * Math.log(2 * Math.PI)
  for (let i = 0; i < n; i++) {
    let sq = 0
    for (let d = 0; d < dim; d++) sq += pldaEmb[i][d] * pldaEmb[i][d]
    perEmbConst[i] = -0.5 * (sq + dimLogTwoPi)
  }

  // Initialize responsibility matrix gamma[i][k] via smoothed softmax of AHC one-hot assignments
  let gamma: number[][] = Array.from({ length: n }, (_, i) => {
    const row = new Array<number>(numClusters).fill(0)
    const c = ahcClusters[i]
    if (c >= 0 && c < numClusters) row[c] = initSmooth
    const lse = logSumExp(row)
    for (let k = 0; k < numClusters; k++) row[k] = Math.exp(row[k] - lse)
    return row
  })

  let priors = new Array<number>(numClusters).fill(1 / numClusters)
  let prevElbo = -Infinity

  for (let iter = 0; iter < maxIterations; iter++) {
    // Cluster responsibility totals N_k
    const nk = new Float64Array(numClusters)
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < numClusters; k++) nk[k] += gamma[i][k]
    }

    // Posterior inverse precision spi[k][d] = 1 / (1 + (Fa/Fb) * N_k * cov_eff[d])
    const spi: Float64Array[] = Array.from({ length: numClusters }, (_, k) => {
      const row = new Float64Array(dim)
      const factor = relevanceScale * nk[k]
      for (let d = 0; d < dim; d++) row[d] = 1 / (1 + factor * covDiag[d] * normFactor)
      return row
    })

    // Posterior speaker model parameters smp[k][d] = (Fa/Fb) * spi[k][d] * sum_i(gamma[i][k] * scaledEmb[i][d])
    const smp: Float64Array[] = Array.from({ length: numClusters }, (_, k) => {
      const acc = new Float64Array(dim)
      for (let i = 0; i < n; i++) {
        const g = gamma[i][k]
        if (g <= 1e-9) continue
        const se = scaledEmb[i]
        for (let d = 0; d < dim; d++) acc[d] += g * se[d]
      }
      const row = new Float64Array(dim)
      for (let d = 0; d < dim; d++) row[d] = relevanceScale * spi[k][d] * acc[d]
      return row
    })

    // Cluster penalty term: uncertainty penalty uses covDiag (sum = effDim), mean energy uses covDiag * normFactor
    const clusterPenalty = new Float64Array(numClusters)
    for (let k = 0; k < numClusters; k++) {
      let s = 0
      for (let d = 0; d < dim; d++) {
        s += spi[k][d] * covDiag[d] + smp[k][d] * smp[k][d] * covDiag[d] * normFactor
      }
      clusterPenalty[k] = 0.5 * s
    }

    const emissionLogLik: number[][] = new Array(n)
    for (let i = 0; i < n; i++) {
      const se = scaledEmb[i]
      const row = new Array<number>(numClusters)
      for (let k = 0; k < numClusters; k++) {
        let dot = 0
        const sk = smp[k]
        for (let d = 0; d < dim; d++) dot += se[d] * sk[d]
        row[k] = fa * (dot - clusterPenalty[k] + perEmbConst[i])
      }
      emissionLogLik[i] = row
    }

    const fbResult = forwardBackwardHmm(emissionLogLik, priors, loopProb)
    const totalLogLik = fbResult.totalLogLik
    gamma = fbResult.gamma

    // Update speaker priors
    let priorSum = 0
    const nextPriors = new Array<number>(numClusters).fill(0)
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < numClusters; k++) nextPriors[k] += gamma[i][k]
    }
    for (let k = 0; k < numClusters; k++) priorSum += nextPriors[k]
    priors = priorSum > 0 ? nextPriors.map((v) => v / priorSum) : nextPriors.map(() => 1 / numClusters)

    // ELBO convergence check
    let precisionTerm = 0
    for (let k = 0; k < numClusters; k++) {
      for (let d = 0; d < dim; d++) {
        const inv = spi[k][d]
        if (inv <= 0) continue
        const p = smp[k][d]
        precisionTerm += Math.log(inv) - inv - p * p + 1
      }
    }
    const elbo = totalLogLik + fb * 0.5 * precisionTerm
    if (iter > 0 && Math.abs(elbo - prevElbo) < 1e-4) break
    prevElbo = elbo
  }

  return { responsibilities: gamma, priors }
}

/**
 * End-to-end SpeakerKit-style clustering refinement over a list of diarized segments + pure embeddings.
 * - Trains AHC + VBx strictly on clean non-overlapping segments (`nonOverlappedRatio >= minActiveRatio`)
 * - Removes channel bias via session centering + mild diagonal whitening
 * - Prunes phantom VBx clusters and performs post-VBx centroid consolidation
 * - Reassigns ALL segments (including overlapped & short turns) to nearest surviving centroid
 * - Merges adjacent same-speaker turns across micro-gaps and relabels densely (`Speaker 1`, `Speaker 2`, ...)
 */
export function refineDiarizationWithVBx(
  inputSegments: readonly VBxSegmentInput[],
  options: VBxClusteringOptions = {}
): VBxRefinedResult {
  if (inputSegments.length === 0) {
    return { segments: [], centroids: new Map(), speakerCount: 0 }
  }

  const ahcThreshold = options.ahcDistanceThreshold ?? 0.50
  const minActiveRatio = options.minActiveRatio ?? 0.45
  const minTrainableSec = options.minTrainableSec ?? 1.0
  const respThreshold = options.speakerResponsibilityThreshold ?? 0.015
  const postMergeCosine = options.postMergeCosine ?? 0.56
  const mergeGapSec = options.mergeGapSec ?? 0.35

  const sorted = [...inputSegments].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)

  // Identify segments with valid embeddings
  const embeddedIndices: number[] = []
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].embedding && sorted[i].embedding!.length > 0) embeddedIndices.push(i)
  }

  // No embeddings at all -> preserve input labels with dense relabeling
  if (embeddedIndices.length === 0) {
    const dense = relabelAndMergeSegments(
      sorted.map((s) => ({ startSec: s.startSec, endSec: s.endSec, speaker: s.speaker, overlap: s.overlap })),
      mergeGapSec
    )
    const count = new Set(dense.map((s) => s.speaker)).size
    return { segments: dense, centroids: new Map(), speakerCount: count }
  }

  // Strictly trainable pure segments: require both purity ratio AND >= minTrainableSec of pure
  // non-overlapped speech so brief <1s interjections/overlaps never birth phantom clusters.
  let trainableIndices = embeddedIndices.filter((i) => {
    const s = sorted[i]
    const ratio = s.nonOverlappedRatio ?? (s.overlap ? 0.5 : 1)
    const pureSec = (s.endSec - s.startSec) * ratio
    return ratio >= minActiveRatio && pureSec >= minTrainableSec
  })
  if (trainableIndices.length === 0) trainableIndices = embeddedIndices

  const rawTrainable = trainableIndices.map((i) => l2Normalize(sorted[i].embedding!))
  const whitenedTrainable = centerAndWhitenEmbeddings(rawTrainable, options.centerStrength)

  // Hybrid initialization: NVIDIA NeMo NME-SC auto-tunes speaker count K* directly on L2-normalized
  // embeddings (Park et al. 2020) without a brittle absolute cosine threshold on multi-turn meetings
  // (N >= 12); short clips use UPGMA AHC on channel-centered embeddings.
  const useNmeSc = options.useNmeSc !== false && rawTrainable.length >= 12
  const initLabels = useNmeSc
    ? nmeSpectralCluster(rawTrainable, options.maxSpeakers ?? 10).labels
    : agglomerativeCluster(whitenedTrainable, ahcThreshold)
  const { responsibilities, priors } = runVbxEm(initLabels, whitenedTrainable, {
    speakerRelevanceFactorA: options.speakerRelevanceFactorA,
    speakerRelevanceFactorB: options.speakerRelevanceFactorB,
    maxIterations: options.maxIterations,
    initialSmoothingFactor: options.initialSmoothingFactor,
    loopProb: options.loopProb
  })

  // Keep surviving clusters above responsibility mass floor, or quiet real speakers that own at
  // least one pure segment cleanly (max responsibility >= 0.55).
  const survivingCols: number[] = []
  for (let k = 0; k < priors.length; k++) {
    let maxResp = 0
    for (let t = 0; t < responsibilities.length; t++) {
      const r = responsibilities[t]?.[k] ?? 0
      if (r > maxResp) maxResp = r
    }
    if (priors[k] > respThreshold || maxResp >= 0.55) survivingCols.push(k)
  }
  const activeCols = survivingCols.length > 0 ? survivingCols : priors.map((_, k) => k)

  // Compute soft-weighted centroids on raw L2 embeddings for each surviving VBx cluster
  const dim = rawTrainable[0].length
  let centroidList: Array<{ vec: Float32Array; weight: number }> = []
  for (const col of activeCols) {
    const sum = new Float32Array(dim)
    let wSum = 0
    for (let t = 0; t < rawTrainable.length; t++) {
      const w = responsibilities[t]?.[col] ?? 0
      if (w <= 1e-6) continue
      wSum += w
      const emb = rawTrainable[t]
      for (let d = 0; d < dim; d++) sum[d] += w * emb[d]
    }
    if (wSum > 1e-6) {
      centroidList.push({ vec: l2Normalize(sum), weight: wSum })
    }
  }
  if (centroidList.length === 0) {
    centroidList = [{ vec: rawTrainable[0], weight: 1 }]
  }

  // Post-VBx consolidation: merge duplicate phantom centroids while never merging two distinct
  // same-gender voices (~0.54-0.65) when NME-SC already calibrated global speaker count K*.
  const effectivePostMerge =
    options.postMergeCosine !== undefined ? options.postMergeCosine : useNmeSc ? 0.72 : postMergeCosine
  for (;;) {
    let bi = -1
    let bj = -1
    let bestSim = -Infinity
    for (let i = 0; i < centroidList.length; i++) {
      for (let j = i + 1; j < centroidList.length; j++) {
        const sim = cosineSimilarity(centroidList[i].vec, centroidList[j].vec)
        if (sim > bestSim) {
          bestSim = sim
          bi = i
          bj = j
        }
      }
    }
    if (bi < 0 || bestSim < effectivePostMerge) break
    const a = centroidList[bi]
    const b = centroidList[bj]
    const merged = new Float32Array(dim)
    for (let d = 0; d < dim; d++) merged[d] = a.vec[d] * a.weight + b.vec[d] * b.weight
    centroidList[bi] = { vec: l2Normalize(merged), weight: a.weight + b.weight }
    centroidList.splice(bj, 1)
  }

  // Reassign EVERY segment to its nearest surviving centroid (or nearest temporal embedded neighbor if no embedding)
  const assignedClusterIdx = new Array<number>(sorted.length).fill(-1)
  for (const idx of embeddedIndices) {
    const emb = l2Normalize(sorted[idx].embedding!)
    let best = 0
    let bestSim = -Infinity
    for (let c = 0; c < centroidList.length; c++) {
      const sim = cosineSimilarity(emb, centroidList[c].vec)
      if (sim > bestSim) {
        bestSim = sim
        best = c
      }
    }
    assignedClusterIdx[idx] = best
  }
  const unembeddedClusterId = new Map<string, number>()
  let nextSyntheticCluster = centroidList.length
  for (let i = 0; i < sorted.length; i++) {
    if (assignedClusterIdx[i] >= 0) continue
    // Fill segments without embeddings from nearest temporal embedded segment within 2.5s;
    // beyond that cap preserve the diarizer's own label rather than stealing a distant talker.
    const mid = (sorted[i].startSec + sorted[i].endSec) * 0.5
    let nearestC = -1
    let bestGap = Infinity
    for (const idx of embeddedIndices) {
      const oMid = (sorted[idx].startSec + sorted[idx].endSec) * 0.5
      const gap = Math.abs(oMid - mid)
      if (gap < bestGap) {
        bestGap = gap
        nearestC = assignedClusterIdx[idx]
      }
    }
    if (nearestC >= 0 && bestGap <= 2.5) {
      assignedClusterIdx[i] = nearestC
    } else {
      const rawKey = sorted[i].speaker
      let synth = unembeddedClusterId.get(rawKey)
      if (synth === undefined) {
        synth = nextSyntheticCluster++
        unembeddedClusterId.set(rawKey, synth)
      }
      assignedClusterIdx[i] = synth
    }
  }

  // Dense first-appearance labeling
  const clusterToLabel = new Map<number, string>()
  const finalCentroids = new Map<string, Float32Array>()
  const labeled: DiarizationSegment[] = sorted.map((s, i) => {
    const c = assignedClusterIdx[i]
    let label = clusterToLabel.get(c)
    if (!label) {
      label = `Speaker ${clusterToLabel.size + 1}`
      clusterToLabel.set(c, label)
      if (centroidList[c]) finalCentroids.set(label, centroidList[c].vec)
    }
    return { startSec: s.startSec, endSec: s.endSec, speaker: label, overlap: s.overlap }
  })

  const merged = relabelAndMergeSegments(labeled, mergeGapSec)
  // Re-annotate strict cross-speaker overlaps after merging
  for (let i = 0; i < merged.length; i++) {
    merged[i].overlap = false
  }
  for (let i = 0; i < merged.length; i++) {
    for (let j = i + 1; j < merged.length && merged[j].startSec < merged[i].endSec; j++) {
      if (merged[i].speaker !== merged[j].speaker) {
        merged[i].overlap = true
        merged[j].overlap = true
      }
    }
  }

  return {
    segments: merged,
    centroids: finalCentroids,
    speakerCount: clusterToLabel.size
  }
}

function relabelAndMergeSegments(segments: readonly DiarizationSegment[], mergeGapSec: number): DiarizationSegment[] {
  if (segments.length === 0) return []
  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
  const merged: DiarizationSegment[] = []
  for (let idx = 0; idx < sorted.length; idx++) {
    const seg = sorted[idx]
    const prev = merged[merged.length - 1]
    let bridgedByOther = false
    if (prev && prev.speaker === seg.speaker && seg.startSec - prev.endSec <= mergeGapSec && seg.startSec > prev.endSec) {
      for (let j = 0; j < sorted.length; j++) {
        if (sorted[j].speaker === seg.speaker) continue
        if (sorted[j].startSec < seg.startSec && sorted[j].endSec > prev.endSec) {
          bridgedByOther = true
          break
        }
      }
    }
    if (prev && prev.speaker === seg.speaker && seg.startSec - prev.endSec <= mergeGapSec && !bridgedByOther) {
      prev.endSec = Math.max(prev.endSec, seg.endSec)
      prev.overlap = prev.overlap || seg.overlap
    } else {
      merged.push({ ...seg })
    }
  }
  const remap = new Map<string, string>()
  return merged.map((seg) => {
    let label = remap.get(seg.speaker)
    if (!label) {
      label = `Speaker ${remap.size + 1}`
      remap.set(seg.speaker, label)
    }
    return { ...seg, speaker: label }
  })
}

/**
 * Align ASR transcript turns (or word-level timestamps) against frame-accurate diarization segments.
 * - Uses maximum temporal intersection weighted slightly toward pure (!overlap) speech.
 * - Falls back to nearest diarization segment within `nearestFallbackSec` (default 1.0s).
 * - When word timestamps are supplied and a single ASR turn cleanly spans a mid-turn speaker handoff,
 *   splits the turn right at the speaker boundary (SpeakerKit / WhisperKit SegmentSeeker alignment).
 */
export function alignTranscriptWithDiarization(
  turns: readonly TranscriptTurnInput[],
  segments: readonly DiarizationSegment[],
  opts: { nearestFallbackSec?: number; minSplitWords?: number; splitSentences?: boolean } = {}
): AlignedTranscriptTurn[] {
  if (turns.length === 0) return []
  const fallbackSec = opts.nearestFallbackSec ?? 1.0
  const minSplitWords = opts.minSplitWords ?? 2

  const pickSpeaker = (
    startSec: number,
    endSec: number,
    fallbackSpeaker: string
  ): { speaker: string; overlap: boolean } => {
    if (segments.length === 0) return { speaker: fallbackSpeaker, overlap: false }
    const scores = new Map<string, number>()
    let hasOverlap = false
    for (const seg of segments) {
      const ov = Math.min(endSec, seg.endSec) - Math.max(startSec, seg.startSec)
      if (ov <= 0) continue
      if (seg.overlap) hasOverlap = true
      const purityBoost = seg.overlap ? 0.85 : 1.0
      scores.set(seg.speaker, (scores.get(seg.speaker) ?? 0) + ov * purityBoost)
    }
    if (scores.size > 0) {
      let bestSpk = fallbackSpeaker
      let bestScore = -1
      for (const [spk, score] of scores) {
        if (score > bestScore) {
          bestScore = score
          bestSpk = spk
        }
      }
      return { speaker: bestSpk, overlap: hasOverlap || scores.size > 1 }
    }
    // Nearest segment fallback for brief boundary offset
    const mid = (startSec + endSec) * 0.5
    let nearestSpk = fallbackSpeaker
    let bestDist = Infinity
    for (const seg of segments) {
      const dist = mid < seg.startSec ? seg.startSec - mid : mid > seg.endSec ? mid - seg.endSec : 0
      if (dist < bestDist) {
        bestDist = dist
        nearestSpk = seg.speaker
      }
    }
    return {
      speaker: bestDist <= fallbackSec ? nearestSpk : fallbackSpeaker,
      overlap: false
    }
  }

  const out: AlignedTranscriptTurn[] = []
  for (const turn of turns) {
    const fallback = turn.speaker ?? 'Speaker 1'
    if (turn.words && turn.words.length >= minSplitWords * 2 && segments.length > 0) {
      const wordLabels = turn.words.map((w) => ({
        word: w,
        ...pickSpeaker(w.startSec, w.endSec, fallback)
      }))
      // WhisperX / whisper-diarization punctuation-aware sentence smoothing:
      // Keep words within a sentence (. ? !) on the majority speaker unless a mid-sentence switch
      // spans >= 3 words AND >= 0.75s, preventing ugly 1-2 word mid-clause speaker flicker.
      const sentenceSpans: Array<{ startIdx: number; endIdx: number }> = []
      let sentStart = 0
      for (let wIdx = 0; wIdx < wordLabels.length; wIdx++) {
        if (UNICODE_SENTENCE_END_RE.test(wordLabels[wIdx].word.text.trim()) || wIdx === wordLabels.length - 1) {
          sentenceSpans.push({ startIdx: sentStart, endIdx: wIdx })
          sentStart = wIdx + 1
        }
      }
      for (const span of sentenceSpans) {
        const len = span.endIdx - span.startIdx + 1
        if (len < 3) continue
        // Count speaker duration within this sentence
        const spkDur = new Map<string, number>()
        for (let k = span.startIdx; k <= span.endIdx; k++) {
          const d = Math.max(0.05, wordLabels[k].word.endSec - wordLabels[k].word.startSec)
          spkDur.set(wordLabels[k].speaker, (spkDur.get(wordLabels[k].speaker) ?? 0) + d)
        }
        if (spkDur.size <= 1) continue
        let domSpk = wordLabels[span.startIdx].speaker
        let domDur = -1
        for (const [spk, d] of spkDur) {
          if (d > domDur) {
            domDur = d
            domSpk = spk
          }
        }
        // Only preserve a minority speaker inside a sentence if it has a contiguous run >= 3 words & >= 0.75s
        let k = span.startIdx
        while (k <= span.endIdx) {
          if (wordLabels[k].speaker === domSpk) {
            k++
            continue
          }
          const runSpk = wordLabels[k].speaker
          let rEnd = k
          while (rEnd + 1 <= span.endIdx && wordLabels[rEnd + 1].speaker === runSpk) rEnd++
          const runWords = rEnd - k + 1
          const runDur = wordLabels[rEnd].word.endSec - wordLabels[k].word.startSec
          if (runWords < 3 || runDur < 0.75) {
            for (let m = k; m <= rEnd; m++) {
              wordLabels[m].speaker = domSpk
              wordLabels[m].overlap = true
            }
          }
          k = rEnd + 1
        }
      }

      // Group contiguous words by assigned speaker
      const runs: Array<{ speaker: string; overlap: boolean; words: TranscriptWordSpan[] }> = []
      for (const wl of wordLabels) {
        const prev = runs[runs.length - 1]
        if (prev && prev.speaker === wl.speaker) {
          prev.words.push(wl.word)
          prev.overlap = prev.overlap || wl.overlap
        } else {
          runs.push({ speaker: wl.speaker, overlap: wl.overlap, words: [wl.word] })
        }
      }
      // Absorb tiny 1-word glitches sandwiched inside another speaker unless it is the whole turn
      const smoothed: typeof runs = []
      for (let r = 0; r < runs.length; r++) {
        const run = runs[r]
        const prev = smoothed[smoothed.length - 1]
        if (prev && run.words.length < minSplitWords && runs.length > 1) {
          prev.words.push(...run.words)
          prev.overlap = true
        } else if (prev && prev.speaker === run.speaker) {
          prev.words.push(...run.words)
          prev.overlap = prev.overlap || run.overlap
        } else {
          smoothed.push({ ...run, words: [...run.words] })
        }
      }
      for (const run of smoothed) {
        out.push({
          startSec: run.words[0].startSec,
          endSec: run.words[run.words.length - 1].endSec,
          text: run.words.map((w) => w.text).join(' ').trim(),
          speaker: run.speaker,
          overlap: run.overlap
        })
      }
      continue
    }

    // When an ASR chunk has no word-level timestamps but contains multiple sentences (. ? !) AND
    // diarization detects >= 2 distinct speakers during this chunk, proportionally time-distribute
    // sentences so a speaker handoff inside a 6s ASR chunk splits cleanly at the sentence boundary.
    if (opts.splitSentences === true && segments.length > 0 && turn.endSec > turn.startSec + 0.8) {
      const rawSentences = turn.text
        .trim()
        .split(UNICODE_SENTENCE_SPLIT_RE)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      if (rawSentences.length >= 2) {
        const overlappingSpeakers = new Set<string>()
        for (const seg of segments) {
          if (Math.min(turn.endSec, seg.endSec) - Math.max(turn.startSec, seg.startSec) > 0.25) {
            overlappingSpeakers.add(seg.speaker)
          }
        }
        if (overlappingSpeakers.size >= 2) {
          const totalChars = rawSentences.reduce((sum, s) => sum + Math.max(1, s.length), 0)
          const dur = turn.endSec - turn.startSec
          let curSec = turn.startSec
          const sentRuns: Array<{ startSec: number; endSec: number; text: string; speaker: string; overlap: boolean }> = []
          for (const sentence of rawSentences) {
            const frac = Math.max(1, sentence.length) / totalChars
            const nextSec = Math.min(turn.endSec, curSec + dur * frac)
            const pickedSent = pickSpeaker(curSec, nextSec, fallback)
            const prev = sentRuns[sentRuns.length - 1]
            if (prev && prev.speaker === pickedSent.speaker) {
              prev.endSec = nextSec
              prev.text = `${prev.text} ${sentence}`
              prev.overlap = prev.overlap || pickedSent.overlap
            } else {
              sentRuns.push({
                startSec: curSec,
                endSec: nextSec,
                text: sentence,
                speaker: pickedSent.speaker,
                overlap: pickedSent.overlap
              })
            }
            curSec = nextSec
          }
          if (sentRuns.length > 1) {
            for (const run of sentRuns) out.push(run)
            continue
          }
        }
      }
    }

    const picked = pickSpeaker(turn.startSec, turn.endSec, fallback)
    out.push({
      startSec: turn.startSec,
      endSec: turn.endSec,
      text: turn.text,
      speaker: picked.speaker,
      overlap: picked.overlap
    })
  }
  return out
}
