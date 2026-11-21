import type { CloudSpeechCapability } from '@shared/cloud-speech'
import { cloudSpeechRowStatus, type CloudSpeechRowStatus } from './cloud-speech-readiness'
import type { ProductPackageMode } from './package-profile-readiness'
import { onboardingSpeechLine } from './onboarding-setup-rows'
import { speechPackAllowsEnsure, type LocalSpeechPackSetting } from './local-speech-pack-policy'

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
  const detail = onboardingSpeechLine(status.state, status.detail)
  return speechPackAllowsEnsure(policy) ? { ...status, detail: `${detail} ${LEAN_BACKUP_NOTE}` } : { ...status, detail }
}
