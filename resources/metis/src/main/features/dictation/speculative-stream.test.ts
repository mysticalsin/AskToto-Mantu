import { describe, expect, it, vi } from 'vitest'
import {
  CHUNK_SAMPLES,
  MAX_QUEUE_SAMPLES,
  MIN_SPECULATIVE_SAMPLES,
  SpeculativeStreamCoordinator,
  TAIL_RESERVE_SAMPLES,
  sha256Float32Prefix,
  type SpeculativeDecoder
} from './speculative-stream'

function makeWave(length: number, amplitude = 0.25): Float32Array {
  const pcm = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    pcm[i] = Math.sin(i * 0.05) * amplitude
  }
  return pcm
}

describe('SpeculativeStreamCoordinator (C1)', () => {
  it('streams chunks behind the 500ms tail reserve, verifies SHA-256, and decodes only the suffix', async () => {
    const prefixChunks: Float32Array[] = []
    let tailSeen: Float32Array | null = null
    const decoder: SpeculativeDecoder = {
      decodePrefixChunk: (chunk) => {
        prefixChunks.push(new Float32Array(chunk))
      },
      decodeTailAndFinalize: (tail) => {
        tailSeen = new Float32Array(tail)
        return 'hello from speculative stream'
      }
    }
    const coord = new SpeculativeStreamCoordinator({ decoder })
    const fullPcm = makeWave(28_000)

    // Feed in realistic 2048-sample frames
    for (let offset = 0; offset < fullPcm.length; offset += 2_048) {
      expect(coord.push(fullPcm.subarray(offset, Math.min(fullPcm.length, offset + 2_048)))).toBe(true)
    }
    await coord.pump()

    // With 28,000 samples and 8,000 tail reserve, 20,000 samples are eligible -> 2 chunks of 8,960 = 17,920
    expect(prefixChunks.length).toBe(2)
    expect(coord.streamedSampleCount).toBe(CHUNK_SAMPLES * 2)
    expect(coord.queuedSamples).toBeGreaterThanOrEqual(TAIL_RESERVE_SAMPLES)

    const result = await coord.finish(fullPcm)
    expect(result).toEqual({
      mode: 'speculative',
      text: 'hello from speculative stream',
      suffixSamples: fullPcm.length - CHUNK_SAMPLES * 2,
      streamedSamples: CHUNK_SAMPLES * 2,
      prefixSha256: sha256Float32Prefix(fullPcm.subarray(0, CHUNK_SAMPLES * 2))
    })
    expect(tailSeen).not.toBeNull()
    expect(tailSeen!.length).toBe(fullPcm.length - CHUNK_SAMPLES * 2)
  })

  it('fails closed with hash-mismatch when finalized PCM differs by even one sample', async () => {
    const decodeTailAndFinalize = vi.fn(async () => 'should not be called')
    const coord = new SpeculativeStreamCoordinator({
      decoder: { decodePrefixChunk: () => undefined, decodeTailAndFinalize }
    })
    const fullPcm = makeWave(20_000)
    coord.push(fullPcm)
    await coord.pump()
    expect(coord.streamedSampleCount).toBe(CHUNK_SAMPLES)

    const mutated = new Float32Array(fullPcm)
    mutated[123] = (mutated[123] as number) + 0.001
    const result = await coord.finish(mutated)
    expect(result).toEqual({ mode: 'batch-fallback', reason: 'hash-mismatch' })
    expect(decodeTailAndFinalize).not.toHaveBeenCalled()
  })

  it('fails closed on ring queue overflow (> 64,000 samples) and drops queue', async () => {
    const coord = new SpeculativeStreamCoordinator({
      decoder: {
        decodePrefixChunk: () => undefined,
        decodeTailAndFinalize: () => 'unused'
      },
      autoPump: false
    })
    const chunk = makeWave(40_000)
    expect(coord.push(chunk)).toBe(true)
    expect(coord.overflowed).toBe(false)
    expect(coord.push(chunk)).toBe(false)
    expect(coord.overflowed).toBe(true)
    expect(coord.queuedSamples).toBe(0)

    const result = await coord.finish(makeWave(MAX_QUEUE_SAMPLES))
    expect(result).toEqual({ mode: 'batch-fallback', reason: 'queue-overflow' })
  })

  it('fails closed when clip is shorter than 1s (16,000 samples) or has non-finite / clipping peak', async () => {
    const coordShort = new SpeculativeStreamCoordinator({
      decoder: { decodePrefixChunk: () => undefined, decodeTailAndFinalize: () => 'unused' },
      chunkSamples: 4_000,
      tailReserveSamples: 2_000
    })
    const shortPcm = makeWave(MIN_SPECULATIVE_SAMPLES - 1)
    coordShort.push(shortPcm)
    await coordShort.pump()
    expect(await coordShort.finish(shortPcm)).toEqual({ mode: 'batch-fallback', reason: 'too-short' })

    const coordNan = new SpeculativeStreamCoordinator({
      decoder: { decodePrefixChunk: () => undefined, decodeTailAndFinalize: () => 'unused' }
    })
    const badPcm = makeWave(20_000)
    badPcm[19_500] = Number.NaN
    coordNan.push(badPcm)
    await coordNan.pump()
    expect(await coordNan.finish(badPcm)).toEqual({ mode: 'batch-fallback', reason: 'invalid-pcm-peak' })

    const coordSpike = new SpeculativeStreamCoordinator({
      decoder: { decodePrefixChunk: () => undefined, decodeTailAndFinalize: () => 'unused' }
    })
    const spikePcm = makeWave(20_000)
    spikePcm[19_900] = 5.0
    coordSpike.push(spikePcm)
    await coordSpike.pump()
    expect(await coordSpike.finish(spikePcm)).toEqual({ mode: 'batch-fallback', reason: 'invalid-pcm-peak' })
  })

  it('fails closed when prefix decoder throws and resets cleanly for the next turn', async () => {
    const coord = new SpeculativeStreamCoordinator({
      decoder: {
        decodePrefixChunk: () => {
          throw new Error('decode boom')
        },
        decodeTailAndFinalize: () => 'unused'
      }
    })
    const pcm = makeWave(20_000)
    coord.push(pcm)
    await coord.pump()
    expect(await coord.finish(pcm)).toEqual({ mode: 'batch-fallback', reason: 'decoder-error' })

    coord.attachDecoder({
      decodePrefixChunk: () => undefined,
      decodeTailAndFinalize: () => 'recovered turn'
    })
    coord.reset()
    expect(coord.overflowed).toBe(false)
    expect(coord.streamedSampleCount).toBe(0)
    coord.push(pcm)
    await coord.pump()
    const next = await coord.finish(pcm)
    expect(next.mode).toBe('speculative')
    if (next.mode === 'speculative') {
      expect(next.text).toBe('recovered turn')
    }
  })

  it('fences stale in-flight drains across reset() and clamps undersized maxQueueSamples', async () => {
    let releaseFirst!: () => void
    const firstDrainStarted = new Promise<void>((r) => {
      releaseFirst = r
    })
    let finishFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      finishFirst = r
    })
    let calls = 0
    const coord = new SpeculativeStreamCoordinator({
      maxQueueSamples: 100, // deliberately smaller than chunkSamples + tailReserveSamples
      chunkSamples: 4_000,
      tailReserveSamples: 2_000,
      decoder: {
        decodePrefixChunk: async () => {
          calls += 1
          if (calls === 1) {
            releaseFirst()
            await firstGate
            throw new Error('stale turn failed after reset')
          }
        },
        decodeTailAndFinalize: () => 'new turn ok'
      }
    })

    // maxQueueSamples is clamped to chunkSamples + tailReserveSamples = 6_000, so a 6_000-sample push succeeds and drains
    expect(coord.push(makeWave(6_000))).toBe(true)
    await firstDrainStarted

    // Reset increments epoch; new turn pushes clean audio in chunks that fit the clamped queue
    coord.reset()
    const newPcm = makeWave(20_000)
    expect(coord.push(newPcm.subarray(0, 6_000))).toBe(true)

    // Let the stale drain throw now: it must NOT mark the new turn as failed or wipe its ring
    finishFirst()
    await Promise.resolve()
    await Promise.resolve()

    await coord.pump()
    for (let offset = 6_000; offset < newPcm.length; offset += 4_000) {
      expect(coord.push(newPcm.subarray(offset, Math.min(newPcm.length, offset + 4_000)))).toBe(true)
      await coord.pump()
    }
    const res = await coord.finish(newPcm)
    expect(res.mode).toBe('speculative')
    if (res.mode === 'speculative') {
      expect(res.text).toBe('new turn ok')
    }
    coord.dispose()
  })
})
