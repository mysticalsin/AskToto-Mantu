import { describe, expect, it, vi } from 'vitest'
import {
  agglomerativeCluster,
  alignTranscriptWithDiarization,
  centerAndWhitenEmbeddings,
  forwardBackwardHmm,
  nmeSpectralCluster,
  refineDiarizationWithVBx,
  runVbxEm,
  type VBxSegmentInput
} from './speaker-vbx'
import { createSpeakerClusterer } from './speaker-cluster'
import { createSpeakerId } from './speaker-id'
import { attachSpeakerEmbeddingHost, type SpeakerEmbeddingHostPort } from './speaker-embedding-host'
import { SPEAKER_EMBEDDING_DIMENSIONS, SPEAKER_SAMPLE_RATE } from './speaker-embedding-protocol'

/** Deterministic PRNG for reproducible synthetic voice embeddings. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0xffffffff
  }
}

function makeVoice(seed: number, dim = 64): Float32Array {
  const rng = makeRng(seed)
  const v = new Float32Array(dim)
  let sq = 0
  for (let i = 0; i < dim; i++) {
    v[i] = rng() * 2 - 1
    sq += v[i] * v[i]
  }
  const norm = Math.sqrt(sq)
  for (let i = 0; i < dim; i++) v[i] /= norm
  return v
}

function perturb(base: Float32Array, seed: number, noiseScale: number, bias?: Float32Array, biasScale = 0): Float32Array {
  const rng = makeRng(seed)
  const out = new Float32Array(base.length)
  let sq = 0
  for (let i = 0; i < base.length; i++) {
    const n = (rng() * 2 - 1) * noiseScale
    const b = bias ? bias[i] * biasScale : 0
    out[i] = base[i] + n + b
    sq += out[i] * out[i]
  }
  const norm = Math.sqrt(sq)
  for (let i = 0; i < base.length; i++) out[i] /= norm
  return out
}

function blend(a: Float32Array, b: Float32Array, ratio = 0.5): Float32Array {
  const out = new Float32Array(a.length)
  let sq = 0
  for (let i = 0; i < a.length; i++) {
    out[i] = a[i] * ratio + b[i] * (1 - ratio)
    sq += out[i] * out[i]
  }
  const norm = Math.sqrt(sq)
  for (let i = 0; i < a.length; i++) out[i] /= norm
  return out
}

describe('SpeakerKit-inspired VBx clustering, channel whitening, and alignment', () => {
  it('removes shared VoIP channel coloration so distinct voices separate cleanly', () => {
    const channelBias = makeVoice(999, 64)
    const v1 = makeVoice(101, 64)
    const v2 = makeVoice(202, 64)

    // Strong shared VoIP bias makes raw embeddings artificially close
    const embs: Float32Array[] = []
    for (let i = 0; i < 8; i++) embs.push(perturb(v1, 1000 + i, 0.12, channelBias, 0.75))
    for (let i = 0; i < 8; i++) embs.push(perturb(v2, 2000 + i, 0.12, channelBias, 0.75))

    const whitened = centerAndWhitenEmbeddings(embs)
    const ahc = agglomerativeCluster(whitened, 0.6)
    expect(new Set(ahc).size).toBe(2)
    // All first 8 share one label, all last 8 share the other
    expect(new Set(ahc.slice(0, 8)).size).toBe(1)
    expect(new Set(ahc.slice(8, 16)).size).toBe(1)
    expect(ahc[0]).not.toBe(ahc[8])
  })

  it('excludes overlapping crosstalk turns during VBx training so 2 real speakers never split into 3+', () => {
    const alice = makeVoice(11, 64)
    const bob = makeVoice(22, 64)

    const segs: VBxSegmentInput[] = [
      { startSec: 0.0, endSec: 2.8, speaker: 'Speaker 1', overlap: false, nonOverlappedRatio: 1.0, embedding: perturb(alice, 1, 0.14) },
      { startSec: 2.9, endSec: 6.2, speaker: 'Speaker 2', overlap: false, nonOverlappedRatio: 1.0, embedding: perturb(bob, 2, 0.14) },
      { startSec: 6.4, endSec: 9.5, speaker: 'Speaker 1', overlap: false, nonOverlappedRatio: 1.0, embedding: perturb(alice, 3, 0.15) },
      // Overlapped crosstalk turn (blended voice!) that naive clustering would spawn as Speaker 3
      { startSec: 9.3, endSec: 11.2, speaker: 'Speaker 3', overlap: true, nonOverlappedRatio: 0.2, embedding: blend(alice, bob, 0.55) },
      { startSec: 11.4, endSec: 15.0, speaker: 'Speaker 4', overlap: false, nonOverlappedRatio: 1.0, embedding: perturb(bob, 4, 0.15) },
      { startSec: 15.2, endSec: 18.8, speaker: 'Speaker 3', overlap: false, nonOverlappedRatio: 1.0, embedding: perturb(alice, 5, 0.16) }
    ]

    const refined = refineDiarizationWithVBx(segs)
    expect(refined.speakerCount).toBe(2)
    // Adjacent Speaker 1 + overlapped crosstalk segment merge cleanly, leaving exact alternating S1/S2 turns
    expect(refined.segments.map((s) => s.speaker)).toEqual([
      'Speaker 1',
      'Speaker 2',
      'Speaker 1',
      'Speaker 2',
      'Speaker 1'
    ])
  })

  it('runs VBx EM and converges cleanly across 3 distinct speakers', () => {
    const voices = [makeVoice(301, 64), makeVoice(302, 64), makeVoice(303, 64)]
    const embs: Float32Array[] = []
    for (let s = 0; s < 3; s++) {
      for (let k = 0; k < 5; k++) embs.push(perturb(voices[s], s * 100 + k, 0.12))
    }
    const ahc = agglomerativeCluster(embs, 0.55)
    const { responsibilities, priors } = runVbxEm(ahc, embs)
    expect(responsibilities.length).toBe(15)
    expect(priors.filter((p) => p > 0.05).length).toBe(3)
  })

  it('splits a single ASR turn at a mid-turn speaker handoff using word timestamps', () => {
    const diarSegments = [
      { startSec: 0.0, endSec: 2.75, speaker: 'Speaker 1', overlap: false },
      { startSec: 2.76, endSec: 7.8, speaker: 'Speaker 2', overlap: false }
    ]
    const aligned = alignTranscriptWithDiarization(
      [
        {
          startSec: 0.2,
          endSec: 5.5,
          text: 'We ship the pill today Yes macOS and Windows are green',
          words: [
            { text: 'We', startSec: 0.2, endSec: 0.5 },
            { text: 'ship', startSec: 0.5, endSec: 0.9 },
            { text: 'the', startSec: 0.9, endSec: 1.2 },
            { text: 'pill', startSec: 1.2, endSec: 1.7 },
            { text: 'today', startSec: 1.8, endSec: 2.5 },
            { text: 'Yes', startSec: 2.9, endSec: 3.3 },
            { text: 'macOS', startSec: 3.4, endSec: 3.9 },
            { text: 'and', startSec: 4.0, endSec: 4.2 },
            { text: 'Windows', startSec: 4.3, endSec: 4.8 },
            { text: 'are', startSec: 4.9, endSec: 5.1 },
            { text: 'green', startSec: 5.1, endSec: 5.5 }
          ]
        }
      ],
      diarSegments
    )
    expect(aligned).toHaveLength(2)
    expect(aligned[0].speaker).toBe('Speaker 1')
    expect(aligned[0].text).toBe('We ship the pill today')
    expect(aligned[1].speaker).toBe('Speaker 2')
    expect(aligned[1].text).toBe('Yes macOS and Windows are green')
  })

  it('never inflates a 1-remote-speaker call with unembedded brief pauses into 16 phantom speakers', () => {
    const sarah = makeVoice(515, 64)
    const segs: VBxSegmentInput[] = []
    // 14 embedded turns of Sarah with realistic VoIP jitter + 15 unembedded brief turns spaced 4s apart
    for (let i = 0; i < 14; i++) {
      const t = i * 8
      segs.push({
        startSec: t,
        endSec: t + 2.5,
        speaker: `Speaker ${i + 1}`,
        overlap: false,
        nonOverlappedRatio: 1,
        embedding: perturb(sarah, 600 + i, 0.14)
      })
    }
    for (let j = 0; j < 15; j++) {
      const t = j * 8 + 4.5
      segs.push({
        startSec: t,
        endSec: t + 0.6,
        speaker: `RawSpeaker ${j + 20}`,
        overlap: false,
        nonOverlappedRatio: 1,
        embedding: null
      })
    }
    const refined = refineDiarizationWithVBx(segs)
    expect(refined.speakerCount).toBe(1)
    expect(new Set(refined.segments.map((s) => s.speaker))).toEqual(new Set(['Speaker 1']))
  })

  it('protects live centroids from overlapped crosstalk turns in speaker-cluster.ts', () => {
    const clusterer = createSpeakerClusterer({ threshold: 0.5 })
    const alice = makeVoice(401, 64)
    const bob = makeVoice(402, 64)

    expect(clusterer.assign(alice).label).toBe('Speaker 1')
    expect(clusterer.assign(bob).label).toBe('Speaker 2')
    const beforeAlice = clusterer.centroid('Speaker 1')!

    // Overlapped crosstalk turn must NOT spawn Speaker 3 or corrupt Speaker 1's centroid
    const res = clusterer.assign(blend(alice, bob, 0.6), { overlap: true, weight: 0.3 })
    expect(clusterer.size()).toBe(2)
    expect(res.uncertain).toBe(true)
    const afterAlice = clusterer.centroid('Speaker 1')!
    expect(Array.from(afterAlice)).toEqual(Array.from(beforeAlice))
  })

  it('handles diarize request inside isolated speaker-embedding-host with overlap-masked pure slices', async () => {
    const listeners: Array<(e: unknown) => void> = []
    let resolvePosted: ((msg: Record<string, unknown>) => void) | null = null
    const postedPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolvePosted = resolve
    })
    const port: SpeakerEmbeddingHostPort = {
      on: (_ev, fn) => listeners.push(fn),
      postMessage: (msg) => resolvePosted?.(msg)
    }

    const fakeEmb = new Float32Array(SPEAKER_EMBEDDING_DIMENSIONS).fill(0.05)
    const embedLengths: number[] = []
    const fakeSherpa = {
      OfflineSpeakerDiarization: class {
        process() {
          return [
            { start: 0.0, end: 2.0, speaker: 0 },
            // Overlaps [1.5, 2.0] with speaker 0 -> pure run for seg 0 is [0.0, 1.5] (1.5s), pure run for seg 1 is [2.0, 4.0] (2.0s)
            { start: 1.5, end: 4.0, speaker: 1 }
          ]
        }
      },
      SpeakerEmbeddingExtractor: class {
        createStream() {
          let len = 0
          return {
            acceptWaveform({ samples }: { samples: Float32Array }) {
              len = samples.length
            },
            _len: () => len
          }
        }
        compute(stream: { _len: () => number }) {
          embedLengths.push(stream._len())
          return fakeEmb
        }
      }
    }

    attachSpeakerEmbeddingHost(port, { loadSherpa: () => fakeSherpa, logError: vi.fn() })
    const pcm = new Float32Array(SPEAKER_SAMPLE_RATE * 4)
    // Use existing files on disk so defaultFileExists passes in speaker-diarization-offline.ts
    listeners[0]({
      type: 'diarize',
      id: 'd1',
      segmentationModel: __filename,
      embeddingModel: __filename,
      pcm: pcm.buffer
    })
    const postedMsg = await postedPromise

    expect(postedMsg.type).toBe('result')
    const segments = postedMsg.segments as Array<{ nonOverlappedRatio: number; overlap: boolean; embedding: ArrayBuffer }>
    expect(segments).toHaveLength(2)
    expect(segments[0].overlap).toBe(true)
    expect(segments[0].nonOverlappedRatio).toBeCloseTo(0.75, 2)
    expect(segments[1].nonOverlappedRatio).toBeCloseTo(0.8, 2)
    // Strictly masked to pure non-overlapping samples: 1.5s (24000) and 2.0s (32000)
    expect(embedLengths).toEqual([24000, 32000])
  })

  it('diarizeAudio on SpeakerId runs VBx refinement and filters operator echo bleed', async () => {
    const opVoice = makeVoice(777, 64)
    const guestVoice = makeVoice(888, 64)

    const id = createSpeakerId({
      canSaveVoiceprints: () => false,
      createExtractor: () => ({ compute: () => opVoice }),
      diarizeSegments: async () => [
        { startSec: 0, endSec: 2.5, speaker: 'Speaker 1', overlap: false, nonOverlappedRatio: 1, embedding: opVoice },
        { startSec: 2.7, endSec: 5.5, speaker: 'Speaker 2', overlap: false, nonOverlappedRatio: 1, embedding: guestVoice }
      ]
    })

    // Teach session the operator's voice from the mic channel
    await id.observeOperatorWindow(new Float32Array(1600))
    const refined = await id.diarizeAudio(new Float32Array(1600))
    expect(refined).not.toBeNull()
    // Operator echo cluster removed; only guest remains!
    expect(refined!.speakerCount).toBe(1)
    expect(refined!.segments).toHaveLength(1)
    expect(refined!.segments[0].startSec).toBe(2.7)
  })

  it('HMM forward-backward smoothing eliminates brief single-turn speaker flicker while keeping real handoffs', () => {
    // 5 turns: strong S1, strong S1, noisy borderline S2 glitch, strong S1, strong S1
    const emissions = [
      [0, -4],
      [0, -4],
      [-0.4, -0.1], // tiny noisy preference for S2 inside S1 streak
      [0, -4],
      [0, -4]
    ]
    const iid = forwardBackwardHmm(emissions, [0.5, 0.5], 0)
    expect(iid.gamma[2][1]).toBeGreaterThan(iid.gamma[2][0]) // i.i.d. flickers to S2!

    const hmm = forwardBackwardHmm(emissions, [0.5, 0.5], 0.85)
    expect(hmm.gamma[2][0]).toBeGreaterThan(hmm.gamma[2][1]) // HMM smooths out the flicker cleanly!
  })

  it('whisperX punctuation-aware alignment snaps 1-word mid-sentence glitches back to the sentence speaker', () => {
    const diarSegments = [
      { startSec: 0.0, endSec: 1.0, speaker: 'Speaker 1', overlap: false },
      { startSec: 1.0, endSec: 1.3, speaker: 'Speaker 2', overlap: false }, // brief 0.3s bleed mid-sentence
      { startSec: 1.3, endSec: 2.6, speaker: 'Speaker 1', overlap: false }
    ]
    const aligned = alignTranscriptWithDiarization(
      [
        {
          startSec: 0.0,
          endSec: 2.6,
          text: 'We should definitely ship this today.',
          words: [
            { text: 'We', startSec: 0.0, endSec: 0.4 },
            { text: 'should', startSec: 0.4, endSec: 0.9 },
            { text: 'definitely', startSec: 1.0, endSec: 1.3 },
            { text: 'ship', startSec: 1.3, endSec: 1.8 },
            { text: 'this', startSec: 1.8, endSec: 2.1 },
            { text: 'today.', startSec: 2.1, endSec: 2.6 }
          ]
        }
      ],
      diarSegments
    )
    expect(aligned).toHaveLength(1)
    expect(aligned[0].speaker).toBe('Speaker 1')
    expect(aligned[0].text).toBe('We should definitely ship this today.')
  })

  it('nmeSpectralCluster auto-tunes exact speaker count K* for 1, 3, and condensed >64-frame sessions', () => {
    const v1 = makeVoice(101, 64)
    const v2 = makeVoice(202, 64)
    const v3 = makeVoice(303, 64)

    // 1 speaker (coherence guard)
    const solo = Array.from({ length: 14 }, (_, i) => perturb(v1, 10 + i, 0.12))
    expect(nmeSpectralCluster(solo).speakerCount).toBe(1)

    // 3 distinct speakers across 18 turns
    const three: Float32Array[] = []
    for (let i = 0; i < 6; i++) {
      three.push(perturb(v1, 100 + i, 0.14))
      three.push(perturb(v2, 200 + i, 0.14))
      three.push(perturb(v3, 300 + i, 0.14))
    }
    const res3 = nmeSpectralCluster(three)
    expect(res3.speakerCount).toBe(3)
    expect(res3.labels[0]).toBe(res3.labels[3])
    expect(res3.labels[1]).toBe(res3.labels[4])
    expect(res3.labels[2]).toBe(res3.labels[5])

    // > 64 frames triggers super-frame condensation and still stays fast and exact
    const longSession: Float32Array[] = []
    for (let i = 0; i < 36; i++) longSession.push(perturb(v1, 400 + i, 0.12))
    for (let i = 0; i < 36; i++) longSession.push(perturb(v2, 500 + i, 0.12))
    expect(nmeSpectralCluster(longSession).speakerCount).toBe(2)
  })

  it('alignTranscriptWithDiarization splitSentences splits a multi-sentence ASR chunk across a mid-chunk speaker change', () => {
    const segments = [
      { startSec: 0.0, endSec: 2.8, speaker: 'Speaker 1', overlap: false },
      { startSec: 2.9, endSec: 6.0, speaker: 'Speaker 2', overlap: false }
    ]
    const aligned = alignTranscriptWithDiarization(
      [
        {
          startSec: 0.0,
          endSec: 6.0,
          text: 'The rollout is ready for Tuesday. Thanks, I will handle the canary verification tonight.'
        }
      ],
      segments,
      { splitSentences: true }
    )
    expect(aligned).toHaveLength(2)
    expect(aligned[0].speaker).toBe('Speaker 1')
    expect(aligned[0].text).toBe('The rollout is ready for Tuesday.')
    expect(aligned[1].speaker).toBe('Speaker 2')
    expect(aligned[1].text).toBe('Thanks, I will handle the canary verification tonight.')
  })
})
