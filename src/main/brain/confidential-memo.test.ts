import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema } from '@shared/brain'

vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import type { StorageFs } from '../infra/storage/gateway'
import { readConfidentialMeetingsMemo, resetConfidentialMemoForTests } from './confidential-memo'
import { readConfidentialMeetings } from './publish'
import { brainDir, writeMeetingExtraction } from './store'

describe('readConfidentialMeetingsMemo', () => {
  let folder: string
  let s: Settings
  beforeEach(() => {
    resetConfidentialMemoForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-confmemo-'))
    s = { meetingsFolder: folder } as Settings
    writeFileSync(join(folder, 'a.md'), '---\ntitle: a\n---\nbody')
    writeFileSync(join(folder, 'b.md'), '---\ntitle: b\n---\nbody')
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  it('reads the folder once while nothing changed', async () => {
    const compute = vi.fn(async () => new Set<string>(['x.md']))
    const first = await readConfidentialMeetingsMemo(s, compute)
    const second = await readConfidentialMeetingsMemo(s, compute)
    expect(compute).toHaveBeenCalledTimes(1)
    expect([...first]).toEqual(['x.md'])
    expect([...second]).toEqual(['x.md'])
  })

  it('hands every caller its own copy, so one caller cannot poison the next', async () => {
    const compute = async () => new Set<string>(['x.md'])
    const first = await readConfidentialMeetingsMemo(s, compute)
    first.add('poison.md')
    expect((await readConfidentialMeetingsMemo(s, compute)).has('poison.md')).toBe(false)
  })

  it('recomputes the moment a meeting file is edited (a just-flagged meeting is excluded at once)', async () => {
    const compute = vi.fn(async () => new Set<string>())
    await readConfidentialMeetingsMemo(s, compute)
    writeFileSync(join(folder, 'a.md'), '---\ntitle: a\nconfidential: true\n---\nbody')
    await readConfidentialMeetingsMemo(s, compute)
    expect(compute).toHaveBeenCalledTimes(2)
  })

  it('recomputes when a file keeps its size but changes its modification time', async () => {
    const compute = vi.fn(async () => new Set<string>())
    await readConfidentialMeetingsMemo(s, compute)
    utimesSync(join(folder, 'b.md'), new Date(2020, 1, 1), new Date(2020, 1, 1))
    await readConfidentialMeetingsMemo(s, compute)
    expect(compute).toHaveBeenCalledTimes(2)
  })

  it('recomputes when a file appears or disappears', async () => {
    const compute = vi.fn(async () => new Set<string>())
    await readConfidentialMeetingsMemo(s, compute)
    writeFileSync(join(folder, 'c.md'), 'new')
    await readConfidentialMeetingsMemo(s, compute)
    rmSync(join(folder, 'c.md'))
    await readConfidentialMeetingsMemo(s, compute)
    expect(compute).toHaveBeenCalledTimes(3)
  })

  it('recomputes when a team folder changes', async () => {
    const team = mkdtempSync(join(tmpdir(), 'asktoto-confmemo-team-'))
    try {
      const withTeam = { meetingsFolder: folder, teamTranscriptFolders: [team] } as Settings
      writeFileSync(join(team, 't.md'), '---\ntitle: t\n---\n')
      const compute = vi.fn(async () => new Set<string>())
      await readConfidentialMeetingsMemo(withTeam, compute)
      writeFileSync(join(team, 't.md'), '---\ntitle: t\nconfidential: true\n---\n')
      await readConfidentialMeetingsMemo(withTeam, compute)
      expect(compute).toHaveBeenCalledTimes(2)
    } finally {
      rmSync(team, { recursive: true, force: true })
    }
  })

  it('never keeps a result past its time limit', async () => {
    vi.useFakeTimers()
    try {
      const compute = vi.fn(async () => new Set<string>())
      await readConfidentialMeetingsMemo(s, compute)
      vi.advanceTimersByTime(5 * 60_000 + 1)
      await readConfidentialMeetingsMemo(s, compute)
      expect(compute).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not cache a failed read', async () => {
    let calls = 0
    const compute = async (): Promise<Set<string>> => {
      calls++
      if (calls === 1) throw new Error('boom')
      return new Set(['x.md'])
    }
    await expect(readConfidentialMeetingsMemo(s, compute)).rejects.toThrow('boom')
    expect([...(await readConfidentialMeetingsMemo(s, compute))]).toEqual(['x.md'])
  })

  it('shares one read between asks that start together', async () => {
    let resolve!: (v: Set<string>) => void
    const compute = vi.fn(() => new Promise<Set<string>>((r) => (resolve = r)))
    const a = readConfidentialMeetingsMemo(s, compute)
    const b = readConfidentialMeetingsMemo(s, compute)
    await vi.waitFor(() => expect(compute).toHaveBeenCalled())
    resolve(new Set(['x.md']))
    expect([...(await a)]).toEqual(['x.md'])
    expect([...(await b)]).toEqual(['x.md'])
    expect(compute).toHaveBeenCalledTimes(1)
  })

  it('with the real reader: a meeting flagged between two asks is excluded on the second one', async () => {
    useStorageForTests()
    expect([...(await readConfidentialMeetingsMemo(s))]).toEqual([])
    writeFileSync(join(folder, 'a.md'), '---\ntitle: a\nconfidential: true\n---\nbody')
    expect([...(await readConfidentialMeetingsMemo(s))]).toEqual(['a.md'])
  })

  /** The real disk, except that the paths `refused` picks give no answer. */
  const busyFor = (refused: (path: string) => boolean): StorageFs => {
    const ask = (path: string): string => {
      if (refused(path)) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return path
    }
    return {
      readdir: async (path) => readdir(ask(path)),
      readFile: async (path) => readFile(ask(path)),
      readFileBounded: async (path) => readFile(ask(path)),
      realpath: async (path) => realpath(path),
      stat: async (path) => stat(ask(path)),
      lstat: async (path) => {
        const stats = await lstat(ask(path))
        return { isSymbolicLink: stats.isSymbolicLink(), stats }
      }
    }
  }

  it('fails rather than forget the remembered team meetings when nothing answers for them', async () => {
    const key = 'team/away/one.md'
    await writeMeetingExtraction(s, 'one', MeetingExtractionSchema.parse({ source_file: key }))
    writeFileSync(join(brainDir(s), 'index.json'), JSON.stringify({ ingested: { [key]: { at: 1, ok: true } } }))

    // The stored meeting still names it while the index is silent.
    useStorageForTests({ fs: busyFor((path) => path.endsWith('index.json')) })
    expect([...(await readConfidentialMeetings(s))]).toEqual([key])
    expect([...(await readConfidentialMeetingsMemo(s))]).toEqual([key])

    useStorageForTests({ fs: busyFor((path) => path.endsWith('index.json') || path.endsWith('one.json')) })
    await expect(readConfidentialMeetings(s)).rejects.toThrow('brain index')
    await expect(readConfidentialMeetingsMemo(s)).rejects.toThrow('brain index')

    useStorageForTests()
    expect([...(await readConfidentialMeetingsMemo(s))]).toEqual([key])
  })

  it('fails rather than read a meetings folder that cannot be listed as holding no meeting', async () => {
    useStorageForTests({ fs: busyFor((path) => path === folder) })
    await expect(readConfidentialMeetings(s)).rejects.toThrow('could not be listed')
  })
})
