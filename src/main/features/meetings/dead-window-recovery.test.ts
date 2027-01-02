import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, type Settings } from '@shared/ipc'
import { app, safeStorage } from 'electron'
import { registerDraftTranscriptIpc } from '../../ipc/draft-transcript-ipc'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { scheduleBootTempSweepsAndDraftRecovery } from '../../lifecycle/boot-post-window'
import { RecoveredDraftCount } from '../../recovered-draft-count'
import { resetSecretKeyCache } from '../../secrets'
import { TranscriptSaveReceiptStore } from '../../transcript-save-receipts'
import { discardDraftTranscript, saveDraftTranscript, saveMeeting } from '../../transcripts'
import { makeTempDir } from './__fixtures__/live-journal-fixtures'
import { bindDeadWindowRecovery } from './dead-window-drafts'
import { bindMeetingSaveCheck, recoverOrphanDrafts } from './draft-recovery'
import { installMeetingSpeechPolicy } from './meeting-speech-policy'

vi.mock('electron')
// The other boot services of the module under test; none of them takes part in draft recovery.
vi.mock('../../apple-speech', () => ({ sweepAppleSpeechTemp: vi.fn() }))
vi.mock('../../island/metrics', () => ({ registerDisplayMetricsInvalidation: vi.fn() }))
vi.mock('../../llm', () => ({ loadProviderLibrary: vi.fn() }))
vi.mock('../../mode-skills', () => ({ readSkillsAhead: vi.fn() }))
vi.mock('../../operator-enrollment-runtime', () => ({ startOperatorEnrollment: vi.fn() }))
vi.mock('../../operator-ingest', () => ({ startOperatorRuntime: vi.fn() }))
vi.mock('../../operator-overlay', () => ({ startOperatorOverlayPoll: vi.fn() }))
vi.mock('../../platform-perms', () => ({ probeScreenCapture: vi.fn() }))

/** Unique per test: a recovered or discarded meeting identity stays sealed for the life of the module. */
let STARTED_AT = Date.parse('2026-10-22T09:00:00.000Z')

