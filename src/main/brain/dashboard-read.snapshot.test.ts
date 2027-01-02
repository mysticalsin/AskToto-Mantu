import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  BrainIndexSchema,
  DealEntitySchema,
  MeetingExtractionSchema,
  PersonEntitySchema,
  type BrainIndex
} from '@shared/brain'
import type { Settings } from '@shared/ipc'
import { brainDir, writeDeal, writeIndex, writeMeetingExtraction, writePerson } from './store'
import { forgetPerson } from './forget-person'
import { clearDashboardSnapshotCache, readBrainDashboard } from './dashboard-read'
import { withDashboardExtras } from './dashboard-extras'
import { readConfidentialMeetingsMemo } from './confidential-memo'
import { unreadMeetings } from './unread-meetings'
import { recordAgendaEvents, resetAgendaMemoryCacheForTests } from './agenda-memory'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { configureMeetingSpeechLimits } from '../features/meetings/meeting-speech'
import { TEST_SPEECH_READ_LIMITS } from './__fixtures__/speech-read-policy'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')
const whileForgetting = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }))
vi.mock('./publish', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./publish')>()
  return {
    ...actual,
    // The wiki step comes after the last write and before the entity file is removed.
    removeFromWiki: async (...args: Parameters<typeof actual.removeFromWiki>) => {
      await whileForgetting.run?.()
      return actual.removeFromWiki(...args)
    }
  }
})
vi.mock('./ingest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ingest')>()),
  hasUsableProvider: () => false
}))
vi.mock('./confidential-memo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./confidential-memo')>()
  return { ...actual, readConfidentialMeetingsMemo: vi.fn(actual.readConfidentialMeetingsMemo) }
})

/** The gateway's real fs calls, with a hook before each one that names a file, and one after each read. */
function watchedFs(
  before: (call: 'lstat' | 'stat' | 'read', path: string) => Promise<void> | void,
  afterRead: (path: string) => void = () => undefined
) {
  const read = async (path: string): Promise<Buffer> => {
    await before('read', path)
    const bytes = await readFile(path)
    afterRead(path)
    return bytes
  }
  return {
    readdir: (path: string) => readdir(path),
    readFile: read,
    readFileBounded: read,
    realpath: (path: string) => realpath(path),
    stat: async (path: string) => {
      await before('stat', path)
      return stat(path)
    },
    lstat: async (path: string) => {
      await before('lstat', path)
      const stats = await lstat(path)
      return { isSymbolicLink: stats.isSymbolicLink(), stats }
    }
  }
}

const note = (title: string, flag = ''): string =>
  `---\ntype: meeting-transcript\ndate: 2026-06-01\ntitle: "${title}"\n${flag}---\n\n## Full transcript\n\nhello\n`
const deal = (id: string) => DealEntitySchema.parse({ id, name: id })
const waiting: BrainIndex['ingested'][string] = { at: 1, ok: false, attempts: 0 }

