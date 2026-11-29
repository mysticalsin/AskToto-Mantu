import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import { useStorageForTests } from './infra/storage/meetings-storage'
import { listMeetingFileNames, listMeetingFolderFiles } from './history-read'

describe('meeting folder listing for chat open', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-folder-files-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
  })

  it('classifies a general meeting whose title names a sales review', async () => {
    const document = [
      '---',
      'type: meeting-transcript',
      'title: "QBR"',
      'mode: general',
      'date: "2026-01-01T00:00:00.000Z"',
      '---',
      '',
      'Notes',
      ''
    ].join('\n')
    writeFileSync(join(folder, 'qbr.md'), document)
    const rows = await listMeetingFolderFiles()
    expect(rows).toEqual([{ file: 'qbr.md', mode: 'sales' }])
  })

  it('lists names and does not invent a mode for a file that is not a meeting', async () => {
    writeFileSync(join(folder, 'one.md'), 'not a meeting')
    await expect(listMeetingFileNames()).resolves.toEqual(['one.md'])
    await expect(listMeetingFolderFiles()).resolves.toEqual([{ file: 'one.md', mode: '' }])
  })
})
