/**
 * Lean-profile speech-pack resolution for the ASR ensure layer: where a lean install finds its verified userData pack.
 * Split out of asr-bundled-ensure.ts so that file stays under the file-size cap.
 */
import { app } from 'electron'
import { join } from 'node:path'
import {
  PARAKEET_TDT_V3_INT8,
  WHISPER_BASE_Q8,
  resolveSpeechPack,
  type SpeechPackComponentId,
  type SpeechPackReadiness
} from './features/components'
import { selectedAsrEngine } from './asr-selected-engine'

export interface LeanPackProfile {
  profile: 'full' | 'lean' | 'development' | null
}

export const ASR_SPEECH_PACK_MISSING = 'Download the selected on-device speech pack in Settings to use it.'
export const ASR_SPEECH_PROFILE_INVALID =
  'This Métis installation has an invalid speech-pack profile. Repair or reinstall the official package.'

export class AsrSpeechPackNotReadyError extends Error {
  readonly code = 'ASR_SPEECH_PACK_NOT_READY'
  constructor(readonly reason: 'lean-pack-not-installed' | 'invalid-profile') {
    super(reason === 'invalid-profile' ? ASR_SPEECH_PROFILE_INVALID : ASR_SPEECH_PACK_MISSING)
    this.name = 'AsrSpeechPackNotReadyError'
  }
}

export function userDataSpeechPackRoot(): string {
  return join(app.getPath('userData'), 'speech-packs')
}

export async function resolveSelectedSpeechPack(engine = selectedAsrEngine()): Promise<{
  componentId: SpeechPackComponentId | null
  readiness: SpeechPackReadiness | null
  path: string | null
}> {
  if (selectedAsrEngine() !== engine) return { componentId: null, readiness: null, path: null }
  const component = engine === 'whisper' ? WHISPER_BASE_Q8 : engine === 'parakeet' ? PARAKEET_TDT_V3_INT8 : null
  if (!component) return { componentId: null, readiness: null, path: null }
  const root = userDataSpeechPackRoot()
  const readiness = await resolveSpeechPack(root, component)
  if (selectedAsrEngine() !== engine) return { componentId: null, readiness: null, path: null }
  return {
    componentId: component.id,
    readiness,
    path: readiness.status === 'ready' ? join(root, component.id, component.version) : null
  }
}

export async function requireLeanSpeechPack(
  engine: 'whisper' | 'parakeet',
  profile: LeanPackProfile
): Promise<string> {
  if (profile.profile === null) throw new AsrSpeechPackNotReadyError('invalid-profile')
  if (profile.profile !== 'lean' || selectedAsrEngine() !== engine) {
    throw new AsrSpeechPackNotReadyError('lean-pack-not-installed')
  }
  const pack = await resolveSelectedSpeechPack(engine)
  if (selectedAsrEngine() !== engine || pack.readiness?.status !== 'ready' || !pack.path) {
    throw new AsrSpeechPackNotReadyError('lean-pack-not-installed')
  }
  return pack.path
}
