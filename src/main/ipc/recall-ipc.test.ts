import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, type Settings } from '@shared/ipc'
import { RECALL_DELETE_ALL_IPC } from '@shared/contracts/recall-delete-all'

const settings = { meetingsFolder: '/meetings' } as unknown as Settings

const mocks = vi.hoisted(() => ({
  auditLog: vi.fn(),
  deleteMeeting: vi.fn(async () => ({ ok: true })),
  deleteAllMeetings: vi.fn(async () => ({ ok: true, deleted: 2, failed: [] as string[] })),
  readSavedMeeting: vi.fn(async () => '# meeting'),
  requestSourceRefresh: vi.fn(async () => {}),
  enqueueIngest: vi.fn(async () => {}),
  acknowledgeMetadataEdit: vi.fn(async () => {}),
  meetingSourceVersion: vi.fn(async (): Promise<string | undefined> => 'v1'),
  appendDebrief: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
  renameMeeting: vi.fn(async () => ({ ok: true })),
  updateMeetingRecap: vi.fn(async () => ({ ok: true })),
  setMeetingConfidential: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
  setMeetingCrmPushed: vi.fn(async () => ({ ok: true })),
  publishAll: vi.fn(async () => {}),
  publishMeetingCard: vi.fn(async () => {}),
  exciseDeletedMeeting: vi.fn(async () => ({ gone: true, complete: true })),
  retractMeeting: vi.fn(async (..._a: unknown[]) => ({ complete: true })),
  pendingRetractions: vi.fn((): Array<{ file: string }> => []),
  listMeetings: vi.fn(async (): Promise<{ file?: string }[]> => [{}, {}]),
  isOwnedMeetingFile: vi.fn(async (_folder: string, _file: string): Promise<boolean | symbol> => true),
  purgeBrain: vi.fn(() => ({ ok: true })),
  removeWiki: vi.fn(() => ({ ok: true })),
  purgeGraphArtifacts: vi.fn(() => true),
  pruneDeletedMeetingFromGraph: vi.fn(async () => {}),
  scheduleRebuild: vi.fn(async () => {}),
  setMeetingPushMarker: vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true })),
  reingestAfterUnflag: vi.fn(async (..._a: unknown[]) => true),
  updateIndex: vi.fn(async (..._a: unknown[]) => {}),
  onMemoryPartitionChange: vi.fn((_listener: (change: { from: string | null; to: string | null }) => void) => () => {})
}))

const dirs = vi.hoisted(() => ({ userData: '', brain: '', failRm: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: (...args: Parameters<typeof actual.rm>) =>
      dirs.failRm ? Promise.reject(new Error('locked')) : actual.rm(...args)
  }
})
vi.mock('electron', () => ({ app: { getPath: () => dirs.userData } }))
vi.mock('../brain/brain-root', () => ({ brainDir: () => dirs.brain, FORGOTTEN_FILE: 'forgotten.json' }))
vi.mock('../memory-partition/memory-access', () => ({
  memoryAccess: () => ({ status: 'ok', partitionId: 'legacy' }),
  // Nobody is signed in: the journals and receipts of the person who holds the data are theirs without an owner key.
  verifiedMemoryScope: () => null,
  onMemoryPartitionChange: mocks.onMemoryPartitionChange
}))
vi.mock('../store', () => ({ getSettings: () => settings }))
vi.mock('../logger', () => ({ auditLog: mocks.auditLog, mainLog: { warn: vi.fn(), error: vi.fn() } }))
vi.mock('../brain/ingest', () => ({
  enqueueIngest: mocks.enqueueIngest,
  acknowledgeMetadataEdit: mocks.acknowledgeMetadataEdit,
  meetingSourceVersion: mocks.meetingSourceVersion,
  exciseDeletedMeeting: mocks.exciseDeletedMeeting,
  requestSourceRefresh: mocks.requestSourceRefresh,
  updateIndex: mocks.updateIndex
}))
vi.mock('../brain/retract-meeting', () => ({
  retractMeeting: mocks.retractMeeting,
  pendingRetractions: mocks.pendingRetractions,
  pruneWarnings: (warnings: string[], needles: string[]) => warnings.filter((w) => !needles.some((n) => w.includes(n)))
}))
vi.mock('../brain/publish', () => ({
  publishAll: mocks.publishAll,
  publishMeetingCard: mocks.publishMeetingCard,
  removeWiki: mocks.removeWiki
}))
vi.mock('../brain/store', () => ({ purgeBrain: mocks.purgeBrain }))
vi.mock('../brain/call-type-wiring', () => ({ reingestAfterUnflag: mocks.reingestAfterUnflag }))
vi.mock('../brain/call-type-port', () => ({ liveCallTypePort: { port: true } }))
vi.mock('../meeting-path', () => ({
  safeMeetingBasename: (file: unknown) => (typeof file === 'string' && file.endsWith('.md') ? file : null)
}))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/meetings', appendDebrief: mocks.appendDebrief }))
vi.mock('../history-actions', () => ({ readSavedMeeting: mocks.readSavedMeeting }))
vi.mock('../history-read', () => ({ listMeetings: mocks.listMeetings }))
vi.mock('../recall', () => ({
  recallRead: vi.fn(),
  openExplicitly: vi.fn(),
  deleteMeeting: mocks.deleteMeeting,
  renameMeeting: mocks.renameMeeting,
  updateMeetingRecap: mocks.updateMeetingRecap,
  setMeetingConfidential: mocks.setMeetingConfidential,
  setMeetingCrmPushed: mocks.setMeetingCrmPushed,
  setMeetingPushMarker: mocks.setMeetingPushMarker,
  deleteAllMeetings: mocks.deleteAllMeetings
}))
vi.mock('../graphify', () => ({
  purgeGraphArtifacts: mocks.purgeGraphArtifacts,
  pruneDeletedMeetingFromGraph: mocks.pruneDeletedMeetingFromGraph,
  scheduleRebuild: mocks.scheduleRebuild
}))
vi.mock('../meeting-privacy', () => ({ isOwnedMeetingFile: mocks.isOwnedMeetingFile }))

