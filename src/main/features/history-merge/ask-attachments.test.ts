import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ meetings: '' }))

vi.mock('../../store', () => ({
  getSettings: () => ({ meetingsFolder: dirs.meetings, encryptTranscripts: false })
}))

import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { configureMemoryPartitions } from '../../memory-partition/memory-access'
import type { MemoryPartitions } from '../../memory-partition/memory-partitions'
import { askHistoryVerified, type SavedAsk } from './ask-document'
import { installAskHistorySource, migrateAsksIfInstalled } from './install'
import {
  askAttachmentGeneration,
  attachmentsForAsk,
  bindAskAttachmentLedger,
  clearNotedAttachments,
  forgetAskAttachments,
  hasPendingAskAttachments,
  noteAskAttachments,
  resetAskAttachments
} from './ask-attachments'

const id = `c_${'ab'.repeat(16)}`
const older = `c_${'cd'.repeat(16)}`

describe('ask attachment names', () => {
  beforeEach(() => resetAskAttachments())

  it('stores a basename and drops a path, a blank, and a bad size', () => {
    noteAskAttachments('dock', [
      { name: 'C:\\Users\\x\\a.txt', bytes: 4 },
      { name: '/tmp/b.txt', bytes: -1 },
      { name: '', bytes: 1 },
      { name: '..', bytes: 1 }
    ])
    expect(attachmentsForAsk(id, true)).toEqual([{ name: 'a.txt', bytes: 4 }])
    expect(attachmentsForAsk(id, false)).toEqual([])
  })

  it('puts composer names on the newest ask only, and an id key on that ask', () => {
    noteAskAttachments('dock', [{ name: 'shared.txt', bytes: 2 }])
    noteAskAttachments(id, [{ name: 'own.txt', bytes: 3 }])
    expect(attachmentsForAsk(id, true).map((item) => item.name)).toEqual(['own.txt', 'shared.txt'])
    expect(attachmentsForAsk(older, false).map((item) => item.name)).toEqual([])
    expect(attachmentsForAsk(older, true).map((item) => item.name)).toEqual(['shared.txt'])
  })

  it('caps a key at ten names and clears composer names only when asked', () => {
    noteAskAttachments(
      'dock',
      Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, bytes: i }))
    )
    expect(attachmentsForAsk(id, true)).toHaveLength(10)
    expect(attachmentsForAsk(id, true)[0]?.name).toBe('f2.txt')
    clearNotedAttachments([id], false)
    expect(hasPendingAskAttachments()).toBe(true)
    clearNotedAttachments([id], true)
    expect(hasPendingAskAttachments()).toBe(false)
  })

  it('ignores an empty key', () => {
    noteAskAttachments('', [{ name: 'a.txt', bytes: 1 }])
    expect(hasPendingAskAttachments()).toBe(false)
    expect(askAttachmentGeneration()).toBe(0)
  })

  it('changes generation only when a name is stored', () => {
    const before = askAttachmentGeneration()
    noteAskAttachments('dock', [{ name: 'a.txt', bytes: 1 }])
    expect(askAttachmentGeneration()).toBe(before + 1)
    noteAskAttachments('dock', [{ name: '..', bytes: 1 }])
    expect(askAttachmentGeneration()).toBe(before + 1)
  })
})

