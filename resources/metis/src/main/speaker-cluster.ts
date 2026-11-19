/**
 * speaker-cluster.ts — pure online clustering for live speaker identification (SPEAKER-INTELLIGENCE-PLAN
 * §3). Zero dependencies, zero I/O: consumes L2-normalizable speaker embeddings (one per ≤6s VAD turn
 * from the THEM loopback channel) and assigns stable session labels ("Speaker 1", "Speaker 2", …) via
 * cosine similarity against rolling centroids. The sherpa-onnx extractor glue lives in speaker-id.ts;
 * keeping the math pure makes every threshold decision unit-testable with synthetic vectors.
 *
 * Algorithm (deliberately simple — diart's incremental-clustering idea collapsed onto our natural
 * turn boundaries): for each embedding, find the most-similar centroid; if similarity ≥ threshold,
 * assign that speaker and update the centroid with an exponential moving average (recent voice matters
 * more than a stale first impression — VoIP codecs drift); otherwise open a new speaker, up to
 * maxSpeakers (beyond that, return the nearest label flagged `forced` without touching its centroid: a 9th
 * "speaker" in a business meeting is far more likely threshold noise than a real person, but it is a guess).
 */

export interface ClusterAssignment {
  /** Stable session label, "Speaker N" (1-based, in order of first appearance). */
  label: string
  /** True when this embedding opened a new cluster. */
  isNew: boolean
  /** Cosine similarity to the assigned centroid BEFORE the EMA update (1 for a brand-new cluster). */
  similarity: number
  /** True when the clusterer was full and this voice matched nothing: the nearest label is returned as a
   *  best guess and its centroid is left alone. */
  forced?: boolean
}

export interface SpeakerClusterer {
  /** With `open: false` a voice that matches nothing is answered like a full clusterer would: the nearest label as a
   *  forced guess, no new cluster. The very first voice still opens one. */
  assign: (embedding: Float32Array, opts?: { open?: boolean }) => ClusterAssignment
  /** Number of distinct speakers observed so far. */
  size: () => number
  /** Snapshot of a cluster's centroid (for enrollment joins) — null for an unknown label. */
  centroid: (label: string) => Float32Array | null
  /**
   * MQA-238: whole-session agglomerative merge, run once at import end when every window has been seen.
   * The online assign() only looks BACKWARD (a drifting voice opens a new cluster it can never rejoin),
   * so a real 2-speaker meeting came out as 8 labels. This pass repeatedly merges the two most
   * similar clusters while their centroid cosine >= mergeThreshold (count-weighted mean).
   * Speaking briefly is not evidence of being another speaker: low-count clusters must meet the
   * same similarity floor. Survivors are relabeled densely by first appearance.
   * Returns old->final label mapping for every ORIGINAL label (identity entries included).
   */
  mergePass: (opts?: { mergeThreshold?: number }) => Map<string, string>
  /**
   * Live merge that never renumbers: the same agglomerative rule as mergePass, but the survivor of a pair is the
   * lower-numbered label and no other label changes, so a name already shown stays valid. Returns only the
   * absorbed -> survivor entries (empty when nothing merged). New voices keep counting up from the highest number.
   */
  mergeStable: (opts?: { mergeThreshold?: number }) => Map<string, string>
  reset: () => void
}

export interface ClustererOptions {
  /** Cosine similarity floor to join an existing cluster. Research starting point for 16kHz VoIP
   *  business meetings: 0.45–0.6 (sherpa demo default 0.6 is for clean enrollment audio; loopback
   *  compression argues lower). Calibrated in P0 measurement — keep configurable. */
  threshold?: number
  /** EMA weight of the NEW embedding when updating a centroid. */
  alpha?: number
  /** Soft cap on distinct speakers (see module doc). */
  maxSpeakers?: number
}

/** The join threshold of a default clusterer; callers judging how safe a cluster match is read it from here. */
export const CLUSTER_THRESHOLD = 0.5
const DEFAULT_ALPHA = 0.2
const DEFAULT_MAX_SPEAKERS = 8

/** Cosine similarity. Returns 0 for degenerate (zero-norm) inputs rather than NaN — a silent/broken
 *  window must never poison a centroid with NaN. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** Mean of a set of embeddings — used by enrollment (profile centroid from N samples). */
