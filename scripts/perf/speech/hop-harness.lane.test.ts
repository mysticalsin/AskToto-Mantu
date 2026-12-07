import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DICTATION_CLIP_NAMES,
  dictationMeasurePlan,
  makeDictation,
  requireDictationFixtures
} from './dictation-measure'

const RATE = 16_000

function modelFiles(dir: string) {
  return {
    encoder: join(dir, 'encoder.int8.onnx'),
    decoder: join(dir, 'decoder.int8.onnx'),
    joiner: join(dir, 'joiner.int8.onnx'),
    tokens: join(dir, 'tokens.txt')
  }
}

describe('dictation measure lane', () => {
  it('posts the queued live window in the same turn as priority dictation', async () => {
    const calls: Array<{ body: Record<string, unknown>; resolve: (row: Record<string, unknown>) => void }> = []
    let batch = 0
    let open = false
    const batches: number[] = []
    const port = {
      request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
        if (!open) {
          open = true
          batch += 1
          queueMicrotask(() => (open = false))
        }
        batches.push(batch)
        return new Promise((resolve) => calls.push({ body, resolve }))
      }
    }
    const run = makeDictation(port, modelFiles('/unused'), new Float32Array(RATE * 3), false)
    const pending = run(30, true, true)
    const started = Date.now()
    while (calls.length < 2) {
      if (Date.now() - started > 2000) throw new Error('expected live and dictation posts in one turn')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(batches).toEqual([1, 1])
    expect(calls[0]?.body.priority).toBeUndefined()
    expect(calls[1]?.body.priority).toBe('dictation')
    expect((calls[0]?.body.pcm as ArrayBuffer).byteLength).toBe(RATE * 2 * 4)
    expect((calls[1]?.body.pcm as ArrayBuffer).byteLength).toBeGreaterThan(RATE * 2 * 4)
    calls[1]?.resolve({ type: 'result', text: 'kept' })
    const timing = await pending
    expect(timing.text).toBe('kept')
    let settled = false
    void timing.live?.then(() => {
      settled = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)
    calls[0]?.resolve({ type: 'result', text: 'window' })
    await timing.live
    const alone = run(30, true, false)
    while (calls.length < 3) {
      if (Date.now() - started > 4000) throw new Error('expected the alone dictation post')
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(calls[2]?.body.priority).toBe('dictation')
    expect(batches[2]).toBe(2)
    calls[2]?.resolve({ type: 'result', text: 'alone' })
    const second = await alone
    expect(second.live).toBeNull()
    expect(second.text).toBe('alone')
  })

  it('places every warm clip before the first cold recognizer', () => {
    const repeats = 5
    const plan = dictationMeasurePlan(repeats)
    const warm = plan.filter((cell) => cell.thermal === 'warm')
    const cold = plan.filter((cell) => cell.thermal === 'cold')
    expect(warm).toHaveLength(DICTATION_CLIP_NAMES.length * 2 * repeats)
    expect(plan.slice(0, warm.length)).toEqual(warm)
    expect(plan.slice(warm.length)).toEqual(cold)
    const warmClips = DICTATION_CLIP_NAMES.flatMap((clip) => Array.from({ length: 2 * repeats }, () => clip))
    expect(warm.map((cell) => cell.clip)).toEqual(warmClips)
    for (const clip of DICTATION_CLIP_NAMES) {
      const cells = warm.filter((cell) => cell.clip === clip)
      expect(cells.slice(0, repeats).every((cell) => cell.concurrent === false)).toBe(true)
      expect(cells.slice(repeats).every((cell) => cell.concurrent === true)).toBe(true)
      expect(cells.slice(0, repeats).map((cell) => cell.repeat)).toEqual([1, 2, 3, 4, 5])
      expect(cells.slice(repeats).map((cell) => cell.repeat)).toEqual([1, 2, 3, 4, 5])
    }
    expect(cold[0]).toEqual({
      thermal: 'cold',
      clip: 'dictation-2s.wav',
      concurrent: false,
      repeat: 1
    })
  })

  it('rejects a missing fixture and ignores a repeat count that is not a positive integer', () => {
    expect(() => requireDictationFixtures(['dictation-2s.wav'])).toThrow('missing fixture dictation-5s.wav')
    expect(() => requireDictationFixtures([])).toThrow('missing fixture dictation-2s.wav')
    expect(() => requireDictationFixtures(['dictation-2s.wav', 'dictation-12s.wav'])).toThrow(
      'missing fixture dictation-5s.wav'
    )
    expect(() => requireDictationFixtures([...DICTATION_CLIP_NAMES, 'extra.wav'])).not.toThrow()
    expect(dictationMeasurePlan(0)).toEqual([])
    expect(dictationMeasurePlan(-2)).toEqual([])
    expect(dictationMeasurePlan(Number.NaN)).toEqual([])
    expect(dictationMeasurePlan(Number.POSITIVE_INFINITY)).toEqual([])
    expect(dictationMeasurePlan(1.8)).toHaveLength(DICTATION_CLIP_NAMES.length * 2 * 2)
  })
})
