import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SaveMeeting, Settings } from '@shared/ipc'

// The folder refuses to take the kept copy over the older draft; every other file goes through.
const refuse = vi.hoisted(() => {
  const codes: string[] = []
  const check = (to: string): void => {
    const code = /\.autosave-draft-[^/\\]*\.md$/.test(to) ? codes.shift() : undefined
    if (code) throw Object.assign(new Error('refused'), { code })
  }
  return { codes, check }
})
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      refuse.check(to)
      await real.rename(from, to)
    }
  }
})
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return {
    ...real,
    renameSync: (from: string, to: string) => {
      refuse.check(to)
      real.renameSync(from, to)
    }
  }
})
vi.mock('electron')
vi.mock('../../brain/ingest', () => ({ enqueueIngest: vi.fn(async () => undefined) }))
vi.mock('../../graphify', () => ({ scheduleRebuild: vi.fn(async () => undefined) }))

import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { saveDraftTranscript } from '../../transcripts'
import { recoverOrphanDrafts } from './draft-recovery'
import { keptMeetingsDir } from './kept-meeting-path'
import { keepUnsavedMeeting, restoreKeptMeetings } from './unsaved-meeting-keep'

const STARTED_AT = Date.parse('2026-10-21T15:00:00.000Z')
const meeting = (text: string): SaveMeeting => ({
  title: 'Planning',
  mode: 'meeting',
  startedAt: STARTED_AT,
  lines: [{ speaker: 'them', text, t: STARTED_AT }],
  recap: ''
})
const realPlatform = process.platform
let root: string
let folder: string
let settings: Settings

beforeEach(async () => {
  useStorageForTests()
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kept-again-')))
  folder = join(root, 'meetings')
  settings = { meetingsFolder: folder, autoSaveTranscripts: true } as Settings
  vi.spyOn(app, 'getPath').mockReturnValue(root)
  // The autosave that still worked, then the save that the folder refused.
  expect(await saveDraftTranscript(settings, meeting('The older words.'))).toEqual({ status: 'saved' })
  await keepUnsavedMeeting(settings, meeting('The newer words.'))
  expect(readdirSync(keptMeetingsDir())).toHaveLength(1)
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  refuse.codes.length = 0
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
})

const recovered = (): string[] => readdirSync(folder).filter((name) => name.endsWith('-recovered.md'))

it('waits for the newer copy when the folder refuses it once more, instead of recovering the older draft', async () => {
  refuse.codes.push('ENOSPC')
  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 0 })
  expect(recovered()).toEqual([])

  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 1 }) // the next start
  expect(readFileSync(join(folder, recovered()[0]), 'utf8')).toContain('The newer words.')
})

it('puts the newer copy back at once when Windows holds the older draft for a moment', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  refuse.codes.push('EBUSY', 'EPERM')
  await restoreKeptMeetings(settings)
  expect(readdirSync(keptMeetingsDir())).toEqual([])
  const [draft] = readdirSync(folder).filter((name) => basename(name).startsWith('.autosave-draft-'))
  expect(readFileSync(join(folder, draft), 'utf8')).toContain('The newer words.')
})
