import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  MEETING_PARTICIPANT_IPC,
  MeetingParticipantKeyRequestSchema,
  MeetingParticipantRegisterRequestSchema,
  type MeetingParticipantActionResult,
  type MeetingParticipantReadModel,
  type MeetingParticipantRegisterResult
} from '@shared/meeting-participant/ipc'

export interface MeetingParticipantIpcService {
  readModel(): MeetingParticipantReadModel
  register(
    request: ReturnType<typeof MeetingParticipantRegisterRequestSchema.parse>
  ): Promise<MeetingParticipantRegisterResult>
  withdraw(meetingKey: string): Promise<MeetingParticipantActionResult>
  deleteMeeting(meetingKey: string): Promise<MeetingParticipantActionResult>
}

export interface MeetingParticipantIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** The overlay's main-window top-frame gate (throws for any other sender). */
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  service: MeetingParticipantIpcService
}

/** What a signed-out window sees: nothing opted in, nothing tracked. */
export const MEETING_PARTICIPANT_SIGNED_OUT: MeetingParticipantReadModel = {
  optedIn: false,
  available: false,
  indicator: 'none',
  identityRequired: false,
  entries: []
}

const INVALID = { ok: false, reason: 'invalid' } as const
const SIGNED_OUT = { ok: false, reason: 'unavailable' } as const

/**
 * CAP-41 seam to main. Every channel is sender-validated like the other overlay channels (`assertMainWindow` throws for
 * any other sender) and answers a signed-out window with nothing. Payloads are strict; consent and delivery come from
 * main's settings, never from the renderer. The read model carries no URL and no claim id.
 */
export function registerMeetingParticipantIpc(deps: MeetingParticipantIpcDeps): void {
  const { ipcMain, service } = deps
  ipcMain.handle(MEETING_PARTICIPANT_IPC.readModel, (event, raw: unknown) => {
    deps.assertMainWindow(event)
    if (raw !== undefined) return MEETING_PARTICIPANT_SIGNED_OUT
    return deps.requireAuth() ? service.readModel() : MEETING_PARTICIPANT_SIGNED_OUT
  })
  ipcMain.handle(MEETING_PARTICIPANT_IPC.register, async (event, raw: unknown) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return SIGNED_OUT
    const parsed = MeetingParticipantRegisterRequestSchema.safeParse(raw)
    return parsed.success ? service.register(parsed.data) : INVALID
  })
  ipcMain.handle(MEETING_PARTICIPANT_IPC.withdraw, async (event, raw: unknown) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return SIGNED_OUT
    const parsed = MeetingParticipantKeyRequestSchema.safeParse(raw)
    return parsed.success ? service.withdraw(parsed.data.meetingKey) : INVALID
  })
  ipcMain.handle(MEETING_PARTICIPANT_IPC.deleteMeeting, async (event, raw: unknown) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return SIGNED_OUT
    const parsed = MeetingParticipantKeyRequestSchema.safeParse(raw)
    return parsed.success ? service.deleteMeeting(parsed.data.meetingKey) : INVALID
  })
}
