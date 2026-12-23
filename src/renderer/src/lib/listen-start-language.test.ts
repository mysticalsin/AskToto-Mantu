/** The ready-model fallback must judge coverage by the language this meeting starts in, not the saved setting. */
import { describe, expect, it } from 'vitest'
import { gateStartEngine } from './listen-engine-fallback'

describe('gateStartEngine', () => {
  it('keeps the preferred engine when the ready model does not cover the language of this start', async () => {
    const asked: unknown[] = []
    const deps = {
      whisperRuntimeAvailable: () => true,
      parakeetReady: async () => true,
      modelReady: async () => false,
      parakeetCovers: async (language?: string) => (asked.push(language), language !== 'Japanese')
    }
    const gate = gateStartEngine as unknown as (...args: unknown[]) => Promise<{ engine?: string }>
    const result = await gate('whisper', undefined, undefined, deps, 'Japanese')
    expect(asked).toEqual(['Japanese'])
    expect(result.engine).toBe('whisper')
  })
})
