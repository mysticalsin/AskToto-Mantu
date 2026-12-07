import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { PersonEntitySchema } from '@shared/brain'

vi.mock('electron')

import { areBrainContextRecordsCurrent, areBrainContextSourcesCurrent, buildBrainContextWithSources } from './context'
import { readIndex, writeIndex, writePerson } from './store'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'

const sha = (v: string): string => createHash('sha256').update(v).digest('hex')

describe('dispatch-time proofs read their files together and still answer the same', () => {
  let folder: string
  let s: Settings
  let rootId: string
  const files = Array.from({ length: 9 }, (_, i) => `m${i}.md`)
  const refs = () => files.map((file) => ({ kind: 'meeting' as const, source: file, sourceRootId: rootId, sourceDigest: sha(`body ${file}`) }))

  beforeEach(async () => {
    useStorageForTests()
    configureMeetingSpeechReadLimitBytes(1024 * 1024)
    folder = mkdtempSync(join(tmpdir(), 'asktoto-proofs-'))
    s = { meetingsFolder: folder } as Settings
    rootId = sha(realpathSync.native(folder))
    const ingested: Record<string, { at: number; ok: boolean; sourceRootId: string; sourceDigest: string }> = {}
    for (const file of files) {
      writeFileSync(join(folder, file), `body ${file}`)
      ingested[file] = { at: 1, ok: true, sourceRootId: rootId, sourceDigest: sha(`body ${file}`) }
    }
    await settleBrainWritesForTests()
    await writeIndex(s, { ...readIndex(s), ingested })
    await settleBrainWritesForTests()
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('sources: nine current files prove true', async () => {
    expect(await areBrainContextSourcesCurrent(s, refs())).toBe(true)
  })

  it('sources: one edited file among nine (past the first concurrent group) fails the whole proof', async () => {
    writeFileSync(join(folder, 'm8.md'), 'edited')
    expect(await areBrainContextSourcesCurrent(s, refs())).toBe(false)
  })

  it('sources: a reference whose digest is not the ingested one fails, a repeated reference is ignored', async () => {
    const list = refs()
    expect(await areBrainContextSourcesCurrent(s, [...list, list[0]!])).toBe(true)
    expect(await areBrainContextSourcesCurrent(s, [{ ...list[2]!, sourceDigest: sha('other') }])).toBe(false)
  })

  it('sources: an empty list or a reference to a missing receipt never proves', async () => {
    expect(await areBrainContextSourcesCurrent(s, [])).toBe(false)
    expect(await areBrainContextSourcesCurrent(s, [{ ...refs()[0]!, source: 'ghost.md' }])).toBe(false)
  })

  it('records: current files prove true, an edited entity fails', async () => {
    for (const slug of ['maria-silva', 'tom-becker', 'nadia-haddad']) {
      await writePerson(s, slug, PersonEntitySchema.parse({ id: slug, name: slug.replace('-', ' '), aliases: [], meetings: [] }))
    }
    await settleBrainWritesForTests()
    const hit = await buildBrainContextWithSources(s, 'maria silva tom becker nadia haddad')
    expect(hit.recordFingerprints?.length).toBe(3)
    expect(await areBrainContextRecordsCurrent(s, hit.recordFingerprints)).toBe(true)
    await writePerson(s, 'tom-becker', PersonEntitySchema.parse({ id: 'tom-becker', name: 'tom becker', aliases: ['tb'], meetings: [] }))
    await settleBrainWritesForTests()
    expect(await areBrainContextRecordsCurrent(s, hit.recordFingerprints)).toBe(false)
  })

  it('records: a duplicate or malformed fingerprint never proves', async () => {
    const fp = { kind: 'person' as const, slug: 'maria-silva', digest: 'a'.repeat(64) }
    expect(await areBrainContextRecordsCurrent(s, [fp, fp])).toBe(false)
    expect(await areBrainContextRecordsCurrent(s, [{ ...fp, digest: 'short' }])).toBe(false)
    expect(await areBrainContextRecordsCurrent(s, [])).toBe(false)
  })
})
