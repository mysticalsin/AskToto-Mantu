import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  computeWer,
  downsample8kMuLaw,
  evaluateScenarios,
  mixOverlap,
  runConversationalEval
} from './stt-conversational-eval.mjs'

const BLOCKED = 'BLOCKED_EXTERNAL: real recorded meetings required for 5% real-meeting WER verification'

describe('stt conversational eval', () => {
  it('downsamples 16 kHz audio to deterministic 8 kHz mu-law samples inside [-1, 1]', () => {
    const pcm = Float32Array.from([0, 0.5, -0.5, 1, -1, 0.25, -0.25, 0.1])
    const out = downsample8kMuLaw(pcm, 16_000)
    expect(out).toBeInstanceOf(Float32Array)
    expect(out.length).toBe(4)
    expect([...out].every((sample) => Number.isFinite(sample) && sample >= -1 && sample <= 1)).toBe(true)
    expect(Array.from(downsample8kMuLaw(pcm, 16_000))).toEqual(Array.from(out))
    expect(Array.from(downsample8kMuLaw(new Float32Array(16), 16_000)).every((sample) => sample === 0)).toBe(true)
    const dirty = downsample8kMuLaw(Float32Array.from([2, -2, Number.NaN, Number.POSITIVE_INFINITY]), 8_000)
    expect(dirty.length).toBe(4)
    expect([...dirty].every((sample) => Number.isFinite(sample) && sample >= -1 && sample <= 1)).toBe(true)
  })

  it('mixes a second speaker at an offset and clamps the sum', () => {
    expect(Array.from(mixOverlap(Float32Array.from([0.5, 0.5, 0.5]), Float32Array.from([0.25, 0.25]), 1))).toEqual([
      0.5, 0.75, 0.75
    ])
    expect(mixOverlap(Float32Array.from([1]), Float32Array.from([1]), 0)[0]).toBe(1)
    expect(mixOverlap(Float32Array.from([-1]), Float32Array.from([-1]), 0)[0]).toBe(-1)
  })

  it('computes word error rate, including empty references', () => {
    expect(computeWer('a b c d', 'a b c d')).toBe(0)
    expect(computeWer('a b c d', 'a b c x')).toBe(0.25)
    expect(computeWer('', '')).toBe(0)
    expect(computeWer('a b', '')).toBe(1)
    expect(computeWer('', 'a')).toBe(1)
  })

  it('passes a ceiling when every bucket is under it and fails when one is not', async () => {
    const scenarios = [
      { id: 'c', bucket: 'clean' as const, reference: 'a b', pcm: Float32Array.from([0.1]) },
      { id: 'k', bucket: 'codec_8k_mulaw' as const, reference: 'a b', pcm: Float32Array.from([0.1]) },
      { id: 'o', bucket: 'overlap' as const, reference: 'a b', pcm: Float32Array.from([0.1]) },
      { id: 's', bucket: 'short_interjection' as const, reference: 'yeah', pcm: Float32Array.from([0.1]) }
    ]
    const mismatched = await evaluateScenarios({ scenarios, transcribe: async () => 'a b', maxWer: 0 })
    expect(mismatched.ok).toBe(false)
    const perfect = await evaluateScenarios({
      scenarios,
      transcribe: async (input: { reference: string }) => input.reference,
      maxWer: 0
    })
    expect(perfect.ok).toBe(true)
    expect(perfect.buckets.clean).toBe(0)
    expect(perfect.buckets.short_interjection).toBe(0)
    const over = await evaluateScenarios({ scenarios, transcribe: async () => 'nope', maxWer: 0.1 })
    expect(over.ok).toBe(false)
    expect(over.buckets.clean).toBeGreaterThan(0.1)
  })

  it('self-test exits cleanly offline and fails a negative ceiling', async () => {
    const ok = await runConversationalEval(['--self-test'])
    expect(ok.code).toBe(0)
    expect(ok.stdout).toContain(BLOCKED)
    expect(ok.stdout).not.toMatch(/https?:\/\//)
    const failed = await runConversationalEval(['--self-test', '--max-wer', '-1'])
    expect(failed.code).toBe(1)
    expect(failed.stdout).toContain(BLOCKED)
    const child = spawnSync(process.execPath, ['scripts/eval/stt-conversational-eval.mjs', '--self-test'], {
      encoding: 'utf8'
    })
    expect(child.status).toBe(0)
    expect(child.stdout).toContain(BLOCKED)
  })
})
