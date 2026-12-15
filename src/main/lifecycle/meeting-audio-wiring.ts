import { app, type IpcMain } from 'electron'
import { meetingAudioBase } from '../features/meetings/meeting-audio-root'
import { removeMeetingAudioOnQuit } from '../features/meetings/meeting-audio-quit'
import type { OwnerSessionRef, OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import { applyTermCorrector, compileTermCorrector } from '@shared/asr-term-corrector'
import { applyTranscriptPostPass } from '@shared/transcript-post-pass'
import { collapseRepeatedPhrase, isNonSpeechLine } from '@shared/transcript-filter'
import { polishSavedLine } from '@shared/transcript-quality'
import { createCarefulPassPowerReader } from '../careful-pass-power-reader'
import { createCarefulPassService, type CarefulPassService } from '../features/meetings/careful-pass-service'
import { readCrashedMeetingFile, writeCrashedMeetingFile } from '../features/meetings/meeting-audio-draft'
import {
  fileForRecordingStart,
  meetingBasenames,
  resumeCrashedMeetingAudio,
  trackCrashedMeetingAudioRecovery
} from '../features/meetings/meeting-audio-launch'
import { appendRecoveredTranscript } from '../features/meetings/recovered-audio-journal'
import { bindMeetingAudioLifecycle } from '../features/meetings/meeting-audio-lifecycle'
import { meetingAudioAllowed } from '../features/meetings/meeting-audio-policy'
import {
  createMeetingAudioSpool,
  type MeetingAudioAudit,
  type MeetingAudioSpool,
  type SpoolKeyCustody
} from '../features/meetings/meeting-audio-spool'
import {
  generateContentKey,
  readWrappedKeyFile,
  unwrapContentKey,
  wrapContentKey,
  writeWrappedKeyFile
} from '../infra/security/content-key-wrap'
import { startInterval } from '../infra/scheduler/timers'
import { registerMeetingAudioIpc } from '../ipc/meeting-audio-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { carefulFrenchRequest, majorityTranscriptLanguage } from '../french-decode-hint'
import { registerBeforeSidecarStartReclaimHook } from '../llm/local-runtime'
import { parakeetModelReady, parakeetRelease, parakeetReleaseIfIdle, parakeetTranscribe } from '../parakeet'
import type { SettingsObservation } from '../settings-observation'

export interface MeetingAudioWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  ownerSession: { onRevoked(cb: (ref: OwnerSessionRef, reason: OwnerSessionRevokeReason) => void): () => void }
  readSettings(): SettingsObservation | null
  userDataPath(): string
  currentOwnerKey(): string | null
  audit(record: MeetingAudioAudit): void
  onWillQuit(listener: () => void): void
}

