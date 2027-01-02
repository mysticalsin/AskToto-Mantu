/** History's listing: a folder that does not answer is not an empty library, and a list asked for while one is
 *  being read sees what was saved meanwhile. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'

let testSettings: Settings
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))

import {
  clearHistoryReadCache,
  listMeetingFileNames,
  listMeetings,
  listNewestMeetings,
  searchMeetings
} from './history-read'
import type { StorageFs } from './infra/storage/gateway'
import { useStorageForTests } from './infra/storage/meetings-storage'

const NOT_ANSWERED = 'The meetings folder did not answer.'

let folder: string
/** How the next directory listings behave. */
let listing: () => Promise<void>
/** Held before every file read. */
let reading: Promise<void>
let listings = 0
let fileReads = 0

const fs: StorageFs = {
  readdir: async (path) => {
    listings++
    await listing()
    return readdir(path)
  },
  readFile: async (path) => {
    fileReads++
    await reading
    return readFile(path)
  },
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  lstat: async (path) => ({ isSymbolicLink: (await lstat(path)).isSymbolicLink() })
}

function save(n: number): string {
  const file = `2026-01-0${n}_100000-m${n}.md`
  const head = ['---', 'type: meeting-transcript', `title: "m${n}"`, `date: 2026-01-0${n}T10:00:00.000Z`, '---']
  writeFileSync(join(folder, file), [...head, '', '## Full transcript', '', 'budget review', ''].join('\n'))
  return file
}

/** The three questions History asks. */
const questions: Array<[string, () => Promise<unknown>]> = [
  ['the list', () => listMeetings()],
  ['the first page', () => listNewestMeetings(10)],
  ['a search', () => searchMeetings('budget')]
]

beforeEach(() => {
  useStorageForTests({ fs })
  clearHistoryReadCache()
  listing = () => Promise.resolve()
  reading = Promise.resolve()
  listings = 0
  fileReads = 0
  folder = mkdtempSync(join(tmpdir(), 'metis-listing-'))
  testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
})

afterEach(() => {
  clearHistoryReadCache()
  rmSync(folder, { recursive: true, force: true })
})

describe('a meetings folder that does not answer', () => {
  it.each(questions)('fails %s when the folder cannot be read', async (_name, ask) => {
    save(1)
    listing = () => Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
    await expect(ask()).rejects.toThrow(NOT_ANSWERED)
  })

  it('fails the list when the folder does not answer in time', async () => {
    listing = () => new Promise(() => undefined)
    await expect(listMeetings()).rejects.toThrow(NOT_ANSWERED)
  }, 10_000)

  it.each(questions)('fails %s when the drive the folder is on is away', async (_name, ask) => {
    testSettings = { ...testSettings, meetingsFolder: join(folder, 'drive', 'meetings') }
    await expect(ask()).rejects.toThrow(NOT_ANSWERED)
  })

  // Saved chats live outside the meetings folder: a throw here would refuse all of them.
  it('says that the names are unknown to the saved chats that ask for them', async () => {
    save(1)
    listing = () => Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
    await expect(listMeetingFileNames()).resolves.toBeNull()
  })

  it('answers an empty library for a folder that is not there, or was removed by hand', async () => {
    save(1)
    expect(await listMeetings()).toHaveLength(1)
    rmSync(folder, { recursive: true, force: true })
    await expect(listMeetings()).resolves.toEqual([])
    await expect(listNewestMeetings(10)).resolves.toEqual([])
    await expect(searchMeetings('budget')).resolves.toEqual({ hits: [], total: 0 })
  })

  // Only a Mac mounts a volume as a folder of /Volumes; node's Windows paths cannot stand in for that.
  it.skipIf(process.platform === 'win32')('takes a Mac volume that is away for unanswered, not for empty', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      useStorageForTests({
        fs: { ...fs, readdir: async (path) => (path === '/Volumes' ? [] : readdir(path)) }
      })
      testSettings = { ...testSettings, meetingsFolder: `/Volumes/metis-absent-${process.pid}` }
      await expect(listMeetings()).rejects.toThrow(NOT_ANSWERED)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('reads no file again once the folder is back', async () => {
    save(1)
    await listMeetings()
    listing = () => Promise.reject(new Error('EIO'))
    await expect(listMeetings()).rejects.toThrow(NOT_ANSWERED)
    listing = () => Promise.resolve()
    reading = Promise.reject(new Error('read again'))
    reading.catch(() => undefined)
    expect((await listMeetings()).map((row) => row.title)).toEqual(['m1'])
  })
})

describe('a list asked for while one is being read', () => {
  /** Starts a run that has its names and is held on the file behind them. */
  async function heldRun(): Promise<{ first: ReturnType<typeof listMeetings>; release: () => void }> {
    save(1)
    let release: () => void = () => undefined
    reading = new Promise((resolve) => (release = resolve))
    const first = listMeetings()
    await vi.waitFor(() => expect(fileReads).toBe(1))
    return { first, release }
  }

  it('gets one shared run that starts afterwards, so it sees the meeting saved meanwhile', async () => {
    const { first, release } = await heldRun()
    save(2)
    const second = listMeetings()
    expect(listMeetings()).toBe(second)
    release()
    expect(await first).toHaveLength(1)
    expect((await second).map((row) => row.title)).toEqual(['m2', 'm1'])
    expect(listings).toBe(2)
  })

  it('still runs when the run before it failed', async () => {
    let fail: () => void = () => undefined
    listing = () => new Promise((_resolve, reject) => (fail = () => reject(new Error('EIO'))))
    const first = listMeetings()
    const refused = expect(first).rejects.toThrow(NOT_ANSWERED)
    await vi.waitFor(() => expect(listings).toBe(1))
    listing = () => Promise.resolve()
    save(1)
    const second = listMeetings()
    fail()
    await refused
    expect(await second).toHaveLength(1)
  })

  it('is dropped by a sign-out, and the next owner gets a run of its own', async () => {
    const { first, release } = await heldRun()
    const queued = listMeetings()
    const dropped = expect(queued).rejects.toThrow('session')
    clearHistoryReadCache()
    const next = listMeetings()
    expect(next).not.toBe(queued)
    release()
    await dropped
    await first
    expect(await next).toHaveLength(1)
    expect(listings).toBe(2)
  })
})