describe('ask attachment names after a relaunch', () => {
  const ask: SavedAsk = {
    id,
    updatedAt: 1,
    turns: [{ seq: 1, role: 'user', text: 'hello' }],
    attachments: []
  }
  const named: SavedAsk = { ...ask, attachments: [{ name: 'notes, final.txt', bytes: 4 }] }

  const load = async () => ({
    asks: [{ ...ask, attachments: attachmentsForAsk(id, true) }],
    fingerprint: '',
    skipped: false
  })

  beforeEach(() => {
    dirs.meetings = mkdtempSync(join(tmpdir(), 'metis-ask-names-'))
    bindAskAttachmentLedger(join(dirs.meetings, 'conversations'))
    useStorageForTests()
    resetAskAttachments()
  })

  afterEach(() => {
    installAskHistorySource(null)
    resetAskAttachments()
    bindAskAttachmentLedger(null)
    if (dirs.meetings) rmSync(dirs.meetings, { recursive: true, force: true })
  })

  it('keeps a noted name on the ask after the process map is cleared', async () => {
    noteAskAttachments('dock', [{ name: 'notes, final.txt', bytes: 4 }])
    installAskHistorySource(load)
    await migrateAsksIfInstalled()
    const file = join(dirs.meetings, `ask-${id}.md`)
    expect(askHistoryVerified(readFileSync(file, 'utf8'), named)).toBe(true)

    resetAskAttachments()
    installAskHistorySource(load)
    await migrateAsksIfInstalled()
    expect(askHistoryVerified(readFileSync(file, 'utf8'), named)).toBe(true)
  })

  it('keeps a noted name when the process restarts before the first migration', async () => {
    noteAskAttachments('dock', [{ name: 'notes, final.txt', bytes: 4 }])
    resetAskAttachments()
    installAskHistorySource(load)
    await migrateAsksIfInstalled()
    const file = join(dirs.meetings, `ask-${id}.md`)
    expect(askHistoryVerified(readFileSync(file, 'utf8'), named)).toBe(true)
  })

  it('finishes writing the ledger before noteAskAttachments resolves', async () => {
    const pending = noteAskAttachments('dock', [{ name: 'notes, final.txt', bytes: 4 }])
    expect(pending).toBeInstanceOf(Promise)
    await pending
    const ledger = JSON.parse(readFileSync(join(dirs.meetings, 'conversations', 'ask-attachment-names.json'), 'utf8'))
    expect(ledger.dock).toEqual([{ name: 'notes, final.txt', bytes: 4 }])
  })
})

describe('ask attachment names of two accounts on one computer', () => {
  const second = 'b'.repeat(24)
  const open = (partitionId: string): void =>
    configureMemoryPartitions({
      access: () => ({ status: 'ok', partitionId, relRoot: '.brain', legacy: partitionId === 'legacy' })
    } as unknown as MemoryPartitions)

  beforeEach(() => {
    dirs.meetings = mkdtempSync(join(tmpdir(), 'metis-ask-two-'))
    bindAskAttachmentLedger(dirs.meetings)
    resetAskAttachments()
  })

  afterEach(() => {
    configureMemoryPartitions(null)
    bindAskAttachmentLedger(null)
    rmSync(dirs.meetings, { recursive: true, force: true })
  })

  it('never puts one account waiting name on an ask of the other, and keeps both', async () => {
    open('legacy')
    await noteAskAttachments('dock', [{ name: 'first.txt', bytes: 1 }])
    open(second)
    expect(attachmentsForAsk(id, true)).toEqual([])
    await noteAskAttachments('dock', [{ name: 'second.txt', bytes: 2 }])
    expect(attachmentsForAsk(id, true).map((item) => item.name)).toEqual(['second.txt'])
    open('legacy')
    expect(attachmentsForAsk(id, true).map((item) => item.name)).toEqual(['first.txt'])
  })

  it('forgets the open account waiting names once its files are erased, so a later note cannot rewrite them', async () => {
    open('legacy')
    await noteAskAttachments('dock', [{ name: 'first.txt', bytes: 1 }])
    open(second)
    await noteAskAttachments('dock', [{ name: 'erased.txt', bytes: 2 }])
    forgetAskAttachments()
    await noteAskAttachments('dock', [{ name: 'after.txt', bytes: 3 }])
    expect(attachmentsForAsk(id, true).map((item) => item.name)).toEqual(['after.txt'])
    open('legacy')
    expect(attachmentsForAsk(id, true).map((item) => item.name)).toEqual(['first.txt'])
  })
})
