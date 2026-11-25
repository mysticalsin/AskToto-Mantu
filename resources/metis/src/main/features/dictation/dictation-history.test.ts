import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PARTITION_A, PARTITION_B, makeTempRoot, syntheticKeys } from './__fixtures__/dictation-memory-fixtures'
import { createDictationHistory, type DictationHistoryDeps } from './dictation-history'
import { createMemoryKeyring } from './dictation-memory-crypto'

const roots: Array<{ remove(): void }> = []
afterEach(() => {
  while (roots.length) roots.pop()?.remove()
})

function setup(over: Partial<DictationHistoryDeps> & { allowed?: { value: boolean } } = {}) {
  const root = makeTempRoot()
  roots.push(root)
  const clock = { value: 10_000 }
  const allowed = over.allowed ?? { value: true }
  const dir = join(root.path, 'history')
  let n = 0
  const history = createDictationHistory({
    rootDir: () => dir,
    keyring: createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() }),
    partition: () => PARTITION_A,
    enabled: () => allowed.value,
    now: () => clock.value,
    newId: () => (++n).toString(16).padStart(32, '0'),
    ...over
  })
  return { history, dir, clock, allowed, root }
}

describe('dictation history (opt-in, encrypted, last 50)', () => {
  it('records inserted text newest first', async () => {
    const { history, clock } = setup()
    await history.append('first thing')
    clock.value += 10
    await history.append('second thing')
    const list = await history.list()
    expect(list.status).toBe('ok')
    expect(list.entries.map((e) => e.text)).toEqual(['second thing', 'first thing'])
    expect(list.entries[0]).toMatchObject({ atMs: 10_010 })
    expect(list.entries[0].id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('records nothing unless the person opted in ("remember dictated text")', async () => {
    const { history, allowed, dir } = setup({ allowed: { value: false } })
    expect(await history.append('private words')).toEqual({ recorded: false })
    await expect(readdir(dir)).rejects.toThrow()
    allowed.value = true
    expect(await history.append('now allowed')).toEqual({ recorded: true })
  })

  it('reading and deleting never need the opt-in: turning it off must not trap old entries', async () => {
    const { history, allowed } = setup()
    await history.append('keep me')
    allowed.value = false
    const list = await history.list()
    expect(list.entries).toHaveLength(1)
    expect(await history.remove(list.entries[0].id)).toBe(true)
    await history.append('x')
    expect(await history.clear()).toBe(0)
  })

  it('keeps only the last 50 and drops the oldest', async () => {
    const { history, clock } = setup()
    for (let i = 0; i < 53; i++) {
      clock.value += 1
      await history.append(`dictation ${i}`)
    }
    const { entries } = await history.list()
    expect(entries).toHaveLength(50)
    expect(entries[0].text).toBe('dictation 52')
    expect(entries.at(-1)?.text).toBe('dictation 3')
  })

  it('removes one entry, and clears all, reporting how many went', async () => {
    const { history } = setup()
    await history.append('a one')
    await history.append('b two')
    await history.append('c three')
    const [first] = (await history.list()).entries
    expect(await history.remove(first.id)).toBe(true)
    expect(await history.remove(first.id)).toBe(false)
    expect(await history.remove('not-an-id')).toBe(false)
    expect((await history.list()).entries).toHaveLength(2)
    expect(await history.clear()).toBe(2)
    expect((await history.list()).entries).toEqual([])
  })

  it('refuses empty and oversized text and strips nothing it keeps', async () => {
    const { history } = setup()
    expect(await history.append('   ')).toEqual({ recorded: false })
    expect(await history.append('x'.repeat(32_769))).toEqual({ recorded: false })
    expect(await history.append('  hello world  ')).toEqual({ recorded: true })
    expect((await history.list()).entries[0].text).toBe('hello world')
  })

  it('is sealed at rest and a sealed file of one partition is not another partition\'s', async () => {
    const root = makeTempRoot()
    roots.push(root)
    let partition = PARTITION_A
    const dir = join(root.path, 'history')
    const keyring = createMemoryKeyring({ keyPath: join(root.path, 'key.v1'), keys: syntheticKeys() })
    const history = createDictationHistory({
      rootDir: () => dir,
      keyring,
      partition: () => partition,
      enabled: () => true,
      now: () => 1
    })
    await history.append('confidential sentence')
    const [name] = await readdir(dir)
    expect(name).toMatch(/^[0-9a-f]{32}\.dh1$/)
    expect((await readFile(join(dir, name))).includes(Buffer.from('confidential'))).toBe(false)
    partition = PARTITION_B
    expect((await history.list()).entries).toEqual([])
    partition = PARTITION_A
    expect((await history.list()).entries).toHaveLength(1)
  })

  it('an unreadable file is reported unavailable and is never overwritten by a new entry', async () => {
    const { history, dir } = setup()
    await history.append('real')
    const [name] = await readdir(dir)
    await writeFile(join(dir, name), Buffer.from('corrupt'))
    expect((await history.list()).status).toBe('unavailable')
    expect(await history.append('new')).toEqual({ recorded: false })
    expect((await readFile(join(dir, name))).toString()).toBe('corrupt')
    // A delete still works on a file that cannot be read.
    expect(await history.clear()).toBe(0)
    await expect(readdir(dir)).resolves.toEqual([])
  })

  it('records nothing and lists nothing when no partition is open', async () => {
    const closed = setup({ partition: () => null })
    expect(await closed.history.append('x y')).toEqual({ recorded: false })
    expect(await closed.history.list()).toEqual({ status: 'unavailable', entries: [] })
  })
})
