import { describe, expect, it, vi } from 'vitest'
import {
  acceptHotwordRedecode,
  buildHotwordsLines,
  canEnableHotwordRecognizer,
  createHotwordController,
  hasVocabularyNearMiss
} from './parakeet-hotwords-gate'

const GIB = 1024 ** 3

describe('parakeet hotword RAM gate', () => {
  it('enables the second recognizer only at 16 GiB total, 4 GiB free, and a non-empty vocabulary', () => {
    expect(canEnableHotwordRecognizer({ totalmem: 16 * GIB, freemem: 4 * GIB, vocabCount: 1 })).toBe(true)
    expect(canEnableHotwordRecognizer({ totalmem: 16 * GIB - 1, freemem: 6 * GIB, vocabCount: 2 })).toBe(false)
    expect(canEnableHotwordRecognizer({ totalmem: 32 * GIB, freemem: 4 * GIB - 1, vocabCount: 2 })).toBe(false)
    expect(canEnableHotwordRecognizer({ totalmem: 32 * GIB, freemem: 8 * GIB, vocabCount: 0 })).toBe(false)
    expect(canEnableHotwordRecognizer({ totalmem: 8 * GIB, freemem: 6 * GIB, vocabCount: 4 })).toBe(false)
  })

  it('detects an edit or phonetic near-miss and ignores a verbatim hit', () => {
    expect(hasVocabularyNearMiss('Meeting with Mantue today', ['Mantu'])).toBe(true)
    expect(hasVocabularyNearMiss('Meeting with Mantu today', ['Mantu'])).toBe(false)
    expect(hasVocabularyNearMiss('hello there', ['Mantu'])).toBe(false)
    expect(hasVocabularyNearMiss('say ccxccx please', ['kkxkkx'])).toBe(true)
    expect(hasVocabularyNearMiss('see you at the cafe', ['Al'])).toBe(false)
    expect(hasVocabularyNearMiss('the team met Joe', ['Joe'])).toBe(false)
    expect(hasVocabularyNearMiss('see you and the team', ['Anna'])).toBe(false)
    expect(hasVocabularyNearMiss('please make time', ['Mark'])).toBe(false)
  })

  it('accepts a beam rewrite only when a new vocabulary term appears and at most 5 words change', () => {
    expect(acceptHotwordRedecode('see Mantue', 'see Mantu please', ['Mantu'])).toBe('see Mantu please')
    expect(acceptHotwordRedecode('see you at the cafe', 'see you Al the cafe', ['Al'])).toBe('see you at the cafe')
    const greedy = 'alpha Mantue beta'
    const rewritten = 'one two three four five six Mantu'
    expect(acceptHotwordRedecode(greedy, rewritten, ['Mantu'])).toBe(greedy)
    expect(acceptHotwordRedecode('see Mantue', 'see Mantue', ['Mantu'])).toBe('see Mantue')
  })

  it('formats flat BPE hotword lines and unloads the secondary recognizer after idle', async () => {
    expect(buildHotwordsLines([' Mantu ', 'Marie\nDupont'])).toBe('Mantu -1\nMarie Dupont -1')
    expect(buildHotwordsLines(['Al', 'Mantu'])).toBe('Mantu -1')
    const created: string[] = []
    const idle: { fn: (() => void) | null } = { fn: null }
    const recognizer = {
      createStream: () => ({ acceptWaveform: () => {} }),
      decodeAsync: async () => {},
      getResult: () => ({ text: 'see Mantu please' })
    }
    const controller = createHotwordController({
      ram: { totalmem: () => 16 * GIB, freemem: () => 6 * GIB },
      idleMs: 120_000,
      schedule: (fn) => {
        idle.fn = fn
        return 7
      },
      clearTimer: () => {
        idle.fn = null
      },
      createRecognizer: (lines) => {
        created.push(lines)
        return recognizer
      }
    })
    const pcm = new Float32Array([0.1])
    expect(await controller.maybeRedecode('see Mantue', pcm, ['Mantu'])).toBe('see Mantu please')
    expect(await controller.maybeRedecode('see Mantue', pcm, ['Mantu'])).toBe('see Mantu please')
    expect(created).toHaveLength(1)
    expect(created[0]).toContain('Mantu -1')
    expect(idle.fn).toEqual(expect.any(Function))
    idle.fn?.()
    expect(await controller.maybeRedecode('see Mantue', pcm, ['Mantu'])).toBe('see Mantu please')
    expect(created).toHaveLength(2)
    expect(await controller.maybeRedecode('hello there', pcm, ['Mantu'])).toBe('hello there')
    const low = createHotwordController({
      ram: { totalmem: () => 8 * GIB, freemem: () => 6 * GIB },
      createRecognizer: () => {
        throw new Error('must not allocate')
      }
    })
    expect(await low.maybeRedecode('see Mantue', pcm, ['Mantu'])).toBe('see Mantue')
    const boom = createHotwordController({
      ram: { totalmem: () => 16 * GIB, freemem: () => 6 * GIB },
      schedule: vi.fn(),
      createRecognizer: () => ({
        createStream: () => ({ acceptWaveform: () => {} }),
        decodeAsync: async () => {
          throw new Error('beam failed')
        },
        getResult: () => ({ text: 'nope' })
      })
    })
    expect(await boom.maybeRedecode('see Mantue', pcm, ['Mantu'])).toBe('see Mantue')
    const shortCreate = vi.fn(() => ({
      createStream: () => ({ acceptWaveform: () => {} }),
      decodeAsync: async () => {},
      getResult: () => ({ text: 'see you Al the cafe' })
    }))
    const shortName = createHotwordController({
      ram: { totalmem: () => 16 * GIB, freemem: () => 6 * GIB },
      createRecognizer: shortCreate
    })
    expect(await shortName.maybeRedecode('see you at the cafe', pcm, ['Al'])).toBe('see you at the cafe')
    expect(shortCreate).not.toHaveBeenCalled()
  })
})
