/** History's first page: the newest rows, read before the full list and never more files than it shows. */
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import { HISTORY_FIRST_PAGE } from '@shared/history-trace'

let testSettings: Settings
let decoded: string[] = []
let onDecode: (() => void) | undefined
vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => testSettings }))
vi.mock('./transcripts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./transcripts')>()
  return {
    ...original,
    decodeSavedMeetingAsync: (...args: Parameters<typeof original.decodeSavedMeetingAsync>) => {
      decoded.push(args[2] ?? '')
      onDecode?.()
      return original.decodeSavedMeetingAsync(...args)
    }
  }
})

import { stamp } from './features/meetings/transcript-document-format'
import { cachedMeeting } from './history-cache'
import { clearHistoryReadCache, listMeetings, listNewestMeetings } from './history-read'
import { createDatalessDetector } from './infra/storage/dataless'
import { useStorageForTests } from './infra/storage/meetings-storage'

let folder: string
const START = new Date(2024, 0, 1, 9, 0, 0).getTime()
const HOUR = 3_600_000

function save(file: string, date: number, type = 'meeting-transcript'): string {
  const head = ['---', `type: ${type}`, `title: "${file}"`, `date: ${new Date(date).toISOString()}`, '---']
  writeFileSync(join(folder, file), [...head, '', '## Full transcript', '', 'budget review', ''].join('\n'))
  return file
}
/** The n-th meeting, named and dated as the app saves it: a higher n is newer. */
const meeting = (n: number): string => save(`${stamp(START + n * HOUR)}-m${n}.md`, START + n * HOUR)

beforeEach(() => {
  useStorageForTests()
  clearHistoryReadCache()
  decoded = []
  onDecode = undefined
  folder = mkdtempSync(join(tmpdir(), 'metis-first-page-'))
  testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
})

afterEach(() => {
  clearHistoryReadCache()
  rmSync(folder, { recursive: true, force: true })
})

describe('History first page', () => {
  it('reads only the files it shows, out of 2,000, and they are the top of the full list', async () => {
    for (let n = 0; n < 2000; n++) meeting(n)
    const first = await listNewestMeetings(HISTORY_FIRST_PAGE)
    expect(first).toHaveLength(HISTORY_FIRST_PAGE)
    expect(decoded).toHaveLength(HISTORY_FIRST_PAGE)
    expect(first).toEqual((await listMeetings()).slice(0, HISTORY_FIRST_PAGE))
  }, 60_000)

  it('reads no quick note, reads on past a file that is no meeting, and never gives more than was asked for', async () => {
    for (let n = 0; n < 5; n++) meeting(n)
    save(`${stamp(START + 9 * HOUR)}-note-idea.md`, START + 9 * HOUR, 'note')
    expect(await listNewestMeetings(3)).toHaveLength(3)
    expect(decoded).toHaveLength(3)

    clearHistoryReadCache()
    save(`${stamp(START + 8 * HOUR)}-scratch.md`, START + 8 * HOUR, 'scratch')
    const first = await listNewestMeetings(3)
    expect(first.map((row) => row.title)).toEqual([4, 3, 2].map((n) => `${stamp(START + n * HOUR)}-m${n}.md`))
    expect(await listNewestMeetings(1_000_000)).toHaveLength(5)
  })

  it('costs a few cloud-file checks, not one for each file that is no meeting', async () => {
    let checks = 0
    useStorageForTests({
      detector: createDatalessDetector(async (paths) => {
        checks++
        return paths.map(() => 'local' as const)
      })
    })
    for (let n = 0; n < 60; n++) meeting(n)
    for (let n = 60; n < 100; n++) save(`${stamp(START + n * HOUR)}-scratch${n}.md`, START + n * HOUR, 'scratch')
    for (let n = 100; n < 199; n++) meeting(n)
    save(`${stamp(START + 199 * HOUR)}-scratch.md`, START + 199 * HOUR, 'scratch')

    expect(await listNewestMeetings(HISTORY_FIRST_PAGE)).toHaveLength(HISTORY_FIRST_PAGE)
    expect(checks).toBeLessThanOrEqual(4)
  })

  it('leaves to the full list every file whose name does not tell its date', async () => {
    const plain = [meeting(1), meeting(2)]
    const ask = save('ask-0123456789abcdef0123456789abcdef.md', START + 50 * HOUR, 'ask')
    const renamed = save('kickoff.md', START + 40 * HOUR)
    const redated = save(`${stamp(START + 30 * HOUR)}-copied.md`, START - 1000 * HOUR)
    const first = await listNewestMeetings(10)
    expect(first.map((row) => row.file)).toEqual([plain[1], plain[0]])
    const full = (await listMeetings()).map((row) => row.file)
    expect(full).toEqual([ask, renamed, plain[1], plain[0], redated])
  })

  it('counts no words itself, and the full list counts them for the rows it read', async () => {
    const path = join(folder, meeting(1))
    const counted = (): boolean => {
      const { mtimeMs, ctimeMs, size } = statSync(path)
      return cachedMeeting(path, { mtimeMs, ctimeMs, size })?.words !== undefined
    }
    await listNewestMeetings(1)
    expect(counted()).toBe(false)
    await listMeetings()
    expect(counted()).toBe(true)
    expect(decoded).toHaveLength(1)
  })

  it('answers nothing once the owner signed out between two batches', async () => {
    meeting(1)
    save(`${stamp(START + 9 * HOUR)}-scratch.md`, START + 9 * HOUR, 'scratch')
    onDecode = () => {
      onDecode = undefined
      clearHistoryReadCache()
    }
    expect(await listNewestMeetings(1)).toEqual([])
  })
})
