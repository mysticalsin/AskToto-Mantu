import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import { scanMeetingSources } from './brain/inputs'
import { listMeetingFileNames, listMeetings, searchMeetings } from './history-read'
import { useStorageForTests } from './infra/storage/meetings-storage'
import { safeMeetingBasename } from './meeting-path'
import { configureMemoryPartitions, resetMemoryAccessForTests } from './memory-partition/memory-access'
import type { MemoryAccess, MemoryPartitions } from './memory-partition/memory-partitions'
import { saveNote } from './transcripts'

const FIRST: MemoryAccess = { status: 'ok', partitionId: 'legacy', relRoot: '.brain', legacy: true }
const otherId = 'b'.repeat(24)
const SECOND: MemoryAccess = { status: 'ok', partitionId: otherId, relRoot: `.brain-p-${otherId}`, legacy: false }
const NOBODY: MemoryAccess = { status: 'signed-out' }

let open: MemoryAccess

const document = (title: string): string =>
  [
    '---',
    'type: meeting-transcript',
    `title: "${title}"`,
    'date: "2026-01-01T10:00:00.000Z"',
    '---',
    '',
    'harbour',
    ''
  ].join('\n')

describe('saved items stay with the account that made them', () => {
  let folder: string
  const earlier = '2026-01-01_100000-earlier.md'
  const later = `2026-01-02_100000-later~u-${otherId}.md`

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'metis-account-items-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    open = FIRST
    configureMemoryPartitions({
      access: () => open,
      activate: async () => open,
      verifiedScope: () => null,
      onChange: () => () => undefined
    } as MemoryPartitions)
    writeFileSync(join(folder, earlier), document('Earlier'))
    writeFileSync(join(folder, later), document('Later'))
  })

  afterEach(() => {
    resetMemoryAccessForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('lists and searches only the open account, and the first account finds everything again', async () => {
    const seen = async (): Promise<string[]> => (await listMeetings()).map((row) => row.file)
    await expect(seen()).resolves.toEqual([earlier])
    open = SECOND
    await expect(seen()).resolves.toEqual([later])
    expect((await searchMeetings('harbour')).hits.map((hit) => hit.file)).toEqual([later])
    open = FIRST
    await expect(seen()).resolves.toEqual([earlier])
    expect(existsSync(join(folder, later))).toBe(true)
  })

  it('shows no recorded account’s items while no account is open', async () => {
    open = NOBODY
    await expect(listMeetingFileNames()).resolves.toEqual([])
    expect(readdirSync(folder)).toHaveLength(2)
  })

  it('refuses another account’s item by name', () => {
    expect(safeMeetingBasename(later)).toBeNull()
    expect(safeMeetingBasename(earlier)).toBe(earlier)
    open = SECOND
    expect(safeMeetingBasename(earlier)).toBeNull()
    expect(safeMeetingBasename(later)).toBe(later)
  })

  it('records the open account on a new note', async () => {
    open = SECOND
    const name = basename(await saveNote(testSettings, { title: 'Note', question: 'q', answer: 'a', mode: 'meeting' }))
    expect(name).toContain(`~u-${otherId}`)
    await expect(listMeetingFileNames()).resolves.toContain(name)
    open = FIRST
    await expect(listMeetingFileNames()).resolves.not.toContain(name)
  })

  it('gives the second brain only the open account’s meetings', async () => {
    open = SECOND
    const own = (await scanMeetingSources(testSettings))[0]
    expect(own?.sources.map((source) => source.key)).toEqual([later])
  })
})
