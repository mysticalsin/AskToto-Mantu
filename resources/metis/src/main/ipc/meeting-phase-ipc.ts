import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import { MeetingPhaseTransitionRequestSchema, type MeetingPhaseSnapshot } from '@shared/meeting-phase'
import type { InputSessionAuthority } from '../input-session-authority'
import { createListeningStateHandler } from '../listening-state-ipc'
import { applyMeetingPhaseAction } from '../lifecycle/meeting-phase-wiring'

export interface MeetingPhaseIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  authority: Pick<
    InputSessionAuthority,
    | 'meetingSnapshot'
    | 'meetingPhase'
    | 'markMeetingCapturing'
    | 'pauseMeeting'
    | 'resumeMeeting'
    | 'beginMeetingStop'
    | 'resetDrainedMeeting'
  >
  acceptTransition: Parameters<typeof createListeningStateHandler<IpcMainInvokeEvent>>[0]['acceptTransition']
  consumeMeetingStartActivation(event: IpcMainInvokeEvent): boolean
  setListeningActive(on: boolean): void
  setTrayRecording(on: boolean): void
  setRecordingPowerSaveBlock(on: boolean): void
  onMeetingStart(): void
  releaseParakeet(): Promise<void>
  releaseSpeakerEmbedding(): Promise<unknown>
}

/** Listening state moves here so main/index.ts no longer registers it (FF-09). */
export function registerMeetingPhaseIpc(deps: MeetingPhaseIpcDependencies): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    authority,
    acceptTransition: acceptLiveSpeakerTransition,
    consumeMeetingStartActivation,
    setListeningActive,
    setTrayRecording,
    setRecordingPowerSaveBlock,
    onMeetingStart,
    releaseParakeet,
    releaseSpeakerEmbedding
  } = deps
  ipcMain.handle(
    IPC.listeningState,
    createListeningStateHandler({
      assertMainWindow,
      requireAuth,
      acceptTransition: acceptLiveSpeakerTransition,
      consumeMeetingStartActivation,
      setListeningActive,
      setTrayRecording,
      setRecordingPowerSaveBlock,
      onMeetingStart,
      releaseParakeet,
      releaseSpeakerEmbedding
    })
  )
  ipcMain.handle(IPC.meetingPhaseGet, (event): MeetingPhaseSnapshot | null => {
    assertMainWindow(event)
    if (!requireAuth()) return null
    return authority.meetingSnapshot
  })
  ipcMain.handle(IPC.meetingPhaseTransition, (event, raw: unknown): boolean => {
    assertMainWindow(event)
    if (!requireAuth()) return false
    const parsed = MeetingPhaseTransitionRequestSchema.safeParse(raw)
    if (!parsed.success) return false
    return applyMeetingPhaseAction(authority, parsed.data)
  })
}
