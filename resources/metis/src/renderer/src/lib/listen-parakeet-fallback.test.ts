import { describe, expect, it, vi } from 'vitest'
import {
  resetParakeetWindowFallbackSession,
  transcribeParakeetWindowWithFallback,
  whisperWindowTranscriber
} from './listen-parakeet-fallback'

describe('transcribeParakeetWindowWithFallback', () => {
  it('sends only the failed window to Whisper and tries Parakeet first on the next window', async () => {
    resetParakeetWindowFallbackSession()
    const pcm1 = Float32Array.from([1, 2, 3])
    const pcm2 = Float32Array.from([4, 5, 6])
    let calls = 0
    const parakeet = vi.fn(async () => {
      calls += 1
      if (calls <= 2) throw new Error('parakeet down')
      return { text: 'parakeet ok', name: 'Ada' }
    })
    const whisper = vi.fn(async (pcm: Float32Array) => ({ text: `whisper ${pcm[0]}` }))

    const first = await transcribeParakeetWindowWithFallback({
      pcm: pcm1,
      transcribeParakeet: parakeet,
      transcribeWhisper: whisper,
      timeoutMs: 30
    })
    expect(first).toMatchObject({ ok: true, engine: 'whisper-window-fallback', text: 'whisper 1' })
    expect(whisper).toHaveBeenCalledTimes(1)
    expect(whisper.mock.calls[0][0]).toBe(pcm1)
    expect(parakeet).toHaveBeenCalledTimes(2)

    const second = await transcribeParakeetWindowWithFallback({
      pcm: pcm2,
      transcribeParakeet: parakeet,
      transcribeWhisper: whisper,
      timeoutMs: 30
    })
    expect(second).toMatchObject({ ok: true, engine: 'parakeet', text: 'parakeet ok' })
    expect(second.value).toEqual({ text: 'parakeet ok', name: 'Ada' })
    expect(parakeet).toHaveBeenCalledTimes(3)
    expect(whisper).toHaveBeenCalledTimes(1)
    expect(whisper.mock.calls.some((call) => call[0] === pcm2)).toBe(false)
  })

  it('returns an empty result when Whisper is missing or also fails, without throwing', async () => {
    resetParakeetWindowFallbackSession()
    const parakeet = vi.fn(async () => {
      throw new Error('parakeet down')
    })
    const missing = await transcribeParakeetWindowWithFallback({
      pcm: Float32Array.from([1]),
      transcribeParakeet: parakeet,
      transcribeWhisper: null,
      timeoutMs: 20
    })
    expect(missing.ok).toBe(false)
    expect(missing.text).toBe('')

    const exploding = vi.fn(async () => {
      throw new Error('whisper down')
    })
    const failed = await transcribeParakeetWindowWithFallback({
      pcm: Float32Array.from([1]),
      transcribeParakeet: parakeet,
      transcribeWhisper: exploding,
      timeoutMs: 20
    })
    expect(failed.ok).toBe(false)
    expect(failed.text).toBe('')
    expect(exploding).toHaveBeenCalledTimes(1)
  })

  it('stops consecutive Whisper fallbacks once the safety cap is reached', async () => {
    resetParakeetWindowFallbackSession()
    const parakeet = vi.fn(async () => {
      throw new Error('parakeet down')
    })
    const whisper = vi.fn(async () => ({ text: 'fallback' }))
    const pcm = Float32Array.from([9])
    const first = await transcribeParakeetWindowWithFallback({
      pcm,
      transcribeParakeet: parakeet,
      transcribeWhisper: whisper,
      timeoutMs: 20,
      maxConsecutive: 1
    })
    expect(first.ok).toBe(true)
    const second = await transcribeParakeetWindowWithFallback({
      pcm,
      transcribeParakeet: parakeet,
      transcribeWhisper: whisper,
      timeoutMs: 20,
      maxConsecutive: 1
    })
    expect(second.ok).toBe(false)
    expect(second.text).toBe('')
    expect(whisper).toHaveBeenCalledTimes(1)
    expect(parakeet.mock.calls.length).toBeGreaterThan(2)
  })

  it('counts a failed or empty Whisper attempt toward the consecutive cap', async () => {
    resetParakeetWindowFallbackSession()
    const parakeet = vi.fn(async () => {
      throw new Error('parakeet down')
    })
    const whisper = vi.fn(async () => {
      throw new Error('whisper down')
    })
    const failing = {
      pcm: Float32Array.from([1]),
      transcribeParakeet: parakeet,
      transcribeWhisper: whisper,
      timeoutMs: 20,
      maxConsecutive: 1
    }
    expect((await transcribeParakeetWindowWithFallback(failing)).ok).toBe(false)
    expect((await transcribeParakeetWindowWithFallback(failing)).ok).toBe(false)
    expect(whisper).toHaveBeenCalledTimes(1)

    resetParakeetWindowFallbackSession()
    const empty = vi.fn(async () => ({ text: '   ' }))
    const blank = { ...failing, transcribeWhisper: empty }
    expect((await transcribeParakeetWindowWithFallback(blank)).ok).toBe(false)
    expect((await transcribeParakeetWindowWithFallback(blank)).ok).toBe(false)
    expect(empty).toHaveBeenCalledTimes(1)
  })

  it('settles an in-flight Whisper window when the session resets', async () => {
    resetParakeetWindowFallbackSession()
    const worker = { postMessage: vi.fn() }
    const pending = whisperWindowTranscriber(worker)(Float32Array.from([1, 2]))
    resetParakeetWindowFallbackSession()
    const result = await Promise.race([
      pending.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), 50))
    ])
    expect(result.settled).toBe(true)
  })
})
