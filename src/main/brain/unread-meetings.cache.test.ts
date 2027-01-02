import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainIndex } from '@shared/brain'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('../store', () => ({ getSettings: () => testSettings }))

import { configureMeetingSpeechLimits } from '../features/meetings/meeting-speech'
import { clearHistoryReadCache, listMeetings } from '../history-read'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { TEST_SPEECH_READ_LIMITS } from './__fixtures__/speech-read-policy'
import { unreadMeetings } from './unread-meetings'

const FILE = '2026-06-01_100000-cached-unread.md'
const NOTE = [
  '---',
  'type: meeting-transcript',
  'title: "Cached Unread Sync"',
  'date: "2026-06-01T10:00:00.000Z"',
  'attendees:',
  '  - Alice Smith <alice@example.com>',
  '  - Bob Jones',
  '---',
  '',
  '## Full transcript',
  '',
  '**[10:00:00] Them:** Hello.',
  ''
].join('\n')

describe('unreadMeetings history-cache reuse', () => {
  let folder: string

  beforeEach(() => {
    useStorageForTests()
    configureMeetingSpeechLimits(TEST_SPEECH_READ_LIMITS)
    clearHistoryReadCache()
    folder = mkdtempSync(join(tmpdir(), 'metis-unread-cache-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    useStorageForTests()
    configureMeetingSpeechLimits(undefined)
    clearHistoryReadCache()
    rmSync(folder, { recursive: true, force: true })
  })

  it('lists a meeting under the day the person lived, not the UTC day', async () => {
    const before = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      writeFileSync(join(folder, FILE), NOTE.replace('2026-06-01T10:00', '2026-06-02T01:30'))
      const { unread } = await unreadMeetings(
        testSettings,
        { [FILE]: { at: 1, ok: false, sourceVersion: '1' } },
        new Set()
      )
      expect(unread.map((meeting) => meeting.date)).toEqual(['2026-06-01'])
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  it('reuses stat-validated History cached text instead of re-reading unread meetings', async () => {
    writeFileSync(join(folder, FILE), NOTE)
    await listMeetings()

    const reads: string[] = []
    const read = async (path: string): Promise<Buffer> => {
      reads.push(path)
      return readFile(path)
    }
    useStorageForTests({
      fs: {
        readdir: (path) => readdir(path),
        readFile: read,
        readFileBounded: read,
        realpath: (path) => realpath(path),
        stat: (path) => stat(path),
        lstat: async (path) => {
          const stats = await lstat(path)
          return { isSymbolicLink: stats.isSymbolicLink(), stats }
        }
      }
    })

    const ledger: BrainIndex['ingested'] = { [FILE]: { at: 1, ok: false, sourceVersion: '1' } }
    const result = await unreadMeetings(testSettings, ledger, new Set())

    expect(result.unread).toEqual([
      {
        file: FILE,
        title: 'Cached Unread Sync',
        date: '2026-06-01',
        attendees: ['Alice Smith', 'Bob Jones'],
        state: 'waiting'
      }
    ])
    expect(reads).toEqual([])

    // Marking the file confidential on disk changes its stamp and must exclude it.
    writeFileSync(
      join(folder, FILE),
      NOTE.replace('title: "Cached Unread Sync"', 'title: "Cached Unread Sync"\nconfidential: true')
    )
    const afterFlag = await unreadMeetings(testSettings, ledger, new Set())
    expect(afterFlag.unread).toEqual([])
    expect(afterFlag.unread_total).toEqual({ waiting: 0, failed: 0 })
  })

  it('still fails closed on missing speech limits or symlinks even when History cache is warm', async () => {
    const file = '2026-06-02_100000-guarded-unread.md'
    writeFileSync(join(folder, file), NOTE)
    await listMeetings()

    const ledger: BrainIndex['ingested'] = { [file]: { at: 2, ok: false, sourceVersion: '2' } }
    configureMeetingSpeechLimits(undefined)
    const noLimits = await unreadMeetings(testSettings, ledger, new Set())
    expect(noLimits.unread).toEqual([])
    expect(noLimits.unread_total).toEqual({ waiting: 1, failed: 0 })

    configureMeetingSpeechLimits({ ...TEST_SPEECH_READ_LIMITS, maxPayloadBytes: 10 })
    const tooLarge = await unreadMeetings(testSettings, ledger, new Set())
    expect(tooLarge.unread).toEqual([])
    expect(tooLarge.unread_total).toEqual({ waiting: 1, failed: 0 })

    configureMeetingSpeechLimits(TEST_SPEECH_READ_LIMITS)
    useStorageForTests({
      fs: {
        readdir: (path) => readdir(path),
        readFile: (path) => readFile(path),
        readFileBounded: (path) => readFile(path),
        realpath: (path) => realpath(path),
        stat: (path) => stat(path),
        lstat: async (path) => {
          const stats = await lstat(path)
          return { isSymbolicLink: path.endsWith(file), stats }
        }
      }
    })
    const symlinked = await unreadMeetings(testSettings, ledger, new Set())
    expect(symlinked.unread).toEqual([])
    expect(symlinked.unread_total).toEqual({ waiting: 1, failed: 0 })
  })
})