let temp: ReturnType<typeof makeTempDir>
let folder: string
let settings: Settings
let window: EventEmitter
let counter: RecoveredDraftCount
let publish: () => void
let handlers: Map<string, (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>>
let unbind: (() => void) | undefined

beforeEach(() => {
  STARTED_AT += 7_200_000
  temp = makeTempDir('metis-dead-window-')
  const userData = join(temp.path, 'userData')
  folder = join(temp.path, 'meetings')
  mkdirSync(userData, { recursive: true })
  mkdirSync(folder, { recursive: true })
  const getPath = app.getPath as ReturnType<typeof vi.fn>
  getPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
  resetSecretKeyCache()
  vi.mocked(safeStorage.isEncryptionAvailable).mockReturnValue(true)
  useStorageForTests()
  installMeetingSpeechPolicy()
  settings = { meetingsFolder: folder, autoSaveTranscripts: true } as Settings
  window = new EventEmitter()
  counter = new RecoveredDraftCount()
  publish = vi.fn<() => void>()
  handlers = new Map()
  registerDraftTranscriptIpc({
    ipcMain: {
      handle: (channel: string, handler: (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>) => {
        handlers.set(channel, handler)
      }
    } as Pick<IpcMain, 'handle'>,
    assertMainWindow: vi.fn(),
    requireAuth: () => true,
    captureAuthSessionBoundary: () => () => true,
    getSettings: () => settings,
    captureDraftSettingsBoundary: () => () => true,
    saveDraftTranscript,
    discardDraftTranscript
  })
  // The launch pass is queued and never run here: only what the running app does after a crash is under test.
  scheduleBootTempSweepsAndDraftRecovery({
    bootWork: { run: vi.fn(), releaseAfterFirstShow: vi.fn() },
    getSettings: () => settings,
    recoveredDraftCount: counter,
    auditLog: vi.fn(),
    publishRecoveredDraftCount: publish
  })
})

afterEach(() => {
  unbind?.()
  unbind = undefined
  temp.remove()
})

const meeting = (startedAt: number, text: string) => ({
  title: 'Planning',
  mode: 'meeting' as const,
  startedAt,
  lines: [{ speaker: 'them' as const, text, t: startedAt }],
  recap: ''
})
const call = (channel: string, raw: unknown): Promise<unknown> =>
  handlers.get(channel)!({ sender: window } as unknown as IpcMainInvokeEvent, raw)
const autosave = (startedAt: number, text = 'Shall we ship on Friday?'): Promise<unknown> =>
  call(IPC.saveDraftTranscript, meeting(startedAt, text))
const die = (reason = 'crashed'): void => {
  window.emit('render-process-gone', {}, { reason })
}
const names = (): string[] => readdirSync(folder)
const drafts = (): string[] => names().filter((name) => name.startsWith('.autosave-draft-'))
const recovered = (): string[] => names().filter((name) => name.endsWith('-recovered.md'))
/** Lets a wrongly started promotion finish before the test says nothing happened. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100))

describe('a window that dies during a meeting', () => {
  it('saves the words said until then, without a restart, and says so', async () => {
    await autosave(STARTED_AT)
    die()
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(recovered()).toHaveLength(1)
    expect(readFileSync(join(folder, recovered()[0]), 'utf8')).toContain('Shall we ship on Friday?')
    expect(drafts()).toEqual([])
    expect(counter.snapshot().count).toBe(1)
  })

  it('never takes the draft of the meeting started after the window came back', async () => {
    await autosave(STARTED_AT)
    die()
    await autosave(STARTED_AT + 60_000, 'A new meeting.')
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(recovered()).toHaveLength(1)
    expect(drafts()).toHaveLength(1)
    expect(readFileSync(join(folder, drafts()[0]), 'utf8')).toContain('A new meeting.')
  })

  it('waits for a running save and does not save that meeting twice, while the others are recovered', async () => {
    const receipts = new TranscriptSaveReceiptStore()
    unbind = bindMeetingSaveCheck((startedAt) => receipts.meetingSaveSettled(startedAt))
    const saving = STARTED_AT
    const running = STARTED_AT + 60_000
    await autosave(saving)
    await autosave(running)
    let finish!: () => void
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    const save = receipts.run('1:a', { startedAt: saving, authGeneration: 1 }, async (receipt) => {
      await held
      receipt.durablePath = await saveMeeting(settings, meeting(saving, 'Saved at Stop.'))
      return receipt.durablePath
    })
    die()
    // The running meeting is saved; the one still being saved keeps its draft.
    await vi.waitFor(() => expect(drafts()).toHaveLength(1))
    expect(recovered()).toHaveLength(1)
    finish()
    await save
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
    expect(recovered()).toHaveLength(1)
    expect(counter.snapshot().count).toBe(1)
  })

  it('does not bring back a meeting the person discarded', async () => {
    await autosave(STARTED_AT)
    await call(IPC.discardDraftTranscript, { startedAt: STARTED_AT })
    const recover = vi.fn()
    unbind = bindDeadWindowRecovery(recover)
    die()
    expect(recover).not.toHaveBeenCalled()
    expect(drafts()).toEqual([])
  })

  it('leaves a running meeting alone when the launch pass comes late, and still recovers the older one', async () => {
    await saveDraftTranscript(settings, meeting(STARTED_AT, 'Said before the restart.'))
    await autosave(STARTED_AT + 60_000, 'A running meeting.')
    expect(await recoverOrphanDrafts(settings)).toEqual({ recovered: 1 })
    expect(readFileSync(join(folder, recovered()[0]), 'utf8')).toContain('Said before the restart.')
    expect(drafts()).toHaveLength(1)
    expect(readFileSync(join(folder, drafts()[0]), 'utf8')).toContain('A running meeting.')
  })

  it('keeps the draft when the save check fails, and ignores an intentional exit', async () => {
    await autosave(STARTED_AT)
    die('clean-exit')
    await settle()
    expect(drafts()).toHaveLength(1)
    const check = vi.fn(async (): Promise<boolean> => {
      throw new Error('receipts unreadable')
    })
    unbind = bindMeetingSaveCheck(check)
    die()
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    await settle()
    expect(drafts()).toHaveLength(1)
    expect(recovered()).toEqual([])
  })
})
