import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'

/** Whether the disk keeps a change time of its own, or only repeats the modified time. `same`: files saved within one
 *  tick of the clock, whose times are equal on any disk. */
const changeTime = vi.hoisted(() => ({ real: true, same: new Set<string>() }))

vi.mock('electron')
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const stat = async (path: string, options?: object) => {
    const st = (await actual.stat(path, options as never)) as import('node:fs').Stats
    st.ctimeMs = changeTime.real && !changeTime.same.has(basename(path)) ? st.mtimeMs + 1 : st.mtimeMs
    return st
  }
  return { ...actual, default: { ...actual, stat }, stat }
})
vi.mock('../transcripts', async (original) => {
  const actual = await original<typeof import('../transcripts')>()
  return { ...actual, decodeSavedMeetingAsync: vi.fn(actual.decodeSavedMeetingAsync) }
})

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { decodeSavedMeetingAsync } from '../transcripts'
import { readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from './confidential-memo'

const reads = vi.mocked(decodeSavedMeetingAsync)

describe('how long "not confidential" is believed', () => {
  let folder: string
  let s: Settings
  let clock: number
  let savedAt: number
  /** Ten seconds later at every save: two files written within one tick of the clock would have the same times. */
  const save = (file: string, text: string): void => {
    writeFileSync(join(folder, file), text)
    savedAt += 10
    utimesSync(join(folder, file), savedAt, savedAt)
  }
  const ask = async (): Promise<number> => {
    reads.mockClear()
    await readConfidentialMeetingsMemo(s)
    return reads.mock.calls.length
  }
  beforeEach(() => {
    useStorageForTests()
    resetConfidentialMemoForTests()
    changeTime.same.clear()
    clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    folder = mkdtempSync(join(tmpdir(), 'asktoto-confage-'))
    s = { meetingsFolder: folder } as Settings
    savedAt = Date.UTC(2024, 0, 1) / 1000
    save('open.md', '---\ntitle: Northwind sync\n---\nbody')
    save('closed.md', '---\nconfidential: true\n---\nbody')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(folder, { recursive: true, force: true })
  })

  it('without a change time it is read again after five minutes; "confidential" is kept', async () => {
    changeTime.real = false
    expect(await ask()).toBe(2)
    clock += 5 * 60_000 - 1
    save('third.md', 'body')
    expect(await ask()).toBe(1)
    clock += 1
    save('fourth.md', 'body')
    // open.md has aged out and fourth.md is new; closed.md and third.md are still believed.
    expect(await ask()).toBe(2)
  })

  it('with a change time an unchanged meeting is not read again, however long ago it was read', async () => {
    changeTime.real = true
    expect(await ask()).toBe(2)
    clock += 24 * 60 * 60_000
    expect(await ask()).toBe(0)
  })

  it('nor is one with equal times, where another file shows that the disk keeps a change time', async () => {
    changeTime.real = true
    changeTime.same.add('open.md')
    expect(await ask()).toBe(2)
    clock += 24 * 60 * 60_000
    expect(await ask()).toBe(0)
    save('open.md', '---\nconfidential: true\n---\nbody')
    expect(await ask()).toBe(1)
  })
})
