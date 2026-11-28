import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { MEETINGS_FOLDER_SIGN_IN } from '@shared/meetings-folder-open'

vi.mock('electron', () => ({}))
vi.mock('../store', () => ({ getSettings: () => ({}) }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))
vi.mock('../meeting-path', () => ({ safeMeetingBasename: (file: string) => file }))
vi.mock('../transcripts', () => ({ resolveMeetingsFolder: () => '/meetings' }))
vi.mock('../history-actions', () => ({ meetingOpenTarget: vi.fn() }))
vi.mock('../history-read', () => ({ listMeetings: vi.fn(), searchMeetingsLatest: vi.fn() }))
vi.mock('../recall', () => ({ openExplicitly: vi.fn() }))

import { openExplicitly } from '../recall'
import { registerHistoryIpc } from './history-ipc'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>

function openMeeting(auth: boolean): Promise<unknown> {
  const handlers = new Map<string, Handler>()
  registerHistoryIpc({
    ipcMain: { handle: (channel: string, handler: unknown) => void handlers.set(channel, handler as Handler) } as Pick<
      IpcMain,
      'handle'
    >,
    assertMainWindow: vi.fn(),
    requireAuth: () => auth,
    history: { traceList: (_trace, read) => read() },
    openPath: vi.fn(async () => '')
  })
  return Promise.resolve((handlers.get(IPC.recallOpen) as Handler)({} as IpcMainInvokeEvent, 'meeting.md'))
}

describe('recallOpen sign-in', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not report a meeting as opened when sign-in is required', async () => {
    expect(await openMeeting(false)).toBe(MEETINGS_FOLDER_SIGN_IN)
    expect(openExplicitly).not.toHaveBeenCalled()
  })
})