import { registerRecallIpc } from './recall-ipc'
import { RENAME_SPEAKER_IPC } from '@shared/speaker-rename'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>

const CHANNELS = [
  IPC.recallRead,
  IPC.recallExportPlain,
  IPC.recallDelete,
  IPC.recallRename,
  IPC.recallUpdateRecap,
  IPC.recallSetConfidential,
  IPC.recallSetCrmPushed,
  IPC.recallSetPushMarker,
  IPC.recallBackfillSpeakers,
  IPC.debriefSave,
  IPC.recallDeleteAll,
  RECALL_DELETE_ALL_IPC.status,
  RENAME_SPEAKER_IPC
]

function setup(overrides: { requireAuth?: () => boolean; response?: number } = {}) {
  const handlers = new Map<string, Handler>()
  const assertMainWindow = vi.fn()
  const receipt = {
    exportId: 'e1',
    kind: 'meeting-markdown',
    destination: '/out/meeting.md',
    bytes: 9,
    sha256: 'a'.repeat(64),
    writtenAt: '2026-10-23T12:00:00.000Z',
    conflictResolution: 'none'
  }
  const exportFile = vi.fn(async (_request: unknown) => ({ ok: true as const, receipt, receiptLogged: true }))
  const showMessageBox = vi.fn(async (_options: { message?: string }) => ({ response: overrides.response ?? 0 }))
  registerRecallIpc({
    ipcMain: {
      handle: (channel: string, handler: unknown) => {
        handlers.set(channel, handler as Handler)
      }
    } as unknown as Pick<IpcMain, 'handle'>,
    assertMainWindow,
    requireAuth: overrides.requireAuth ?? (() => true),
    showMessageBox,
    exporter: { exportFile, exportDirectory: vi.fn() } as never,
    downloadsPath: () => '/downloads',
    backfillSpeakerNames: vi.fn(async () => ({ ok: true, named: 1 }))
  })
  const handler = (channel: string): Handler => {
    const found = handlers.get(channel)
    if (!found) throw new Error(`${channel} was not registered`)
    return found
  }
  return { handlers, handler, assertMainWindow, exportFile, receipt, showMessageBox }
}

const event = { sender: { send: vi.fn() } } as unknown as IpcMainInvokeEvent
/** The listener the delete-all run registered for owner changes; each test asserts the subscription first. */
const partitionChange = () => {
  const listener = mocks.onMemoryPartitionChange.mock.calls[0]?.[0]
  if (!listener) throw new Error('the delete-all run did not subscribe to partition changes')
  return listener
}

