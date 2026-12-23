import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'

/** Whether the filesystem keeps a change time of its own, or only repeats the modified time. */
const changeTime = vi.hoisted(() => ({ real: true }))

vi.mock('electron')
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  const stat = async (path: string, options?: object) => {
    const st = (await actual.stat(path, options as never)) as import('node:fs').Stats
    st.ctimeMs = changeTime.real ? st.mtimeMs + 1 : st.mtimeMs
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
  const ask = async (): Promise<number> => {
    reads.mockClear()
    await readConfidentialMeetingsMemo(s)
    return reads.mock.calls.length
  }
  beforeEach(() => {
    useStorageForTests()
    resetConfidentialMemoForTests()
    clock = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    folder = mkdtempSync(join(tmpdir(), 'asktoto-confage-'))
    s = { meetingsFolder: folder } as Settings
    writeFileSync(join(folder, 'open.md'), '---\ntitle: Northwind sync\n---\nbody')
    writeFileSync(join(folder, 'closed.md'), '---\nconfidential: true\n---\nbody')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(folder, { recursive: true, force: true })
  })

  it('without a change time it is read again after five minutes; "confidential" is kept', async () => {
    changeTime.real = false
    expect(await ask()).toBe(2)
    clock += 5 * 60_000 - 1
    writeFileSync(join(folder, 'third.md'), 'body')
    expect(await ask()).toBe(1)
    clock += 1
    writeFileSync(join(folder, 'fourth.md'), 'body')
    // open.md has aged out and fourth.md is new; closed.md and third.md are still believed.
    expect(await ask()).toBe(2)
  })

  it('with a change time an unchanged meeting is not read again, however long ago it was read', async () => {
    changeTime.real = true
    expect(await ask()).toBe(2)
    clock += 24 * 60 * 60_000
    expect(await ask()).toBe(0)
  })
})