describe('the dashboard answer and the store on disk', () => {
  let folder: string
  let s: Settings

  const index = (revision: number) => BrainIndexSchema.parse({ revision })

  beforeEach(async () => {
    useStorageForTests()
    configureMeetingSpeechLimits(TEST_SPEECH_READ_LIMITS)
    resetAgendaMemoryCacheForTests()
    folder = mkdtempSync(join(tmpdir(), 'dashboard-snapshot-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
    mkdirSync(brainDir(s), { recursive: true })
    await writeDeal(s, 'first', deal('first'))
    await writeMeetingExtraction(s, 'm', MeetingExtractionSchema.parse({ source_file: 'm.md' }))
    await writeIndex(s, index(1))
    writeFileSync(join(folder, 'm.md'), note('M'))
    clearDashboardSnapshotCache()
    vi.mocked(readConfidentialMeetingsMemo).mockClear()
  })
  afterEach(async () => {
    whileForgetting.run = null
    await settleBrainWritesForTests()
    resetAgendaMemoryCacheForTests()
    useStorageForTests()
    configureMeetingSpeechLimits(undefined)
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  /** What another computer's sync leaves behind: files that change without this process writing them. */
  const syncIn = (revision: number): void => {
    writeFileSync(join(brainDir(s), 'entities', 'deal', 'synced.json'), JSON.stringify(deal('synced')))
    writeFileSync(join(brainDir(s), 'index.json'), JSON.stringify(index(revision), null, 4))
  }

  it('serves the kept answer until the index on disk changes', async () => {
    const first = await readBrainDashboard(s)
    expect(await readBrainDashboard(s)).toBe(first)

    syncIn(2)
    const after = await readBrainDashboard(s)

    expect(after.index.revision).toBe(2)
    expect(after.deals.map((d) => d.id)).toEqual(['first', 'synced'])
    expect(await readBrainDashboard(s)).toBe(after)
  })

  it('reads again when the index changed but kept its revision', async () => {
    await readBrainDashboard(s)
    syncIn(1)
    const after = await readBrainDashboard(s)
    expect(after.deals).toHaveLength(2)
    // The graph is compiled and kept by revision, so it has to be compiled again too.
    expect(JSON.stringify(after.graph)).toContain('synced')
  })

  it('shows what the agenda sync wrote since the last read', async () => {
    expect((await readBrainDashboard(s)).agendaHistory).toBeUndefined()
    await recordAgendaEvents(
      s,
      [{ subject: 'Planning', startMs: Date.now() - 86_400_000, endMs: Date.now(), allDay: false, attendees: [] }],
      { nowMs: Date.now() }
    )
    expect((await readBrainDashboard(s)).agendaHistory?.map((r) => r.subject)).toEqual(['Planning'])
  })

  it('checks for confidential meetings once for the brain and what is added to it', async () => {
    await withDashboardExtras(s, await readBrainDashboard(s))
    expect(readConfidentialMeetingsMemo).toHaveBeenCalledTimes(1)
  })

  it('asks the cloud check about the meetings and the brain files in one question', async () => {
    const asked: string[][] = []
    useStorageForTests({
      detector: {
        classify: async (files) => {
          asked.push(files.map((file) => basename(file.path)))
          return new Map(files.map((file) => [file.path, 'local' as const]))
        }
      }
    })

    await readBrainDashboard(s)

    // A second question for the brain files is one more PowerShell start on Windows.
    expect(asked[0]).toEqual(expect.arrayContaining(['m.md', 'm.json', 'first.json']))
  })

  it('asks again about a file the batch could not look at, before leaving it out', async () => {
    // The shared cloud question looks first and the batch second: both fail, so only the single loader is left.
    const failed = { lstat: 0, stat: 0 }
    useStorageForTests({
      fs: watchedFs((call, path) => {
        if (call === 'read' || !path.endsWith('first.json') || failed[call] === 2) return
        failed[call] += 1
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      })
    })

    expect((await readBrainDashboard(s)).deals.map((d) => d.id)).toEqual(['first'])
    expect(failed).toEqual({ lstat: 2, stat: 2 })
  })

  it('reads several unread notes at once and lists them in the same order', async () => {
    const files = [1, 2, 3, 4, 5, 6].map((day) => `2026-06-0${day}_note.md`)
    for (const file of files) writeFileSync(join(folder, file), note(file))
    let open = 0
    let most = 0
    useStorageForTests({
      fs: watchedFs(async (call, path) => {
        if (call !== 'read' || !path.endsWith('_note.md')) return
        most = Math.max(most, ++open)
        await new Promise((resolve) => setTimeout(resolve, 20))
        open -= 1
      })
    })

    const ledger = Object.fromEntries(files.map((file) => [file, waiting]))
    const { unread, unread_total } = await unreadMeetings(s, ledger, new Set())

    expect(most).toBeGreaterThan(1)
    expect(unread.map((u) => u.file)).toEqual([...files].reverse())
    expect(unread_total).toEqual({ waiting: 6, failed: 0 })
  })

  it('leaves out an unread note flagged confidential while the dashboard is being built', async () => {
    writeFileSync(join(folder, 'late.md'), note('Late'))
    await writeIndex(s, BrainIndexSchema.parse({ revision: 2, ingested: { 'late.md': waiting } }))
    const listed = await withDashboardExtras(s, await readBrainDashboard(s))
    expect(listed.unread.map((u) => u.file)).toEqual(['late.md'])

    clearDashboardSnapshotCache()
    let looks = 0
    let flagged = false
    useStorageForTests({
      fs: watchedFs((call, path) => {
        // The second look at an entity file is the load, after the confidential set was taken.
        if (call !== 'lstat' || !path.endsWith('first.json') || ++looks !== 2) return
        flagged = true
        writeFileSync(join(folder, 'late.md'), note('Late', 'confidential: true\n'))
      })
    })
    const after = await withDashboardExtras(s, await readBrainDashboard(s))

    expect(flagged).toBe(true)
    expect(after.unread).toEqual([])
    expect(after.unread_total).toEqual({ waiting: 0, failed: 0 })
  })

  it('leaves out an unread note flagged confidential even when the set does not name it', async () => {
    writeFileSync(join(folder, 'late.md'), note('Late', 'confidential: true\n'))

    const { unread, unread_total } = await unreadMeetings(s, { 'late.md': waiting }, new Set())

    expect(unread).toEqual([])
    expect(unread_total).toEqual({ waiting: 0, failed: 0 })
  })

  it('shares one build while the disk gives no stamp, and does not keep it', async () => {
    useStorageForTests({
      fs: watchedFs((call, path) => {
        if (call !== 'read' && path.endsWith('index.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      })
    })

    const [first, second] = await Promise.all([readBrainDashboard(s), readBrainDashboard(s)])

    expect(second).toBe(first)
    expect(await readBrainDashboard(s)).not.toBe(first)
  })

  it('gives no page when the confidential check fails, and the page once it answers', async () => {
    vi.mocked(readConfidentialMeetingsMemo).mockRejectedValueOnce(new Error('the disk did not answer'))

    await expect(readBrainDashboard(s)).rejects.toThrow('did not answer')

    expect((await readBrainDashboard(s)).deals.map((d) => d.id)).toEqual(['first'])
  })

  it('builds again after an answer made without the merged names', async () => {
    writeFileSync(join(brainDir(s), 'corrections.json'), '')
    useStorageForTests({
      fs: watchedFs((call, path) => {
        if (call !== 'read' && path.endsWith('corrections.json')) {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        }
      })
    })
    const without = await readBrainDashboard(s)
    expect(without.deals.map((d) => d.id)).toEqual(['first'])

    useStorageForTests()
    const whole = await readBrainDashboard(s)

    expect(whole).not.toBe(without)
    expect(await readBrainDashboard(s)).toBe(whole)
  })

  it('does not keep an answer built while a person was being forgotten', async () => {
    await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
    let during: string[] = []
    whileForgetting.run = async () => {
      whileForgetting.run = null
      during = (await readBrainDashboard(s)).people.map((p) => p.id)
    }

    expect(await forgetPerson(s, 'sam-sample')).toMatchObject({ ok: true, complete: true })

    expect(during).toEqual(['sam-sample'])
    expect((await readBrainDashboard(s)).people).toEqual([])
  })

  it('does not take over the graph of an answer that was still being built when a person was forgotten', async () => {
    await writePerson(s, 'sam-sample', PersonEntitySchema.parse({ id: 'sam-sample', name: 'Sam Sample' }))
    let personRead = (): void => undefined
    const readBefore = new Promise<void>((resolve) => {
      personRead = resolve
    })
    let release = (): void => undefined
    const forgotten = new Promise<void>((resolve) => {
      release = resolve
    })
    let building: ReturnType<typeof readBrainDashboard> | undefined
    useStorageForTests({
      fs: watchedFs(
        (call, path) => (call === 'read' && basename(path) === 'm.json' ? forgotten : undefined),
        // The erasure reads the file too, before this build begins.
        (path) => void (building && basename(path) === 'sam-sample.json' && personRead())
      )
    })
    whileForgetting.run = async () => {
      whileForgetting.run = null
      // Longer than what this process remembers of them, so the build reads both from the disk.
      for (const rel of ['entities/person/sam-sample.json', 'meetings/m.json']) {
        const file = join(brainDir(s), rel)
        writeFileSync(file, `${readFileSync(file, 'utf8')}\n`)
      }
      building = readBrainDashboard(s)
      await readBefore
    }

    expect(await forgetPerson(s, 'sam-sample')).toMatchObject({ ok: true, complete: true })
    release()
    expect((await building)?.people.map((p) => p.id)).toEqual(['sam-sample'])

    const after = await readBrainDashboard(s)
    expect(after.people).toEqual([])
    expect(JSON.stringify(after.graph)).not.toMatch(/sam/i)
  })

  it('keeps an unread note counted when nothing says whether it is on this device, without reading it', async () => {
    writeFileSync(join(folder, 'late.md'), note('Late'))
    const reads: string[] = []
    useStorageForTests({
      detector: { classify: async (files) => new Map(files.map((file) => [file.path, 'unknown' as const])) },
      fs: watchedFs((call, path) => void (call === 'read' && reads.push(basename(path))))
    })

    const { unread, unread_total } = await unreadMeetings(s, { 'late.md': waiting }, new Set())

    expect(unread).toEqual([])
    expect(unread_total).toEqual({ waiting: 1, failed: 0 })
    expect(reads).toEqual([])
  })

  it('keeps an unread note that did not answer in the total, and takes a gone one off', async () => {
    writeFileSync(join(folder, 'slow.md'), note('Slow'))
    useStorageForTests({
      fs: watchedFs((call, path) => {
        if (call === 'read' && path.endsWith('slow.md')) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      })
    })

    const { unread, unread_total } = await unreadMeetings(s, { 'slow.md': waiting, 'gone.md': waiting }, new Set())

    expect(unread).toEqual([])
    expect(unread_total).toEqual({ waiting: 1, failed: 0 })
  })
})
