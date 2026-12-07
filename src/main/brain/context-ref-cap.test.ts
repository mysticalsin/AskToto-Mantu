import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { PersonEntitySchema } from '@shared/brain'

vi.mock('electron')

import { areBrainContextSourcesCurrent, buildBrainContextWithSources, resetMatchKeyCacheForTests } from './context'
import { createBrainContextEnvelope } from './context-envelope'
import { readIndex, writeIndex, writePerson } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'

const sha = (v: string): string => createHash('sha256').update(v).digest('hex')
const OWNER = { authSessionGeneration: 1, contextRevision: 1, brainRevision: 1, profileKey: 'a'.repeat(64) }

/**
 * A person met in many meetings used to push the context over the 64-source cap, and the whole block was then
 * dropped as unavailable: the people the user knows best got no grounding at all. Now an entity whose sources do not
 * fit is left out whole (its line, its record proof and its sources), and the rest keeps its full proof.
 */
describe('brain context source cap', () => {
  let folder: string
  let s: Settings

  beforeEach(async () => {
    useStorageForTests()
    configureMeetingSpeechReadLimitBytes(1024 * 1024)
    resetMatchKeyCacheForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-refcap-'))
    s = { meetingsFolder: folder } as Settings
    const rootId = sha(realpathSync.native(folder))
    const ingested: Record<string, { at: number; ok: boolean; sourceRootId: string; sourceDigest: string }> = {}
    const meetingsOf = (from: number) =>
      Array.from({ length: 30 }, (_, k) => {
        const file = `m${from + k}.md`
        writeFileSync(join(folder, file), `body ${file}`)
        ingested[file] = { at: 1, ok: true, sourceRootId: rootId, sourceDigest: sha(`body ${file}`) }
        return { file, date: '2026-06-01', title: 'Call', sourceRootId: rootId }
      })
    for (const [i, slug] of ['ana-one', 'ben-two', 'cy-three'].entries()) {
      await writePerson(s, slug, PersonEntitySchema.parse({ id: slug, name: slug.replace('-', ' '), aliases: [], meetings: meetingsOf(i * 30) }))
    }
    await settleBrainWritesForTests()
    await writeIndex(s, { ...readIndex(s), ingested })
    await settleBrainWritesForTests()
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('keeps the entities that fit instead of dropping every one', async () => {
    const hit = await buildBrainContextWithSources(s, 'what do ana one, ben two and cy three think about the renewal')
    expect(hit.matched).toBe(true)
    expect(hit.sourceReferencesComplete).toBe(true)
    expect(hit.sourceReferences.length).toBeLessThanOrEqual(64)
    expect(hit.recordFingerprints?.map((r) => r.slug)).toEqual(['ana-one', 'ben-two'])
    expect(hit.block).toContain('ana one')
    expect(hit.block).toContain('ben two')
    expect(hit.block).not.toContain('cy three')
    expect(createBrainContextEnvelope(OWNER, hit).status).toBe('ready')
  })

  it('what is kept still proves current against its files', async () => {
    const hit = await buildBrainContextWithSources(s, 'ana one, ben two and cy three')
    expect(await areBrainContextSourcesCurrent(s, hit.sourceReferences)).toBe(true)
  })

  it('a later entity that alone exceeds the cap is left out rather than half-proved', async () => {
    const rootId = sha(realpathSync.native(folder))
    const index = readIndex(s)
    const ingested = { ...index.ingested }
    const many = Array.from({ length: 70 }, (_, k) => {
      const file = `big${k}.md`
      writeFileSync(join(folder, file), `body ${file}`)
      ingested[file] = { at: 1, ok: true, sourceRootId: rootId, sourceDigest: sha(`body ${file}`) }
      return { file, date: '2026-06-01', title: 'Call', sourceRootId: rootId }
    })
    await writePerson(s, 'dee-big', PersonEntitySchema.parse({ id: 'dee-big', name: 'dee big', aliases: [], meetings: many }))
    await settleBrainWritesForTests()
    await writeIndex(s, { ...index, ingested })
    await settleBrainWritesForTests()
    const hit = await buildBrainContextWithSources(s, 'dee big and ana one')
    expect(hit.recordFingerprints?.map((r) => r.slug)).toEqual(['ana-one'])
    expect(hit.sourceReferencesComplete).toBe(true)
  })
})
