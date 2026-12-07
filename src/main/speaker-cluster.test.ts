import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { UNKNOWN_SPEAKER_LABEL, cosineSimilarity, createSpeakerClusterer, meanEmbedding } from './speaker-cluster'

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

  it('caps distinct speakers: past maxSpeakers, noise does not open another numbered speaker', () => {
    const c = createSpeakerClusterer({ threshold: 0.99, maxSpeakers: 2 })
    c.assign(voice(0, 1))
    c.assign(voice(4, 2))
    const third = c.assign(voice(8, 3))
    expect(third.isNew).toBe(false)
    expect(third.uncertain).toBe(true)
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

  it('keeps a borderline window on the current speaker instead of opening a new one', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, stickMargin: 0.08 })
    expect(c.assign(Float32Array.from([1, 0])).label).toBe('Speaker 1')
    const borderline = c.assign(Float32Array.from([0.45, 0.893]))
    expect(borderline.isNew).toBe(false)
    expect(borderline.label).toBe('Speaker 1')
    expect(c.size()).toBe(1)
  })

  it('still opens a speaker for a clearly different voice when stickiness is on', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, stickMargin: 0.08 })
    c.assign(Float32Array.from([1, 0]))
    expect(c.assign(Float32Array.from([0, 1]))).toMatchObject({ label: 'Speaker 2', isNew: true })
  })

  it('does not flip the label when two known voices are nearly tied', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, stickMargin: 0.08 })
    c.assign(Float32Array.from([1, 0]))
    c.assign(Float32Array.from([0, 1]))
    const tied = Float32Array.from([0.74, 0.7])
    expect(c.assign(tied).label).toBe('Speaker 2')
    expect(c.assign(tied).label).toBe('Speaker 2')
    expect(c.size()).toBe(2)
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

