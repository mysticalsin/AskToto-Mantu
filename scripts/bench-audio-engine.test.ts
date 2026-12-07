import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { isSpeechLikeWindow } from '../src/shared/vad'
import {
  BENCH_SAMPLE_RATE,
  buildStandardFixtures,
  computeCer,
  computeWer,
  normalizeEvalText,
  renderBenchMarkdown,
  summarizeBenchMetrics
} from './lib/audio-bench-metrics.mjs'

const SEED = 20261129

describe('WER and CER evaluation helpers', () => {
  it('normalizes casing and punctuation and handles empty strings without NaN', () => {
    expect(normalizeEvalText('  Please, confirm: the BUDGET!  ')).toBe('please confirm the budget')
    expect(computeWer('Please, confirm the budget!', 'please confirm the budget')).toBe(0)
    expect(computeCer('Marie-Claire!', 'marie claire')).toBe(0)
    expect(computeWer('', '')).toBe(0)
    expect(computeCer('', '')).toBe(0)
    expect(computeWer('', 'unexpected words')).toBe(1)
    expect(computeCer('', 'abc')).toBe(1)
    expect(computeWer('expected words', '')).toBe(1)
    expect(computeCer('abc', '')).toBe(1)
  })

  it('scores substitutions, insertions, and deletions accurately', () => {
    expect(computeWer('one two three four', 'one two five four')).toBeCloseTo(0.25, 6)
    expect(computeWer('one two', 'one two three')).toBeCloseTo(0.5, 6)
    expect(computeWer('one two three', 'one three')).toBeCloseTo(1 / 3, 6)
    expect(computeCer('cat', 'cut')).toBeCloseTo(1 / 3, 6)
    expect(computeCer('abcd', 'abxcd')).toBeCloseTo(0.25, 6)
  })

  it('satisfies non-negativity, identity, and edit-distance triangle inequality across 300 runs', () => {
    const words = ['alpha', 'bravo', 'charlie', 'mantu', 'budget', 'three', 'friday', '']
    const phraseArb = fc.array(fc.constantFrom(...words), { minLength: 0, maxLength: 8 }).map((arr) => arr.join(' '))

    fc.assert(
      fc.property(phraseArb, phraseArb, phraseArb, (a, b, c) => {
        const werAB = computeWer(a, b)
        const cerAB = computeCer(a, b)
        expect(Number.isFinite(werAB)).toBe(true)
        expect(Number.isFinite(cerAB)).toBe(true)
        expect(werAB).toBeGreaterThanOrEqual(0)
        expect(cerAB).toBeGreaterThanOrEqual(0)
        expect(computeWer(a, a)).toBe(0)
        expect(computeCer(a, a)).toBe(0)

        const lenA = normalizeEvalText(a).split(/\s+/).filter(Boolean).length
        const lenB = normalizeEvalText(b).split(/\s+/).filter(Boolean).length
        if (lenA > 0 && lenB > 0) {
          const dAC = computeWer(a, c) * lenA
          const dAB = werAB * lenA
          const dBC = computeWer(b, c) * lenB
          expect(dAC).toBeLessThanOrEqual(dAB + dBC + 1e-9)
        }
      }),
      { seed: SEED, numRuns: 300 }
    )
  })
})

