import type { CloudSpeechCapability } from '@shared/cloud-speech'
import { cloudSpeechRowStatus, type CloudSpeechRowStatus } from './cloud-speech-readiness'
import type { ProductPackageMode } from './package-profile-readiness'
import { speechPackAllowsEnsure, type LocalSpeechPackSetting } from './local-speech-pack-policy'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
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

export type LeanSpeechRow = CloudSpeechRowStatus & { label: string; progress?: number; retry?: boolean }

/**
 * The lean "Your setup" speech row. Parakeet on the device is the default engine, so the row follows the model download
 * with a plain sentence and a progress bar. Only a profile that deliberately selected cloud speech shows the cloud verdict.
 */
export function leanSpeechRow(
  settings: { brokerSpeech?: { transport?: string } } | null | undefined,
  capability: CloudSpeechCapability | null,
  checkFailed: boolean,
  policy: LocalSpeechPackSetting,
  backup: SpeechBackupSnapshot | undefined
): LeanSpeechRow {
  if (settings?.brokerSpeech?.transport === 'broker-v1')
    return { label: 'Cloud speech', ...leanCloudRow(capability, checkFailed, policy) }
  const label = 'On-device speech'
  if (policy === 'blocked') return { label, state: 'action', detail: 'Your organization turned off on-device speech.' }
  if (!backup) return { label, state: 'checking', detail: 'Checking on-device speech…' }
  const plan = onDeviceStartPlan({ packageProfile: { profile: 'lean' }, backup })
  if (plan.action === 'start')
    return { label, state: 'ready', detail: 'Ready. Listening works on this computer, offline too.' }
  // The person can ask for another attempt whenever the download is waiting for its turn or has stopped.
  const retry = backup.state === 'waiting' || backup.state === 'retrying' || backup.state === 'failed'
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