export function meanEmbedding(embeddings: readonly Float32Array[]): Float32Array | null {
  if (embeddings.length === 0) return null
  const dim = embeddings[0].length
  const out = new Float32Array(dim)
  for (const e of embeddings) {
    if (e.length !== dim) return null // mixed models/dims — refuse rather than average garbage
    for (let i = 0; i < dim; i++) out[i] += e[i]
  }
  for (let i = 0; i < dim; i++) out[i] /= embeddings.length
  return out
}

export function createSpeakerClusterer(options: ClustererOptions = {}): SpeakerClusterer {
  const threshold = options.threshold ?? CLUSTER_THRESHOLD
  const alpha = options.alpha ?? DEFAULT_ALPHA
  const maxSpeakers = options.maxSpeakers ?? DEFAULT_MAX_SPEAKERS

  type Cluster = { label: string; centroid: Float32Array; count: number }
  let clusters: Cluster[] = []
  /** Next label number. Only grows between resets, so a merged-away number is never handed out again. */
  let nextNumber = 1

  const nearest = (embedding: Float32Array): { index: number; similarity: number } => {
    let best = -1
    let bestSim = -Infinity
    for (let i = 0; i < clusters.length; i++) {
      const sim = cosineSimilarity(embedding, clusters[i].centroid)
      if (sim > bestSim) {
        bestSim = sim
        best = i
      }
    }
    return { index: best, similarity: bestSim }
  }

  const emaUpdate = (index: number, embedding: Float32Array): void => {
    const c = clusters[index]
    for (let i = 0; i < c.centroid.length; i++) {
      c.centroid[i] = (1 - alpha) * c.centroid[i] + alpha * embedding[i]
    }
    c.count++
  }

  /** Agglomerative merge, closest pair first while above the floor. The earlier-appearing (lower-numbered)
   *  cluster survives each pair. Returns every label held at the start -> the cluster now owning it. */
  const agglomerate = (mergeThreshold: number): Map<string, Cluster> => {
    const owner = new Map<string, Cluster>()
    for (const c of clusters) owner.set(c.label, c)
    for (;;) {
      let bi = -1
      let bj = -1
      let best = -Infinity
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const sim = cosineSimilarity(clusters[i].centroid, clusters[j].centroid)
          if (sim > best) {
            best = sim
            bi = i
            bj = j
          }
        }
      }
      if (bi < 0 || best < mergeThreshold) break
      const into = clusters[bi]
      const from = clusters[bj]
      const total = into.count + from.count
      for (let i = 0; i < into.centroid.length; i++) {
        into.centroid[i] = (into.centroid[i] * into.count + from.centroid[i] * from.count) / total
      }
      into.count = total
      for (const [orig, c] of owner) if (c === from) owner.set(orig, into)
      clusters = clusters.filter((c) => c !== from)
    }
    return owner
  }

  return {
    assign: (embedding, opts) => {
      const { index, similarity } = nearest(embedding)
      if (index >= 0 && similarity >= threshold) {
        emaUpdate(index, embedding)
        return { label: clusters[index].label, isNew: false, similarity }
      }
      if (index >= 0 && (clusters.length >= maxSpeakers || opts?.open === false)) {
        return { label: clusters[index].label, isNew: false, similarity, forced: true }
      }
      const label = `Speaker ${nextNumber++}`
      clusters.push({ label, centroid: Float32Array.from(embedding), count: 1 })
      return { label, isNew: true, similarity: 1 }
    },
    size: () => clusters.length,
    mergePass: (opts) => {
      const owner = agglomerate(opts?.mergeThreshold ?? threshold)
      // Dense relabel by first appearance (original numbering order of the survivors).
      const finalLabel = new Map<{ label: string }, string>()
      let n = 1
      for (const c of clusters) finalLabel.set(c, `Speaker ${n++}`)
      for (const c of clusters) c.label = finalLabel.get(c) as string
      nextNumber = n
      const mapping = new Map<string, string>()
      for (const [orig, c] of owner) mapping.set(orig, finalLabel.get(c) as string)
      return mapping
    },
    mergeStable: (opts) => {
      const owner = agglomerate(opts?.mergeThreshold ?? threshold)
      const mapping = new Map<string, string>()
      for (const [orig, c] of owner) if (orig !== c.label) mapping.set(orig, c.label)
      return mapping
    },
    centroid: (label) => {
      const c = clusters.find((x) => x.label === label)
      return c ? Float32Array.from(c.centroid) : null
    },
    reset: () => {
      clusters = []
      nextNumber = 1
    }
  }
}
