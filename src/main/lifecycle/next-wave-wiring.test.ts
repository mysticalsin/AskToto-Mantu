import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_TOOLS_IPC, type LocalMcpStatus } from '@shared/local-tools'
import { MEETING_WORKFLOWS_IPC } from '@shared/meeting-workflows'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../brain/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../brain/store')>()),
  loadEntitySlugs: vi.fn(async () => []),
  loadPerson: vi.fn(async () => null)
}))
vi.mock('../history-read', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../history-read')>()),
  listMeetings: vi.fn(async () => []),
  readMeetings: vi.fn((await importOriginal<typeof import('../history-read')>()).readMeetings)
}))
vi.mock('../import-audio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../import-audio')>()),
  presentOpenDialogOverOverlay: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] }))
}))
vi.mock('../speech-cache-exclusion', () => ({ excludeSpeechCachesFromBackup: vi.fn(async () => undefined) }))
vi.mock('../infra/scheduler/meeting-detect-poll', () => ({
  startMeetingDetectPoll: vi.fn(() => ({ sync: vi.fn(), wake: vi.fn(), stop: vi.fn(), isArmed: vi.fn(() => false) }))
}))
vi.mock('../infra/scheduler/main-stall-monitor', () => ({
  createMainStallMonitor: vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    getDiagnostics: vi.fn(() => ({ stallCount: 0, maxStallMs: 0, recentStalls: [] }))
  }))
}))

import { startMeetingDetectPoll } from '../infra/scheduler/meeting-detect-poll'
import { importRecapSystemPrefixFor } from '../import-recap'
import { buildSystem } from '../personas'
import { loadEntitySlugs, loadPerson } from '../brain/store'
import { listMeetings, readMeetings } from '../history-read'
import { presentOpenDialogOverOverlay } from '../import-audio'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { localDay } from '../features/memos/daily-digest'
import { LocalMcpServer } from '../features/local-mcp/mcp-server'
import {
  bootNextWaveRuntime,
  createJsonStore,
  createProductionNextWaveWiring,
  type JsonStoreFs
} from './next-wave-wiring'

const tempDirs: string[] = []

function makeTempDir(prefix = 'metis-next-wave-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function bootWithTempDir(userDataDir: string, extra: Partial<Parameters<typeof bootNextWaveRuntime>[0]> = {}) {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const runtime = bootNextWaveRuntime({
    ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as never) },
    authorizeSender: (() => ({ ownerKey: 'local', generation: 0 })) as never,
    requireAuth: () => true,
    userDataDir,
    seal: (plain) => Buffer.from(plain, 'utf8').reverse(),
    open: (sealed) => Buffer.from(sealed).reverse().toString('utf8'),
    getMainWindow: () => null,
    isListening: () => false,
    listSavedMeetings: async () => [],
    searchMeetings: async () => [],
    getMeeting: async () => null,
    searchBrain: async () => [],
    getPersonBrief: async () => null,
    listCommitments: async () => [],
    listDictations: async () => [],
    ...extra
  })
  return { runtime, handlers }
}

