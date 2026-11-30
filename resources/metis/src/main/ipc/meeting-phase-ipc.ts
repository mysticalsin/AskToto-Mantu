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
  onMeetingStop?: () => void | Promise<unknown>
  releaseParakeet(): Promise<void>
  releaseSpeakerEmbedding(): Promise<unknown>
  /** Vocabulary rebuild and speaker-host warmup after an accepted Listen start. */
  warmListenPath?: () => void
  /** Stops the background vocabulary refresh when Listen stops. */
  noteListeningStopped?: () => void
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
    onMeetingStop,
    releaseParakeet,
    releaseSpeakerEmbedding,
    warmListenPath,
    noteListeningStopped
  } = deps
  ipcMain.handle(IPC.listeningState, async (event, raw: unknown) => {
    const accepted = await createListeningStateHandler({
      assertMainWindow,
      requireAuth,
      acceptTransition: acceptLiveSpeakerTransition,
      consumeMeetingStartActivation,
      setListeningActive,
      setTrayRecording,
      setRecordingPowerSaveBlock,
      onMeetingStart,
      // typeof: a source harness evals this object without declaring the optional hook.
      onMeetingStop: typeof onMeetingStop === 'function' ? onMeetingStop : undefined,
      releaseParakeet,
      releaseSpeakerEmbedding,
      ...(typeof noteListeningStopped === 'function' ? { noteListeningStopped } : {})
    })(event, raw)
    const started = raw === true || (typeof raw === 'object' && raw !== null && (raw as { on?: unknown }).on === true)
    if (accepted && started && typeof warmListenPath === 'function') {
      try {
        warmListenPath()
      } catch {
        /* vocabulary and speaker warmup must not refuse Listen */
      }
    }
    return accepted
  })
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
