import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'

vi.mock('electron')
vi.mock('../transcripts', async (original) => {
  const actual = await original<typeof import('../transcripts')>()
  return { ...actual, decodeSavedMeetingAsync: vi.fn(actual.decodeSavedMeetingAsync) }
})

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureMemoryPartitions, noteStorePurge, resetMemoryAccessForTests } from '../memory-partition/memory-access'
import { decodeSavedMeetingAsync } from '../transcripts'
import { readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from './confidential-memo'

const reads = vi.mocked(decodeSavedMeetingAsync)
const PLAIN = '---\ntitle: Northwind sync\n---\nbody'
const FLAGGED = '---\ntitle: Northwind sync\nconfidential: true\n---\nbody'

describe('only changed meetings are read again', () => {
  let folder: string
  let s: Settings
  const write = (name: string, text: string | Buffer) => writeFileSync(join(folder, name), text)
  const ask = async (): Promise<{ hidden: string[]; read: number }> => {
    reads.mockClear()
    const hidden = [...(await readConfidentialMeetingsMemo(s))].sort()
    return { hidden, read: reads.mock.calls.length }
  }
  beforeEach(() => {
    useStorageForTests()
    resetConfidentialMemoForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-confperfile-'))
    s = { meetingsFolder: folder } as Settings
    for (const name of ['a.md', 'b.md', 'c.md']) write(name, PLAIN)
  })
  afterEach(() => {
    resetMemoryAccessForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('one changed meeting is one read, and a flag set on it hides it on the next ask', async () => {
    expect(await ask()).toEqual({ hidden: [], read: 3 })
    write('b.md', FLAGGED)
    expect(await ask()).toEqual({ hidden: ['b.md'], read: 1 })
    write('b.md', PLAIN)
    expect(await ask()).toEqual({ hidden: [], read: 1 })
  })

  it('a deleted meeting is forgotten, and a new file under its name is read', async () => {
    write('b.md', FLAGGED)
    await ask()
    rmSync(join(folder, 'b.md'))
    expect(await ask()).toEqual({ hidden: [], read: 0 })
    write('b.md', FLAGGED)
    expect(await ask()).toEqual({ hidden: ['b.md'], read: 1 })
  })

  it('a meeting that cannot be read (another account, a locked key) stays hidden and is tried again', async () => {
    write('x.md', Buffer.concat([Buffer.from('ATKENC2\n'), Buffer.from('not ours')]))
    expect((await ask()).hidden).toEqual(['x.md'])
    write('a.md', `${PLAIN} more`)
    expect(await ask()).toEqual({ hidden: ['x.md'], read: 2 })
  })

  it('nothing is carried over a sign-out, an account change or an erase', async () => {
    let partitionId = 'one'
    const listeners: Array<() => void> = []
    configureMemoryPartitions({
      access: () => ({ status: 'ok', partitionId, relRoot: '.brain', legacy: false }),
      onChange: (listener: () => void) => {
        listeners.push(listener)
        return () => undefined
      }
    } as never)
    expect((await ask()).read).toBe(3)
    partitionId = 'two'
    for (const listener of listeners) listener()
    write('a.md', `${PLAIN} again`)
    expect((await ask()).read).toBe(3)
    noteStorePurge()
    write('a.md', PLAIN)
    expect((await ask()).read).toBe(3)
  })
})
