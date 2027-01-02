import { effectiveLocalSpeechPackPolicy, type LocalSpeechPackPolicy } from '@shared/model-policy'
import {
  getSpeechPolicyAuthorityStatus,
  refreshModelPolicyChecked,
  resolveLocalSpeechPackPolicy
} from './model-policy-client'
import { speechPolicyIsConfigured } from './speech-policy-authority'
import { getAdminLocalSpeechPackPolicy, getSettings } from './store'

export const SPEECH_DOWNLOADS_BLOCKED = 'Your organization turned off on-device speech.'
export const SPEECH_POLICY_UNVERIFIED =
  "Your organization's speech policy could not be checked, so nothing is downloaded. Check the connection and try again."

/** The policy the unattended backup download may act on: it also stays off on managed settings without a policy service. */
export function resolveTrustedSpeechPackPolicy(
  settings: ReturnType<typeof getSettings>,
  localSpeechPack: ReturnType<typeof getAdminLocalSpeechPackPolicy>
): LocalSpeechPackPolicy {
  const authority = getSpeechPolicyAuthorityStatus(settings)
  if (authority.status === 'unverified') return 'blocked'
  if (
    authority.status === 'unconfigured' &&
    (speechPolicyIsConfigured(settings) ||
      settings.enterpriseLive?.managed !== false ||
      settings.enterpriseLive.inferenceMode !== 'legacy' ||
      settings.enterpriseLive.summaryOnly !== false)
  )
    return 'blocked'
  return effectiveLocalSpeechPackPolicy(authority.status === 'managed' ? authority.policy : null, localSpeechPack)
}

/**
 * Why no speech model may be downloaded now, or false. One rule for every model: the company's
 * `localSpeechPack: blocked`, and a policy service that cannot be verified. Without such a service the company's own
 * setting decides alone, or a managed PC would never get a speech model. Installed models stay usable.
 */
export function speechDownloadsBlocked(): string | false {
  const settings = getSettings()
  const admin = getAdminLocalSpeechPackPolicy()
  if (resolveLocalSpeechPackPolicy(settings, admin) === 'blocked') return SPEECH_DOWNLOADS_BLOCKED
  const authority = getSpeechPolicyAuthorityStatus(settings)
  if (authority.status === 'unverified') return SPEECH_POLICY_UNVERIFIED
  // A replayed older policy can become the applied copy; the verified one still counts.
  return authority.status === 'managed' && effectiveLocalSpeechPackPolicy(authority.policy, admin) === 'blocked'
    ? SPEECH_DOWNLOADS_BLOCKED
    : false
}

/** The same, after asking the company for its policy again when the last proof has lapsed. */
export async function speechDownloadsBlockedNow(): Promise<string | false> {
  const settings = getSettings()
  if (getSpeechPolicyAuthorityStatus(settings).status === 'unverified') {
    await refreshModelPolicyChecked(settings, 'speech-download').catch(() => undefined)
  }
  return speechDownloadsBlocked()
}
