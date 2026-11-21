import { describe, it, expect } from 'vitest'
import { cosineSimilarity, meanEmbedding, createSpeakerClusterer } from './speaker-cluster'

/** Deterministic pseudo-voice: a unit-ish vector pointing mostly along `axis`, with small seeded jitter
 *  so same-speaker samples cluster tightly and different-speaker samples stay near-orthogonal. */
function voice(axis: number, jitterSeed: number, dim = 16): Float32Array {
  const v = new Float32Array(dim)
  v[axis] = 1
  for (let i = 0; i < dim; i++) {
    // FNV-ish deterministic jitter in [-0.05, 0.05]
    const h = Math.imul((jitterSeed + 1) * 2654435761, i + 17) >>> 0
    v[i] += ((h % 1000) / 1000 - 0.5) * 0.1
  }
  return v
}

describe('cosineSimilarity', () => {
  it('is 1 for identical, ~0 for orthogonal, and never NaN for zero vectors', () => {
    const a = voice(0, 1)
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 5)
    expect(Math.abs(cosineSimilarity(voice(0, 1), voice(8, 2)))).toBeLessThan(0.3)
    expect(cosineSimilarity(new Float32Array(16), a)).toBe(0) // silent/broken window
    expect(cosineSimilarity(new Float32Array(0), new Float32Array(0))).toBe(0)
    expect(cosineSimilarity(voice(0, 1), new Float32Array(8))).toBe(0) // dim mismatch
  })
})

describe('assign without opening a cluster', () => {
  it('answers the nearest label as a forced guess and leaves the clusterer untouched', () => {
    const c = createSpeakerClusterer()
    expect(c.assign(voice(0, 1), { open: false })).toMatchObject({ label: 'Speaker 1', isNew: true })
    const guess = c.assign(voice(8, 2), { open: false })
    expect(guess).toMatchObject({ label: 'Speaker 1', isNew: false, forced: true })
    expect(c.size()).toBe(1)
    expect(c.assign(voice(8, 2))).toMatchObject({ label: 'Speaker 2', isNew: true })
  })
})

describe('meanEmbedding', () => {
  it('averages same-dim embeddings and refuses mixed dims or empty input', () => {
    const m = meanEmbedding([Float32Array.from([1, 0]), Float32Array.from([0, 1])])
    expect(Array.from(m!)).toEqual([0.5, 0.5])
    expect(meanEmbedding([])).toBeNull()
    expect(meanEmbedding([new Float32Array(2), new Float32Array(3)])).toBeNull()
  })
})

describe('createSpeakerClusterer', () => {
  it('groups same-voice turns under one stable label and separates distinct voices', () => {
    const c = createSpeakerClusterer({ threshold: 0.5 })
    const a1 = c.assign(voice(0, 1))
    expect(a1).toMatchObject({ label: 'Speaker 1', isNew: true })
    const a2 = c.assign(voice(0, 2)) // same speaker, different turn
    expect(a2.label).toBe('Speaker 1')
    expect(a2.isNew).toBe(false)
    expect(a2.similarity).toBeGreaterThan(0.5)
    const b1 = c.assign(voice(8, 3)) // a different voice
    expect(b1).toMatchObject({ label: 'Speaker 2', isNew: true })
    // Interleaved turns keep their assignments (the meeting back-and-forth case).
    expect(c.assign(voice(0, 4)).label).toBe('Speaker 1')
    expect(c.assign(voice(8, 5)).label).toBe('Speaker 2')
    expect(c.size()).toBe(2)
  })

  it('EMA drifts a centroid toward recent voice instead of freezing the first impression', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, alpha: 0.5 })
    c.assign(voice(0, 1))
    const before = c.centroid('Speaker 1')!
    c.assign(voice(0, 99))
    const after = c.centroid('Speaker 1')!
    expect(cosineSimilarity(before, after)).toBeLessThan(1) // moved
    expect(cosineSimilarity(before, after)).toBeGreaterThan(0.9) // but not replaced
  })

  it('caps distinct speakers: past maxSpeakers, an outlier joins the nearest cluster instead', () => {
    const c = createSpeakerClusterer({ threshold: 0.99, maxSpeakers: 2 }) // hostile threshold: everything wants a new cluster
    c.assign(voice(0, 1))
    c.assign(voice(4, 2))
    const third = c.assign(voice(8, 3))
    expect(third.isNew).toBe(false) // forced into nearest — noise never invents Speaker 9
    expect(c.size()).toBe(2)
  })

  it('reset() clears the session (meeting boundary)', () => {
    const c = createSpeakerClusterer()
    c.assign(voice(0, 1))
    c.reset()
    expect(c.size()).toBe(0)
    expect(c.assign(voice(0, 2)).label).toBe('Speaker 1') // numbering restarts
  })

  it('centroid() returns a defensive copy, never a live reference', () => {
    const c = createSpeakerClusterer()
    c.assign(voice(0, 1))
    const snap = c.centroid('Speaker 1')!
    snap[0] = 999
    expect(c.centroid('Speaker 1')![0]).not.toBe(999)
    expect(c.centroid('nope')).toBeNull()
  })
})

