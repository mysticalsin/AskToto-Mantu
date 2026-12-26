import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { PersonEntitySchema } from '@shared/brain'

vi.mock('electron')

/** Counts every async entity load the match-key build performs, and can hold the first person load open. */
const calls = vi.hoisted(() => ({
  person: 0,
  turns: 0,
  firstTurn: -1,
  lastTurn: -1,
  slugs: 0,
  gate: null as null | { entered: () => void; release: Promise<void> }
}))

vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>()
  return {
    ...actual,
    loadPerson: async (s: Settings, slug: string) => {
      calls.person += 1
      if (calls.firstTurn < 0) calls.firstTurn = calls.turns
      calls.lastTurn = calls.turns
      const gate = calls.gate
      if (gate) {
        calls.gate = null
        gate.entered()
        await gate.release
      }
      return actual.loadPerson(s, slug)
    },
    loadEntitySlugs: (s: Settings, kind: 'person' | 'account' | 'deal') => {
      if (kind === 'person') calls.slugs += 1
      return actual.loadEntitySlugs(s, kind)
    }
  }
})

import { buildBrainContext, resetMatchKeyCacheForTests } from './context'
import { configureMatchKeyPrewarm, PREWARM_QUIET_MS, prewarmBrainMatchKeys } from './match-key-build'
import { getMatchKeyCache } from './match-key-cache'
import { brainDir, writePerson } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'

const settingsFor = (folder: string): Settings => ({ meetingsFolder: folder }) as Settings
const person = (slug: string, aliases: string[] = []): ReturnType<typeof PersonEntitySchema.parse> =>
  PersonEntitySchema.parse({ id: slug, name: slug.replace(/-/g, ' '), aliases, meetings: [] })
const personDir = (s: Settings): string => join(brainDir(s), 'entities', 'person')

