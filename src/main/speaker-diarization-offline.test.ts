import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  DIARIZATION_V2_KILL_SWITCH,
  annotateOverlaps,
  createOfflineSpeakerDiarizer
} from './speaker-diarization-offline'

describe('createOfflineSpeakerDiarizer', () => {
  const pcm = Float32Array.from({ length: 16 }, (_, i) => Math.sin(i * 0.05) * 0.2)

  it('respects the kill switch without loading the native runtime or reading models', async () => {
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

  it('ignores kill-switch values other than 1', async () => {
    const process = vi.fn(() => [])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      env: { [DIARIZATION_V2_KILL_SWITCH]: 'true' },
      fileExists: () => true,
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: true, segments: [] })
  })

  it('returns model-missing for a blank path or a file that is not on disk, then retries', async () => {
    const loadSherpa = vi.fn()
    const noSeg = createOfflineSpeakerDiarizer({
      segmentationModelPath: '',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa
    })
    expect(await noSeg.diarize(pcm)).toEqual({ ok: false, reason: 'model-missing', segments: [] })

    let present = false
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = () => []
      }
    )
    const missingEmb = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => present,
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    expect(await missingEmb.diarize(pcm)).toEqual({ ok: false, reason: 'model-missing', segments: [] })
    present = true
    expect(await missingEmb.diarize(pcm)).toEqual({ ok: true, segments: [] })
    expect(OfflineSpeakerDiarization).toHaveBeenCalledTimes(1)
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('refuses a mismatched checksum before loading the runtime and accepts a case-insensitive match', async () => {
    const loadSherpa = vi.fn()
    const bad = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      segmentationSha256: 'a'.repeat(64),
      fileExists: () => true,
      sha256File: () => 'b'.repeat(64),
      loadSherpa
    })
    expect(await bad.diarize(pcm)).toEqual({ ok: false, reason: 'checksum-mismatch', segments: [] })
    expect(loadSherpa).not.toHaveBeenCalled()

    const process = vi.fn(() => [])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const good = createOfflineSpeakerDiarizer({
      segmentationModelPath: 'C:\\models\\seg.onnx',
      embeddingModelPath: 'C:\\models\\emb.onnx',
      segmentationSha256: 'A'.repeat(64),
      embeddingSha256: 'C'.repeat(64),
      fileExists: (path) => path === 'C:\\models\\seg.onnx' || path === 'C:\\models\\emb.onnx',
      sha256File: (path) => (path.endsWith('seg.onnx') ? 'a'.repeat(64) : 'c'.repeat(64)),
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    expect(await good.diarize(pcm)).toEqual({ ok: true, segments: [] })
    expect(OfflineSpeakerDiarization).toHaveBeenCalledTimes(1)
  })

  it('sorts segments, labels speakers densely by first start, and flags only strict overlaps', async () => {
    const process = vi.fn(() => [
      { start: 3, end: 5, speaker: 7 },
      { start: Number.NaN, end: 1, speaker: 1 },
      { start: 0.1, end: 0.4, speaker: Number.NaN },
      { start: 1, end: 1, speaker: 3 },
      { start: 0.5, end: 2.2, speaker: 4 },
      { start: 1.8, end: 3, speaker: 7 },
      { start: 5, end: 6, speaker: 4 }
    ])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    const first = await diarizer.diarize(pcm)
    const second = await diarizer.diarize(pcm)
    expect(OfflineSpeakerDiarization).toHaveBeenCalledTimes(1)
    expect(first).toEqual({
      ok: true,
      segments: [
        { startSec: 0.5, endSec: 2.2, speaker: 'Speaker 1', overlap: true },
        { startSec: 1.8, endSec: 3, speaker: 'Speaker 2', overlap: true },
        { startSec: 3, endSec: 5, speaker: 'Speaker 2', overlap: false },
        { startSec: 5, endSec: 6, speaker: 'Speaker 1', overlap: false }
      ]
    })
    expect(second.ok).toBe(true)
  })

  it('returns no segments for empty audio and does not load the runtime', async () => {
    const loadSherpa = vi.fn()
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa
    })
    expect(await diarizer.diarize(new Float32Array())).toEqual({ ok: true, segments: [] })
    expect(loadSherpa).not.toHaveBeenCalled()
  })

  it('rejects a non-buffer without disabling a later valid call', async () => {
    const process = vi.fn(() => [])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    const bad = await diarizer.diarize('nope' as unknown as Float32Array)
    expect(bad).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: true, segments: [] })
    expect(process).toHaveBeenCalledTimes(1)
  })

  it('builds the native engine once when two calls overlap', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const process = vi.fn(() => [])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => gate.then(() => true),
      loadSherpa: () => ({ OfflineSpeakerDiarization })
    })
    const pending = Promise.all([diarizer.diarize(pcm), diarizer.diarize(pcm)])
    release()
    expect(await pending).toEqual([
      { ok: true, segments: [] },
      { ok: true, segments: [] }
    ])
    expect(OfflineSpeakerDiarization).toHaveBeenCalledTimes(1)
  })

  it('latches off after a native fault and does not put audio samples in the log', async () => {
    const marker = '0.123456789'
    const samples = Float32Array.from([Number(marker)])
    const logWarn = vi.fn()
    const process = vi.fn(() => {
      throw new Error('onnx native fault')
    })
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa: () => ({ OfflineSpeakerDiarization }),
      logWarn
    })
    expect(await diarizer.diarize(samples)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(await diarizer.diarize(samples)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(process).toHaveBeenCalledTimes(1)
    expect(logWarn).toHaveBeenCalledTimes(1)
    expect(String(logWarn.mock.calls[0]?.[0])).toContain('onnx native fault')
    expect(String(logWarn.mock.calls[0]?.[0])).not.toContain(marker)
  })

  it('retries after a model-file read failure instead of latching the engine', async () => {
    let fail = true
    const process = vi.fn(() => [])
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const logWarn = vi.fn()
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      segmentationSha256: 'ab',
      fileExists: () => true,
      sha256File: () => {
        if (fail) throw new Error('disk busy')
        return 'ab'
      },
      loadSherpa: () => ({ OfflineSpeakerDiarization }),
      logWarn
    })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(logWarn).toHaveBeenCalledWith('[speaker-diarization-offline] model read failed')
    fail = false
    expect(await diarizer.diarize(pcm)).toEqual({ ok: true, segments: [] })
    expect(process).toHaveBeenCalledTimes(1)
  })

  it('latches off when the runtime returns a non-array', async () => {
    const process = vi.fn(() => null)
    const OfflineSpeakerDiarization = vi.fn(
      class {
        process = process
      }
    )
    const logWarn = vi.fn()
    const diarizer = createOfflineSpeakerDiarizer({
      segmentationModelPath: '/models/seg.onnx',
      embeddingModelPath: '/models/emb.onnx',
      fileExists: () => true,
      loadSherpa: () => ({ OfflineSpeakerDiarization }),
      logWarn
    })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(await diarizer.diarize(pcm)).toEqual({ ok: false, reason: 'error', segments: [] })
    expect(process).toHaveBeenCalledTimes(1)
  })
})