describe('createJsonStore atomic persistence', () => {
  it('serializes overlapping writes so a slower earlier write cannot clobber a newer write out of order', async () => {
    const dir = makeTempDir('metis-json-order-')
    const filePath = join(dir, 'state.json')
    const events: string[] = []
    let releaseFirstRename!: () => void
    const firstRenameHeld = new Promise<void>((resolve) => {
      releaseFirstRename = resolve
    })
    let renameCalls = 0
    const fsOps: JsonStoreFs = {
      mkdir,
      open,
      readFile,
      unlink,
      sleep: async () => undefined,
      rename: async (from, to) => {
        const call = ++renameCalls
        events.push(`rename-start-${call}`)
        if (call === 1) await firstRenameHeld
        await rename(from, to)
        events.push(`rename-end-${call}`)
      }
    }

    const store = createJsonStore<{ rev: number; label: string }>(filePath, () => ({ rev: 0, label: 'init' }), fsOps)
    const first = store.write({ rev: 1, label: 'stale' })
    const second = store.write({ rev: 2, label: 'fresh' })

    // Second write must wait behind the held first rename instead of racing ahead.
    await vi.waitFor(() => expect(events).toEqual(['rename-start-1']))
    releaseFirstRename()
    await Promise.all([first, second])

    expect(events).toEqual(['rename-start-1', 'rename-end-1', 'rename-start-2', 'rename-end-2'])
    expect(await store.read()).toEqual({ rev: 2, label: 'fresh' })
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('preserves prior data, cleans up temp files, and keeps the queue healthy when rename fails', async () => {
    const dir = makeTempDir('metis-json-fail-')
    const filePath = join(dir, 'state.json')
    let failNextRename = false
    const fsOps: JsonStoreFs = {
      mkdir,
      open,
      readFile,
      unlink,
      sleep: async () => undefined,
      rename: async (from, to) => {
        if (failNextRename) {
          const err = Object.assign(new Error('cross-device rename failed'), { code: 'EXDEV' })
          throw err
        }
        await rename(from, to)
      }
    }

    const store = createJsonStore<{ version: number }>(filePath, () => ({ version: 0 }), fsOps)
    await store.write({ version: 1 })

    failNextRename = true
    await expect(store.write({ version: 2 })).rejects.toThrow(/cross-device rename failed/)

    // Prior valid data on disk must be preserved intact and no temp file may remain.
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ version: 1 })
    expect(await store.read()).toEqual({ version: 1 })
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])

    // Queue must recover cleanly for subsequent writes.
    failNextRename = false
    await store.write({ version: 3 })
    expect(await store.read()).toEqual({ version: 3 })
  })

  it('retries transient Windows EPERM/EBUSY/EACCES rename locks and preserves prior data when retries exhaust', async () => {
    const dir = makeTempDir('metis-json-winlock-')
    const filePath = join(dir, 'state.json')
    const sleeps: number[] = []
    let transientCodes: string[] = []
    let openHandles = 0
    let handleOpenDuringRename = false
    const fsOps: JsonStoreFs = {
      mkdir,
      readFile,
      unlink,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      open: async (path, flags, mode) => {
        const real = await open(path, flags, mode)
        openHandles += 1
        let closed = false
        return new Proxy(real, {
          get(target, prop, receiver) {
            if (prop === 'close') {
              return async () => {
                if (!closed) {
                  closed = true
                  openHandles -= 1
                }
                return target.close()
              }
            }
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          }
        })
      },
      rename: async (from, to) => {
        if (openHandles > 0) handleOpenDuringRename = true
        const nextCode = transientCodes.shift()
        if (nextCode) {
          throw Object.assign(new Error(`simulated Windows lock ${nextCode}`), { code: nextCode })
        }
        await rename(from, to)
      }
    }

    const store = createJsonStore<{ status: string }>(filePath, () => ({ status: 'default' }), fsOps)
    await store.write({ status: 'initial' })

    // 2 transient Windows locks (EPERM, EBUSY) recover cleanly on attempt 3.
    transientCodes = ['EPERM', 'EBUSY']
    await store.write({ status: 'recovered' })
    expect(sleeps).toEqual([30, 60])
    expect(await store.read()).toEqual({ status: 'recovered' })
    expect(handleOpenDuringRename).toBe(false)
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])

    // Exhausted Windows locks (4x EACCES) reject, remove .tmp, and preserve prior file intact.
    sleeps.length = 0
    transientCodes = ['EACCES', 'EACCES', 'EACCES', 'EACCES']
    await expect(store.write({ status: 'should-not-land' })).rejects.toThrow(/EACCES/)
    expect(sleeps).toEqual([30, 60, 90])
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ status: 'recovered' })
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('closes the file handle and removes the temp file when writing payload fails mid-write', async () => {
    const dir = makeTempDir('metis-json-midwrite-')
    const filePath = join(dir, 'state.json')
    let failWrite = false
    let closedAfterFailure = false
    const fsOps: JsonStoreFs = {
      mkdir,
      readFile,
      rename,
      unlink,
      sleep: async () => undefined,
      open: async (path, flags, mode) => {
        const real = await open(path, flags, mode)
        if (!failWrite) return real
        return {
          ...real,
          writeFile: async () => {
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          },
          sync: async () => undefined,
          close: async () => {
            closedAfterFailure = true
            await real.close()
          }
        } as unknown as Awaited<ReturnType<typeof open>>
      }
    }

    const store = createJsonStore<{ saved: string }>(filePath, () => ({ saved: 'none' }), fsOps)
    await store.write({ saved: 'v1' })

    failWrite = true
    await expect(store.write({ saved: 'v2' })).rejects.toThrow(/disk full/)
    expect(closedAfterFailure).toBe(true)
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ saved: 'v1' })
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})

