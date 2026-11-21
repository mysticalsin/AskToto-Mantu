import { describe, expect, it } from 'vitest'
import { stopDrainNoProgressMs } from './stop-drain-policy'

describe('stop drain policy', () => {
  it('with no transcription engine available, Stop finishes at once', () => {
    for (const engine of ['whisper', 'parakeet', 'apple', 'cloud']) {
      expect(stopDrainNoProgressMs({ engine, engineUnavailable: true }), engine).toBe(0)
    }
  })

  it('with the engine still loading, Stop keeps the queued audio', () => {
    expect(stopDrainNoProgressMs({ engine: 'whisper', engineUnavailable: false })).toBe(180_000)
  })

  it('the native engines give up on stalled audio after six seconds', () => {
    expect(stopDrainNoProgressMs({ engine: 'parakeet', engineUnavailable: false })).toBe(6000)
    expect(stopDrainNoProgressMs({ engine: 'apple', engineUnavailable: false })).toBe(6000)
  })
})
