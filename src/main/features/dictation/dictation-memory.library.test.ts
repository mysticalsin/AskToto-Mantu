import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { PARTITION_A, makeTempRoot, syntheticKeys } from './__fixtures__/dictation-memory-fixtures'
import { createDictationMemory, type DictationMemory, type DictationMemoryDeps } from './dictation-memory'

const roots: Array<{ remove(): void }> = []
afterEach(() => {
  while (roots.length) roots.pop()?.remove()
})

function setup(over: Partial<DictationMemoryDeps> & { allowed?: { value: boolean } } = {}) {
  const root = makeTempRoot()
  roots.push(root)
  const allowed = over.allowed ?? { value: true }
  const audits: Array<Record<string, unknown>> = []
  let n = 0
  const memory: DictationMemory = createDictationMemory({
    rootDir: () => join(root.path, 'dictation-memory'),
    keys: syntheticKeys(),
    partition: () => PARTITION_A,
    enabled: () => allowed.value,
    now: () => 5_000,
    newId: () => (++n).toString(16).padStart(32, '0'),
    audit: (record) => audits.push({ ...record }),
    ...over
  })
  return { memory, audits, allowed }
}

describe('dictation memory: My words and History', () => {
  it('a verified insertion becomes a history entry only while remembering dictated text is on', async () => {
    const { memory, allowed } = setup()
    memory.sink.inserted('turn-1', 'send the report on friday')
    await memory.flush()
    expect((await memory.historyList()).entries.map((e) => e.text)).toEqual(['send the report on friday'])
    allowed.value = false
    memory.sink.inserted('turn-2', 'this is not remembered')
    await memory.flush()
    expect((await memory.historyList()).entries).toHaveLength(1)
  })

  it('deletes one history entry or all of them, and audits counts only', async () => {
    const { memory, audits } = setup()
    memory.sink.inserted('t1', 'alpha beta')
    memory.sink.inserted('t2', 'gamma delta')
    await memory.flush()
    const { entries } = await memory.historyList()
    expect(await memory.historyRemove({ id: entries[0].id })).toEqual({ ok: true, count: 1 })
    expect(await memory.historyRemove({ id: entries[0].id })).toEqual({ ok: false, count: 0 })
    expect(await memory.historyClear()).toEqual({ ok: true, count: 1 })
    expect(audits.map((a) => a.phase)).toEqual(['history_removed', 'history_cleared'])
    expect(JSON.stringify(audits)).not.toContain('alpha')
    expect(JSON.stringify(audits)).not.toContain('gamma')
  })

  it('adds a word to My words, lists it, and audits a count only', async () => {
    const { memory, audits } = setup()
    expect(await memory.dictionaryAdd({ preferred: 'Parakeet' })).toEqual({ ok: true, count: 1 })
    expect((await memory.dictionaryList()).entries[0]).toMatchObject({ preferred: 'Parakeet' })
    expect(audits.at(-1)).toEqual({ phase: 'dictionary_added', count: 1 })
    expect(JSON.stringify(audits)).not.toContain('Parakeet')
  })

  it('refuses to add a word when text may not be kept at rest (a managed summary-only profile or unreadable settings)', async () => {
    for (const atRest of ['denied', 'unknown'] as const) {
      const { memory } = setup({ atRest: () => atRest })
      expect(await memory.dictionaryAdd({ preferred: 'Blocked' })).toEqual({ ok: false, count: 0 })
    }
  })

  it('adding a word does not need the remember-dictated-text opt-in: the person typed it', async () => {
    const { memory } = setup({ allowed: { value: false } })
    expect(await memory.dictionaryAdd({ preferred: 'Typed' })).toEqual({ ok: true, count: 1 })
  })

  it('an owner change makes history and words unavailable to the previous owner at once', async () => {
    let partition: string | null = PARTITION_A
    const { memory } = setup({ partition: () => partition })
    memory.sink.inserted('t', 'secret words here')
    await memory.flush()
    partition = null
    expect(await memory.historyList()).toEqual({ status: 'unavailable', entries: [] })
    expect(await memory.historyClear()).toEqual({ ok: false, count: 0 })
  })
})