function sessionLanguage(readSettings: MeetingAudioWiringDeps['readSettings']): string | null {
  try {
    const published = readSettings()
    const value = published?.readable ? published.settings.asrLanguage : null
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

function hostLocale(): string | null {
  try {
    return app.getLocale()
  } catch {
    return null
  }
}

const DEFAULT_KEYS: SpoolKeyCustody = {
  generate: generateContentKey,
  wrap: wrapContentKey,
  unwrap: (wrapped) => unwrapContentKey(wrapped),
  writeFile: writeWrappedKeyFile,
  readFile: readWrappedKeyFile
}

/**
 * Builds the temporary meeting audio (spool, careful pass) and registers its IPC. Binds the save, discard and delete
 * seams, ends the audio on owner-session revocation, aborts the pass on quit, and sweeps leftovers at launch and then
 * hourly. Hangs off `createOwnerSessionWiring` so index.ts gains no lines.
 */
export function bootstrapMeetingAudio(deps: MeetingAudioWiringDeps): {
  spool: MeetingAudioSpool
  service: CarefulPassService
} {
  const spool = createMeetingAudioSpool({
    userDataPath: () => meetingAudioBase(deps.userDataPath()),
    enabled: () => meetingAudioAllowed(deps.readSettings()),
    // Without the speech model there is nothing to improve the transcript with: do not keep audio for it.
    canImprove: () => parakeetModelReady(),
    currentOwnerKey: deps.currentOwnerKey,
    keys: DEFAULT_KEYS,
    audit: deps.audit
  })
  const corrector = compileTermCorrector()
  const meetingsFolder = (): string | null => {
    try {
      const published = deps.readSettings()
      const folder = published?.readable ? published.settings.meetingsFolder : undefined
      return typeof folder === 'string' && folder.length > 0 ? folder : null
    } catch {
      return null
    }
  }
  const service = createCarefulPassService({
    spool,
    readMeeting: async (file) => {
      const folder = meetingsFolder()
      return folder ? readCrashedMeetingFile(folder, file) : { ok: false }
    },
    writeLines: async (file, lines) => {
      const folder = meetingsFolder()
      return folder ? writeCrashedMeetingFile(folder, file, lines) : false
    },
    meetingLanguage: async (file) => {
      const folder = meetingsFolder()
      if (!folder) return null
      const meeting = await readCrashedMeetingFile(folder, file)
      return meeting.ok ? majorityTranscriptLanguage(meeting.lines) : null
    },
    transcribe: (samples, meetingLanguage) =>
      parakeetTranscribe(
        samples,
        carefulFrenchRequest({
          meetingLanguage,
          session: sessionLanguage(deps.readSettings),
          osLocale: hostLocale()
        })
      ),
    clean: (text) => {
      if (!text || isNonSpeechLine(text)) return ''
      const passed = applyTranscriptPostPass(applyTermCorrector(corrector, collapseRepeatedPhrase(text)))
      return passed ? polishSavedLine(passed, corrector) : ''
    },
    modelReady: () => parakeetModelReady(),
    readPower: createCarefulPassPowerReader(),
    releaseRecognizer: parakeetRelease
  })
  registerMeetingAudioIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    spool,
    status: (file) => service.status(file)
  })
  bindMeetingAudioLifecycle({
    saved: (startedAt, file) => service.schedule(startedAt, file),
    discarded: (startedAt) => spool.purge(startedAt, 'meeting-discarded'),
    deleted: async (file) => {
      service.cancel(file)
      await spool.purgeForFile(file, 'meeting-deleted')
    }
  })
  // The disposers are discarded on purpose: these bindings live for the app lifetime.
  deps.ownerSession.onRevoked((ref) => {
    service.cancelAll()
    void spool.purgeOwnedBy(ref.ownerKey, 'owner-change').catch(() => undefined)
  })
  deps.onWillQuit(() => {
    service.dispose()
    removeMeetingAudioOnQuit(meetingAudioBase(deps.userDataPath()))
  })
  // Owner revoked: the files go (above) and so does any pass still working on them.
  // Launch: recover a crashed spool (ready or still recording) before the sweep deletes what cannot be resumed.
  // Draft promotion waits on this promise, so it cannot publish the pre-pass copy of the meeting.
  trackCrashedMeetingAudioRecovery(
    resumeCrashedMeetingAudio({
      spool,
      service,
      files: () => meetingBasenames(meetingsFolder()),
      fileForRecording: (startedAt, files) => {
        const folder = meetingsFolder()
        return folder ? fileForRecordingStart(folder, startedAt, files) : Promise.resolve(null)
      },
      saveRecording: (startedAt, lines) =>
        appendRecoveredTranscript({
          userDataPath: deps.userDataPath(),
          ownerKey: deps.currentOwnerKey(),
          startedAt,
          lines,
          keys: DEFAULT_KEYS
        })
    })
  )
  // On <=8 GB hosts, reclaim any idle Parakeet ONNX arena (~1.3-2.0 GB RSS) before llama-server spawns.
  registerBeforeSidecarStartReclaimHook(() => parakeetReleaseIfIdle())
  // Idle sessions after 10 minutes, spools after 24 hours.
  startInterval(() => void spool.sweep().catch(() => undefined), 10 * 60 * 1000)
  return { spool, service }
}
