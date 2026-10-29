/**
 * Resolve live cloud-STT credentials (Soniox) for the legacy direct path.
 * Secrets stay main-side (keystore / env). Never log token values.
 *
 * N1: the direct Cloudflare Nova-3 path (a user-pasted account token plus an account/gateway id sent to a
 * gateway URL) is RETIRED. The `cloudflare` secret slot is a Worker proxy key and is never read here; Nova-3 is
 * reachable only through the licensed broker route (cloud-speech-ipc / speech-broker-policy).
 */
import type { CloudSttProviderId } from '../../shared/cloud-stt-provider'
import { sttResolvedIdentity, type SttResolvedIdentity } from '../../shared/contracts/stt-provider'
import { CLOUD_STT_UNCONFIGURED } from './adapter'

export const CLOUD_STT_CREDENTIALS_MISSING =
  'Cloud STT credentials are missing. For Soniox, seat a key in Settings → Speech or set SONIOX_API_KEY (optional). Managed CLOUD_ONLY does not fall back to on-device speech.'

/**
 * Nova-3 no longer opens from a Cloudflare token or account id on this device. Honest, actionable copy: the
 * licensed Métis route is the only cloud path; otherwise Métis uses on-device speech.
 */
export const CLOUD_STT_NOVA3_DIRECT_RETIRED =
  'Direct Cloudflare speech with a token or account id saved on this device is no longer supported. Cloud speech now runs only through the licensed Métis route; otherwise Métis uses on-device speech.'

export type CloudSttResolvedCreds =
  | {
      ok: true
      provider: 'soniox'
      apiKey: string
      wsUrl: string
    }
  | { ok: false; error: string; code: 'UNCONFIGURED' | 'CREDENTIALS' | 'DIRECT_RETIRED' }

export const SONIOX_DEFAULT_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket'

export function resolveSonioxApiKey(seated?: string | null, env: NodeJS.ProcessEnv = process.env): string | null {
  const fromSeat = (seated || '').trim()
  if (fromSeat) return fromSeat
  const k = (env.SONIOX_API_KEY || '').trim()
  return k || null
}

export function resolveCloudSttCredentials(input: {
  provider: CloudSttProviderId
  sonioxApiKey?: string | null
  sonioxWsUrl?: string | null
}): CloudSttResolvedCreds {
  if (input.provider === 'unconfigured') {
    return { ok: false, error: CLOUD_STT_UNCONFIGURED, code: 'UNCONFIGURED' }
  }
  if (input.provider === 'cloudflare-nova3') {
    return { ok: false, error: CLOUD_STT_NOVA3_DIRECT_RETIRED, code: 'DIRECT_RETIRED' }
  }
  const apiKey = (input.sonioxApiKey || '').trim()
  if (!apiKey) {
    return { ok: false, error: CLOUD_STT_CREDENTIALS_MISSING, code: 'CREDENTIALS' }
  }
  const wsUrl = (input.sonioxWsUrl || '').trim() || SONIOX_DEFAULT_WS_URL
  return { ok: true, provider: 'soniox', apiKey, wsUrl }
}

/** The resolved identity of a direct-token request: a non-secret label, never the key. */
export function legacyDirectSttIdentity(_creds: Extract<CloudSttResolvedCreds, { ok: true }>): SttResolvedIdentity {
  return sttResolvedIdentity({ provider: 'soniox', transport: 'direct-token', account: 'soniox-key' })
}
