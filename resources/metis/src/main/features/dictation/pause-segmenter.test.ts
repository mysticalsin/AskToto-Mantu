import { describe, expect, it } from 'vitest'
import {
  VAD_SAMPLE_RATE,
  analyzePreAsrSpeechGate,
  annotateShortPauses,
  applyPauseSegmentation,
  shouldRecoverMissingSegments,
  type WordTiming
} from './pause-segmenter'

function buildToneBursts(
  durationSec: number,
  bursts: Array<[number, number, number]>,
  noiseAmp = 0.002
): Float32Array {
  const total = Math.round(durationSec * VAD_SAMPLE_RATE)
  const pcm = new Float32Array(total)
  for (let i = 0; i < total; i += 1) {
    // Deterministic low-amplitude pseudo-noise floor
    pcm[i] = Math.sin(i * 1.73) * noiseAmp
  }
  for (const [startSec, endSec, amp] of bursts) {
    const start = Math.max(0, Math.round(startSec * VAD_SAMPLE_RATE))
    const end = Math.min(total, Math.round(endSec * VAD_SAMPLE_RATE))
    for (let i = start; i < end; i += 1) {
      pcm[i] = (pcm[i] as number) + Math.sin(i * 0.12) * amp
    }
  }
  return pcm
}

describe('pause-segmenter (C3)', () => {
  it('inserts periods at >= 0.6s and paragraphs at >= 1.6s for unpunctuated text', () => {
    const timings: WordTiming[] = [
      { word: 'first', start: 0.0, end: 0.3 },
      { word: 'line', start: 0.35, end: 0.6 },
      { word: 'second', start: 1.3, end: 1.6 },
      { word: 'line', start: 1.65, end: 1.9 },
      { word: 'next', start: 3.7, end: 4.0 },
      { word: 'paragraph', start: 4.05, end: 4.5 }
    ]
    const out = applyPauseSegmentation('first line second line next paragraph', timings)
    expect(out).toBe('first line. Second line.\n\nNext paragraph')
  })

  it('enforces the model-punctuated veto: never invents periods, only upgrades existing sentence endings at >= 1.6s', () => {
    const timings: WordTiming[] = [
      { word: 'hello', start: 0.0, end: 0.3 },
      { word: 'team', start: 1.1, end: 1.4 },
      { word: 'we', start: 3.2, end: 3.4 },
      { word: 'ship', start: 3.5, end: 3.8 },
      { word: 'tomorrow', start: 3.9, end: 4.3 },
      { word: 'next', start: 6.1, end: 6.4 },
      { word: 'item', start: 6.5, end: 6.8 }
    ]
    // Comma is at gap 0.8s (must NOT invent period); "team," is at gap 1.8s (comma is not .!?, so no \n\n);
    // "tomorrow." ends with "." at gap 1.8s (MUST upgrade to \n\n).
    const out = applyPauseSegmentation('Hello team, we ship tomorrow. Next item', timings)
    expect(out).toBe('Hello team, we ship tomorrow.\n\nNext item')
  })

  it('aborts cleanly on any word-to-token alignment mismatch', () => {
    const timings: WordTiming[] = [
      { word: 'hello', start: 0.0, end: 0.3 },
      { word: 'mars', start: 2.5, end: 2.9 }
    ]
    expect(applyPauseSegmentation('hello world', timings)).toBe('hello world')
    expect(applyPauseSegmentation('hello world extra', timings)).toBe('hello world extra')
    expect(annotateShortPauses('hello world', timings)).toBe('hello world')
  })

  it('annotates short pauses >= 0.35s with <pause> markup', () => {
    const timings: WordTiming[] = [
      { word: 'one', start: 0.0, end: 0.2 },
      { word: 'two', start: 0.3, end: 0.5 },
      { word: 'three', start: 0.9, end: 1.1 },
      { word: 'four', start: 1.5, end: 1.8 }
    ]
    expect(annotateShortPauses('one two three four', timings)).toBe('one two <pause> three <pause> four')
  })

  it('detects voiced segments with pre-ASR energy VAD and rejects silence', () => {
    const silence = new Float32Array(VAD_SAMPLE_RATE * 2)
    const silentRes = analyzePreAsrSpeechGate(silence)
    expect(silentRes.hasSpeech).toBe(false)
    expect(silentRes.segments).toHaveLength(0)

    const twoBursts = buildToneBursts(
      6.0,
      [
        [0.5, 1.5, 0.2],
        [3.0, 4.2, 0.22]
      ],
      0.002
    )
    const res = analyzePreAsrSpeechGate(twoBursts)
    expect(res.hasSpeech).toBe(true)
    expect(res.segments.length).toBe(2)
    expect(res.segments[0]!.startSec).toBeCloseTo(0.5, 1)
    expect(res.segments[1]!.startSec).toBeCloseTo(3.0, 1)
  })

  it('triggers missing-segment recovery only on truncated multi-segment clips >= 5.0s', () => {
    const twoSegs = [
      { startSec: 0.4, endSec: 1.6, startSample: 6400, endSample: 25600 },
      { startSec: 3.0, endSec: 4.5, startSample: 48000, endSample: 72000 }
    ]
    // Too short (< 5s)
    expect(shouldRecoverMissingSegments({ durationSec: 4.9, wordCount: 1, vadSegments: twoSegs })).toBe(false)
    // Single segment
    expect(shouldRecoverMissingSegments({ durationSec: 8.0, wordCount: 1, vadSegments: [twoSegs[0]!] })).toBe(false)
    // Truncated: wordCount <= 2
    expect(shouldRecoverMissingSegments({ durationSec: 6.0, wordCount: 2, vadSegments: twoSegs })).toBe(true)
    // Truncated: wordsPerSec < 0.9 (5 words / 8s = 0.625)
    expect(shouldRecoverMissingSegments({ durationSec: 8.0, wordCount: 5, vadSegments: twoSegs })).toBe(true)
    // Truncated: wordCount <= segmentCount + 2 (4 <= 2 + 2)
    expect(shouldRecoverMissingSegments({ durationSec: 5.0, wordCount: 4, vadSegments: twoSegs })).toBe(true)
    // Healthy decode: 12 words in 6s across 2 segments (2.0 wps, > 4)
    expect(shouldRecoverMissingSegments({ durationSec: 6.0, wordCount: 12, vadSegments: twoSegs })).toBe(false)
  })
})
