import { describe, expect, it } from 'vitest'
import {
  DICTATION_HISTORY_MAX,
  DICTATION_LIBRARY_IPC,
  DictationHistoryListSchema,
  DictionaryAddSchema,
  HistoryRemoveSchema
} from './dictation-library'
import { DICTATION_MEMORY_IPC } from './dictation-memory'

const ID = 'a'.repeat(32)

describe('dictation library contract (My words and History)', () => {
  it('uses channel names of its own, so the ratcheted ipc.ts and the memory channels stay untouched', () => {
    const own = Object.values(DICTATION_LIBRARY_IPC)
    expect(new Set(own).size).toBe(own.length)
    for (const channel of own) expect(Object.values(DICTATION_MEMORY_IPC)).not.toContain(channel)
    expect(DICTATION_HISTORY_MAX).toBe(50)
  })

  it('validates a word strictly', () => {
    expect(DictionaryAddSchema.safeParse({ preferred: 'Métis' }).success).toBe(true)
    expect(DictionaryAddSchema.safeParse({ preferred: 'Kubernetes', heard: 'cooper nettie' }).success).toBe(true)
    for (const bad of [
      {},
      { preferred: '' },
      { preferred: 'x'.repeat(65) },
      { preferred: 'a', extra: 1 },
      { preferred: 'a', heard: '' }
    ]) {
      expect(DictionaryAddSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('validates a history delete and a history list', () => {
    expect(HistoryRemoveSchema.safeParse({ id: ID }).success).toBe(true)
    expect(HistoryRemoveSchema.safeParse({ id: 'zz' }).success).toBe(false)
    const entry = { id: ID, text: 'hello', atMs: 3 }
    expect(DictationHistoryListSchema.safeParse({ status: 'ok', entries: [entry] }).success).toBe(true)
    expect(DictationHistoryListSchema.safeParse({ status: 'ok', entries: Array(51).fill(entry) }).success).toBe(false)
    expect(DictationHistoryListSchema.safeParse({ status: 'ok', entries: [{ ...entry, extra: 1 }] }).success).toBe(
      false
    )
  })
})
