import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PARTITION_A, PARTITION_B, makeTempRoot, syntheticKeys } from './__fixtures__/dictation-memory-fixtures'
import { createDictationDictionary } from './dictation-dictionary'
import { createMemoryKeyring } from './dictation-memory-crypto'

const roots: Array<{ remove(): void }> = []
afterEach(() => {
  while (roots.length) roots.pop()?.remove()
})

function setup(over: { partition?: () => string | null; maxEntries?: number } = {}) {
  const root = makeTempRoot()
  roots.push(root)
  const clock = { value: 1_000 }
  const dictionaryDir = join(root.path, 'dictionary')
  const dictionary = createDictationDictionary({
    rootDir: () => dictionaryDir,
    keyring: createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() }),
    partition: over.partition ?? (() => PARTITION_A),
    now: () => clock.value,
    limits: over.maxEntries ? { maxEntries: over.maxEntries } : undefined
  })
  return { dictionary, dictionaryDir, clock }
}

describe('"My words": a term the person types', () => {
  it('adds a word, spelled as typed, and lists it', async () => {
    const { dictionary } = setup()
    expect(await dictionary.addTerm({ preferred: 'Métis' })).toEqual({ added: true })
    const list = await dictionary.list()
    expect(list.entries).toHaveLength(1)
    expect(list.entries[0]).toMatchObject({ heard: 'métis', preferred: 'Métis', count: 1 })
  })

  it('takes an optional "sounds like" and uses it as the heard form', async () => {
    const { dictionary } = setup()
    await dictionary.addTerm({ preferred: 'Kubernetes', heard: 'Cooper Nettie' })
    expect((await dictionary.list()).entries[0]).toMatchObject({ heard: 'cooper nettie', preferred: 'Kubernetes' })
  })

  it('adding the same word again replaces the spelling instead of duplicating it', async () => {
    const { dictionary, clock } = setup()
    await dictionary.addTerm({ preferred: 'metis' })
    clock.value += 5
    await dictionary.addTerm({ preferred: 'Metis' })
    const { entries } = await dictionary.list()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ preferred: 'Metis', updatedAtMs: 1_005 })
  })

  it('trims, collapses spaces and refuses empty, control-character, over-long or multi-line terms', async () => {
    const { dictionary } = setup()
    expect(await dictionary.addTerm({ preferred: '   Acme   Corp  ' })).toEqual({ added: true })
    expect((await dictionary.list()).entries[0].preferred).toBe('Acme Corp')
    for (const bad of ['', '   ', 'a\nb', 'a\u0000b', 'x'.repeat(65), 'a\u202Eb']) {
      expect(await dictionary.addTerm({ preferred: bad })).toEqual({ added: false })
    }
    expect(await dictionary.addTerm({ preferred: 'ok', heard: 'x'.repeat(65) })).toEqual({ added: false })
    expect((await dictionary.list()).entries).toHaveLength(1)
  })

  it('evicts the least recently updated entry past the cap, never the new one', async () => {
    const { dictionary, clock } = setup({ maxEntries: 2 })
    await dictionary.addTerm({ preferred: 'One' })
    clock.value += 1
    await dictionary.addTerm({ preferred: 'Two' })
    clock.value += 1
    await dictionary.addTerm({ preferred: 'Three' })
    expect((await dictionary.list()).entries.map((e) => e.preferred).sort()).toEqual(['Three', 'Two'])
  })

  it('adds nothing and writes nothing with no partition open', async () => {
    const { dictionary, dictionaryDir } = setup({ partition: () => null })
    expect(await dictionary.addTerm({ preferred: 'Orphan' })).toEqual({ added: false })
    await expect(readdir(dictionaryDir)).rejects.toThrow()
  })

  it('is sealed at rest and never visible to another partition', async () => {
    const root = makeTempRoot()
    roots.push(root)
    let partition = PARTITION_A
    const dir = join(root.path, 'dictionary')
    const keyring = createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() })
    const dictionary = createDictationDictionary({
      rootDir: () => dir,
      keyring,
      partition: () => partition,
      now: () => 1
    })
    await dictionary.addTerm({ preferred: 'SecretWord' })
    const [name] = await readdir(dir)
    expect((await readFile(join(dir, name))).includes(Buffer.from('SecretWord'))).toBe(false)
    partition = PARTITION_B
    expect((await dictionary.list()).entries).toEqual([])
  })
})
