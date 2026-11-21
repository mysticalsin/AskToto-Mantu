import { describe, expect, it } from 'vitest'
import { dominantSpeaker, groupTurns, labelConfidence, sliceSpeakerAudio, UNSURE } from './speaker-turns'

const SR = 16_000

describe('groupTurns', () => {
  it('merges adjacent turns of one speaker and reports speech time', () => {
    const groups = groupTurns(
      [
        { start: 0, end: 1, local: 0 },
        { start: 1, end: 2.5, local: 0 }
      ],
      10 * SR
    )
    expect(groups).toEqual([{ local: 0, ranges: [[0, 2.5 * SR]], speechMs: 2500 }])
  })

  it('removes overlapped ranges from both speakers but keeps the overlap in speechMs', () => {
    const groups = groupTurns(
      [
        { start: 0, end: 3, local: 0 },
        { start: 2, end: 5, local: 1 }
      ],
      6 * SR
    )
    expect(groups).toEqual([
      { local: 0, ranges: [[0, 2 * SR]], speechMs: 3000 },
      { local: 1, ranges: [[3 * SR, 5 * SR]], speechMs: 3000 }
    ])
  })

  it('leaves a fully overlapped speaker with no clean range', () => {
    const groups = groupTurns(
      [
        { start: 0, end: 4, local: 0 },
        { start: 1, end: 2, local: 1 }
      ],
      4 * SR
    )
    expect(groups[0]).toEqual({
      local: 0,
      ranges: [
        [0, 1 * SR],
        [2 * SR, 4 * SR]
      ],
      speechMs: 4000
    })
    expect(groups[1]).toEqual({ local: 1, ranges: [], speechMs: 1000 })
  })

  it('clamps turns to the window length and drops turns outside it', () => {
    const groups = groupTurns(
      [
        { start: 1, end: 9, local: 0 },
        { start: 7, end: 8, local: 1 }
      ],
      4 * SR
    )
    expect(groups).toEqual([{ local: 0, ranges: [[1 * SR, 4 * SR]], speechMs: 3000 }])
  })

  it('returns nothing for no turns', () => {
    expect(groupTurns([], 5 * SR)).toEqual([])
  })
})

describe('sliceSpeakerAudio', () => {
  const samples = Float32Array.from({ length: 100 }, (_, i) => i)

  it('returns null under the minimum', () => {
    expect(sliceSpeakerAudio(samples, [[0, 40]], 41)).toBeNull()
    expect(sliceSpeakerAudio(samples, [], 1)).toBeNull()
  })

  it('returns a copy whose length is the sum of the ranges', () => {
    const out = sliceSpeakerAudio(
      samples,
      [
        [0, 10],
        [50, 70]
      ],
      30
    )
    expect(out).not.toBeNull()
    expect(out!.length).toBe(30)
    expect(Array.from(out!.subarray(8, 12))).toEqual([8, 9, 50, 51])
    out![0] = -1
    expect(samples[0]).toBe(0)
  })
})

describe('dominantSpeaker', () => {
  const emb = new Float32Array(4)

  it('picks the largest speech with its share of all speech', () => {
    const d = dominantSpeaker({
      turns: [],
      speakers: [
        { local: 0, speechMs: 3000, embedding: emb },
        { local: 1, speechMs: 7000, embedding: emb }
      ]
    })
    expect(d).toEqual({ local: 1, share: 0.7, speechMs: 7000 })
  })

  it('counts speakers without an embedding in the total but never picks them', () => {
    const d = dominantSpeaker({
      turns: [],
      speakers: [
        { local: 0, speechMs: 8000, embedding: null },
        { local: 1, speechMs: 2000, embedding: emb }
      ]
    })
    expect(d).toEqual({ local: 1, share: 0.2, speechMs: 2000 })
  })

  it('is null when no speaker has an embedding', () => {
    expect(dominantSpeaker({ turns: [], speakers: [] })).toBeNull()
    expect(dominantSpeaker({ turns: [], speakers: [{ local: 0, speechMs: 900, embedding: null }] })).toBeNull()
  })
})

describe('labelConfidence', () => {
  const base = {
    share: 1,
    speechMs: 3000,
    similarity: 0.9,
    threshold: 0.5,
    source: 'cluster' as const,
    isNew: false,
    forced: false
  }

  it('is high when no trigger fires', () => {
    expect(labelConfidence(base)).toBe('high')
    expect(labelConfidence({ ...base, source: 'profile', threshold: 0.55, similarity: 0.7 })).toBe('high')
  })

  it.each([
    ['a split below the share floor', { share: 0.69 }],
    ['speech under the floor', { speechMs: 1499 }],
    ['a thin cluster match', { similarity: 0.5 + UNSURE.clusterMargin - 0.01 }],
    [
      'a thin profile match',
      { source: 'profile' as const, threshold: 0.55, similarity: 0.55 + UNSURE.profileMargin - 0.01 }
    ],
    ['a forced assignment', { forced: true }]
  ])('is low for %s', (_name, patch) => {
    expect(labelConfidence({ ...base, ...patch })).toBe('low')
  })

  it('is high for a new cluster with enough speech whatever its similarity', () => {
    expect(labelConfidence({ ...base, isNew: true, similarity: 1 })).toBe('high')
    expect(labelConfidence({ ...base, isNew: true, similarity: 0 })).toBe('high')
  })

  it('is high exactly at the share and speech floors', () => {
    expect(labelConfidence({ ...base, share: UNSURE.minShare, speechMs: UNSURE.minSpeechMs })).toBe('high')
  })
})
