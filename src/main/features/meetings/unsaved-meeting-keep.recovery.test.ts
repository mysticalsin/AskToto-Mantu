import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SaveMeeting, Settings } from '@shared/ipc'

// The folder refuses to take the kept copy over the older draft; every other file goes through.
const refuse = vi.hoisted(() => {
  const codes: string[] = []
  const state = { codes, meanwhile: (): void => undefined, appGone: false }
  const check = (to: string): void => {
    const code = /\.autosave-draft-[^/\\]*\.md$/.test(to) ? codes.shift() : undefined
    if (!code) return
    state.meanwhile()
    throw Object.assign(new Error('refused'), { code })
  }
  return Object.assign(state, { check })
})
const account = vi.hoisted((): { scope: string | null } => ({ scope: 'legacy' }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      refuse.check(to)
      await real.rename(from, to)
    },
    unlink: async (path: string) => {
      if (!refuse.appGone) await real.unlink(path)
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
vi.mock('../../account-settings', async (original) => ({
  ...(await original<typeof import('../../account-settings')>()),
  accountScope: () => account.scope
}))

import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { configureErasureFence } from '../../memory-partition/erasure-fence'
import { saveDraftTranscript } from '../../transcripts'
import { createProductionErasers, type ErasureHost } from '../data-rights'
import { recoverOrphanDrafts } from './draft-recovery'
import { keptMeetingsDir } from './kept-meeting-path'
import { bindLiveJournalLifecycle } from './live-journal-lifecycle'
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
  account.scope = 'legacy'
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
  Object.assign(refuse, { meanwhile: () => undefined, appGone: false })
  refuse.codes.length = 0
  configureErasureFence(null)
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
})

const recovered = (): string[] => readdirSync(folder).filter((name) => name.endsWith('-recovered.md'))
const drafts = (): string[] => readdirSync(folder).filter((name) => name.startsWith('.autosave-draft-'))
const removeOlderDraft = (): void => rmSync(join(folder, drafts()[0]))

it('waits for the newer copy when the folder refuses it once more, instead of recovering the older draft', async () => {
  refuse.codes.push('ENOSPC')
  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 0 })
  expect(recovered()).toEqual([])

  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 1 }) // the next start
  expect(readFileSync(join(folder, recovered()[0]), 'utf8')).toContain('The newer words.')
})

it('waits for the newer copy when nobody is signed in at the next start', async () => {
  account.scope = null
  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 0 })
  expect(recovered()).toEqual([])

  account.scope = 'legacy'
  expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 1 })
  expect(readFileSync(join(folder, recovered()[0]), 'utf8')).toContain('The newer words.')
})

it('keeps the live record of a meeting whose only copy still waits', async () => {
  removeOlderDraft()
  const recoverRemaining = vi.fn(async (_context: { draftNames: readonly string[] }) => ({ promoted: 0 }))
  const unbind = bindLiveJournalLifecycle({
    end: async () => undefined,
    purge: async () => undefined,
    draftHooks: () => null,
    recoverRemaining
  })
  refuse.codes.push('ENOSPC')
  await recoverOrphanDrafts(settings).finally(unbind)
  expect(recoverRemaining.mock.calls[0][0].draftNames).toEqual(readdirSync(keptMeetingsDir()))
})

it('does not bring back a meeting that is deleted while Windows still holds its file', async () => {
  removeOlderDraft()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  let erasedAt: number | null = null
  configureErasureFence({ ready: Promise.resolve(), record: async () => true, erasedAt: () => erasedAt })
  refuse.meanwhile = () => (erasedAt = STARTED_AT + 3_600_000)
  refuse.codes.push('EBUSY')
  await restoreKeptMeetings(settings)
  expect(drafts()).toEqual([])
})

it('leaves nothing that "Delete all my data" would miss when the app quits halfway', async () => {
  refuse.codes.push('ENOSPC')
  refuse.appGone = true
  await restoreKeptMeetings(settings)
  expect(drafts()).toHaveLength(2) // the older draft and the half-moved copy

  refuse.appGone = false
  const host = { userData: () => root, meetingsFolder: () => folder } as ErasureHost
  await createProductionErasers(host)['meeting-drafts']?.erase()
  expect(drafts()).toEqual([])
})

it('puts the newer copy back at once when Windows holds the older draft for a moment', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  refuse.codes.push('EBUSY', 'EPERM')
  await restoreKeptMeetings(settings)
  expect(readdirSync(keptMeetingsDir())).toEqual([])
  expect(readFileSync(join(folder, drafts()[0]), 'utf8')).toContain('The newer words.')
})