describe('bootNextWaveRuntime meeting-detection persistence', () => {
  it('atomically persists concurrent meeting-detection updates across a full runtime restart', async () => {
    const dir = makeTempDir('metis-next-wave-')

    const first = bootWithTempDir(dir)
    try {
      const update = first.handlers.get(MEETING_WORKFLOWS_IPC.updateDetectionConfig)!
      const read = first.handlers.get(MEETING_WORKFLOWS_IPC.getDetectionConfig)!

      const [r1, r2, r3] = await Promise.all([
        update({}, { autoDetectCalls: false }),
        update({}, { smartAutoStop: false }),
        update({}, { silenceStopMinutes: 5 })
      ])
      expect(r1).toMatchObject({ ok: true })
      expect(r2).toMatchObject({ ok: true })
      expect(r3).toMatchObject({
        ok: true,
        config: { autoDetectCalls: false, smartAutoStop: false, silenceStopMinutes: 5 }
      })

      expect(await read({})).toMatchObject({
        autoDetectCalls: false,
        smartAutoStop: false,
        silenceStopMinutes: 5
      })

      const workflowsDir = join(dir, 'metis-workflows')
      const files = readdirSync(workflowsDir)
      expect(files).toContain('meeting-detection.json')
      expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([])
      expect(JSON.parse(readFileSync(join(workflowsDir, 'meeting-detection.json'), 'utf8'))).toMatchObject({
        autoDetectCalls: false,
        smartAutoStop: false,
        silenceStopMinutes: 5
      })
    } finally {
      await first.runtime.dispose()
    }

    // Fresh runtime instance must reload persisted settings from disk (no revert to defaults).
    const second = bootWithTempDir(dir)
    try {
      const read = second.handlers.get(MEETING_WORKFLOWS_IPC.getDetectionConfig)!
      expect(await read({})).toMatchObject({
        autoDetectCalls: false,
        smartAutoStop: false,
        silenceStopMinutes: 5
      })
    } finally {
      await second.runtime.dispose()
    }
  })

  it('runs Smart Auto-Stop while listening (even with autoDetectCalls off) and stops on silence failsafe', async () => {
    vi.useFakeTimers()
    const dir = makeTempDir('metis-smart-autostop-')
    let listening = false
    let now = 10_000_000
    const stopListening = vi.fn(() => {
      listening = false
    })
    const notify = vi.fn()
    const handlers = new Map<string, (event: unknown, raw?: unknown) => Promise<unknown>>()
    const runtime = bootNextWaveRuntime({
      ipcMain: {
        handle: (channel: string, handler: (event: unknown, raw?: unknown) => Promise<unknown>) => {
          handlers.set(channel, handler)
        }
      } as never,
      authorizeSender: (() => ({ ownerKey: 'local', generation: 0 })) as never,
      requireAuth: () => true,
      userDataDir: dir,
      seal: (plain) => Buffer.from(plain),
      open: (sealed) => sealed.toString('utf8'),
      getMainWindow: () => null,
      isListening: () => listening,
      listSavedMeetings: async () => [],
      searchMeetings: async () => [],
      getMeeting: async () => null,
      searchBrain: async () => [],
      getPersonBrief: async () => null,
      listCommitments: async () => [],
      listDictations: async () => [],
      probeOpenWindowTitles: () => null,
      stopListening,
      notify,
      smartAutoStopIntervalMs: 1_000,
      now: () => now
    })
    try {
      const update = handlers.get(MEETING_WORKFLOWS_IPC.updateDetectionConfig)!
      await update({}, { autoDetectCalls: false, smartAutoStop: true, silenceStopMinutes: 5 })

      // Start listening -> Smart Auto-Stop poll arms
      listening = true
      runtime.noteListening(true)

      // 4 minutes in, speech arrives -> resets silence timer
      now += 4 * 60_000
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stopListening).not.toHaveBeenCalled()
      runtime.noteSpeechActivity(now)

      // 4 more minutes -> still listening
      now += 4 * 60_000
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stopListening).not.toHaveBeenCalled()

      // Full 5 minutes after last speech -> triggers clean stop + notification once
      now += 60_000
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stopListening).toHaveBeenCalledTimes(1)
      expect(stopListening).toHaveBeenCalledWith('continuous_silence_failsafe')
      expect(notify).toHaveBeenCalledWith('Métis stopped recording', 'No speech detected for 5 min.')
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
    }
  })
})

