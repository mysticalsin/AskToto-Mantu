import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  DIARIZATION_V2_KILL_SWITCH,
  annotateOverlaps,
  createOfflineSpeakerDiarizer
} from './speaker-diarization-offline'

describe('createOfflineSpeakerDiarizer', () => {
  const pcm = Float32Array.from({ length: 16_000 }, (_, i) => Math.sin(i * 0.05) * 0.2)

  it('respects METIS_DIARIZATION_V2_OFF=1 kill switch without loading sherpa', async () => {
    expect(DIARIZATION_V2_KILL_SWITCH).toBe('METIS_DIARIZATION_V2_OFF')
    const loadSherpa = vi.fn()
    const fileExists = vi.fn(() => true)
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      env: { [DIARIZATION_V2_KILL_SWITCH]: '1' },
      fileExists,
      loadSherpa
    })
    const result = await diarizer.diarize(pcm)
    expect(result).toEqual({ ok: false, reason: 'kill-switch', segments: [] })
    expect(loadSherpa).not.toHaveBeenCalled()
    expect(fileExists).not.toHaveBeenCalled()
  })

  it('returns model-missing when segmentation or embedding model paths are absent or missing on disk', async () => {
    const loadSherpa = vi.fn()
    const noSeg = createOfflineSpeakerDiarizer({
      segmentationModelPath: '',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa
    })
    expect(await noSeg.diarize(pcm)).toEqual({ ok: false, reason: 'model-missing', segments: [] })

    const missingEmb = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: (p) => p === '/models/seg.onnx',
      loadSherpa
    })
    expect(await missingEmb.diarize(pcm)).toEqual({ ok: false, reason: 'model-missing', segments: [] })
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('refuses mismatched model SHA-256 checksums before loading sherpa', async () => {
    const loadSherpa = vi.fn()
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      segmentationSha256: 'a'.repeat(64),
      fileExists: () => true,
      sha256File: () => 'b'.repeat(64),
      loadSherpa
    })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'checksum-mismatch', segments: [] })
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('produces sorted, dense 1-based speaker labels and flags intersecting speaker intervals', async () => {
    const process = vi.fn(() => [
      { start: 3.0, end: 5.0, speaker: 7 },
      { start: 0.5, end: 2.2, speaker: 4 },
      { start: 1.8, end: 3.0, speaker: 7 }
    ])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const loadSherpa = vi.fn(() => ({ OfflineSpeakerDiarization }))
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      segmentationSha256: 'A'.repeat(64),
      embeddingSha256: 'c'.repeat(64),
      fileExists: () => true,
      sha256File: (p) => (p.endsWith('seg.onnx') ? 'a'.repeat(64) : 'c'.repeat(64)),
      loadSherpa
    })

    const first = await diarizer.diarize(pcm)
    const second = await diarizer.diarize(pcm)
    expect(OfflineSpeakerDiarization).toHaveBeenCalledTimes(1)
    expect(first).toEqual({
      ok: true,
      segments: [
        { startSec: 0.5, endSec: 2.2, speaker: 'Speaker 1', overlap: true },
        { startSec: 1.8, endSec: 3.0, speaker: 'Speaker 2', overlap: true },
        { startSec: 3.0, endSec: 5.0, speaker: 'Speaker 2', overlap: false }
      ]
    })
    expect(second.ok).toBe(true)
  })

  it('latches disabled on native exception and returns reason: error without crashing', async () => {
    const logWarn = vi.fn()
    const process = vi.fn(() => {
      throw new Error('onnx native fault')
    })
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const loadSherpa = vi.fn(() => ({ OfflineSpeakerDiarization }))
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa,
      logWarn
    })

    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(process).toHaveBeenCalledTimes(1)
    expect(logWarn).toHaveBeenCalledTimes(1)
  })
})

describe('annotateOverlaps invariants', () => {
  it('sorts by startSec, assigns dense 1-based Speaker labels, and marks exact strict-intersection overlaps', () => {
    const rawSegArb = fc
      .tuple(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 1, max: 120 }), fc.integer({ min: 0, max: 9 }))
      .map(([startTicks, durTicks, speaker]) => ({
        start: startTicks / 10,
        end: (startTicks + durTicks) / 10,
        speaker
      }))

    fc.assert(
      fc.property(fc.array(rawSegArb, { minLength: 0, maxLength: 30 }), (rawSegments) => {
        const out = annotateOverlaps(rawSegments)
        expect(out).toHaveLength(rawSegments.length)

        for (let i = 1; i < out.length; i++) {
          expect(out[i].startSec).toBeGreaterThanOrEqual(out[i - 1].startSec)
        }

        const seenLabels: string[] = []
        for (const seg of out) {
          if (!seenLabels.includes(seg.speaker)) seenLabels.push(seg.speaker)
        }
        expect(seenLabels).toEqual(Array.from({ length: seenLabels.length }, (_, i) => `Speaker ${i + 1}`))

        for (let i = 0; i < out.length; i++) {
          const cur = out[i]
          const expectedOverlap = out.some(
            (other, j) =>
              j !== i &&
              other.speaker !== cur.speaker &&
              Math.max(cur.startSec, other.startSec) < Math.min(cur.endSec, other.endSec)
          )
          expect(cur.overlap).toBe(expectedOverlap)
        }
      }),
      { seed: 20261129, numRuns: 300 }
    )
  })
})