beforeEach(() => {
  vi.clearAllMocks()
  const root = mkdtempSync(join(tmpdir(), 'recall-ipc-'))
  dirs.userData = join(root, 'userData')
  dirs.brain = join(root, 'meetings', '.brain')
  mkdirSync(dirs.userData, { recursive: true })
  mkdirSync(join(root, 'meetings'), { recursive: true })
  mocks.isOwnedMeetingFile.mockImplementation(async () => true)
})

describe('recall IPC', () => {
  it('registers every recall channel and checks the main-window sender first on each', async () => {
    const { handlers, handler, assertMainWindow } = setup({ requireAuth: () => false })
    expect([...handlers.keys()].sort()).toEqual([...CHANNELS].sort())
    for (const channel of CHANNELS) {
      assertMainWindow.mockClear()
      await handler(channel)(event, {}, {})
      expect(assertMainWindow, channel).toHaveBeenCalledWith(event)
    }
  })

  it('refuses a rejected sender before the sign-in check or any deletion', async () => {
    const requireAuth = vi.fn(() => true)
    const { handler, assertMainWindow } = setup({ requireAuth })
    assertMainWindow.mockImplementation(() => {
      throw new Error('IPC denied: not main frame')
    })
    await expect(handler(IPC.recallDeleteAll)(event)).rejects.toThrow('IPC denied')
    await expect(handler(IPC.recallDelete)(event, 'a.md', 'A')).rejects.toThrow('IPC denied')
    expect(requireAuth).not.toHaveBeenCalled()
    expect(mocks.deleteAllMeetings).not.toHaveBeenCalled()
    expect(mocks.deleteMeeting).not.toHaveBeenCalled()
  })

  it('answers every channel with the sign-in error when signed out', async () => {
    const { handler } = setup({ requireAuth: () => false })
    for (const channel of CHANNELS) {
      expect(await handler(channel)(event, {}, {}), channel).toEqual({
        ok: false,
        error: 'Sign in with your Mantu account first.'
      })
    }
  })

  it('does not delete a meeting the user declined, and rejects a non-meeting file name', async () => {
    const declined = setup({ response: 1 })
    expect(await declined.handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: false, error: 'cancelled' })
    expect(mocks.deleteMeeting).not.toHaveBeenCalled()
    expect(await declined.handler(IPC.recallDelete)(event, '../etc/passwd', 'A')).toEqual({
      ok: false,
      error: 'Not a saved meeting file.'
    })
  })

  it('deletes a confirmed meeting, audits it and removes its derived residue', async () => {
    const { handler } = setup()
    expect(await handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: true })
    expect(mocks.deleteMeeting).toHaveBeenCalledWith('a.md')
    expect(mocks.auditLog).toHaveBeenCalledWith('transcript.deleted', { meetingRef: 'other' })
    expect(mocks.exciseDeletedMeeting).toHaveBeenCalledWith(settings, 'a.md')
    expect(mocks.requestSourceRefresh).not.toHaveBeenCalled()
  })

  it('has the other meetings read again only when a removal could not finish', async () => {
    const { handler } = setup()
    mocks.exciseDeletedMeeting.mockResolvedValueOnce({ gone: true, complete: false })
    expect(await handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: true })
    expect(mocks.requestSourceRefresh).toHaveBeenCalledTimes(1)
    mocks.exciseDeletedMeeting.mockRejectedValueOnce(new Error('locked'))
    expect(await handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: true })
    expect(mocks.requestSourceRefresh).toHaveBeenCalledTimes(2)
  })

  it('recallDelete prunes the deleted meeting from the graph and schedules a rebuild', async () => {
    const { handler } = setup()
    expect(await handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: true })
    expect(mocks.pruneDeletedMeetingFromGraph).toHaveBeenCalledWith('a.md', settings)
    expect(mocks.scheduleRebuild).toHaveBeenCalledTimes(1)
  })

  it('recallDelete leaves the graph alone when the delete failed or was declined', async () => {
    mocks.deleteMeeting.mockResolvedValueOnce({ ok: false, error: 'Could not delete meeting file.' } as never)
    const failed = setup()
    await failed.handler(IPC.recallDelete)(event, 'a.md', 'A')
    const declined = setup({ response: 1 })
    await declined.handler(IPC.recallDelete)(event, 'a.md', 'A')
    expect(mocks.pruneDeletedMeetingFromGraph).not.toHaveBeenCalled()
    expect(mocks.scheduleRebuild).not.toHaveBeenCalled()
  })

  it('audits a delete by the date-stamp reference only, never the title-bearing file name (G95 P-03)', async () => {
    const { handler } = setup()
    const name = '2026-10-25_143005-q3-budget-review.md'
    expect(await handler(IPC.recallDelete)(event, name, 'A')).toEqual({ ok: true })
    expect(mocks.auditLog).toHaveBeenCalledWith('transcript.deleted', { meetingRef: '2026-10-25_143005' })
    expect(JSON.stringify(mocks.auditLog.mock.calls)).not.toContain('budget')
  })

  it('says where copies remain after a delete only when the retraction is unfinished', async () => {
    const clean = setup()
    await clean.handler(IPC.recallDelete)(event, 'a.md', 'A')
    expect(clean.showMessageBox).toHaveBeenCalledTimes(1)
    mocks.pendingRetractions.mockReturnValueOnce([{ file: 'a.md' }])
    const left = setup()
    expect(await left.handler(IPC.recallDelete)(event, 'a.md', 'A')).toEqual({ ok: true })
    expect(left.showMessageBox).toHaveBeenCalledTimes(2)
    const notice = left.showMessageBox.mock.calls[1][0] as { detail?: string }
    expect(notice.detail).toContain(join(dirs.brain, 'Second-Brain'))
    expect(notice.detail).toContain('the next time it starts')
  })

  it('reports a confidential flag as saved but unfinished when copies remain', async () => {
    const { handler } = setup()
    const flag = () => handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })
    expect(await flag()).toEqual({ ok: true })
    mocks.retractMeeting.mockResolvedValueOnce({ complete: false })
    expect(await flag()).toMatchObject({
      ok: false,
      flagSaved: true,
      error: expect.stringContaining(join(dirs.brain, 'Second-Brain'))
    })
  })

  it('moves the brain to a new revision when a meeting is flagged confidential, so open dashboards reload', async () => {
    const { handler } = setup()
    mocks.retractMeeting.mockResolvedValueOnce({ complete: true, warningNeedles: ['a.md'] } as never)
    expect(await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })).toEqual({ ok: true })
    const mutate = mocks.updateIndex.mock.calls[0]?.[1] as ((idx: object) => void) | undefined
    const index = { revision: 1, warnings: ['a.md could not be read', 'other'] }
    mutate?.(index)
    expect(index).toEqual({ revision: 2, warnings: ['other'] })
    expect(mocks.updateIndex.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.retractMeeting.mock.invocationCallOrder[0]
    )
  })

  it('exports the decrypted copy through the shared export service', async () => {
    const { handler, exportFile, receipt } = setup()
    expect(await handler(IPC.recallExportPlain)(event, 'a.md')).toEqual({ ok: true, path: '/out/meeting.md', receipt })
    const request = exportFile.mock.calls[0][0] as { kind: string; bytes: Buffer }
    expect(request.kind).toBe('meeting-markdown')
    expect(request.bytes.toString('utf8')).toBe('# meeting')
    expect(mocks.auditLog).toHaveBeenCalledWith('recall.export', { meetingRef: 'other' })
  })

  it('counts only Métis meetings in the delete-all confirmation, never files it will leave in place (Q10, D4-19)', async () => {
    mocks.listMeetings.mockResolvedValueOnce([{ file: 'a.md' }, { file: 'b.md' }, { file: 'notes.md' }])
    mocks.isOwnedMeetingFile.mockImplementation(async (_folder, file) => file !== 'notes.md')
    const { handler, showMessageBox } = setup()
    await handler(IPC.recallDeleteAll)(event)
    expect(mocks.isOwnedMeetingFile).toHaveBeenCalledWith('/meetings', 'notes.md')
    expect(showMessageBox.mock.calls[0][0].message).toBe('Delete all 2 saved meetings?')
  })

  it('counts a file it cannot read yet, because the wipe will try it and report it if it fails (Q10, D4-19)', async () => {
    mocks.listMeetings.mockResolvedValueOnce([{ file: 'a.md' }, { file: 'locked.md' }])
    mocks.isOwnedMeetingFile.mockImplementation(async (_folder, file) =>
      file === 'locked.md' ? Symbol('unreadable') : true
    )
    const { handler, showMessageBox } = setup()
    await handler(IPC.recallDeleteAll)(event)
    expect(showMessageBox.mock.calls[0][0].message).toBe('Delete all 2 saved meetings?')
  })

  it('erases everything through the bulk flow and audits the counts', async () => {
    const { handler } = setup()
    expect(await handler(IPC.recallDeleteAll)(event)).toEqual({ ok: true, deleted: 2, failed: [] })
    expect(mocks.auditLog).toHaveBeenCalledWith('transcript.deleted', {
      bulk: true,
      deleted: 2,
      failed: 0,
      brainPurged: true,
      wikiRemoved: true,
      residueRemoved: true
    })
  })

  it('refuses a second delete-all while one is running, before its confirmation sheet', async () => {
    type Wipe = { ok: boolean; deleted: number; failed: string[] }
    let release: (result: Wipe) => void = () => {}
    const wiping = new Promise<Wipe>((resolve) => {
      release = resolve
    })
    mocks.deleteAllMeetings.mockImplementationOnce(() => wiping)
    const { handler, showMessageBox } = setup()
    const first = handler(IPC.recallDeleteAll)(event)
    const second = await handler(IPC.recallDeleteAll)(event)
    await vi.waitFor(() => expect(mocks.deleteAllMeetings).toHaveBeenCalled())
    expect(showMessageBox).toHaveBeenCalledTimes(1)
    expect(second).toEqual({ ok: false, deleted: 0, error: 'Already deleting. Wait for it to finish.' })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'running' })
    release({ ok: true, deleted: 2, failed: [] })
    expect(await first).toEqual({ ok: true, deleted: 2, failed: [] })
    expect(mocks.deleteAllMeetings).toHaveBeenCalledTimes(1)
  })

  it('settles the run back to idle when the person cancels the delete-all sheet', async () => {
    const { handler } = setup({ response: 1 })
    await handler(IPC.recallDeleteAll)(event)
    expect(event.sender.send).toHaveBeenNthCalledWith(2, RECALL_DELETE_ALL_IPC.changed, { phase: 'idle' })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'idle' })
    expect(mocks.deleteAllMeetings).not.toHaveBeenCalled()
  })

  it('settles a run that threw before the sheet as a failed outcome, so the next run is not refused', async () => {
    mocks.listMeetings.mockRejectedValueOnce(new Error('EIO'))
    const { handler, showMessageBox } = setup()
    await expect(handler(IPC.recallDeleteAll)(event)).resolves.toEqual({
      ok: false,
      deleted: 0,
      failed: [],
      error: 'Could not delete everything. Try again.'
    })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({
      phase: 'done',
      result: { ok: false, deleted: 0, skipped: 0, error: 'Could not delete everything. Try again.' }
    })
    await handler(IPC.recallDeleteAll)(event)
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('says that nothing was deleted when the meetings folder does not answer', async () => {
    mocks.listMeetings.mockRejectedValueOnce(new Error('The meetings folder did not answer.'))
    const { handler, showMessageBox } = setup()
    await expect(handler(IPC.recallDeleteAll)(event)).resolves.toMatchObject({
      ok: false,
      deleted: 0,
      error:
        'The meetings folder does not answer, so nothing was deleted. Reconnect it or choose another folder in Settings, then try again.'
    })
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(mocks.deleteAllMeetings).not.toHaveBeenCalled()
  })

  it('keeps and pushes counts and the sentence only, never the names of the files the wipe touched', async () => {
    mocks.deleteAllMeetings.mockResolvedValueOnce({
      ok: false,
      deleted: 1,
      failed: ['2026-10-25_143005-q3-budget-review.md'],
      skipped: ['notes.md']
    } as never)
    const { handler } = setup()
    await handler(IPC.recallDeleteAll)(event)
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({
      phase: 'done',
      result: { ok: false, deleted: 1, skipped: 1 }
    })
    expect(JSON.stringify(vi.mocked(event.sender.send).mock.calls)).not.toContain('budget')
  })

  it('forgets a finished run when the memory partition in force ends, so the next owner reads nothing', async () => {
    const { handler } = setup()
    expect(mocks.onMemoryPartitionChange).toHaveBeenCalledTimes(1)
    await handler(IPC.recallDeleteAll)(event)
    partitionChange()({ from: 'legacy', to: null })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'idle' })
    expect(event.sender.send).toHaveBeenLastCalledWith(RECALL_DELETE_ALL_IPC.changed, { phase: 'idle' })
  })

  it('a run in flight at an owner change finishes, answers its window, and leaves no outcome behind', async () => {
    type Wipe = { ok: boolean; deleted: number; failed: string[] }
    let release: (result: Wipe) => void = () => {}
    const wiping = new Promise<Wipe>((resolve) => {
      release = resolve
    })
    const { handler, showMessageBox } = setup()
    expect(mocks.onMemoryPartitionChange).toHaveBeenCalledTimes(1)
    mocks.deleteAllMeetings.mockImplementationOnce(() => wiping)
    const first = handler(IPC.recallDeleteAll)(event)
    await vi.waitFor(() => expect(mocks.deleteAllMeetings).toHaveBeenCalled())
    partitionChange()({ from: 'legacy', to: null })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'running' })
    release({ ok: true, deleted: 2, failed: [] })
    expect(await first).toEqual({ ok: true, deleted: 2, failed: [] })
    expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'idle' })
    expect(event.sender.send).toHaveBeenLastCalledWith(RECALL_DELETE_ALL_IPC.changed, { phase: 'idle' })
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })

  describe('delete-all also removes the stores it used to leave behind (SEC M4)', () => {
    const put = (path: string): void => {
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, 'x')
    }
    const seed = (): { backup: string; userFiles: string[]; note: string } => {
      const meetings = join(dirs.brain, '..')
      const backup = join(`${dirs.brain}.backup-v1`, 'entities', 'person', 'a.json')
      const note = join(meetings, 'my-own-notes.md')
      const userFiles = [
        join(dirs.userData, 'voiceprints.json'),
        join(dirs.userData, 'voiceprints.bin'),
        join(dirs.userData, 'import-jobs', 'job.json'),
        join(dirs.userData, 'time-saved.jsonl'),
        join(dirs.userData, 'meeting-journal', 'j.bin')
      ]
      put(backup)
      put(note)
      for (const f of userFiles) put(f)
      return { backup, userFiles, note }
    }

    it('removes the brain backup, voiceprints, import jobs, time-saved log and journal, but never a user note', async () => {
      const { backup, userFiles, note } = seed()
      const { handler } = setup()
      expect(await handler(IPC.recallDeleteAll)(event)).toEqual({ ok: true, deleted: 2, failed: [] })
      expect(existsSync(`${dirs.brain}.backup-v1`)).toBe(false)
      expect(existsSync(backup)).toBe(false)
      for (const f of userFiles) expect(existsSync(f)).toBe(false)
      expect(existsSync(note)).toBe(true)
    })

    it('does not report success when a leftover store could not be removed', async () => {
      seed()
      const { handler } = setup()
      dirs.failRm = true // a locked file: the removal rejects
      try {
        const result = (await handler(IPC.recallDeleteAll)(event)) as { ok: boolean; error?: string }
        expect(result.ok).toBe(false)
        expect(result.error).toContain('could not be removed')
        expect(mocks.auditLog).toHaveBeenCalledWith(
          'transcript.deleted',
          expect.objectContaining({ residueRemoved: false })
        )
      } finally {
        dirs.failRm = false
      }
    })

    it('keeps a partial wipe as the run outcome and pushes each move to the window', async () => {
      seed()
      const { handler } = setup()
      dirs.failRm = true // a locked file: the removal rejects
      try {
        const result = await handler(IPC.recallDeleteAll)(event)
        expect(event.sender.send).toHaveBeenNthCalledWith(1, RECALL_DELETE_ALL_IPC.changed, { phase: 'running' })
        const outcome = { ok: false, deleted: 2, skipped: 0, error: expect.stringContaining('could not be removed') }
        expect(event.sender.send).toHaveBeenNthCalledWith(2, RECALL_DELETE_ALL_IPC.changed, {
          phase: 'done',
          result: outcome
        })
        expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual({ phase: 'done', result: outcome })
        expect(result).toMatchObject({ ok: false, error: expect.stringContaining('could not be removed') })
      } finally {
        dirs.failRm = false
      }
    })

    it('Cancel keeps the outcome of the last run instead of discarding what could not be removed', async () => {
      seed()
      const { handler, showMessageBox } = setup()
      dirs.failRm = true
      try {
        await handler(IPC.recallDeleteAll)(event)
      } finally {
        dirs.failRm = false
      }
      const kept = await handler(RECALL_DELETE_ALL_IPC.status)(event)
      showMessageBox.mockResolvedValueOnce({ response: 1 })
      expect(await handler(IPC.recallDeleteAll)(event)).toEqual({ ok: false, error: 'cancelled' })
      expect(event.sender.send).toHaveBeenNthCalledWith(4, RECALL_DELETE_ALL_IPC.changed, kept)
      expect(await handler(RECALL_DELETE_ALL_IPC.status)(event)).toEqual(kept)
      expect(kept).toMatchObject({ phase: 'done' })
      expect(mocks.deleteAllMeetings).toHaveBeenCalledTimes(1)
    })
  })

  describe('metadata-only edits never rebuild the whole brain (Q04b)', () => {
    const MEETING = join('/meetings', 'a.md')

    it('rename, recap and debrief re-ingest that meeting only, never a forced whole-brain refresh', async () => {
      const { handler } = setup()
      await handler(IPC.recallRename)(event, { file: 'a.md', title: 'New title' })
      await handler(IPC.recallUpdateRecap)(event, { file: 'a.md', recap: 'Fixed a name.' })
      await handler(IPC.debriefSave)(event, { file: 'a.md', text: 'Gut read.' })
      expect(mocks.enqueueIngest).toHaveBeenCalledTimes(3)
      for (const call of mocks.enqueueIngest.mock.calls) {
        expect(call).toEqual([MEETING, { force: true, reingest: true }])
      }
      expect(mocks.requestSourceRefresh).not.toHaveBeenCalled()
    })

    it('a tick starts no reading of the meeting; a changed word does, and the flag stays in main', async () => {
      mocks.updateMeetingRecap.mockResolvedValueOnce({ ok: true, ticksOnly: true } as never)
      const { handler } = setup()
      expect(await handler(IPC.recallUpdateRecap)(event, { file: 'a.md', recap: '- [x] Send it' })).toEqual({
        ok: true
      })
      // With the version ahead of the write, so a change from outside that was not read yet stays unread.
      expect(mocks.acknowledgeMetadataEdit).toHaveBeenCalledExactlyOnceWith(settings, MEETING, 'v1')
      expect(mocks.meetingSourceVersion.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.updateMeetingRecap.mock.invocationCallOrder[0]!
      )
      expect(mocks.enqueueIngest).not.toHaveBeenCalled()
      expect(mocks.scheduleRebuild).not.toHaveBeenCalled()
      expect(mocks.auditLog).toHaveBeenCalledWith('transcript.recap_edited', expect.anything())

      await handler(IPC.recallUpdateRecap)(event, { file: 'a.md', recap: '- [x] Send the deck' })
      expect(mocks.enqueueIngest).toHaveBeenCalledExactlyOnceWith(MEETING, { force: true, reingest: true })
      expect(mocks.scheduleRebuild).toHaveBeenCalledTimes(1)
    })

    it('a failed rename or recap write schedules no ingest', async () => {
      mocks.renameMeeting.mockResolvedValueOnce({ ok: false } as never)
      mocks.updateMeetingRecap.mockResolvedValueOnce({ ok: false } as never)
      const { handler } = setup()
      await handler(IPC.recallRename)(event, { file: 'a.md', title: 'New title' })
      await handler(IPC.recallUpdateRecap)(event, { file: 'a.md', recap: 'x' })
      expect(mocks.enqueueIngest).not.toHaveBeenCalled()
    })

    it('confidential and CRM-pushed writes acknowledge the new source version and schedule no ingest', async () => {
      const { handler } = setup()
      await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })
      await handler(IPC.recallSetCrmPushed)(event, { file: 'a.md', key: 'abc123' })
      expect(mocks.acknowledgeMetadataEdit).toHaveBeenCalledTimes(2)
      expect(mocks.acknowledgeMetadataEdit).toHaveBeenNthCalledWith(1, settings, MEETING, undefined)
      expect(mocks.acknowledgeMetadataEdit).toHaveBeenNthCalledWith(2, settings, MEETING, 'v1')
      expect(mocks.enqueueIngest).not.toHaveBeenCalled()
      expect(mocks.requestSourceRefresh).not.toHaveBeenCalled()
    })

    it('unflagging re-ingests the meeting (S1 retracted it on flag); flagging does not; a failure never fails the flag', async () => {
      const { handler } = setup()
      await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })
      expect(mocks.reingestAfterUnflag).not.toHaveBeenCalled()
      await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: false })
      expect(mocks.reingestAfterUnflag).toHaveBeenCalledWith(settings, 'a.md', { port: true })
      mocks.reingestAfterUnflag.mockRejectedValueOnce(new Error('queue closed'))
      expect(await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: false })).toEqual({
        ok: true
      })
    })

    it('does not acknowledge a write that failed, and an acknowledge failure never fails the edit', async () => {
      mocks.setMeetingCrmPushed.mockResolvedValueOnce({ ok: false } as never)
      const { handler } = setup()
      await handler(IPC.recallSetCrmPushed)(event, { file: 'a.md', key: 'abc123' })
      expect(mocks.acknowledgeMetadataEdit).not.toHaveBeenCalled()
      mocks.acknowledgeMetadataEdit.mockRejectedValueOnce(new Error('index locked'))
      expect(await handler(IPC.recallSetCrmPushed)(event, { file: 'a.md', key: 'abc123' })).toEqual({ ok: true })
    })
  })
})