describe('auto-detect calls offers to listen', () => {
  const poll = async (): Promise<void> => {
    await vi.mocked(startMeetingDetectPoll).mock.calls.at(-1)![0].poll()
  }

  it('offers once for an open call window, and never for idle windows or with the switch off', async () => {
    const notify = vi.fn()
    let titles = ['Meetings | Microsoft Teams', 'Zoom Workplace']
    const { runtime, handlers } = bootWithTempDir(makeTempDir(), {
      notify,
      probeOpenWindowTitles: () => titles
    })
    const update = handlers.get(MEETING_WORKFLOWS_IPC.updateDetectionConfig)!

    titles = ['Zoom Meeting']
    await poll()
    expect(notify).not.toHaveBeenCalled()

    await update({}, { autoDetectCalls: true })
    titles = ['Meetings | Microsoft Teams', 'Zoom Workplace']
    await poll()
    expect(notify).not.toHaveBeenCalled()

    titles = ['Zoom Meeting']
    await poll()
    await poll()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toBe('Call detected - Start Listen?')
    await runtime.dispose()
  })
  it('offers for a Teams call that has no invite, named only by its own window', async () => {
    const notify = vi.fn()
    const { runtime, handlers } = bootWithTempDir(makeTempDir(), {
      notify,
      getLinkedCalendar: () => null,
      probeOpenWindowTitles: () => ['Chat | Contoso | Microsoft Teams', 'Contoso weekly | Microsoft Teams']
    })
    await handlers.get(MEETING_WORKFLOWS_IPC.updateDetectionConfig)!({}, { autoDetectCalls: true })
    await poll()
    expect(notify).toHaveBeenCalledTimes(1)
    await runtime.dispose()
  })
})

describe('the chosen recap template reaches the recap prompt', () => {
  const profile = { name: '', role: '', company: '', background: '' } as never
  const recapSystem = (): string =>
    buildSystem({ id: 'r', mode: 'recap', prompt: '', history: [] } as never, 'general', profile, {}, [])

  it('changes nothing until a template is picked, then writes its sections', async () => {
    const dir = makeTempDir()
    const { runtime, handlers } = bootWithTempDir(dir)
    const untouched = recapSystem()
    const untouchedImport = importRecapSystemPrefixFor('sales')

    const saved = (await handlers.get(MEETING_WORKFLOWS_IPC.saveRecapTemplate)!(
      {},
      { name: 'Vendor check', description: '', sections: ['Supplier Risks'], matchKeywords: [] }
    )) as { template: { id: string } }
    expect(recapSystem()).toBe(untouched)

    const choose = handlers.get('meetingWorkflows:setDefaultRecapTemplate')!
    await choose({}, { id: saved.template.id })
    expect(recapSystem()).toContain('## Supplier Risks:')
    expect(recapSystem()).toContain('## Action items:')
    expect(recapSystem()).toContain('## Title:')
    expect(importRecapSystemPrefixFor('sales')).toContain('## Supplier Risks:')

    await choose({}, { id: null })
    expect(recapSystem()).toBe(untouched)
    expect(importRecapSystemPrefixFor('sales')).toBe(untouchedImport)
    await runtime.dispose()
  })
})

