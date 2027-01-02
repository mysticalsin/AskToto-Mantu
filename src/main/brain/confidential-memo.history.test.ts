/** A meeting History has read in this very version is not opened a second time to see whether it is confidential. */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

/** Whether the disk keeps a change time of its own, or only repeats the modified time. `fixed`: it gives every file this
 *  one instead, as FAT and exFAT do on Windows. `file`: what single files show, in milliseconds after their modified
 *  time, and the disk they are on. */
const changeTime = vi.hoisted(() => ({
  real: true,
  fixed: undefined as number | undefined,
  file: new Map<string, { after: number; disk?: number }>()
}))
let testSettings: Settings

vi.mock('electron')
vi.mock('../store', () => ({ getSettings: () => testSettings }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const dated = (read: (path: string) => Promise<import('node:fs').Stats>) => async (path: string) => {
    const st = await read(path)
    const own = changeTime.file.get(basename(path))
    st.ctimeMs = changeTime.fixed ?? st.mtimeMs + (own ? own.after : changeTime.real ? 1 : 0)
    if (own?.disk !== undefined) st.dev = own.disk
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
import { meetingsCorpusStamp, readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from './confidential-memo'

const OPEN = '2024-01-01_090000-open.md'
const CLOSED = '2024-01-01_100000-closed.md'
const FOREIGN = '2024-01-01_110000-foreign.md'
const THIRD = '2024-01-01_120000-third.md'
const OTHER_DISK = -7
let folder: string
/** Ten seconds later at every save: two files written within one tick of the clock would have the same times. */
let savedAt: number

const save = (file: string, ...fields: string[]): void => {
  const path = join(folder, file)
  writeFileSync(path, ['---', 'type: meeting-transcript', ...fields, '---', '', 'budget review', ''].join('\n'))
  savedAt += 10
  utimesSync(path, savedAt, savedAt)
}
const reads = (): string[] => vi.mocked(decodeSavedMeetingAsync).mock.calls.map((call) => String(call[2]))
const hidden = async (): Promise<string[]> => {
  vi.mocked(decodeSavedMeetingAsync).mockClear()
  return [...(await readConfidentialMeetingsMemo(testSettings))].sort()
}

beforeEach(async () => {
  changeTime.real = true
  changeTime.fixed = undefined
  changeTime.file.clear()
  savedAt = Date.UTC(2024, 0, 1) / 1000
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

it('without a change time to prove it is the same file, believes only "confidential"', async () => {
  changeTime.real = false
  await listMeetings()
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([join(folder, OPEN)])
})

it('believes a meeting saved within one tick of the clock, where another file shows that the disk keeps a change time', async () => {
  changeTime.file.set(OPEN, { after: 0 })
  await listMeetings()
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([])
})

it.each([
  ['a change time before the modified one', CLOSED, { after: -1 }],
  ['a later one on another disk', CLOSED, { after: 1, disk: OTHER_DISK }],
  ['a later one of the only file on its disk', OPEN, { after: 1, disk: OTHER_DISK }]
])('%s shows nothing', async (_what, file, shown) => {
  changeTime.real = false
  changeTime.file.set(file, shown)
  save(THIRD, 'title: Weekly')
  await listMeetings()
  expect(await hidden()).toEqual([CLOSED])
  expect(reads().sort()).toEqual([join(folder, OPEN), join(folder, THIRD)])
})

it.each([
  ['before every modified time', Date.UTC(2009, 3, 22)],
  ['after one of them', Date.UTC(2024, 0, 1, 0, 0, 15)]
])('one change time for every file, %s, shows nothing either', async (_when, fixed) => {
  changeTime.fixed = fixed
  await listMeetings()
  expect(await hidden()).toEqual([CLOSED])
  expect(reads()).toEqual([join(folder, OPEN)])
})

it('leaves the number of a disk out of the digest that is kept with saved answers', async () => {
  const before = await meetingsCorpusStamp(testSettings)
  changeTime.file.set(OPEN, { after: 1, disk: OTHER_DISK })
  expect(await meetingsCorpusStamp(testSettings)).toBe(before)
})
