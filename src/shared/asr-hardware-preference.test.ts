import { describe, expect, it } from 'vitest'
import {
  HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES,
  HIGH_MEMORY_WHISPER_IMPORT_MIN_TOTAL_MEMORY_BYTES,
  hasHighMemoryWhisperImportHeadroom,
  hasVadV2MemoryHeadroom,
  preferredFreshAsrEngine,
  VAD_V2_MIN_FREE_MEMORY_BYTES
} from './asr-hardware-preference'

const GIB = 1024 ** 3

describe('preferredFreshAsrEngine (LISTEN-FR-11, 004 FR-017)', () => {
  it.each([
    ['2 cores with 16 GiB', 16 * GIB, 2, 'tinyasr'],
    ['1 core with 16 GiB', 16 * GIB, 1, 'tinyasr'],
    ['exactly 4 GiB with 4 cores', 4 * GIB, 4, 'tinyasr'],
    ['3.8 GiB (a marketed 4 GB laptop) with 4 cores', 3.8 * GIB, 4, 'tinyasr'],
    ['4 cores with 8 GiB', 8 * GIB, 4, 'cohere'],
    ['8 cores with 8 GiB', 8 * GIB, 8, 'cohere'],
    ['4 cores with 16 GiB', 16 * GIB, 4, 'cohere'],
    ['6 GiB with 4 cores (below the Cohere RAM floor)', 6 * GIB, 4, 'tinyasr'],
    ['3 cores with 16 GiB (below the Cohere core floor)', 16 * GIB, 3, 'tinyasr'],
    ['6 cores with 16 GiB', 16 * GIB, 6, 'parakeet'],
    ['12 cores with 32 GiB', 32 * GIB, 12, 'parakeet'],
    ['8 cores with 12 GiB (below the Parakeet floor)', 12 * GIB, 8, 'cohere'],
    ['5 cores with 16 GiB (below the Parakeet floor)', 16 * GIB, 5, 'cohere']
  ] as const)('picks the fresh default for %s', (_label, totalMemoryBytes, cpuCount, expected) => {
    expect(preferredFreshAsrEngine(totalMemoryBytes, cpuCount)).toBe(expected)
  })

  it('takes Cohere on a mid PC only when its language was measured', () => {
    expect(preferredFreshAsrEngine(8 * GIB, 4, 'fr-CA')).toBe('cohere')
    expect(preferredFreshAsrEngine(8 * GIB, 4, 'en-US')).toBe('cohere')
    expect(preferredFreshAsrEngine(8 * GIB, 4, 'pt-BR')).toBe('whisper')
    expect(preferredFreshAsrEngine(16 * GIB, 8, 'pt-BR')).toBe('parakeet')
  })

  it.each([
    undefined,
    null,
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    '16 GiB'
  ])('keeps Parakeet for invalid memory %s when the core count is unknown', (totalMemoryBytes) => {
    expect(preferredFreshAsrEngine(totalMemoryBytes)).toBe('parakeet')
    expect(preferredFreshAsrEngine(totalMemoryBytes, undefined)).toBe('parakeet')
  })

  it('gives TinyASR to the PCs that got Whisper Base, only for a measured or unknown computer language', () => {
    expect(preferredFreshAsrEngine(4 * GIB, 2, 'fr-CA')).toBe('tinyasr')
    expect(preferredFreshAsrEngine(4 * GIB, 2, 'en-US')).toBe('tinyasr')
    expect(preferredFreshAsrEngine(4 * GIB, 2, 'de-DE')).toBe('whisper')
    expect(preferredFreshAsrEngine(6 * GIB, 4, 'pt-BR')).toBe('whisper')
  })

  it('lets a valid 2-core reading alone select the light model when memory is invalid', () => {
    expect(preferredFreshAsrEngine(undefined, 2)).toBe('tinyasr')
    expect(preferredFreshAsrEngine(NaN, 2)).toBe('tinyasr')
  })

  it('lets a valid 4 GiB reading alone select the light model when cores are unknown', () => {
    expect(preferredFreshAsrEngine(4 * GIB)).toBe('tinyasr')
    expect(preferredFreshAsrEngine(4 * GIB, NaN)).toBe('tinyasr')
  })

  it('never selects Cohere from a single reading, and keeps Parakeet above the ultra-low floor', () => {
    expect(preferredFreshAsrEngine(8 * GIB)).toBe('parakeet')
    expect(preferredFreshAsrEngine(8 * GIB, undefined)).toBe('parakeet')
    expect(preferredFreshAsrEngine(undefined, 4)).toBe('parakeet')
    expect(preferredFreshAsrEngine(16 * GIB, 'many')).toBe('parakeet')
  })
})

describe('hasVadV2MemoryHeadroom', () => {
  it('admits whole-recording VAD only when the free-RAM floor is met', () => {
    expect(hasVadV2MemoryHeadroom(VAD_V2_MIN_FREE_MEMORY_BYTES - 1)).toBe(false)
    expect(hasVadV2MemoryHeadroom(VAD_V2_MIN_FREE_MEMORY_BYTES)).toBe(true)
  })

  it.each([
    undefined,
    null,
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    '3 GiB'
  ])('fails closed for invalid free-memory readings: %s', (freeMemoryBytes) => {
    expect(hasVadV2MemoryHeadroom(freeMemoryBytes)).toBe(false)
  })
})

describe('hasHighMemoryWhisperImportHeadroom', () => {
  it.each([
    ['8 GiB device', 8 * GIB, HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES, false],
    ['12 GiB device', 12 * GIB, HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES, false],
    [
      '16 GiB device below the free-memory floor',
      16 * GIB,
      HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES - 1,
      false
    ],
    ['16 GiB device at both floors', 16 * GIB, HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES, true],
    ['more than 16 GiB at both floors', 32 * GIB, HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES, true]
  ] as const)('admits the optional high-memory Whisper import tier for %s only when both floors are met', (_label, totalMemoryBytes, freeMemoryBytes, expected) => {
    expect(hasHighMemoryWhisperImportHeadroom(totalMemoryBytes, freeMemoryBytes)).toBe(expected)
  })

  it.each([
    undefined,
    null,
    NaN,
    Infinity,
    -1,
    '16 GiB'
  ])('fails closed for invalid total memory: %s', (totalMemoryBytes) => {
    expect(hasHighMemoryWhisperImportHeadroom(totalMemoryBytes, HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES)).toBe(
      false
    )
  })

  it.each([
    undefined,
    null,
    NaN,
    Infinity,
    -1,
    '5 GiB'
  ])('fails closed for invalid free memory: %s', (freeMemoryBytes) => {
    expect(hasHighMemoryWhisperImportHeadroom(HIGH_MEMORY_WHISPER_IMPORT_MIN_TOTAL_MEMORY_BYTES, freeMemoryBytes)).toBe(
      false
    )
  })
})