describe('person lookup by name', () => {
  it('takes an exact name first, lists several matches and picks none', async () => {
    const people = ['Joanne Park', 'Anne', 'Sam Lee', 'Sam Ortiz']
    vi.mocked(loadEntitySlugs).mockResolvedValue(people)
    vi.mocked(loadPerson).mockImplementation(async (_s, slug) => ({ name: slug, stance_trail: [] }) as never)
    const running = vi.spyOn(LocalMcpServer.prototype, 'isRunning')
    const runtime = createProductionNextWaveWiring({
      ipcMain: { handle: () => {} },
      assertMainWindow: () => {},
      requireAuth: () => true,
      userDataDir: makeTempDir(),
      getMainWindow: () => null,
      isListening: () => false,
      getSettings: () => ({ profile: { name: 'Owner' } }) as never
    })
    try {
      await runtime.dispose()
      const server = running.mock.contexts[0] as unknown as {
        providers: { get_person_brief(a: { name: string }): Promise<unknown> }
      }
      const ask = (name: string) => server.providers.get_person_brief({ name })
      await expect(ask('Anne')).resolves.toMatchObject({ name: 'Anne' })
      await expect(ask('Sam')).resolves.toEqual({ matches: [{ name: 'Sam Lee' }, { name: 'Sam Ortiz' }] })
      await expect(ask('')).resolves.toBeNull()
    } finally {
      running.mockRestore()
    }
  })
})