describe('MQA-238 - mergePass repairs online over-splitting at session end', () => {
  it('preserves a distinct one-window speaker beside a frequent speaker by default', () => {
    const c = createSpeakerClusterer()
    const frequent = new Float32Array([1, 0, 0])
    const brief = new Float32Array([0, 1, 0])
    const main = c.assign(frequent).label
    for (let i = 0; i < 10; i++) c.assign(frequent)
    const guest = c.assign(brief).label
    const mapping = c.mergePass()
    expect(mapping.get(main)).not.toBe(mapping.get(guest))
    expect(new Set(mapping.values())).toEqual(new Set(['Speaker 1', 'Speaker 2']))
    expect(c.size()).toBe(2)
  })

  it('does not collapse distinct speakers just because both speak briefly', () => {
    const c = createSpeakerClusterer()
    const first = c.assign(new Float32Array([1, 0, 0])).label
    const second = c.assign(new Float32Array([0, 0, 1])).label
    const mapping = c.mergePass()
    expect([...mapping.keys()]).toEqual([first, second])
    expect(mapping.get(first)).not.toBe(mapping.get(second))
    expect(c.size()).toBe(2)
  })

  const dim = 16
  // Orthogonal supports: voice A lives in the first half of the dims, voice B in the second — their
  // cosine is ~0 by construction, the way two real voices' embeddings are far apart. (Two sine trains
  // over the same dims are heavily correlated and made this fixture merge everything.)
  const base = (which: 'A' | 'B'): Float32Array => {
    const v = new Float32Array(dim)
    const lo = which === 'A' ? 0 : dim / 2
    for (let i = 0; i < dim / 2; i++) v[lo + i] = 1 + 0.1 * Math.sin(i)
    return v
  }
  const noisy = (b: Float32Array, drift: number, phase: number): Float32Array => {
    const v = new Float32Array(dim)
    for (let i = 0; i < dim; i++) v[i] = b[i] + drift * Math.sin(phase + i * 0.7)
    return v
  }

  it('collapses drift-fragmented clusters of one voice back into one label and relabels densely', () => {
    // Aggressive threshold forces fragmentation the way real compressed audio does.
    const c = createSpeakerClusterer({ threshold: 0.995, alpha: 0.2 })
    const A = base('A')
    const B = base('B') // genuinely different voice
    const labels: string[] = []
    for (let k = 0; k < 6; k++) labels.push(c.assign(noisy(A, 0.15, k)).label)
    for (let k = 0; k < 6; k++) labels.push(c.assign(noisy(B, 0.15, k)).label)
    expect(c.size()).toBeGreaterThan(2) // the defect: one voice split into several
    const mapping = c.mergePass({ mergeThreshold: 0.9 })
    // Every original label maps somewhere, and the survivors are exactly two, densely numbered.
    const finals = new Set(labels.map((l) => mapping.get(l)))
    expect(finals.size).toBe(2)
    expect([...finals].sort()).toEqual(['Speaker 1', 'Speaker 2'])
    // Same-voice fragments all landed on the same final label.
    const finalsA = new Set(labels.slice(0, 6).map((l) => mapping.get(l)))
    const finalsB = new Set(labels.slice(6).map((l) => mapping.get(l)))
    expect(finalsA.size).toBe(1)
    expect(finalsB.size).toBe(1)
    expect(finalsA).not.toEqual(finalsB)
  })

  it('retains a dissimilar brief fragment rather than assuming it belongs to the dominant voice', () => {
    const c = createSpeakerClusterer({ threshold: 0.9999 })
    const A = base('A')
    const dominant = c.assign(noisy(A, 0.02, 0)).label
    c.assign(noisy(A, 0.02, 1))
    c.assign(noisy(A, 0.02, 2))
    const brief = c.assign(noisy(A, 0.6, 9)).label // too dissimilar to establish the same voice
    expect(c.size()).toBeGreaterThan(1)
    const mapping = c.mergePass({ mergeThreshold: 0.999 })
    expect(mapping.get(brief)).not.toBe(mapping.get(dominant))
  })

  it('never merges two genuinely distinct, well-populated voices', () => {
    const c = createSpeakerClusterer({ threshold: 0.995 })
    const A = base('A')
    const B = base('B')
    for (let k = 0; k < 5; k++) c.assign(noisy(A, 0.05, k))
    for (let k = 0; k < 5; k++) c.assign(noisy(B, 0.05, k))
    const mapping = c.mergePass({ mergeThreshold: 0.9 })
    expect(new Set(mapping.values()).size).toBe(2)
  })
})

