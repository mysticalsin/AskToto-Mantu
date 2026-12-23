import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { TranscriptSaveReceiptStore } from '../../transcript-save-receipts'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { draftCleanupCandidates } from '../../transcript-draft-cleanup'
import { writeMeetingOnce } from './save-identity'
import { keptMeetingsDir } from './kept-meeting-path'
import { restoreKeptMeetings } from './unsaved-meeting-keep'

vi.mock('electron')
const account = vi.hoisted(() => ({ scope: 'legacy' }))
vi.mock('../../account-settings', async (original) => ({
  ...(await original<typeof import('../../account-settings')>()),
  accountScope: () => account.scope
}))

const STARTED_AT = Date.parse('2026-10-21T15:00:00.000Z')
const meeting: SaveMeeting = {
  title: 'Planning',
  mode: 'meeting',
  startedAt: STARTED_AT,
  lines: [{ speaker: 'them', text: 'we agreed on the plan', t: STARTED_AT }],
  recap: ''
}

let root: string
let folder: string
let settings: Settings

beforeEach(() => {
  account.scope = 'legacy'
  useStorageForTests()
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kept-meeting-')))
  folder = join(root, 'meetings')
  settings = { meetingsFolder: folder, autoSaveTranscripts: true } as Settings
  vi.spyOn(app, 'getPath').mockReturnValue(root)
})

afterEach(() => {
  if (existsSync(folder)) chmodSync(folder, 0o700)
  rmSync(root, { recursive: true, force: true })
})

const save = () =>
  writeMeetingOnce({ completed: new Set() }, settings, meeting, new TranscriptSaveReceiptStore(), undefined)

// A read-only folder cannot be made this way on Windows or as root.
const readOnlyWorks = process.platform !== 'win32' && process.getuid?.() !== 0

describe.runIf(readOnlyWorks)('a meeting the folder refused is not lost', () => {
  it('keeps a copy on this computer and puts it back once the folder can be written', async () => {
    mkdirSync(folder)
    chmodSync(folder, 0o500)
    await expect(save()).rejects.toThrow()
    expect(readdirSync(keptMeetingsDir())).toHaveLength(1)

    await restoreKeptMeetings(settings)
    expect(readdirSync(keptMeetingsDir())).toHaveLength(1) // still refused: the copy stays

    chmodSync(folder, 0o700)
    await restoreKeptMeetings(settings)
    expect(readdirSync(folder).filter((n) => n.startsWith('.autosave-draft-'))).toHaveLength(1)
    expect(readdirSync(keptMeetingsDir())).toHaveLength(0)
  })

  it('counts the kept copy among the drafts that a later save or Disregard removes', () => {
    const kept = draftCleanupCandidates(settings, STARTED_AT).filter((f) => f.startsWith(keptMeetingsDir()))
    expect(kept).toHaveLength(1)
  })
})

describe('a kept meeting stays with its account', () => {
  it('is put back only while the account that recorded it is open', async () => {
    const kept = '.autosave-draft-2026-10-21_150000-000.md'
    mkdirSync(keptMeetingsDir(), { recursive: true })
    writeFileSync(join(keptMeetingsDir(), kept), 'first account')

    account.scope = 'b'.repeat(24)
    await restoreKeptMeetings(settings)
    expect(readdirSync(keptMeetingsDir())).toEqual([kept])

    account.scope = 'legacy'
    await restoreKeptMeetings(settings)
    expect(readdirSync(folder)).toContain(kept)
    expect(readdirSync(keptMeetingsDir())).toEqual([])
  })
})
