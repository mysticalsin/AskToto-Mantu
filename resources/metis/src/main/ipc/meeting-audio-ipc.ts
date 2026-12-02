import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  MEETING_AUDIO_IPC,
  MeetingAudioBeginSchema,
  MeetingAudioChunkSchema,
  MeetingAudioStatusRequestSchema,
  NO_MEETING_AUDIO_STATUS,
  type MeetingAudioBeginResult,
  type MeetingAudioChunkResult,
  type MeetingAudioStatus
} from '@shared/meeting-audio'
import type { MeetingAudioSpool } from '../features/meetings/meeting-audio-spool'
import { safeMeetingBasename } from '../meeting-path'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface MeetingAudioIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Audited main-window top-frame gate; throws a typed refusal for any other sender. */
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  spool: Pick<MeetingAudioSpool, 'begin' | 'append'>
  status(file: string): MeetingAudioStatus
}

/**
 * The renderer's seam to the temporary meeting-audio spool and to the careful pass's progress. Three channels, all behind
 * the main-window top-frame gate and a signed-in check, all strictly validated, all content-free in their replies:
 * `begin` (is this meeting spooled), `chunk` (two seconds of one channel's audio; the reply says whether to keep sending),
 * and `status` (Review's quiet progress line for one saved meeting, named by file name only).
 */
export function registerMeetingAudioIpc(deps: MeetingAudioIpcDependencies): void {
  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: `meeting.audio.${surface}`,
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return deps.requireAuth()
  }

  deps.ipcMain.handle(MEETING_AUDIO_IPC.begin, async (event, raw): Promise<MeetingAudioBeginResult> => {
    const signedIn = guard(event, 'begin')
    const parsed = MeetingAudioBeginSchema.safeParse(raw)
    if (!signedIn || !parsed.success) return { enabled: false }
    return { enabled: await deps.spool.begin(parsed.data.startedAt) }
  })

  deps.ipcMain.handle(MEETING_AUDIO_IPC.chunk, async (event, raw): Promise<MeetingAudioChunkResult> => {
    const signedIn = guard(event, 'chunk')
    const parsed = MeetingAudioChunkSchema.safeParse(raw)
    if (!signedIn || !parsed.success) return { keep: false }
    const { startedAt, speaker, startMs, pcm } = parsed.data
    return { keep: await deps.spool.append(startedAt, speaker, startMs, pcm) }
  })

  deps.ipcMain.handle(MEETING_AUDIO_IPC.status, (event, raw): MeetingAudioStatus => {
    const signedIn = guard(event, 'status')
    const parsed = MeetingAudioStatusRequestSchema.safeParse(raw)
    const file = parsed.success ? safeMeetingBasename(parsed.data.file) : null
    if (!signedIn || !file) return NO_MEETING_AUDIO_STATUS
    return deps.status(file)
  })
}
