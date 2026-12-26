import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { PARTITION_A, makeTempRoot, syntheticKeys } from './__fixtures__/dictation-memory-fixtures'
import { createDictationDictionary, type DictationDictionaryDeps } from './dictation-dictionary'
import {
  emitDictionaryChanged,
  onDictionaryChanged,
  resetDictionaryChangedForTest
} from './dictation-dictionary-changed'
import { createMemoryKeyring } from './dictation-memory-crypto'
import { createDictationMemory, type DictationMemoryDeps } from './dictation-memory'
import { mintOwnedSpan } from './dictation-owned-span'

const roots: Array<{ remove(): void }> = []

afterEach(() => {
  resetDictionaryChangedForTest()
  while (roots.length) roots.pop()?.remove()
})

function memoryOf(over: Partial<DictationMemoryDeps> = {}) {
  const root = makeTempRoot()
  roots.push(root)
  let n = 0
  const memory = createDictationMemory({
    rootDir: () => join(root.path, 'dictation-memory'),
    keys: syntheticKeys(),
    partition: () => PARTITION_A,
    enabled: () => true,
    now: () => 5_000,
    newId: () => (++n).toString(16).padStart(32, '0'),
    audit: () => undefined,
    ...over
  })
  return memory
}

function dictionaryOf(over: Partial<DictationDictionaryDeps> = {}) {
  const root = makeTempRoot()
  roots.push(root)
  return createDictationDictionary({
    rootDir: () => join(root.path, 'dictionary'),
    keyring: createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() }),
    partition: () => PARTITION_A,
    now: () => 5_000,
    ...over
  })
}

describe('dictionary-changed', () => {
  it('notifies after a saved word, a removal and a clear, and not after a refusal', async () => {
    let calls = 0
    const stop = onDictionaryChanged(() => {
      calls += 1
    })
    try {
      const denied = memoryOf({ atRest: () => 'denied' })
      await denied.dictionaryAdd({ preferred: 'Blocked' })
      await denied.dictionaryAdd({ preferred: '   ' })
      expect(calls).toBe(0)
      const memory = memoryOf()
      expect(await memory.dictionaryAdd({ preferred: 'Zerbinsky' })).toEqual({ ok: true, count: 1 })
      expect(calls).toBe(1)
      const listed = await memory.dictionaryList()
      if (listed.status !== 'ok') throw new Error('list')
      expect(await memory.dictionaryRemove({ id: listed.entries[0].id })).toEqual({ ok: true, count: 1 })
      expect(calls).toBe(2)
      expect(await memory.dictionaryAdd({ preferred: 'Zerbinsky' })).toEqual({ ok: true, count: 1 })
      expect(await memory.dictionaryClear()).toEqual({ ok: true, count: 1 })
      expect(calls).toBe(4)
    } finally {
      stop()
    }
  })

  it('notifies when a correction learns a spelling, and stays quiet when nothing is learned', async () => {
    let calls = 0
    const stop = onDictionaryChanged(() => {
      calls += 1
    })
    try {
      const dictionary = dictionaryOf()
      const span = mintOwnedSpan('ask tota about it now', 'dictation-turn')
      expect(await dictionary.learnFromCorrection(span, 'ask tota about it now')).toEqual({ learned: 0 })
      expect(calls).toBe(0)
      expect(await dictionary.learnFromCorrection(span, 'ask Toto about it now')).toEqual({ learned: 1 })
      expect(calls).toBe(1)
    } finally {
      stop()
    }
  })

  it('guard: one throwing listener does not stop the others', () => {
    let heard = 0
    const stopA = onDictionaryChanged(() => {
      throw new Error('listener failed')
    })
    const stopB = onDictionaryChanged(() => {
      heard += 1
    })
    try {
      emitDictionaryChanged()
      expect(heard).toBe(1)
    } finally {
      stopA()
      stopB()
    }
  })
})
