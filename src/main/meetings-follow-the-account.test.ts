import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

import type { Settings } from '@shared/ipc'
import { wikiDir } from './brain/wiki-files'

import { openFirstAccountRecord } from './memory-partition/first-account-record'
import {
  accountTag,
  configureItemOwner,
  currentMark,
  isOpenAccountName,
  openAccountFiles
} from './memory-partition/item-owner'
import { configureMemoryPartitions, resetMemoryAccessForTests } from './memory-partition/memory-access'
import { createMemoryPartitions, type MemoryPartitions } from './memory-partition/memory-partitions'
import { appendIndexRow } from './transcripts'
import { DATA_STORES } from '@shared/data-store-inventory'
import { pathsOf } from './features/data-rights/erasers'

const ONE = accountTag('one@example.com')
const TWO = accountTag('two@example.com')
const oldMeeting = '2026-01-01_100000-old.md'

describe('meetings follow the account to another install', () => {
  let folder: string
  let tag: string | null
  let partition: string

  const open = (partitionId: string, email: string): void => {
    partition = partitionId
    tag = accountTag(email)
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'metis-follow-'))
    configureItemOwner(() => tag)
    configureMemoryPartitions({
      access: () => ({ status: 'ok', partitionId: partition, relRoot: '.brain', legacy: partition === 'legacy' }),
      activate: async () => ({ status: 'signed-out' }),
      verifiedScope: () => null,
      onChange: () => () => undefined
    } as MemoryPartitions)
  })

  afterEach(() => {
    configureItemOwner(null)
    resetMemoryAccessForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('gives an account the same mark on every install', () => {
    open('a'.repeat(24), 'two@example.com')
    const first = currentMark()
    open('c'.repeat(24), 'Two@Example.com ')
    expect(currentMark()).toBe(first)
    expect(first).toBe(`~u-${TWO}`)
    open('legacy', 'two@example.com')
    expect(isOpenAccountName(`2026-01-02_100000-mine${first}.md`)).toBe(true)
  })

  it('keeps items marked by the partition readable', () => {
    open('b'.repeat(24), 'two@example.com')
    expect(isOpenAccountName(`2026-01-02_100000-mine~u-${'b'.repeat(24)}.md`)).toBe(true)
    expect(isOpenAccountName(oldMeeting)).toBe(false)
  })

  it('leaves unmarked items with the recorded account after a reinstall', async () => {
    await expect(openFirstAccountRecord(folder, ONE, 'holds')).resolves.toBe(true)
    // A new install: the other account signs in first.
    await expect(openFirstAccountRecord(folder, TWO, 'adopting')).resolves.toBe(false)
    open('b'.repeat(24), 'two@example.com')
    expect(isOpenAccountName(oldMeeting)).toBe(false)
    // The recorded account sees them even where this install gave it a partition of its own.
    await expect(openFirstAccountRecord(folder, ONE, 'other')).resolves.toBe(true)
    open('a'.repeat(24), 'one@example.com')
    expect(isOpenAccountName(oldMeeting)).toBe(true)
  })

  it('never records an account that does not hold the existing data', async () => {
    await expect(openFirstAccountRecord(folder, TWO, 'other')).resolves.toBe(false)
    await expect(openFirstAccountRecord(folder, ONE, 'adopting')).resolves.toBe(true)
  })

  it('does not create a meetings folder that is not there', async () => {
    const missing = join(folder, 'absent')
    await expect(openFirstAccountRecord(missing, ONE, 'adopting')).resolves.toBe(true)
    expect(existsSync(missing)).toBe(false)
  })

  it('finds an unmarked app file for an account that writes marked ones', () => {
    open('legacy', 'one@example.com')
    expect(openAccountFiles(['memory-1.md']).get('memory-1.md')).toBe('memory-1.md')
  })

  it('does not adopt existing data recorded for another account', async () => {
    let saved: string | null = null
    const roles: string[] = []
    const partitions = createMemoryPartitions({
      source: {
        identity: () => ({ kind: 'verified', scope: { tenantKey: 'a'.repeat(64), ownerKey: 'b'.repeat(64) } })
      },
      ledger: {
        read: async () => saved,
        write: async (text) => {
          saved = text
        }
      },
      firstAccount: async (role) => {
        roles.push(role)
        return false
      }
    })
    await expect(partitions.activate()).resolves.toMatchObject({ status: 'ok', legacy: false })
    expect(roles).toEqual(['adopting'])
    expect(saved).toBeNull()
  })

  it('publishes each account into a wiki of its own', () => {
    const settings = { meetingsFolder: folder } as Settings
    open('legacy', 'one@example.com')
    expect(basename(wikiDir(settings))).toBe('wiki')
    open('b'.repeat(24), 'two@example.com')
    expect(basename(wikiDir(settings))).toBe(`wiki~u-${TWO}`)
  })

  it('keeps a marked item out of the shared index', async () => {
    writeFileSync(join(folder, 'index.md'), '| Date | Title |\n')
    await appendIndexRow(folder, '2026-01-02 10:00', 'private title', 'meeting', 1, `2026-01-02_100000-x~u-${TWO}.md`)
    await appendIndexRow(folder, '2026-01-02 11:00', 'own title', 'meeting', 1, oldMeeting)
    const index = readFileSync(join(folder, 'index.md'), 'utf8')
    expect(index).toContain('own title')
    expect(index).not.toContain('private title')
  })

  it('erases the open account’s own local stores, not another account’s', () => {
    const host = { userData: () => folder, partitionId: () => partition }
    const paths = (id: string): string[] =>
      pathsOf(DATA_STORES.find((entry) => entry.id === id)!, host)!.map((path) => basename(path))
    const id = 'b'.repeat(24)
    open(id, 'two@example.com')
    expect(paths('import-jobs')).toEqual([`import-jobs~u-${id}`])
    expect(paths('graph')).toEqual([`graph~u-${id}`])
    expect(paths('teams-transcripts-synced')).toEqual([`teams-transcripts-synced~u-${id}.json`])
    open('legacy', 'one@example.com')
    expect(paths('import-jobs')).toEqual(['import-jobs'])
  })
})
