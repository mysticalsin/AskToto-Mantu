/**
 * Composition of Speaker Intelligence's post-save and naming pieces: the Teams-transcript name backfill, the
 * close-time label refinement, the kept meeting prints and the rename/voices service with its IPC channels. Built from
 * `index.ts` once, with the few things only it owns passed in, so `index.ts` does not grow with each piece.
 */
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { app } from 'electron'
import type { TranscriptLine } from '@shared/transcript-line'
import { authStatus, getGraphToken, requireAuth } from '../auth'
import { enqueueIngest } from '../brain/ingest'
import { createGraphAttendeeEvents } from '../features/speaker-identity/graph-attendee-events'
import { suggestAttendees } from '../features/speaker-identity/attendee-suggestions'
import { createMeetingPrintsStore, MEETING_PRINTS_FILE } from '../features/speaker-identity/meeting-prints'
import { createSpeakerIdentityService } from '../features/speaker-identity/service'
import { fetchTeamsTranscriptForMeeting } from '../graph-transcript'
import { registerSpeakerIdentityIpc } from '../ipc/speaker-identity-ipc'
import { auditLog, mainLog } from '../logger'
import { safeMeetingBasename } from '../meeting-path'
import { recallRead, updateMeetingTranscript } from '../recall'
import { decryptSecret, encryptSecret } from '../secrets'
import { createSpeakerBackfill } from '../speaker-backfill'
import type { SpeakerId, SpeakerSessionPrint } from '../speaker-id-types'
import { getSettings } from '../store'
import { resolveMeetingsFolder } from '../transcripts'

export interface SpeakerIdentityWiringDeps {
  /** The speaker identifier, built on first use. */
  speakerId(): SpeakerId
  /** The speaker identifier only if it already exists. */
  existingSpeakerId(): SpeakerId | null
  /** True while speaker identification is on (applies the privacy policy on the way). */
  speakerEnabled(): boolean
  warn(message: string, error: unknown): void
}

export function createSpeakerIdentityWiring(deps: SpeakerIdentityWiringDeps) {
  const saveVoiceprints = (): boolean => getSettings().speakerId.saveVoiceprints
  const prints = createMeetingPrintsStore({
    path: () => join(app.getPath('userData'), MEETING_PRINTS_FILE),
    seal: { encrypt: encryptSecret, decrypt: decryptSecret },
    enabled: () => deps.speakerEnabled() && saveVoiceprints(),
    now: () => Date.now(),
    warn: (message) => mainLog.warn(`[speaker-identity] ${message}`)
  })

  /** Teams-transcript name backfill onto a saved meeting (best effort, never throws): see speaker-backfill.ts. */
  const backfillSpeakerNames = createSpeakerBackfill({
    requireAuth,
    getSettings,
    safeMeetingBasename,
    recallRead,
    fetchTeamsTranscript: fetchTeamsTranscriptForMeeting,
    operatorName: () => authStatus().name,
    updateTranscript: updateMeetingTranscript,
    meetingPath: (settings, name) => join(resolveMeetingsFolder(settings), name),
    enqueueIngest,
    speakerEnabled: deps.speakerEnabled,
    speakerId: deps.speakerId,
    existingSpeakerId: deps.existingSpeakerId,
    audit: auditLog,
    warn: deps.warn,
    logFailure: (e) => mainLog.warn('[speaker-backfill] failed:', e instanceof Error ? e.message : String(e))
  })

  /** What the close-time label refinement reads and rewrites; the rewrite goes through the same serialised writer. */
  const speakerRefineDeps = {
    read: (file: string) => recallRead(file),
    write: (file: string, lines: TranscriptLine[]) => updateMeetingTranscript(getSettings(), file, lines),
    audit: auditLog
  }

  const service = createSpeakerIdentityService({
    speakerEnabled: deps.speakerEnabled,
    saveVoiceprints,
    speakerId: deps.speakerId,
    existingSpeakerId: deps.existingSpeakerId,
    safeMeetingBasename,
    recallRead,
    updateTranscript: (file, lines) => updateMeetingTranscript(getSettings(), file, lines),
    afterTranscriptRewrite: (file) =>
      enqueueIngest(join(resolveMeetingsFolder(getSettings()), file), { force: true, reingest: true }),
    prints,
    suggest: (startedAt) =>
      suggestAttendees(
        {
          eventsAt: createGraphAttendeeEvents({ token: () => getGraphToken(['Calendars.Read']), fetch }),
          operator: () => {
            const status = authStatus()
            return { name: status.name, email: status.email }
          }
        },
        startedAt
      ),
    audit: auditLog
  })

  return {
    backfillSpeakerNames,
    speakerRefineDeps,
    /** Keep a closed live meeting's voice embeddings for a later rename in Review. Never throws. */
    persistMeetingPrints: async (file: string, kept: readonly SpeakerSessionPrint[]): Promise<void> => {
      const name = safeMeetingBasename(file)
      if (name) await prints.put(name, kept).catch(() => undefined)
    },
    registerSpeakerIdentityIpc: (ipc: {
      ipcMain: Pick<IpcMain, 'handle'>
      assertMainWindow(event: IpcMainInvokeEvent): void
    }): void => registerSpeakerIdentityIpc({ ...ipc, requireAuth, service })
  }
}
