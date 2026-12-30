import type { CloudSpeechCapability } from '@shared/cloud-speech'
import { cloudSpeechRowStatus, type CloudSpeechRowStatus } from './cloud-speech-readiness'
import type { ProductPackageMode } from './package-profile-readiness'
import { speechPackAllowsEnsure, type LocalSpeechPackSetting } from './local-speech-pack-policy'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import type { SpeechModelCard } from '@shared/speech-model-cards'
import type { WhisperDeviceTierState } from '@shared/whisper-device-tier'
import { COHERE_MIN_CORES, COHERE_MIN_RAM_GB } from '@shared/cohere-device-tier'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from '@shared/enterprise-live-profile'
import { tinyAsrOnDisk } from './listen-tinyasr'
import { downloadingSentence, onDeviceStartPlan } from './on-device-speech-wait'

export type OnboardingPackageMode = ProductPackageMode | 'pending'

/** Legacy/full onboarding keeps its established behavior; other package identities never provision ASR. */
export function allowsAutomaticAsrSetup(packageMode: OnboardingPackageMode, policy: LocalSpeechPackSetting): boolean {
  return packageMode === 'legacy' && speechPackAllowsEnsure(policy)
}

/** What a lean install tells the owner about the backup. It promises a download, never that on-device speech is ready. */
export const LEAN_BACKUP_NOTE = 'An on-device backup downloads automatically.'

/** The lean Cloud speech row: the cloud verdict, plus the backup note unless the organization blocked the local pack. */
export function leanCloudRow(
  capability: CloudSpeechCapability | null,
  checkFailed: boolean,
  policy: LocalSpeechPackSetting
): CloudSpeechRowStatus {
  const status = cloudSpeechRowStatus(capability, undefined, checkFailed)
  return speechPackAllowsEnsure(policy) ? { ...status, detail: `${status.detail} ${LEAN_BACKUP_NOTE}` } : status
}

/** The engine's own model told in the backup's terms; marked because the backup's buttons do not apply to it. */
export type EngineModelSnapshot = SpeechBackupSnapshot & {
  engineModel?: true
  /** Why this computer cannot run the model, when policy is not the reason. */
  unavailable?: 'unsupported' | 'shortOfResources'
  /** A download failure the person can act on. */
  failure?: 'space' | 'egress'
}

/**
 * A weak PC downloads no Parakeet backup when Whisper, Cohere or TinyASR is selected, so the setup row follows that model.
 * Undefined means nothing is known yet. A signed-out answer has no size, and must not read as a refusal.
 */
export function engineModelAsBackup(
  engine: string | undefined,
  tier: WhisperDeviceTierState | null
): EngineModelSnapshot | undefined {
  // 'downloading' is for a screen that does not know the engine and only reports a transfer in progress.
  const model =
    engine === 'whisper'
      ? tier
      : engine === 'cohere'
        ? tier?.cohere
        : engine === 'downloading'
          ? [tier, tier?.cohere].find((candidate) => candidate?.status === 'downloading')
          : undefined
  if (!model || (!model.available && model.bytesTotal === 0)) return undefined
  const state = model.ready
    ? 'ready'
    : !model.available
      ? 'blocked-by-policy'
      : model.userRemoved
        ? 'off'
        : model.status === 'error'
          ? 'failed'
          : model.status === 'downloading'
            ? 'downloading'
            : 'waiting'
  // Whisper runs on any PC, so only Cohere can be out of reach for lack of free memory or disk.
  const cohere = engine === 'cohere' ? tier?.cohere : undefined
  const shortNow =
    !!cohere && !cohere.eligible && cohere.ramGB >= COHERE_MIN_RAM_GB && cohere.cpuCores >= COHERE_MIN_CORES
  const error = model.error ?? ''
  const failure = /disk space/.test(error) ? 'space' : /blocked by network/.test(error) ? 'egress' : undefined
  return {
    state,
    ...(state === 'blocked-by-policy' ? { unavailable: shortNow ? 'shortOfResources' : 'unsupported' } : {}),
    ...(state === 'failed' && failure ? { failure } : {}),
    bytesDone: Math.min(model.bytesDone, model.bytesTotal),
    bytesTotal: model.bytesTotal,
    nextAttemptAt: null,
    engineModel: true
  }
}

