import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, symlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { brainDir, readIndex, slugify } from './brain/store'
import { saveMeeting } from './transcripts'
import { sweepExpiredMeetings } from './recall'
import { sweepPastRetention } from './meeting-retention-run'
import type { Settings } from '@shared/ipc'
import { useStorageForTests } from './infra/storage/meetings-storage'

vi.mock('electron')

let testSettings: Settings
vi.mock('./store', () => ({
  getSettings: () => testSettings,
  getApiKey: () => '',
  getAllowedProviders: () => null
}))

const DAY = 24 * 60 * 60 * 1000

describe('retention sweep only purges files Métis provably wrote (SEC-T M6)', () => {
  let folder: string
  let outside: string

  beforeEach(() => {
    useStorageForTests()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-retention-test-'))
    outside = mkdtempSync(join(tmpdir(), 'asktoto-retention-outside-'))
    testSettings = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const deps = { purgeGraph: () => true, rebuildGraph: async () => {} }

  it("keeps a user's own note whose name matches the pattern but has no Métis frontmatter", async () => {
    const own = join(folder, '2020-01-01_090000-my-own-note.md')
    writeFileSync(own, '# My own note\n\nNothing to do with Métis.\n')
    const withOtherFrontmatter = join(folder, '2020-01-02_090000-other.md')
    writeFileSync(withOtherFrontmatter, '---\ntype: journal\ntitle: "x"\n---\n\nbody\n')
    const r = await sweepExpiredMeetings(30, deps)
    expect(r.deleted).toBe(0)
    expect(existsSync(own)).toBe(true)
    expect(existsSync(withOtherFrontmatter)).toBe(true)
  })

  it('purges a Métis meeting past retention', async () => {
    const old = await saveMeeting(testSettings, {
      title: 'Old one',
      mode: 'meeting',
      startedAt: Date.now() - 100 * DAY,
      lines: [],
      recap: 'r'
    })
    const r = await sweepExpiredMeetings(30, deps)
    expect(r.deleted).toBe(1)
    expect(existsSync(old)).toBe(false)
    expect(readIndex(testSettings).sourceRefreshRequested).toBeFalsy() // nothing is left to read again
  })

  it('has everything read afresh when what the second brain holds of a purged meeting could not be removed', async () => {
    const old = await saveMeeting(testSettings, {
      title: 'Old one',
      mode: 'meeting',
      startedAt: Date.now() - 100 * DAY,
      lines: [],
      recap: 'r'
    })
    // A folder stands for a stored reading that another program holds.
    const stored = join(brainDir(testSettings), 'meetings', `${slugify(basename(old))}.json`)
    mkdirSync(join(stored, 'held'), { recursive: true })

    expect((await sweepExpiredMeetings(30, deps)).deleted).toBe(1)
    expect(readIndex(testSettings).sourceRefreshRequested).toBe(true)
  })

  it('does not follow a symlink wearing a meeting name', async () => {
    const real = await saveMeeting(testSettings, {
      title: 'Elsewhere',
      mode: 'meeting',
      startedAt: Date.now() - 100 * DAY,
      lines: [],
      recap: 'r'
    })
    const target = join(outside, 'target.md')
    writeFileSync(target, writeTarget(real))
    try {
      symlinkSync(target, join(folder, '2020-03-03_090000-linked.md'), 'file')
    } catch {
      return // symlink creation can need privileges on Windows hosts
    }
    await sweepExpiredMeetings(30, deps)
    expect(existsSync(target)).toBe(true)
    expect(existsSync(join(folder, '2020-03-03_090000-linked.md'))).toBe(true)
  })
})

function writeTarget(_real: string): string {
  return '---\ntype: meeting-transcript\ntitle: "Linked"\ndate: 2020-03-03T09:00:00.000Z\n---\n\nbody\n'
}

describe('a confirmed shorter window deletes at once', () => {
  it('sweeps with the window as it stands, one run after the other', async () => {
    const calls: number[] = []
    const sweep = async (days: number) => {
      calls.push(days)
      return { deleted: 0 }
    }
    await Promise.all([sweepPastRetention(() => 90, sweep), sweepPastRetention(() => 30, sweep)])
    expect(calls).toEqual([90, 30])
  })
})
