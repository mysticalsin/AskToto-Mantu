import { describe, expect, it, vi } from 'vitest'
import {
  feedParakeetWindow,
  feedParakeetWindowWithFallback,
  PARAKEET_STALLED_MSG,
  parakeetStallNote,
  windowHadSpeech,
  withParakeetStallNote
} from './listen-parakeet-window'

describe('feedParakeetWindow', () => {
  it('returns the first successful result without retrying', async () => {
    const feed = vi.fn(async () => ({ text: 'hello' }))
    await expect(feedParakeetWindow(feed, 50)).resolves.toEqual({ ok: true, value: { text: 'hello' } })
    expect(feed).toHaveBeenCalledTimes(1)
  })

  it('retries the same window once after a rejection and succeeds', async () => {
    const feed = vi.fn().mockRejectedValueOnce(new Error('ipc')).mockResolvedValueOnce('bonjour')
    await expect(feedParakeetWindow(feed, 50)).resolves.toEqual({ ok: true, value: 'bonjour' })
    expect(feed).toHaveBeenCalledTimes(2)
  })

  it('retries after a timeout', async () => {
    const feed = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce('ok')
    await expect(feedParakeetWindow(feed, 10)).resolves.toEqual({ ok: true, value: 'ok' })
    expect(feed).toHaveBeenCalledTimes(2)
  })

  it('gives up on this window only after the retries are spent', async () => {
    const feed = vi.fn().mockRejectedValue(new Error('down'))
    const out = await feedParakeetWindow(feed, 50)
    expect(out.ok).toBe(false)
    expect(feed).toHaveBeenCalledTimes(2)
  })
})

describe('parakeetStallNote', () => {
  it('stays quiet below the failure streak, raises the note at it, and retracts only its own note', () => {
    expect(parakeetStallNote(null, 2)).toBeNull()
    expect(parakeetStallNote(null, 3)).toBe(PARAKEET_STALLED_MSG)
    expect(parakeetStallNote('Another note', 3)).toBe('Another note')
    expect(parakeetStallNote(PARAKEET_STALLED_MSG, 0)).toBeNull()
    expect(parakeetStallNote('Another note', 0)).toBe('Another note')
  })
})

describe('withParakeetStallNote', () => {
  it('returns the very same state object when nothing changes, so a healthy window never re-renders', () => {
    const state = { error: null, listening: true }
    expect(withParakeetStallNote(state, 0)).toBe(state)
    expect(withParakeetStallNote(state, 3)).toEqual({ error: PARAKEET_STALLED_MSG, listening: true })
  })
})

describe('windowHadSpeech', () => {
  it('is false for silence, an empty window, and an echo-cancelled window, so a lost decode is not a failure', () => {
    expect(windowHadSpeech(new Float32Array(16_000))).toBe(false)
    expect(windowHadSpeech(new Float32Array(0))).toBe(false)
    expect(windowHadSpeech(new Float32Array(16_000).fill(0.0002))).toBe(false)
  })
  it('is true for a window with real speech level', () => {
    expect(windowHadSpeech(new Float32Array(16_000).fill(0.05))).toBe(true)
  })
})

describe('feedParakeetWindowWithFallback', () => {
  it('keeps Parakeet for the next window after one Whisper window', async () => {
    let calls = 0
    const feed = async () => {
      calls += 1
      if (calls <= 2) throw new Error('window failed')
      return 'second window'
    }
    const whisper = vi.fn(async () => ({ text: 'one window' }))
    const first = await feedParakeetWindowWithFallback(feed, 20, Float32Array.from([1]), whisper)
    expect(first).toMatchObject({ ok: true, value: { text: 'one window', engine: 'whisper-window-fallback' } })
    expect(whisper).toHaveBeenCalledTimes(1)
    const second = await feedParakeetWindowWithFallback(feed, 20, Float32Array.from([2]), whisper)
    expect(second).toEqual({ ok: true, value: 'second window' })
    expect(whisper).toHaveBeenCalledTimes(1)
  })
})