describe('saved meetings for the local tools', () => {
  it('fails a question while the meetings folder does not answer, and never answers that there are none', async () => {
    vi.mocked(listMeetings).mockRejectedValue(new Error('The meetings folder did not answer.'))
    const running = vi.spyOn(LocalMcpServer.prototype, 'isRunning')
    const runtime = createProductionNextWaveWiring({
      ipcMain: { handle: () => {} },
      assertMainWindow: () => {},
      requireAuth: () => true,
      userDataDir: makeTempDir(),
      getMainWindow: () => null,
      isListening: () => false,
      getSettings: () => ({ profile: { name: 'Owner' } }) as never
    })
    try {
      await runtime.dispose()
      const server = running.mock.contexts[0] as unknown as {
        providers: {
          search_meetings(a: { query: string }): Promise<unknown>
          get_meeting(a: { id: string }): Promise<unknown>
          get_daily_digest(a: { date?: string }): Promise<unknown>
        }
      }
      await expect(server.providers.search_meetings({ query: '' })).rejects.toThrow('did not answer')
      await expect(server.providers.get_meeting({ id: 'a.md' })).rejects.toThrow('did not answer')
      await expect(server.providers.get_daily_digest({})).rejects.toThrow('did not answer')
    } finally {
      running.mockRestore()
      vi.mocked(listMeetings).mockResolvedValue([])
    }
  })

  it('counts the words of a saved meeting in the daily digest', async () => {
    useStorageForTests() // the Mac's own cloud check is a program this job does not build
    const meetingsFolder = makeTempDir()
    const date = '2026-12-29T15:00:00.000Z'
    writeFileSync(
      join(meetingsFolder, 'call.md'),
      `---\ntype: meeting-transcript\ndate: ${date}\ntitle: "Call"\n---\n# Call\n\n## Notes & follow-ups\n\nA recap.\n\n` +
        '## Full transcript\n\n**[10:00:00] You:** we will send the plan\n**[10:00:05] Them:** thank you\n'
    )
    vi.mocked(listMeetings).mockResolvedValue([{ file: 'call.md', title: 'Call', date } as never])
    const running = vi.spyOn(LocalMcpServer.prototype, 'isRunning')
    const runtime = createProductionNextWaveWiring({
      ipcMain: { handle: () => {} },
      assertMainWindow: () => {},
      requireAuth: () => true,
      userDataDir: makeTempDir(),
      getMainWindow: () => null,
      isListening: () => false,
      getSettings: () => ({ profile: { name: 'Owner' }, meetingsFolder }) as never
    })
    try {
      await runtime.dispose()
      const server = running.mock.contexts[0] as unknown as {
        providers: { get_daily_digest(a: { date?: string }): Promise<unknown> }
      }
      const digest = JSON.stringify(await server.providers.get_daily_digest({ date: localDay(new Date(date)) }))
      expect(digest).toContain('"totalWords":7')
      expect(digest).toContain('"wordCount":7')
      expect(digest).not.toContain('send the plan')
    } finally {
      running.mockRestore()
      vi.mocked(listMeetings).mockResolvedValue([])
    }
  })

  it('opens only the meetings of the asked day for the digest, however old', async () => {
    useStorageForTests()
    const meetingsFolder = makeTempDir()
    const at = (i: number): string => ([1, 2, 70].includes(i) ? '2026-03-02T10:00:00' : '2026-03-09T10:00:00')
    const rows = Array.from({ length: 80 }, (_, i) => ({ file: `m${i}.md`, title: `M${i}`, date: at(i) }))
    for (const row of rows)
      writeFileSync(
        join(meetingsFolder, row.file),
        `---\ntype: meeting-transcript\ndate: ${row.date}\n---\n## Full transcript\n\n**[10:00:00] You:** thank you\n`
      )
    vi.mocked(listMeetings).mockResolvedValue(rows as never)
    const opened = vi.mocked(readMeetings)
    opened.mockClear()
    const running = vi.spyOn(LocalMcpServer.prototype, 'isRunning')
    const runtime = createProductionNextWaveWiring({
      ipcMain: { handle: () => {} },
      assertMainWindow: () => {},
      requireAuth: () => true,
      userDataDir: makeTempDir(),
      getMainWindow: () => null,
      isListening: () => false,
      getSettings: () => ({ profile: { name: 'Owner' }, meetingsFolder }) as never
    })
    try {
      await runtime.dispose()
      const server = running.mock.contexts[0] as unknown as {
        providers: { get_daily_digest(a: { date?: string }): Promise<unknown> }
      }
      const digest = JSON.stringify(await server.providers.get_daily_digest({ date: '2026-03-02' }))
      expect(opened.mock.calls.map(([, files]) => files)).toEqual([['m1.md', 'm2.md', 'm70.md']])
      expect(digest).toContain('"meetingCount":3')
      expect(digest).toContain('"totalWords":6')
    } finally {
      running.mockRestore()
      vi.mocked(listMeetings).mockResolvedValue([])
    }
  })
})

describe('quick voice memos on disk', () => {
  const memoFile = (dir: string): string => join(dir, 'metis-workflows', 'voice-memos.json')

  it('a saved memo cannot be read from its file, and is read back by the app', async () => {
    const dir = makeTempDir()
    const { runtime, handlers } = bootWithTempDir(dir)
    await handlers.get(MEETING_WORKFLOWS_IPC.createVoiceMemo)!(
      {},
      { transcript: 'The synthetic marker phrase.', durationSec: 4, source: 'desktop', tags: [] }
    )
    expect(readFileSync(memoFile(dir), 'utf8')).not.toContain('marker phrase')
    expect(await handlers.get(MEETING_WORKFLOWS_IPC.listVoiceMemos)!({})).toMatchObject([
      { transcript: 'The synthetic marker phrase.' }
    ])
    await runtime.dispose()
  })

  it('seals a readable file of an earlier version after the start', async () => {
    const dir = makeTempDir()
    await mkdir(join(dir, 'metis-workflows'), { recursive: true })
    const memo = {
      id: 'memo-earlier',
      createdAt: '2026-12-08T10:00:00.000Z',
      durationSec: 4,
      transcript: 'The synthetic marker phrase.',
      title: 'Earlier',
      source: 'desktop',
      tags: []
    }
    writeFileSync(memoFile(dir), JSON.stringify({ version: 1, memos: [memo] }))
    const { runtime, handlers } = bootWithTempDir(dir)
    await vi.waitFor(() => expect(readFileSync(memoFile(dir), 'utf8')).not.toContain('marker phrase'))
    expect(await handlers.get(MEETING_WORKFLOWS_IPC.listVoiceMemos)!({})).toMatchObject([{ id: 'memo-earlier' }])
    await runtime.dispose()
  })
})

