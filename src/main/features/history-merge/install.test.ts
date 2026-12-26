import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ meetings: '' }))

vi.mock('../../store', () => ({
  getSettings: () => ({ meetingsFolder: dirs.meetings, encryptTranscripts: false })
}))

import { createDatalessDetector } from '../../infra/storage/dataless'
import { storageAt, useStorageForTests } from '../../infra/storage/meetings-storage'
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

  function saveSixtyAsks(): void {
    for (let i = 0; i < 60; i += 1)
      writeFileSync(join(dirs.meetings, `ask-c_${i.toString(16).padStart(32, '0')}.md`), '# ask')
  }

  it('starts one cloud check for all the saved asks, not one for every few', async () => {
    let checks = 0
    // The real detector: it remembers each verdict, so a file read after the check starts no other one.
    const detector = createDatalessDetector(async (paths) => {
      checks += 1
      return paths.map(() => 'local')
    })
    useStorageForTests({ detector })
    saveSixtyAsks()
    installAskHistorySource(async () => ({ asks: [], fingerprint: 'same', skipped: false }))
    await migrateAsksIfInstalled()
    expect(checks).toBe(1)
  })

  it('reads the saved asks a few at a time: every reader of the folder shares one queue', async () => {
    saveSixtyAsks()
    let open = 0
    let most = 0
    const read = vi.spyOn(storageAt(dirs.meetings), 'read').mockImplementation(async () => {
      open += 1
      most = Math.max(most, open)
      await new Promise((resolve) => setImmediate(resolve))
      open -= 1
      return { status: 'missing' }
    })
    installAskHistorySource(async () => ({ asks: [], fingerprint: 'same', skipped: false }))
    await migrateAsksIfInstalled()
    expect(read).toHaveBeenCalledTimes(60)
    expect(most).toBe(16)
  })

  it('does not drop composer names when the list has no fingerprint yet', async () => {
    noteAskAttachments('dock', [{ name: 'a.txt', bytes: 1 }])
    installAskHistorySource(async () => ({ asks: [], fingerprint: '', skipped: false }))
    await migrateAsksIfInstalled()
    expect(hasPendingAskAttachments()).toBe(true)
  })
})