describe('SPK round 2 - stable labels', () => {
  /** Unit vectors along one axis each: distinct voices are orthogonal, so nothing joins by accident. */
  const axisVoice = (axis: number): Float32Array => {
    const v = new Float32Array(12)
    v[axis] = 1
    return v
  }
  const between = (a: number, b: number, weightOfB: number): Float32Array => {
    const v = new Float32Array(12)
    v[a] = 1 - weightOfB
    v[b] = weightOfB
    return v
  }

  it('returns a forced guess for a ninth distinct voice and leaves the nearest centroid bit-identical', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, maxSpeakers: 8 })
    for (let axis = 0; axis < 8; axis++) c.assign(axisVoice(axis))
    expect(c.size()).toBe(8)
    const before = Array.from(c.centroid('Speaker 1')!)
    const result = c.assign(between(8, 0, 0.2)) // nearest to Speaker 1, but far below the join threshold
    expect(result.forced).toBe(true)
    expect(result.isNew).toBe(false)
    expect(result.label).toBe('Speaker 1')
    expect(c.size()).toBe(8)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
  })

  it('does not flag a normal join or a new cluster as forced', () => {
    const c = createSpeakerClusterer({ threshold: 0.5 })
    expect(c.assign(axisVoice(0)).forced).toBeUndefined()
    expect(c.assign(axisVoice(0)).forced).toBeUndefined()
    expect(c.assign(axisVoice(1)).forced).toBeUndefined()
  })

  it('mergeStable folds the higher number into the lower one and renumbers nothing else', () => {
    const c = createSpeakerClusterer({ threshold: 0.9 })
    c.assign(axisVoice(0)) // Speaker 1
    c.assign(axisVoice(1)) // Speaker 2
    c.assign(between(0, 2, 0.5)) // Speaker 3: close to Speaker 1 but under the join threshold
    const speaker2 = Array.from(c.centroid('Speaker 2')!)
    expect(c.mergeStable({ mergeThreshold: 0.6 })).toEqual(new Map([['Speaker 3', 'Speaker 1']]))
    expect(c.size()).toBe(2)
    expect(c.centroid('Speaker 3')).toBeNull()
    expect(Array.from(c.centroid('Speaker 2')!)).toEqual(speaker2)
    // A new voice counts on from the highest number ever used, never reusing the merged-away "Speaker 3".
    expect(c.assign(axisVoice(5)).label).toBe('Speaker 4')
  })

  it('mergeStable returns an empty map when nothing is above the threshold', () => {
    const c = createSpeakerClusterer({ threshold: 0.9 })
    c.assign(axisVoice(0))
    c.assign(axisVoice(1))
    expect(c.mergeStable({ mergeThreshold: 0.6 })).toEqual(new Map())
    expect(c.size()).toBe(2)
  })

  it('mergeStable keeps the count-weighted mean as the survivor centroid', () => {
    const c = createSpeakerClusterer({ threshold: 0.99, alpha: 0 }) // alpha 0: centroids never drift
    c.assign(axisVoice(0))
    c.assign(axisVoice(0))
    c.assign(axisVoice(0)) // Speaker 1 holds three windows
    c.assign(between(0, 1, 0.25)) // Speaker 2 holds one
    expect(c.mergeStable({ mergeThreshold: 0.5 })).toEqual(new Map([['Speaker 2', 'Speaker 1']]))
    const merged = c.centroid('Speaker 1')!
    expect(merged[0]).toBeCloseTo((3 * 1 + 1 * 0.75) / 4, 6)
    expect(merged[1]).toBeCloseTo((3 * 0 + 1 * 0.25) / 4, 6)
  })

  it('mergePass still relabels densely and numbering continues after it', () => {
    const c = createSpeakerClusterer({ threshold: 0.9 })
    c.assign(axisVoice(0))
    c.assign(axisVoice(1))
    c.assign(between(0, 2, 0.5))
    expect(c.mergePass({ mergeThreshold: 0.6 }).get('Speaker 3')).toBe('Speaker 1')
    expect(c.assign(axisVoice(6)).label).toBe('Speaker 3')
  })
})
