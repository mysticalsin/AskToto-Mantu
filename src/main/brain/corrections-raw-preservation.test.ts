import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { AccountEntitySchema } from '@shared/brain'

vi.mock('electron')

// Let the real atomic write run, but emulate a cloud copy changing the source after the target write
// starts. This exposes the narrow gap between merge's initial typed read and its later tombstone write.
const cloudRace = vi.hoisted(() => ({ onWriteSuffix: '', sourcePath: '', sourceBytes: '' }))
vi.mock('../transcripts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../transcripts')>()
  return {
    ...actual,
    writeSaved: async (file: string, content: string, encrypt: boolean): Promise<void> => {
      if (cloudRace.onWriteSuffix && file.replace(/\\/g, '/').endsWith(cloudRace.onWriteSuffix)) {
        writeFileSync(cloudRace.sourcePath, cloudRace.sourceBytes, 'utf8')
        cloudRace.onWriteSuffix = ''
      }
      await actual.writeSaved(file, content, encrypt)
    }
  }
})

const { brainDir, writeAccount } = await import('./store')
const { mergeEntities, unmergeEntities } = await import('./corrections')

describe('correction writes preserve invalid cloud-backed entity bytes', () => {
  let folder: string
  let settings: Settings
  const fromId = 'atlas-fabrication'
  const intoId = 'beacon-fabrication'
  const accountPath = (id: string): string => join(brainDir(settings), 'entities', 'account', `${id}.json`)

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'metis-correction-preservation-'))
    settings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    cloudRace.onWriteSuffix = ''
    cloudRace.sourcePath = ''
    cloudRace.sourceBytes = ''
    await writeAccount(settings, fromId, AccountEntitySchema.parse({ id: fromId, name: 'Atlas Fabrication' }))
    await writeAccount(settings, intoId, AccountEntitySchema.parse({ id: intoId, name: 'Beacon Fabrication' }))
  })

  afterEach(() => {
    cloudRace.onWriteSuffix = ''
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('refuses to tombstone a source that became schema-invalid after merge precheck', async () => {
    const invalidBytes = JSON.stringify({ schema_version: 2, id: fromId, name: 'Atlas Fabrication', meetings: 'unavailable' })
    cloudRace.onWriteSuffix = `/entities/account/${intoId}.json`
    cloudRace.sourcePath = accountPath(fromId)
    cloudRace.sourceBytes = invalidBytes

    await expect(mergeEntities(settings, { kind: 'account', fromId, intoId })).rejects.toThrow()
    expect(readFileSync(accountPath(fromId), 'utf8')).toBe(invalidBytes)
  })

  it('does not replace a source tombstone that points to a different merge', async () => {
    const otherTombstone = JSON.stringify({ schema_version: 2, id: fromId, merged_into: 'another-account' })
    cloudRace.onWriteSuffix = `/entities/account/${intoId}.json`
    cloudRace.sourcePath = accountPath(fromId)
    cloudRace.sourceBytes = otherTombstone

    await expect(mergeEntities(settings, { kind: 'account', fromId, intoId })).rejects.toThrow()
    expect(readFileSync(accountPath(fromId), 'utf8')).toBe(otherTombstone)
  })

  it('refuses an unmerge before journaling or restoring either file if its target is schema-invalid', async () => {
    const merged = await mergeEntities(settings, { kind: 'account', fromId, intoId })
    expect(merged.ok).toBe(true)
    const tombstoneBytes = readFileSync(accountPath(fromId))
    const invalidBytes = JSON.stringify({ schema_version: 2, id: intoId, name: 'Beacon Fabrication', meetings: 'unavailable' })
    writeFileSync(accountPath(intoId), invalidBytes, 'utf8')
    const journalPath = join(brainDir(settings), 'corrections.json')
    const journalBytes = readFileSync(journalPath)

    await expect(unmergeEntities(settings, { targetSeq: merged.seq! })).rejects.toThrow()

    expect(readFileSync(accountPath(fromId))).toEqual(tombstoneBytes)
    expect(readFileSync(accountPath(intoId), 'utf8')).toBe(invalidBytes)
    expect(readFileSync(journalPath)).toEqual(journalBytes)
  })

  it('does not restore an old snapshot over a target already merged elsewhere', async () => {
    const merged = await mergeEntities(settings, { kind: 'account', fromId, intoId })
    expect(merged.ok).toBe(true)
    const tombstoneBytes = readFileSync(accountPath(fromId))
    const otherTombstone = JSON.stringify({ schema_version: 2, id: intoId, merged_into: 'another-account' })
    writeFileSync(accountPath(intoId), otherTombstone, 'utf8')
    const journalPath = join(brainDir(settings), 'corrections.json')
    const journalBytes = readFileSync(journalPath)

    await expect(unmergeEntities(settings, { targetSeq: merged.seq! })).rejects.toThrow()

    expect(readFileSync(accountPath(fromId))).toEqual(tombstoneBytes)
    expect(readFileSync(accountPath(intoId), 'utf8')).toBe(otherTombstone)
    expect(readFileSync(journalPath)).toEqual(journalBytes)
  })
})