describe('annotateOverlaps', () => {
  it('does not flag a shared endpoint or two intervals from the same speaker', () => {
    expect(
      annotateOverlaps([
        { start: 0, end: 1, speaker: 2 },
        { start: 1, end: 2, speaker: 3 },
        { start: 0.2, end: 0.4, speaker: 2 }
      ])
    ).toEqual([
      { startSec: 0, endSec: 1, speaker: 'Speaker 1', overlap: false },
      { startSec: 0.2, endSec: 0.4, speaker: 'Speaker 1', overlap: false },
      { startSec: 1, endSec: 2, speaker: 'Speaker 2', overlap: false }
    ])
  })

  it('sorts, numbers speakers by first appearance, and marks strict intersections', () => {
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
        const seen: string[] = []
        for (const seg of out) if (!seen.includes(seg.speaker)) seen.push(seg.speaker)
        expect(seen).toEqual(seen.map((_, i) => `Speaker ${i + 1}`))
        for (let i = 0; i < out.length; i++) {
          const cur = out[i]
          const expected = out.some(
            (other, j) =>
              j !== i &&
              other.speaker !== cur.speaker &&
              Math.max(cur.startSec, other.startSec) < Math.min(cur.endSec, other.endSec)
          )
          expect(cur.overlap).toBe(expected)
        }
      }),
      { seed: 20261129, numRuns: 80 }
    )
  })
})
