import { describe, expect, it } from 'vitest'
import { commandsUseLiveModel } from './speech-command-model'

const GIB = 1024 ** 3
const weak = { totalMemoryBytes: 8 * GIB, cpuCount: 4 }
const strong = { totalMemoryBytes: 32 * GIB, cpuCount: 12 }

describe('which model dictation and voice commands use', () => {
  it('uses the live model on a weak PC, so no second model is loaded', () => {
    expect(commandsUseLiveModel('cohere', weak, true)).toBe(true)
    expect(commandsUseLiveModel('whisper', weak, true)).toBe(true)
    expect(commandsUseLiveModel('tinyasr', weak, true)).toBe(true)
  })

  it('keeps Parakeet on a strong PC that has it, and when Parakeet is the live model', () => {
    expect(commandsUseLiveModel('whisper', strong, true)).toBe(false)
    expect(commandsUseLiveModel('parakeet', weak, true)).toBe(false)
    expect(commandsUseLiveModel('apple', weak, false)).toBe(false)
  })

  it('uses the live model when Parakeet is not on this computer', () => {
    expect(commandsUseLiveModel('whisper', strong, false)).toBe(true)
  })
})
