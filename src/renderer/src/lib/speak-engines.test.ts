import { describe, expect, it, vi } from 'vitest'
import { speechEngines } from './speak-engines'

describe('dictation', () => {
  it('asks no engine about a knock with no voice in it', async () => {
    let seed = 7
    let low = 0
    const samples = new Float32Array(16_000)
    for (let i = 0; i < 5_600; i++) {
      seed = (seed * 16807) % 2147483647
      low += ((seed / 2147483647) * 2 - 1 - low) * 0.05
      samples[i] = low * 1.2 * Math.exp((-i / 16_000) * 9)
    }
    const whisperSherpaFeed = vi.fn(async () => 'words nobody said')
    const engines = speechEngines({ getAsrBackend: () => 'whisper', whisperSherpaFeed }, samples, 0, false)

    for (const engine of engines) expect(await engine.run()).toBe('')
    expect(whisperSherpaFeed).not.toHaveBeenCalled()
  })
})

describe('dictation with TinyASR', () => {
  // Too short for the knock filter to judge: it counts as speech.
  const speech = new Float32Array(800).fill(0.2)
  const order = (language: string): string[] =>
    speechEngines(
      {
        getAsrBackend: () => 'tinyasr',
        getLanguage: () => language,
        tinyAsrFeed: async () => '',
        whisperSherpaFeed: async () => ''
      },
      speech,
      0,
      false
    ).map((engine) => engine.id)

  it('asks TinyASR first, and Whisper first for a language it does not know', () => {
    expect(order('auto')).toEqual(['tinyasr', 'whisper'])
    expect(order('Welsh')).toEqual(['whisper'])
  })
})
