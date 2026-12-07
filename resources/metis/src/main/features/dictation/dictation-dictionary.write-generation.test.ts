import { afterEach, describe, expect, it } from 'vitest'
import { PARTITION_A, makeTempRoot, syntheticKeys } from './__fixtures__/dictation-memory-fixtures'
import { createMemoryKeyring } from './dictation-memory-crypto'
import { mintOwnedSpan } from './dictation-owned-span'
import * as dictionaryModule from './dictation-dictionary'
import { join } from 'node:path'

const roots: Array<{ remove(): void }> = []
afterEach(() => {
  while (roots.length) roots.pop()?.remove()
})

function setup() {
  const root = makeTempRoot()
  roots.push(root)
  const dictionary = dictionaryModule.createDictationDictionary({
    rootDir: () => join(root.path, 'dictionary'),
    keyring: createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() }),
    partition: () => PARTITION_A,
    now: () => 5_000
  })
  return dictionary
}

describe('dictation dictionary write generation', () => {
  it('bumps once on each successful add, learn, remove and clear, and not on a refused write', async () => {
    expect(dictionaryModule.dictationDictionaryWriteGeneration).toEqual(expect.any(Function))
    expect(dictionaryModule.subscribeDictationDictionaryWrites).toEqual(expect.any(Function))
    const generation = dictionaryModule.dictationDictionaryWriteGeneration
    const dictionary = setup()
    const seen: number[] = []
    const stop = dictionaryModule.subscribeDictationDictionaryWrites(() => {
      seen.push(generation())
    })
    const before = generation()

    await dictionary.addTerm({ preferred: '   ' })
    expect(generation()).toBe(before)

    expect(await dictionary.addTerm({ preferred: 'Northwind' })).toEqual({ added: true })
    expect(generation()).toBe(before + 1)
    const listed = await dictionary.list()
    expect(listed.status).toBe('ok')
    const id = listed.entries[0]?.id ?? ''

    const forged = { text: 'ask tota about it now', origin: 'dictation-turn' }
    expect(await dictionary.learnFromCorrection(forged as never, 'ask Toto about it now')).toEqual({ learned: 0 })
    expect(generation()).toBe(before + 1)

    const span = mintOwnedSpan('ask tota about it now', 'dictation-turn')
    expect(await dictionary.learnFromCorrection(span, 'ask Toto about it now')).toEqual({ learned: 1 })
    expect(generation()).toBe(before + 2)

    expect(await dictionary.remove('not-an-id')).toBe(false)
    expect(generation()).toBe(before + 2)
    expect(await dictionary.remove(id)).toBe(true)
    expect(generation()).toBe(before + 3)

    const remaining = await dictionary.list()
    expect(remaining.status).toBe('ok')
    expect(await dictionary.clear()).toBe(remaining.entries.length)
    expect(generation()).toBe(before + 4)
    expect(seen).toEqual([before + 1, before + 2, before + 3, before + 4])
    stop()
  })
})