describe('match-key build and prewarm', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    resetMatchKeyCacheForTests()
    useStorageForTests()
    folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'asktoto-match-keys-')))
    s = settingsFor(folder)
    calls.person = 0
    calls.slugs = 0
    calls.gate = null
    calls.turns = 0
    calls.firstTurn = -1
    calls.lastTurn = -1
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('a cold build does not hold the event loop, and still finds the entity', async () => {
    const dir = personDir(s)
    mkdirSync(dir, { recursive: true })
    for (let start = 0; start < 1500; start += 64) {
      const end = Math.min(start + 64, 1500)
      const batch: Promise<void>[] = []
      for (let i = start; i < end; i++) {
        const slug = `person-${String(i).padStart(4, '0')}-name`
        batch.push(writeFile(join(dir, `${slug}.json`), JSON.stringify(person(slug))))
      }
      await Promise.all(batch)
    }
    resetMatchKeyCacheForTests()
    // The event loop must get to turn between the first and the last entity read: a build that read them all in one
    // go (synchronously) would show no turn at all. Counted, not timed, so a loaded test machine cannot flip it.
    let ticking = true
    const tick = (): void => {
      calls.turns += 1
      if (ticking) setImmediate(tick)
    }
    setImmediate(tick)
    calls.person = 0
    calls.firstTurn = -1
    const { matched, block } = await buildBrainContext(s, 'what did person 0042 name say?')
    ticking = false
    expect(matched).toBe(true)
    expect(block).toContain('person 0042 name')
    expect(calls.person).toBe(1500)
    expect(calls.lastTurn - calls.firstTurn).toBeGreaterThan(20)
  }, 60_000)

  it('prewarm builds every kind once, so the first ask reads no match keys at all', async () => {
    for (const slug of ['maria-silva', 'tom-becker']) await writePerson(s, slug, person(slug))
    resetMatchKeyCacheForTests()
    await prewarmBrainMatchKeys(s)
    expect(getMatchKeyCache().has(personDir(s))).toBe(true)
    const loads = calls.person
    const slugLists = calls.slugs
    expect(loads).toBe(2)
    const { matched } = await buildBrainContext(s, 'what did Maria Silva promise?')
    expect(matched).toBe(true)
    expect(calls.person).toBe(loads)
    expect(calls.slugs).toBe(slugLists)
  })

  it('concurrent first asks share one build', async () => {
    for (const slug of ['maria-silva', 'tom-becker', 'lars-jensen']) await writePerson(s, slug, person(slug))
    resetMatchKeyCacheForTests()
    calls.person = 0
    calls.slugs = 0
    const results = await Promise.all([
      buildBrainContext(s, 'Maria Silva?'),
      buildBrainContext(s, 'Tom Becker?'),
      buildBrainContext(s, 'Lars Jensen?')
    ])
    expect(results.map((r) => r.matched)).toEqual([true, true, true])
    expect(calls.slugs).toBe(1)
    expect(calls.person).toBe(3)
  })

  it('a writer landing during a build is never lost: the stale list is not stored and the next ask sees the alias', async () => {
    for (const slug of ['maria-silva', 'tom-becker']) await writePerson(s, slug, person(slug))
    resetMatchKeyCacheForTests()
    let entered!: () => void
    const inBuild = new Promise<void>((r) => (entered = r))
    let release!: () => void
    calls.gate = { entered, release: new Promise<void>((r) => (release = r)) }
    const first = buildBrainContext(s, 'who is the boss')
    await inBuild
    await writePerson(s, 'tom-becker', person('tom-becker', ['The Boss'])) // invalidates while the build is held open
    release()
    await first
    expect(getMatchKeyCache().has(personDir(s))).toBe(false)
    const { matched, block } = await buildBrainContext(s, 'who is the boss')
    expect(matched).toBe(true)
    expect(block).toContain('tom becker')
  })

  it('a writer rebuilds the keys in the background after a quiet period, before any ask', async () => {
    for (const slug of ['maria-silva', 'tom-becker']) await writePerson(s, slug, person(slug))
    const timers: Array<{ run: () => void; ms: number; live: boolean }> = []
    configureMatchKeyPrewarm({
      settings: () => s,
      timer: (run, ms) => {
        const t = { run, ms, live: true }
        timers.push(t)
        return () => (t.live = false)
      }
    })
    await prewarmBrainMatchKeys(s)
    await writePerson(s, 'lars-jensen', person('lars-jensen')) // a burst: only the last wakeup may stay live
    await writePerson(s, 'chen-wei', person('chen-wei'))
    expect(getMatchKeyCache().has(personDir(s))).toBe(false)
    const live = timers.filter((t) => t.live)
    expect(live).toHaveLength(1)
    expect(live[0].ms).toBe(PREWARM_QUIET_MS)
    const before = calls.person
    live[0].run()
    await vi.waitFor(() => expect(getMatchKeyCache().has(personDir(s))).toBe(true), { timeout: 10_000 })
    expect(calls.person - before).toBe(4)
    const afterRebuild = calls.person
    const { matched } = await buildBrainContext(s, 'what did Chen Wei say?')
    expect(matched).toBe(true)
    expect(calls.person).toBe(afterRebuild) // the ask itself built nothing
  })

  it('an external change the writers never saw is still caught (full stamp differs, keys rebuilt)', async () => {
    await writePerson(s, 'maria-silva', person('maria-silva'))
    await prewarmBrainMatchKeys(s)
    const dir = personDir(s)
    const cached = getMatchKeyCache().get(dir)
    expect(cached?.entries.map((e) => e.slug)).toEqual(['maria-silva'])
    // simulate a sync-client change: the cache entry survives but its stamp no longer describes the directory
    if (cached)
      getMatchKeyCache().set(dir, {
        ...cached,
        stamp: { ...cached.stamp, mtimeMs: cached.stamp.mtimeMs - 1000, count: 99 }
      })
    const before = calls.person
    const { matched } = await buildBrainContext(s, 'Maria Silva?')
    expect(matched).toBe(true)
    expect(calls.person).toBeGreaterThan(before)
  })
})