describe('diarization v2 uncertainty at the speaker cap', () => {
  it('marks a new speaker and a confident match as certain', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, maxSpeakers: 2 })
    const first = c.assign(voice(0, 1))
    expect(first).toEqual({ label: 'Speaker 1', isNew: true, similarity: 1, uncertain: false })
    const second = c.assign(voice(0, 2))
    expect(second.label).toBe('Speaker 1')
    expect(second.isNew).toBe(false)
    expect(second.uncertain).toBe(false)
    expect(second.similarity).toBeGreaterThanOrEqual(0.5)
  })

  it('returns Unknown speaker below the floor at the cap and does not move centroids', () => {
    expect(UNKNOWN_SPEAKER_LABEL).toBe('Unknown speaker')
    const c = createSpeakerClusterer({ threshold: 0.6, unknownFloor: 0.32, maxSpeakers: 2, alpha: 0.5 })
    c.assign(Float32Array.from([1, 0, 0]))
    c.assign(Float32Array.from([0, 1, 0]))
    const snap1 = Array.from(c.centroid('Speaker 1')!)
    const snap2 = Array.from(c.centroid('Speaker 2')!)

    const outlier = c.assign(Float32Array.from([0, 0, 1]))
    expect(outlier).toEqual({
      label: UNKNOWN_SPEAKER_LABEL,
      isNew: false,
      similarity: 0,
      uncertain: true
    })
    expect(c.size()).toBe(2)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(snap1)
    expect(Array.from(c.centroid('Speaker 2')!)).toEqual(snap2)
    expect(c.centroid(UNKNOWN_SPEAKER_LABEL)).toBeNull()
  })

  it('keeps the nearest label between the floor and the threshold without drifting its centroid', () => {
    const c = createSpeakerClusterer({ threshold: 0.7, unknownFloor: 0.32, maxSpeakers: 2, alpha: 0.5 })
    c.assign(Float32Array.from([1, 0, 0]))
    c.assign(Float32Array.from([0, 1, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const borderline = c.assign(Float32Array.from([0.5, 0, Math.sqrt(0.75)]))
    expect(borderline.label).toBe('Speaker 1')
    expect(borderline.isNew).toBe(false)
    expect(borderline.uncertain).toBe(true)
    expect(borderline.similarity).toBeCloseTo(0.5, 5)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
    expect(c.size()).toBe(2)
  })

  it('treats a similarity equal to the floor as the nearest speaker, not Unknown', () => {
    const base = Float32Array.from([1, 0])
    const emb = Float32Array.from([0.4, 0.8])
    const sim = cosineSimilarity(emb, base)
    const c = createSpeakerClusterer({ threshold: sim + 0.05, unknownFloor: sim, maxSpeakers: 1 })
    c.assign(base)
    const hit = c.assign(emb)
    expect(hit.similarity).toBeCloseTo(sim, 10)
    expect(hit.label).toBe('Speaker 1')
    expect(hit.uncertain).toBe(true)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(Array.from(base))
  })

  it('still opens a numbered speaker below the cap when the voice is far from the others', () => {
    const c = createSpeakerClusterer({ threshold: 0.6, unknownFloor: 0.32, maxSpeakers: 3 })
    c.assign(Float32Array.from([1, 0, 0]))
    const second = c.assign(Float32Array.from([0, 0, 1]))
    expect(second).toMatchObject({ label: 'Speaker 2', isNew: true, uncertain: false, similarity: 1 })
    expect(c.size()).toBe(2)
  })

  it('still accepts a confident match at the cap and moves that centroid', () => {
    const c = createSpeakerClusterer({ threshold: 0.5, maxSpeakers: 1, alpha: 0.5 })
    c.assign(Float32Array.from([1, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const again = c.assign(Float32Array.from([0.9, 0.1]))
    expect(again).toMatchObject({ label: 'Speaker 1', isNew: false, uncertain: false })
    expect(again.similarity).toBeGreaterThanOrEqual(0.5)
    expect(Array.from(c.centroid('Speaker 1')!)).not.toEqual(before)
  })

  it('keeps stickiness at the cap without clearing uncertain or drifting its centroid', () => {
    const c = createSpeakerClusterer({
      threshold: 0.5,
      stickMargin: 0.08,
      maxSpeakers: 1,
      alpha: 0.5
    })
    c.assign(Float32Array.from([1, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const stayed = c.assign(Float32Array.from([0.45, Math.sqrt(1 - 0.45 * 0.45)]))
    expect(stayed).toMatchObject({ label: 'Speaker 1', isNew: false, uncertain: true })
    expect(stayed.similarity).toBeGreaterThanOrEqual(0.42)
    expect(stayed.similarity).toBeLessThan(0.5)
    expect(c.size()).toBe(1)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
  })

  it('does not update centroid or clear uncertain when stickMargin holds at maxSpeakers cap', () => {
    const c = createSpeakerClusterer({
      threshold: 0.5,
      stickMargin: 0.08,
      unknownFloor: 0.32,
      maxSpeakers: 2,
      alpha: 0.5
    })
    c.assign(Float32Array.from([1, 0, 0]))
    c.assign(Float32Array.from([0, 1, 0]))
    const snap2 = Array.from(c.centroid('Speaker 2')!)

    const weak = c.assign(Float32Array.from([0.2, 0.45, Math.sqrt(1 - 0.04 - 0.2025)]))
    expect(weak.label).toBe('Speaker 2')
    expect(weak.isNew).toBe(false)
    expect(weak.uncertain).toBe(true)
    expect(weak.similarity).toBeCloseTo(0.45, 5)
    expect(Array.from(c.centroid('Speaker 2')!)).toEqual(snap2)
  })

  it('returns Unknown speaker with uncertain: true when stickMargin holds below unknownFloor at cap', () => {
    const c = createSpeakerClusterer({
      threshold: 0.38,
      stickMargin: 0.08,
      unknownFloor: 0.32,
      maxSpeakers: 2,
      alpha: 0.5
    })
    c.assign(Float32Array.from([1, 0, 0]))
    c.assign(Float32Array.from([0, 1, 0]))
    const snap2 = Array.from(c.centroid('Speaker 2')!)

    const belowFloor = c.assign(Float32Array.from([0.1, 0.31, Math.sqrt(1 - 0.01 - 0.0961)]))
    expect(belowFloor.label).toBe(UNKNOWN_SPEAKER_LABEL)
    expect(belowFloor.isNew).toBe(false)
    expect(belowFloor.uncertain).toBe(true)
    expect(Array.from(c.centroid('Speaker 2')!)).toEqual(snap2)
  })

  it('does not let an unknown window steal the sticky speaker', () => {
    const c = createSpeakerClusterer({
      threshold: 0.5,
      stickMargin: 0.08,
      unknownFloor: 0.32,
      maxSpeakers: 2,
      alpha: 0.5
    })
    c.assign(Float32Array.from([1, 0, 0]))
    c.assign(Float32Array.from([0, 1, 0]))
    const outlier = c.assign(Float32Array.from([0, 0, 1]))
    expect(outlier.label).toBe(UNKNOWN_SPEAKER_LABEL)
    expect(c.assign(Float32Array.from([0.74, 0.7, 0])).label).toBe('Speaker 2')
  })

  it('uses the default floor when unknownFloor is not finite', () => {
    const c = createSpeakerClusterer({ threshold: 0.6, unknownFloor: Number.NaN, maxSpeakers: 1 })
    c.assign(Float32Array.from([1, 0, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const outlier = c.assign(Float32Array.from([0, 0, 1]))
    expect(outlier.label).toBe(UNKNOWN_SPEAKER_LABEL)
    expect(outlier.uncertain).toBe(true)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
  })

  it('does not let a non-finite embedding poison a centroid at the cap', () => {
    const c = createSpeakerClusterer({ maxSpeakers: 1, threshold: 0.5, alpha: 0.5 })
    c.assign(Float32Array.from([1, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const bad = c.assign(Float32Array.from([Number.NaN, 0]))
    expect(bad.label).toBe(UNKNOWN_SPEAKER_LABEL)
    expect(bad.uncertain).toBe(true)
    expect(bad.similarity).toBe(0)
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
  })

  it('keeps an empty window from inventing a speaker or a NaN centroid at the cap', () => {
    const c = createSpeakerClusterer({ maxSpeakers: 1 })
    c.assign(Float32Array.from([1, 0]))
    const before = Array.from(c.centroid('Speaker 1')!)
    const silent = c.assign(new Float32Array(2))
    expect(silent).toEqual({ label: UNKNOWN_SPEAKER_LABEL, isNew: false, similarity: 0, uncertain: true })
    expect(Array.from(c.centroid('Speaker 1')!)).toEqual(before)
  })

  it('preserves centroid finiteness and does not move a centroid on an uncertain window', () => {
    const vecArb = fc.array(fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true }), {
      minLength: 6,
      maxLength: 6
    })
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.double({ min: 0.1, max: 0.4, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.45, max: 0.85, noNaN: true, noDefaultInfinity: true }),
        fc.array(vecArb, { minLength: 1, maxLength: 24 }),
        (maxSpeakers, unknownFloor, threshold, rawStream) => {
          const c = createSpeakerClusterer({ maxSpeakers, unknownFloor, threshold, alpha: 0.25 })
          for (const raw of rawStream) {
            const snapBefore = Array.from({ length: c.size() }, (_, idx) =>
              Array.from(c.centroid(`Speaker ${idx + 1}`)!)
            )
            const res = c.assign(Float32Array.from(raw))
            expect(c.size()).toBeLessThanOrEqual(maxSpeakers)
            expect(Number.isFinite(res.similarity)).toBe(true)
            if (res.isNew) {
              expect(res.uncertain).toBe(false)
              expect(res.similarity).toBe(1)
            } else if (!res.uncertain) {
              expect(res.similarity).toBeGreaterThanOrEqual(threshold)
            } else {
              expect(c.size()).toBe(maxSpeakers)
              expect(res.similarity).toBeLessThan(threshold)
              if (res.similarity < unknownFloor) expect(res.label).toBe(UNKNOWN_SPEAKER_LABEL)
              const snapAfter = Array.from({ length: c.size() }, (_, idx) =>
                Array.from(c.centroid(`Speaker ${idx + 1}`)!)
              )
              expect(snapAfter).toEqual(snapBefore)
            }
            for (let k = 1; k <= c.size(); k++) {
              for (const val of c.centroid(`Speaker ${k}`)!) expect(Number.isFinite(val)).toBe(true)
            }
          }
        }
      ),
      { seed: 20261129, numRuns: 200 }
    )
  })
})
