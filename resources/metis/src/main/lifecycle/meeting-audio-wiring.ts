import type { IpcMain } from 'electron'
import { meetingAudioBase } from '../features/meetings/meeting-audio-root'
import { removeMeetingAudioOnQuit } from '../features/meetings/meeting-audio-quit'
import type { OwnerSessionRef, OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import { applyTermCorrector, compileTermCorrector } from '@shared/asr-term-corrector'
import { collapseRepeatedPhrase, isNonSpeechLine } from '@shared/transcript-filter'
import { createCarefulPassPowerReader } from '../careful-pass-power-reader'
import { createCarefulPassService, type CarefulPassService } from '../features/meetings/careful-pass-service'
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
import { startMeetingAudioSweep } from '../infra/scheduler/meeting-audio-sweep'
import { registerMeetingAudioIpc } from '../ipc/meeting-audio-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { parakeetModelReady, parakeetTranscribe } from '../parakeet'
import { recallRead, updateMeetingTranscript } from '../recall'
import type { SettingsObservation } from '../settings-observation'
import { getSettings } from '../store'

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
export function bootstrapMeetingAudio(deps: MeetingAudioWiringDeps): { spool: MeetingAudioSpool; service: CarefulPassService } {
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
  const service = createCarefulPassService({
    spool,
    readMeeting: async (file) => {
      const read = await recallRead(file)
      return read.ok && read.lines ? { ok: true, lines: read.lines } : { ok: false }
    },
    writeLines: async (file, lines) => (await updateMeetingTranscript(getSettings(), file, lines)).ok,
    transcribe: parakeetTranscribe,
    clean: (text) => (!text || isNonSpeechLine(text) ? '' : applyTermCorrector(corrector, collapseRepeatedPhrase(text))),
    modelReady: () => parakeetModelReady(),
    readPower: createCarefulPassPowerReader()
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
  // Launch: whatever a previous process left (a crash, a quit mid-pass) is removed; nothing resumes without a job.
  void spool.sweep({ previousProcess: true }).catch(() => undefined)
  startMeetingAudioSweep(() => void spool.sweep().catch(() => undefined), 10 * 60 * 1000) // idle sessions after 10 minutes, spools after 24 hours
  return { spool, service }
}