/** TinyASR has no tier of its own: the setup row follows its model card. Where it cannot run, Whisper's tier. */
export function tinyAsrCardAsBackup(card: SpeechModelCard | undefined): EngineModelSnapshot | undefined {
  if (!card || card.problem === 'component') return undefined
  const state = tinyAsrOnDisk(card)
    ? 'ready'
    : card.state === 'blocked'
      ? 'blocked-by-policy'
      : card.state === 'downloading'
        ? 'downloading'
        : card.state === 'failed'
          ? 'failed'
          : 'waiting'
  const error = card.error ?? ''
  const failure = /disk space/i.test(error)
    ? 'space'
    : /organization|blocked by network/i.test(error)
      ? 'egress'
      : undefined
  return {
    state,
    ...(state === 'failed' && failure ? { failure } : {}),
    bytesDone: Math.round((state === 'ready' ? 1 : card.progress) * card.downloadBytes),
    bytesTotal: card.downloadBytes,
    nextAttemptAt: null,
    engineModel: true
  }
}

const ENGINE_MODEL_REASONS = {
  unsupported: 'On-device speech is not supported on this computer.',
  shortOfResources:
    'On-device speech cannot run now: not enough free memory or disk space. Free some, then start Listen again.',
  space: 'On-device speech needs more free disk space. Free some space, then start Listen again.',
  egress: 'Your organization blocked the speech model download. Ask your administrator.'
} as const

/** What is true of an engine model that cannot be had. A cloud-only policy keeps the organization sentence. */
function engineModelReason(
  settings: { enterpriseLive?: unknown } | null | undefined,
  backup: EngineModelSnapshot
): string | null {
  if (backup.failure) return ENGINE_MODEL_REASONS[backup.failure]
  if (!backup.unavailable || isCloudOnlyProfile(resolveEnterpriseLiveProfile(settings?.enterpriseLive))) return null
  return ENGINE_MODEL_REASONS[backup.unavailable]
}

export type LeanSpeechRow = CloudSpeechRowStatus & { label: string; progress?: number; retry?: boolean }

/**
 * The lean "Your setup" speech row. Parakeet on the device is the default engine, so the row follows the model download
 * with a plain sentence and a progress bar. Only a profile that deliberately selected cloud speech shows the cloud verdict.
 */
export function leanSpeechRow(
  settings: { brokerSpeech?: { transport?: string }; enterpriseLive?: unknown } | null | undefined,
  capability: CloudSpeechCapability | null,
  checkFailed: boolean,
  policy: LocalSpeechPackSetting,
  backup: EngineModelSnapshot | undefined
): LeanSpeechRow {
  if (settings?.brokerSpeech?.transport === 'broker-v1')
    return { label: 'Cloud speech', ...leanCloudRow(capability, checkFailed, policy) }
  const label = 'On-device speech'
  if (policy === 'blocked') return { label, state: 'action', detail: 'Your organization turned off on-device speech.' }
  if (!backup) return { label, state: 'checking', detail: 'Checking on-device speech…' }
  const reason = engineModelReason(settings, backup)
  if (reason) return { label, state: 'action', detail: reason }
  const plan = onDeviceStartPlan({ packageProfile: { profile: 'lean' }, backup })
  if (plan.action === 'start')
    return { label, state: 'ready', detail: 'Ready. Listening works on this computer, offline too.' }
  // The person can ask for another attempt whenever the download is waiting for its turn or has stopped.
  const retry =
    !backup.engineModel && (backup.state === 'waiting' || backup.state === 'retrying' || backup.state === 'failed')
  if (plan.action === 'stop') return { label, state: 'action', detail: plan.message, ...(retry ? { retry } : {}) }
  const pending = backup.state === 'downloading' || backup.state === 'waiting'
  return {
    label,
    state: 'checking',
    ...(retry ? { retry } : {}),
    detail: pending
      ? downloadingSentence(backup.bytesDone, backup.bytesTotal).replace(
          ' Listen starts as soon as it is ready.',
          ' You can keep setting up.'
        )
      : plan.message,
    ...(pending && backup.bytesTotal > 0 ? { progress: backup.bytesDone / backup.bytesTotal } : {})
  }
}

/** The one note under "Your setup" about speech. A lean download is never a reason to wait: Continue stays open and
 *  Listen itself waits for the model. A full package keeps its own "still finishing" note. */
export function setupSpeechNote(
  mode: OnboardingPackageMode,
  backup: SpeechBackupSnapshot | undefined,
  legacyStillFinishing: boolean
): string | null {
  if (mode === 'lean' && backup && (backup.state === 'downloading' || backup.state === 'waiting')) {
    const percent = backup.bytesTotal > 0 ? Math.floor((100 * backup.bytesDone) / backup.bytesTotal) : 0
    return `On-device speech is downloading, ${percent}%. You can continue; Listen starts when it is ready.`
  }
  return legacyStillFinishing
    ? 'Transcription files are still finishing in the background. You can Continue now and finish them in Settings.'
    : null
}
