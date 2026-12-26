import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC, type MeetingActiveAttendeesResult } from '@shared/ipc'
import { acceptSpeakerCorrection } from '@shared/speaker-screen-names'
import { correctScreenSpeaker } from '../features/speaker-from-screen'
import { noteLiveRosterCorrectionForAll } from '../features/speaker-attribution/roster-bindings'
import { refreshActiveMeetingAttendees } from '../features/speaker-attribution/meeting-attendees-context'

export interface MeetingAttendeesIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  refreshAttendees?: () => Promise<MeetingActiveAttendeesResult>
}

export function registerMeetingAttendeesIpc(deps: MeetingAttendeesIpcDeps): void {
  const { ipcMain, assertMainWindow, requireAuth } = deps
  const refresh = deps.refreshAttendees ?? (() => refreshActiveMeetingAttendees())

  ipcMain.handle(IPC.meetingActiveAttendees, async (event): Promise<MeetingActiveAttendeesResult> => {
    assertMainWindow(event)
    if (!requireAuth()) return { operatorName: null, attendees: [] }
    try {
      return await refresh()
    } catch {
      return { operatorName: null, attendees: [] }
    }
  })

  ipcMain.handle(IPC.speakerCorrect, (event, raw: unknown): boolean => {
    assertMainWindow(event)
    if (!requireAuth()) return false
    if (!raw || typeof raw !== 'object') return false
    const cluster =
      typeof (raw as { cluster?: unknown }).cluster === 'string' ? (raw as { cluster: string }).cluster.trim() : ''
    const name = typeof (raw as { name?: unknown }).name === 'string' ? (raw as { name: string }).name.trim() : ''
    if (!cluster || cluster.length > 80 || !name || name.length > 80) return false
    const cleaned = acceptSpeakerCorrection(name)
    if (!cleaned) return false
    const ok = correctScreenSpeaker(cluster, cleaned)
    if (ok) noteLiveRosterCorrectionForAll(cluster, cleaned)
    return ok
  })
}
