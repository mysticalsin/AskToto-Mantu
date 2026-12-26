/** A meeting History has read in this very version is not opened a second time to see whether it is confidential. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

/** Whether the filesystem keeps a change time of its own, or only repeats the modified time. */
const changeTime = vi.hoisted(() => ({ real: true }))
let testSettings: Settings

vi.mock('electron')
vi.mock('../store', () => ({ getSettings: () => testSettings }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const dated = (read: (path: string) => Promise<import('node:fs').Stats>) => async (path: string) => {
    const st = await read(path)
    st.ctimeMs = changeTime.real ? st.mtimeMs + 1 : st.mtimeMs
    return st
  }
  const own = { stat: dated(actual.stat), lstat: dated(actual.lstat) }
  return { ...actual, default: { ...actual, ...own }, ...own }
})
vi.mock('../transcripts', async (original) => {
  const actual = await original<typeof import('../transcripts')>()
  return { ...actual, decodeSavedMeetingAsync: vi.fn(actual.decodeSavedMeetingAsync) }
})

import { clearHistoryReadCache, listMeetings } from '../history-read'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { decodeSavedMeetingAsync } from '../transcripts'
import { readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from './confidential-memo'

const OPEN = '2024-01-01_090000-open.md'
const CLOSED = '2024-01-01_100000-closed.md'
const FOREIGN = '2024-01-01_110000-foreign.md'
let folder: string

const save = (file: string, ...fields: string[]): void =>
  writeFileSync(
    join(folder, file),
    ['---', 'type: meeting-transcript', ...fields, '---', '', 'budget review', ''].join('\n')
  )
const reads = (): string[] => vi.mocked(decodeSavedMeetingAsync).mock.calls.map((call) => String(call[2]))
const hidden = async (): Promise<string[]> => {
  vi.mocked(decodeSavedMeetingAsync).mockClear()
  return [...(await readConfidentialMeetingsMemo(testSettings))].sort()
}

let clock = 0

beforeEach(async () => {
  changeTime.real = true
  clock = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  useStorageForTests()
  clearHistoryReadCache()
  resetConfidentialMemoForTests()
  folder = mkdtempSync(join(tmpdir(), 'asktoto-confhistory-'))
  testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  save(OPEN, 'title: Northwind sync')
  // Not the spelling a History row looks for: the flag has one reader, whoever opened the file.
  save(CLOSED, 'title: Board', 'confidential: True')
})
afterEach(() => {
  vi.restoreAllMocks()
  clearHistoryReadCache()
  rmSync(folder, { recursive: true, force: true })
})

it('opens none of the meetings History has listed, and leaves out the confidential one', async () => {
  expect(await listMeetings()).toHaveLength(2)
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([])
})

it('opens a meeting that changed since, and one whose text History could not read', async () => {
  writeFileSync(join(folder, FOREIGN), Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.alloc(64, 7)]))
  await listMeetings()
  save(OPEN, 'title: Northwind sync', 'confidential: true')
  expect(await hidden()).toEqual([OPEN, CLOSED, FOREIGN].sort())
  expect(reads()).toEqual(expect.arrayContaining([join(folder, OPEN), join(folder, FOREIGN)]))
  expect(reads()).not.toContain(join(folder, CLOSED))
})

it('when ctime equals mtime, reuses History within five minutes and re-reads non-confidential after', async () => {
  changeTime.real = false
  await listMeetings()
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([])
  clock += 5 * 60_000 - 1
  save('2024-01-01_120000-extra.md', 'title: Extra')
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([join(folder, '2024-01-01_120000-extra.md')])
  clock += 1
  save('2024-01-01_130000-later.md', 'title: Later')
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual(expect.arrayContaining([join(folder, OPEN), join(folder, '2024-01-01_130000-later.md')]))
  expect(reads()).not.toContain(join(folder, CLOSED))
})