describe('local tools server and the programs set up with it', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('writes the new key into an installed program when the server is turned on again', async () => {
    const home = makeTempDir()
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'))
    const { handlers } = bootWithTempDir(makeTempDir())
    const call = (channel: string, payload?: unknown) => handlers.get(channel)!({}, payload)
    const written = () => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).mcpServers.metis
    try {
      await call(LOCAL_TOOLS_IPC.mcpSetEnabled, { enabled: true, port: 0 })
      await call(LOCAL_TOOLS_IPC.mcpInstallClient, { clientId: 'claude-code' })
      const first = written().headers.Authorization
      const off = (await call(LOCAL_TOOLS_IPC.mcpSetEnabled, { enabled: false })) as { status: LocalMcpStatus }
      // With no server running the program cannot connect, so it does not read "Installed".
      expect(off.status.clients.find((c) => c.id === 'claude-code')).toMatchObject({ installed: true, outdated: true })
      await call(LOCAL_TOOLS_IPC.mcpSetEnabled, { enabled: true, port: 0 })

      const entry = written()
      expect(entry.headers.Authorization).not.toBe(first)
      const answer = await fetch(entry.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...entry.headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      })
      expect(answer.status).toBe(200)
    } finally {
      await call(LOCAL_TOOLS_IPC.mcpSetEnabled, { enabled: false })
    }
  })
})

describe('importing a dictation archive', () => {
  async function importArchive(name: string, content: string): Promise<{ transcript: string; createdAt: string }[]> {
    const dir = makeTempDir('metis-dictation-import-')
    const archive = join(dir, name)
    writeFileSync(archive, content)
    vi.mocked(presentOpenDialogOverOverlay).mockResolvedValueOnce({ canceled: false, filePaths: [archive] })
    const { handlers } = bootWithTempDir(join(dir, 'userData'))
    await expect(handlers.get('import:run-dictation-archive')!({})).resolves.toMatchObject({ ok: true })
    return (await handlers.get(MEETING_WORKFLOWS_IPC.listVoiceMemos)!({})) as {
      transcript: string
      createdAt: string
    }[]
  }

  it.each([
    ['rows.json', JSON.stringify([{ text: 'Dated.', timestamp: '2026-03-05T09:00:00Z' }, { text: 'Undated.' }])],
    ['rows.csv', 'timestamp,text\n2026-03-05T09:00:00Z,Dated.\nnot a time,Undated.\n']
  ])('keeps the time each row of %s was dictated, and dates a row without one at the import', async (name, rows) => {
    const before = Date.now()
    const memos = await importArchive(name, rows)
    const at = new Map(memos.map((memo) => [memo.transcript, memo.createdAt]))
    expect(at.get('Dated.')).toBe('2026-03-05T09:00:00.000Z')
    expect(Date.parse(at.get('Undated.')!)).toBeGreaterThanOrEqual(before)
  })
})

