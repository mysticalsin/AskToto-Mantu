import {
  assertCloudOnlyAllowsEngine,
  CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED,
  resolveEnterpriseLiveProfile,
  type EnterpriseLiveProfile
} from '@shared/enterprise-live-profile'
import { shouldUseCloudSttEngine } from '@shared/cloud-stt-provider'

/** Engines Listen can start with. */
export type ListenStartEngine = 'whisper' | 'parakeet' | 'apple' | 'cloud'

export type StartEngineGate = { ok: true; engine: ListenStartEngine } | { ok: false; engine: ListenStartEngine; error: string }

/**
 * Start-time engine resolution under the enterprise-live profile. A managed cloud profile prefers the cloud adapter
 * over the local engines; CLOUD_ONLY refuses a local engine with an honest error and never falls through to another.
 */
export function resolveStartEngine(
  requested: ListenStartEngine,
  profile: EnterpriseLiveProfile,
  cloudSttProvider: Parameters<typeof shouldUseCloudSttEngine>[1]
): StartEngineGate {
  const engine = requested !== 'cloud' && shouldUseCloudSttEngine(profile, cloudSttProvider) ? 'cloud' : requested
  const gate = assertCloudOnlyAllowsEngine(profile, engine)
  return gate.ok ? { ok: true, engine } : { ok: false, engine, error: gate.error || CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED }
}

/** Whether a failing local engine may switch to local Whisper for the rest of the session. */
export function whisperFallbackGate(
  enterpriseLive: Parameters<typeof resolveEnterpriseLiveProfile>[0] | null | undefined
): { ok: true } | { ok: false; error: string } {
  const gate = assertCloudOnlyAllowsEngine(resolveEnterpriseLiveProfile(enterpriseLive ?? {}), 'whisper')
  return gate.ok ? { ok: true } : { ok: false, error: gate.error || CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED }
}
