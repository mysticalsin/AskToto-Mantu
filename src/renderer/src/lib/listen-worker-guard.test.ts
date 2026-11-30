import { describe, expect, it, vi } from 'vitest'
import { startWhisperInit, WHISPER_RUNTIME_MISSING_MSG } from './listen-worker-guard'

function throwing(value: unknown): () => never {
  return () => {
    throw value
  }
}

describe('startWhisperInit', () => {
  it('posts the init message and reports no failure', () => {
    const postMessage = vi.fn()
    expect(startWhisperInit(() => ({ postMessage }), 'best', true, 'en')).toBeNull()
    expect(postMessage).toHaveBeenCalledWith({
      type: 'init',
      quality: 'best',
      bundled: true,
      language: 'en',
      resetFollow: true
    })
  })

  it('returns the constructor error message instead of throwing', () => {
    expect(startWhisperInit(throwing(new Error('Whisper runtime missing')), 'fast', false, 'pt')).toBe(
      'Whisper runtime missing'
    )
  })

  it('falls back to the default message for empty or non-Error throws', () => {
    expect(startWhisperInit(throwing(new Error('')), 'fast', false, 'en')).toBe(WHISPER_RUNTIME_MISSING_MSG)
    expect(startWhisperInit(throwing('boom'), 'fast', false, 'en')).toBe(WHISPER_RUNTIME_MISSING_MSG)
  })

  it('reports a postMessage failure too', () => {
    const postMessage = vi.fn(throwing(new Error('clone failed')))
    expect(startWhisperInit(() => ({ postMessage }), 'best', true, 'en')).toBe('clone failed')
  })
})
