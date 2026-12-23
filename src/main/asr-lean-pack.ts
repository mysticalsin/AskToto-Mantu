/**
 * Lean-profile speech-pack resolution for the ASR ensure layer: where a lean install finds its verified userData pack.
 * Split out of asr-bundled-ensure.ts so that file stays under the file-size cap.
 */
import { app } from 'electron'
import { join } from 'node:path'
import {
  PARAKEET_TDT_V3_INT8,
  PARAKEET_ULTRA_INT8,
  WHISPER_BASE_Q8,
  resolveInstalledSpeechPack,
  type SpeechPackComponentId,
  type SpeechPackReadiness
} from './features/components'
import { selectedAsrEngine } from './asr-selected-engine'
import { speechBackupQueued, speechBackupStatus, speechBackupUsable } from './speech-backup-status'

export interface LeanPackProfile {
  profile: 'full' | 'lean' | 'development' | null
}

export const ASR_SPEECH_PACK_MISSING = 'Download the selected on-device speech pack in Settings to use it.'
export const ASR_SPEECH_PROFILE_INVALID =
  'This Métis installation has an invalid speech-pack profile. Repair or reinstall the official package.'

/**
 * What to tell the user when lean Parakeet is not usable, by the backup's real state. Never claims availability:
 * only `ready` makes Parakeet usable, so this is only asked when it is not.
 */
export function asrSpeechBackupMissingMessage(status = speechBackupStatus()): string {
  switch (status === null && speechBackupQueued() ? 'waiting' : status?.state) {
    case 'waiting':
    case 'downloading':
    case 'verifying':
      return 'The on-device speech backup is still downloading.'
    case 'off':
      return 'The on-device speech backup is turned off.'
    case 'blocked-by-policy':
      return 'On-device speech is turned off by your organization.'
    default:
      return "The on-device speech backup isn't available. Métis retries automatically."
  }
}

/** The missing-pack message for the selected engine: Whisper keeps its own copy, everything else follows the backup. */
export function leanMissingMessage(engine: 'whisper' | 'parakeet' | 'apple' = selectedAsrEngine()): string {
  return engine === 'whisper' ? ASR_SPEECH_PACK_MISSING : asrSpeechBackupMissingMessage()
}

export class AsrSpeechPackNotReadyError extends Error {
  readonly code = 'ASR_SPEECH_PACK_NOT_READY'
  constructor(
    readonly reason: 'lean-pack-not-installed' | 'invalid-profile',
    engine: 'whisper' | 'parakeet' | 'apple' = 'whisper'
  ) {
    super(
      reason === 'invalid-profile'
        ? ASR_SPEECH_PROFILE_INVALID
        : engine === 'parakeet'
          ? asrSpeechBackupMissingMessage()
          : ASR_SPEECH_PACK_MISSING
    )
    this.name = 'AsrSpeechPackNotReadyError'
  }
}

export function userDataSpeechPackRoot(): string {
  return join(app.getPath('userData'), 'speech-packs')
}

const previousParakeet = (engine: string) => (engine === 'parakeet' ? PARAKEET_ULTRA_INT8 : undefined)

export async function resolveSelectedSpeechPack(engine = selectedAsrEngine()): Promise<{
  componentId: SpeechPackComponentId | null
  readiness: SpeechPackReadiness | null
  path: string | null
}> {
  // Whisper keeps its selection term. Parakeet is the backup: it resolves whatever engine is selected, but only while
  // the backup is usable (verified, enabled and not blocked), so a user who turned it off never gets it.
  const none = { componentId: null, readiness: null, path: null }
  if (engine === 'parakeet' ? !speechBackupUsable() : selectedAsrEngine() !== engine) return none
  const component = engine === 'whisper' ? WHISPER_BASE_Q8 : engine === 'parakeet' ? PARAKEET_TDT_V3_INT8 : null
  if (!component) return none
  const root = userDataSpeechPackRoot()
  const installed = await resolveInstalledSpeechPack(root, component, previousParakeet(engine))
  const { readiness } = installed
  if (engine === 'parakeet' ? !speechBackupUsable() : selectedAsrEngine() !== engine) return none
  return {
    componentId: component.id,
    readiness,
    path: readiness.status === 'ready' ? join(root, component.id, installed.component.version) : null
  }
}

export async function requireLeanSpeechPack(engine: 'whisper' | 'parakeet', profile: LeanPackProfile): Promise<string> {
  if (profile.profile === null) throw new AsrSpeechPackNotReadyError('invalid-profile')
  const selectionHolds = (): boolean => engine === 'parakeet' || selectedAsrEngine() === engine
  if (profile.profile !== 'lean' || !selectionHolds()) {
    throw new AsrSpeechPackNotReadyError('lean-pack-not-installed', engine)
  }
  const pack = await resolveSelectedSpeechPack(engine)
  if (!selectionHolds() || pack.readiness?.status !== 'ready' || !pack.path) {
    throw new AsrSpeechPackNotReadyError('lean-pack-not-installed', engine)
  }
  return pack.path
}