describe('recall IPC — honest flags and bounded debriefs (Q07)', () => {
  it('recallSetConfidential reports flagSaved with the reason when the republish fails (D4-1)', async () => {
    mocks.publishAll.mockRejectedValueOnce(new Error('EPERM'))
    const { handler } = setup()
    const result = (await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })) as {
      ok: boolean
      flagSaved?: boolean
      error?: string
    }
    expect(result.ok).toBe(false)
    expect(result.flagSaved).toBe(true)
    expect(result.error).toMatch(/Flag saved/)
  })

  it('recallSetConfidential does not claim a saved flag when the frontmatter write itself failed', async () => {
    mocks.setMeetingConfidential.mockResolvedValueOnce({ ok: false, error: 'Could not save the confidential flag.' })
    const { handler } = setup()
    const result = (await handler(IPC.recallSetConfidential)(event, { file: 'a.md', confidential: true })) as {
      flagSaved?: boolean
    }
    expect(result.flagSaved).toBeUndefined()
    expect(mocks.publishAll).not.toHaveBeenCalled()
  })

  it('debriefSave refuses text over 8000 chars instead of cutting it (D4-5)', async () => {
    const { handler } = setup()
    expect(await handler(IPC.debriefSave)(event, { file: 'a.md', text: 'x'.repeat(8001) })).toEqual({
      ok: false,
      error: 'Debrief is too long (8,000 characters max).'
    })
    expect(mocks.appendDebrief).not.toHaveBeenCalled()
    await handler(IPC.debriefSave)(event, { file: 'a.md', text: 'x'.repeat(8000) })
    expect(mocks.appendDebrief).toHaveBeenCalledTimes(1)
  })

  it('recallSetPushMarker validates the payload and forwards a known field (D4-6)', async () => {
    const { handler } = setup()
    const marker = handler(IPC.recallSetPushMarker)
    expect((await marker(event, { file: 'a.md', field: 'confidential', key: 'k1' })) as { ok: boolean }).toMatchObject({
      ok: false
    })
    expect(
      (await marker(event, { file: 'a.md', field: 'clickup_pushed', key: 'bad key' })) as { ok: boolean }
    ).toMatchObject({
      ok: false
    })
    expect(mocks.setMeetingPushMarker).not.toHaveBeenCalled()
    expect(await marker(event, { file: 'a.md', field: 'clickup_pushed', key: 'k1' })).toEqual({ ok: true })
    expect(mocks.setMeetingPushMarker).toHaveBeenCalledWith(settings, 'a.md', 'clickup_pushed', 'k1')
    // Metadata-only write (Q04b): acknowledged, never an ingest or a whole-brain refresh.
    expect(mocks.acknowledgeMetadataEdit).toHaveBeenCalledWith(settings, join('/meetings', 'a.md'), 'v1')
    expect(mocks.enqueueIngest).not.toHaveBeenCalled()
    expect(mocks.requestSourceRefresh).not.toHaveBeenCalled()
  })
})
