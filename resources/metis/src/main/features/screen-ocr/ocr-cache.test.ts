import { describe, expect, it, vi } from 'vitest'
import { createOcrReadCache, ocrFrameKey } from './ocr-cache'

describe('ocr read cache', () => {
  it('runs the helper once for the same frame, including two callers at once', async () => {
    const cache = createOcrReadCache<string>()
    let calls = 0
    const run = vi.fn(async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 5))
      return 'hello'
    })
    const image = 'frame-a'
    const [a, b] = await Promise.all([cache.read(image, run), cache.read(image, run)])
    expect(a).toBe('hello')
    expect(b).toBe('hello')
    expect(calls).toBe(1)
    expect(await cache.read(image, run)).toBe('hello')
    expect(calls).toBe(1)
  })

  it('does not keep a failed read', async () => {
    const cache = createOcrReadCache<string>()
    const run = vi.fn(async () => null)
    expect(await cache.read('frame', run)).toBeNull()
    expect(await cache.read('frame', run)).toBeNull()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('treats a different frame as a different read', () => {
    const a = 'a'.repeat(80)
    const b = 'b'.repeat(80)
    expect(ocrFrameKey(a)).not.toBe(ocrFrameKey(b))
  })
})