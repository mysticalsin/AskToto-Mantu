/**
 * Purpose-separated signing keys (SEC-T H2).
 *
 * `OPERATOR_INGEST_SECRET` is the legacy fleet-shared secret: every legacy-mode device holds it. It must
 * never sign anything the Worker issues, otherwise any such device could mint a gateway token, OAuth
 * state or licence for another device id. Worker-issued signatures use a key derived per purpose from
 * `OPERATOR_ROOT_SECRET` (a Worker-only secret, never distributed to devices):
 *
 *   key(purpose) = HMAC-SHA256(OPERATOR_ROOT_SECRET, "metis-operator-purpose/v1/" + purpose)
 *
 * A token signed for one purpose therefore fails under every other. Fail closed: with no root secret
 * (or a root equal to the legacy secret) nothing is signed and the caller answers 503.
 *
 * Migration window: licences minted before this change were signed with the legacy secret. They keep
 * verifying (see `licenseVerifySecrets`) until LEGACY_LICENSE_VERIFY_SUNSET_MS, which matches the legacy
 * fleet-HMAC sunset. Verification of an old licence is still bound to its `issued_licenses` row
 * (key hash, device), which a legacy-secret holder cannot write, so it grants nothing new. Gateway
 * tokens (1 h) and OAuth state (short, single-use) have no fallback: they re-mint on the next call.
 */
import { verifyOperatorLicense } from '../../src/shared/operator-license'
import { hmacHex } from './hmac'

type LicenseVerdict = Awaited<ReturnType<typeof verifyOperatorLicense>>

export type KeyPurpose = 'gateway-token' | 'oauth-state' | 'license' | 'speech-internal'

/** Same instant as `LEGACY_FLEET_HMAC_SUNSET_MS` in device-auth.ts (2027-06-30T00:00:00Z). */
export const LEGACY_LICENSE_VERIFY_SUNSET_MS = Date.UTC(2027, 5, 30)

export interface PurposeKeyEnv {
  OPERATOR_ROOT_SECRET?: string
  OPERATOR_INGEST_SECRET?: string
}

/** The signing key for `purpose`, or null when it cannot be derived safely (fail closed). */
export async function purposeSecret(env: PurposeKeyEnv, purpose: KeyPurpose): Promise<string | null> {
  const root = env.OPERATOR_ROOT_SECRET?.trim() || ''
  if (!root) return null
  if (root === (env.OPERATOR_INGEST_SECRET?.trim() || '')) return null
  return hmacHex(root, `metis-operator-purpose/v1/${purpose}`)
}

/** Verifies a licence under the derived key, then (migration window only) the legacy secret. */
export async function verifyLicenseToken(env: PurposeKeyEnv, token: string, now: number): Promise<LicenseVerdict> {
  let verdict: LicenseVerdict = { ok: false, error: 'invalid' }
  for (const secret of await licenseVerifySecrets(env, now)) {
    const result = await verifyOperatorLicense(secret, token, now)
    if (result.ok) return result
    if (result.error === 'expired') verdict = result
  }
  return verdict
}

/** Secrets a licence may verify under: the derived key first, then (until the sunset) the legacy secret. */
export async function licenseVerifySecrets(env: PurposeKeyEnv, now: number): Promise<string[]> {
  const out: string[] = []
  const derived = await purposeSecret(env, 'license')
  if (derived) out.push(derived)
  const legacy = env.OPERATOR_INGEST_SECRET?.trim() || ''
  if (legacy && now < LEGACY_LICENSE_VERIFY_SUNSET_MS) out.push(legacy)
  return out
}