describe('summarizeBenchMetrics and Markdown rendering', () => {
  it('computes p50, p95, mean, RTF, noise rejection, and short-speech recall without NaN', () => {
    const samples = [
      {
        fixtureId: 'pure-silence-3s',
        kind: 'noise',
        audioSec: 3,
        elapsedMs: 1.0,
        frames: 94,
        detectedSpeech: false,
        expectedSpeech: false,
        segments: 0
      },
      {
        fixtureId: 'boosted-hum-bed-6s',
        kind: 'noise',
        audioSec: 6,
        elapsedMs: 3.0,
        frames: 188,
        detectedSpeech: true,
        expectedSpeech: false,
        segments: 1
      },
      {
        fixtureId: 'short-utterance-0.6s',
        kind: 'speech',
        audioSec: 0.6,
        elapsedMs: 2.0,
        frames: 19,
        detectedSpeech: true,
        expectedSpeech: true,
        segments: 1
      },
      {
        fixtureId: 'two-speaker-overlap-4s',
        kind: 'two-speaker',
        audioSec: 4,
        elapsedMs: 4.0,
        frames: 125,
        detectedSpeech: true,
        expectedSpeech: true,
        segments: 2
      }
    ]
    const summary = summarizeBenchMetrics('rms-vad', samples)
    expect(summary.status).toBe('MEASURED')
    expect(summary.meanMs).toBeCloseTo(2.5, 6)
    expect(summary.p50Ms).toBeCloseTo(2.5, 6)
    expect(summary.p95Ms).toBeCloseTo(4.0, 6)
    expect(summary.msPerFrame).toBeCloseTo(10 / 426, 6)
    expect(summary.rtf).toBeCloseTo(0.01 / 13.6, 6)
    expect(summary.noiseRejectionRate).toBeCloseTo(0.5, 6)
    expect(summary.shortSpeechRecall).toBeCloseTo(1.0, 6)
    expect(summary.speechRecall).toBeCloseTo(1.0, 6)
    expect(summary.asr.status).toBe('NOT_MEASURED')
    expect(summary.asr.wer).toBeNull()

    const unmeasured = summarizeBenchMetrics('silero-vad-v5', [], { measured: false })
    expect(unmeasured.status).toBe('NOT_MEASURED')
    expect(unmeasured.meanMs).toBeNull()
    expect(unmeasured.rtf).toBeNull()
    expect(unmeasured.noiseRejectionRate).toBeNull()

    const md = renderBenchMarkdown({
      generatedAt: '2026-11-30T00:00:00Z',
      peakRssMb: 128.4,
      engines: [summary, unmeasured],
      fixtures: []
    })
    expect(md).toContain('MEASURED')
    expect(md).toContain('NOT_MEASURED')
    expect(md).not.toContain('NaN')
    expect(md).not.toContain('Infinity')
  })
})

describe('buildStandardFixtures deterministic 16 kHz generator', () => {
  it('builds repeatable silence, noise, 3x hum, 0.6s utterance, and two-speaker overlap fixtures', () => {
    const first = buildStandardFixtures(20261130)
    const second = buildStandardFixtures(20261130)
    expect(first.map((f) => f.id)).toEqual([
      'pure-silence-3s',
      'steady-noise-bed-3s',
      'boosted-hum-bed-6s',
      'short-utterance-0.6s',
      'two-speaker-overlap-4s'
    ])
    for (let i = 0; i < first.length; i += 1) {
      expect(first[i].sampleRate).toBe(BENCH_SAMPLE_RATE)
      expect(first[i].samples).toBeInstanceOf(Float32Array)
      expect(Array.from(first[i].samples.subarray(0, 64))).toEqual(Array.from(second[i].samples.subarray(0, 64)))
    }

    const silence = first[0]
    expect(silence.durationSec).toBe(3)
    expect(silence.samples.length).toBe(48_000)
    expect(silence.expectedSpeech).toBe(false)
    expect(silence.samples.every((v) => v === 0)).toBe(true)

    const noise = first[1]
    expect(noise.durationSec).toBe(3)
    expect(noise.samples.length).toBe(48_000)
    expect(noise.expectedSpeech).toBe(false)
    expect(isSpeechLikeWindow(noise.samples, noise.samples.length)).toBe(false)

    const hum = first[2]
    expect(hum.durationSec).toBe(6)
    expect(hum.samples.length).toBe(96_000)
    expect(hum.expectedSpeech).toBe(false)
    expect(isSpeechLikeWindow(hum.samples, hum.samples.length)).toBe(false)

    const shortBurst = first[3]
    expect(shortBurst.durationSec).toBe(0.6)
    expect(shortBurst.samples.length).toBe(9_600)
    expect(shortBurst.expectedSpeech).toBe(true)
    expect(isSpeechLikeWindow(shortBurst.samples, shortBurst.samples.length)).toBe(true)

    const twoSpeaker = first[4]
    expect(twoSpeaker.expectedSpeech).toBe(true)
    const intervals = twoSpeaker.speakerIntervals ?? []
    expect(new Set(intervals.map((s) => s.speaker)).size).toBeGreaterThanOrEqual(2)
    const hasOverlap = intervals.some((a, i) =>
      intervals.some(
        (b, j) => i !== j && a.speaker !== b.speaker && Math.max(a.startSec, b.startSec) < Math.min(a.endSec, b.endSec)
      )
    )
    expect(hasOverlap).toBe(true)
  })
})
