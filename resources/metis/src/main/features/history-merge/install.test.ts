import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ meetings: '' }))

vi.mock('../../store', () => ({
  getSettings: () => ({ meetingsFolder: dirs.meetings, encryptTranscripts: false })
}))

import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { askHistoryVerified } from './ask-document'
import { hasPendingAskAttachments, noteAskAttachments, resetAskAttachments } from './ask-attachments'
import { installAskHistorySource, migrateAsksIfInstalled } from './install'

const id = `c_${'ab'.repeat(16)}`

describe('ask history install', () => {
  beforeEach(() => {
    dirs.meetings = mkdtempSync(join(tmpdir(), 'metis-ask-install-'))
    useStorageForTests()
  })

  afterEach(() => {
    installAskHistorySource(null)
    resetAskAttachments()
    if (dirs.meetings) rmSync(dirs.meetings, { recursive: true, force: true })
  })

  it('does not re-enter while a load is already running', async () => {
    let calls = 0
    installAskHistorySource(async () => {
      calls += 1
      await migrateAsksIfInstalled()
      return { asks: [], fingerprint: 'same', skipped: true }
    })
    await migrateAsksIfInstalled()
    expect(calls).toBe(1)
  })

  it('does nothing when no source is installed', async () => {
    installAskHistorySource(null)
    await expect(migrateAsksIfInstalled()).resolves.toBeUndefined()
  })

  it('keeps a name that arrives while the asks are loading', async () => {
    installAskHistorySource(async () => {
      noteAskAttachments('dock', [{ name: 'late.txt', bytes: 2 }])
      return {
        asks: [{ id, updatedAt: 1, turns: [], attachments: [] }],
        fingerprint: `${id}:1:0`,
        skipped: false
      }
    })
    await migrateAsksIfInstalled()
    const text = readFileSync(join(dirs.meetings, `ask-${id}.md`), 'utf8')
    expect(askHistoryVerified(text, { id, updatedAt: 1, turns: [], attachments: [] })).toBe(true)
    expect(hasPendingAskAttachments()).toBe(true)
  })

  it('does not drop composer names when the list has no fingerprint yet', async () => {
    noteAskAttachments('dock', [{ name: 'a.txt', bytes: 1 }])
    installAskHistorySource(async () => ({ asks: [], fingerprint: '', skipped: false }))
    await migrateAsksIfInstalled()
    expect(hasPendingAskAttachments()).toBe(true)
  })
})