describe('importing a long dictation history', () => {
  it('writes the memo file once, leaves out a row it cannot hold, and knows the others next time', async () => {
    const dir = makeTempDir('metis-dictation-many-')
    const archive = join(dir, 'rows.json')
    writeFileSync(archive, JSON.stringify([{ text: 'First.' }, { text: 'x'.repeat(50_001) }, { text: 'Third.' }]))
    vi.mocked(presentOpenDialogOverOverlay).mockResolvedValue({ canceled: false, filePaths: [archive] })
    let memoWrites = 0
    const { handlers } = bootWithTempDir(join(dir, 'userData'), {
      seal: (plain) => {
        if (plain.includes('"memos"')) memoWrites += 1
        return Buffer.from(plain, 'utf8').reverse()
      }
    })
    const run = () => handlers.get('import:run-dictation-archive')!({})

    await expect(run()).resolves.toMatchObject({ ok: true, imported: 2, failed: 1 })
    expect(memoWrites).toBe(1)
    await expect(run()).resolves.toMatchObject({ ok: true, imported: 0, skipped: 2, failed: 1 })
    expect(await handlers.get(MEETING_WORKFLOWS_IPC.listVoiceMemos)!({})).toHaveLength(2)
    vi.mocked(presentOpenDialogOverOverlay).mockResolvedValue({ canceled: true, filePaths: [] })
  })
})

describe('importing a flow.sqlite database', () => {
  async function importDatabase(archive: string) {
    vi.mocked(presentOpenDialogOverOverlay).mockResolvedValueOnce({ canceled: false, filePaths: [archive] })
    const { handlers } = bootWithTempDir(join(makeTempDir('metis-sqlite-import-'), 'userData'))
    const result = await handlers.get('import:run-dictation-archive')!({})
    const memos = (await handlers.get(MEETING_WORKFLOWS_IPC.listVoiceMemos)!({})) as {
      title: string
      transcript: string
      createdAt: string
    }[]
    return { result, memos }
  }

  it('reads what the running program has written, and leaves its folder as it was', async () => {
    const dir = makeTempDir('metis-flow-')
    const archive = join(dir, 'flow.sqlite')
    const program = new DatabaseSync(archive)
    try {
      program.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA wal_autocheckpoint = 0;
        CREATE TABLE Dictionary (text TEXT);
        INSERT INTO Dictionary VALUES ('A word, not a dictation.');
        CREATE TABLE History (formattedText TEXT, asrText TEXT, timestamp TEXT, app TEXT, audio BLOB);
        INSERT INTO History VALUES ('Send the forecast.', 'send the forecast', '2026-03-05 09:00:00.000 +00:00', 'Notes', x'00ff');
      `)
      const files = () =>
        readdirSync(dir)
          .sort()
          .map((name) => [name, readFileSync(join(dir, name)).toString('base64')])
      const before = files()

      const { result, memos } = await importDatabase(archive)

      expect(result).toMatchObject({ ok: true, imported: 1, scanned: 1 })
      expect(memos).toMatchObject([
        { title: 'Imported dictation (Notes)', transcript: 'Send the forecast.', createdAt: '2026-03-05T09:00:00.000Z' }
      ])
      expect(files()).toEqual(before)
    } finally {
      program.close()
    }
  })

  it('says in plain words that a file is no database, or has no dictations in it', async () => {
    const dir = makeTempDir('metis-flow-')
    writeFileSync(join(dir, 'notes.db'), 'not a database at all, only some words that fill a page'.repeat(20))
    const other = new DatabaseSync(join(dir, 'other.sqlite'))
    other.exec('CREATE TABLE settings (name TEXT, value TEXT)')
    other.close()

    await expect(importDatabase(join(dir, 'notes.db'))).resolves.toMatchObject({
      result: { ok: false, error: 'notes.db could not be read. It may be damaged, locked or not a database.' },
      memos: []
    })
    await expect(importDatabase(join(dir, 'other.sqlite'))).resolves.toMatchObject({
      result: { ok: false, error: 'other.sqlite holds no table of dictations.' },
      memos: []
    })
    expect(readdirSync(dir).sort()).toEqual(['notes.db', 'other.sqlite'])
  })
})
