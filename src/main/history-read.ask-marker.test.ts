import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import { useStorageForTests } from './infra/storage/meetings-storage'
import { listMeetings, searchMeetings } from './history-read'
import { askHistoryDocument } from './features/history-merge/ask-document'
import { installAskHistorySource } from './features/history-merge/install'

const id = `c_${'ab'.repeat(16)}`
const marker = '<!-- metis-speech-provenance:v1 -->'

describe('an ask that contains a speech-frame marker', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    installAskHistorySource(null)
    folder = mkdtempSync(join(tmpdir(), 'metis-ask-marker-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    installAskHistorySource(null)
    rmSync(folder, { recursive: true, force: true })
  })

  it('stays readable in History and search', async () => {
    const document = askHistoryDocument({
      id,
      updatedAt: 1_700_000_000_000,
      turns: [{ seq: 1, role: 'user', text: marker }],
      attachments: []
    })
    expect(document).not.toBeNull()
    const file = `ask-${id}.md`
    writeFileSync(join(folder, file), document!)

    const row = (await listMeetings()).find((meeting) => meeting.file === file)
    expect(row?.title).toBe(marker)
    expect(row?.title ?? '').not.toContain('Could not read this meeting file')
    const found = await searchMeetings('metis-speech-provenance')
    expect(found.hits.some((hit) => hit.file === file && hit.snippet.includes(marker))).toBe(true)
  })

  it('leaves a copy without a turn out of History and search, and keeps its file', async () => {
    const file = `ask-${id}.md`
    writeFileSync(join(folder, file), askHistoryDocument({ id, updatedAt: 1, turns: [], attachments: [] })!)

    expect(await listMeetings()).toEqual([])
    expect((await searchMeetings('Ask')).hits).toEqual([])
    expect(existsSync(join(folder, file))).toBe(true)
  })
})
