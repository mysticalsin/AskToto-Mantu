/**
 * Métis enrolment token verification for `POST /v1/enroll` (method `sso`), the VibeApps replacement for the Entra
 * ID token (docs/design/VIBEAPPS-AUTH.md §5.4). The desktop presents the short-lived enrolment token the Métis
 * identity service signed at sign-in, with the PKCE verifier of that sign-in; the format is defined in
 * src/shared/metis-identity-token.ts.
 *
 * Nothing the device sends chooses what is accepted. The accepted keys, issuers and domains come only from Worker
 * secrets:
 *   ENROLL_METIS_PUBLIC_KEYS        comma-separated raw Ed25519 public keys, base64url (43 characters each)
 *   ENROLL_METIS_ISSUERS            comma-separated `iss` values, e.g. `metis-identity/metis`
 *   ENROLL_SSO_ALLOWED_DOMAINS      shared with the Entra path
 *   ENROLL_SSO_TENANT_ID            optional; when set the token's `tid` must equal it
 *   ENROLL_METIS_ALLOW_UNVERIFIED   optional, comma-separated issuers (a subset of ENROLL_METIS_ISSUERS) whose
 *                                   degraded-mode tokens are accepted; never `true`, so a dev switch cannot open prod
 *
 * Results use the Entra verifier's shape and codes so the enrol route treats both paths the same way.
 */
import {
  METIS_AUDIENCE_OPERATOR,
  METIS_IDENTITY_ALG,
  METIS_OPERATOR_TOKEN_TTL_SEC,
  isMetisDomain,
  isMetisPublicKey,
  splitMetisList,
  verifyMetisIdentityToken,
  type MetisIdentityFailCode
} from '../../src/shared/metis-identity-token'
import type { EntraFailCode, EntraVerifyResult } from './entra-idtoken'
import { b64urlToString } from './jwt-rs256'

export interface MetisEnrollEnv {
  ENROLL_METIS_PUBLIC_KEYS?: string
  ENROLL_METIS_ISSUERS?: string
  ENROLL_METIS_ALLOW_UNVERIFIED?: string
  ENROLL_SSO_ALLOWED_DOMAINS?: string
  ENROLL_SSO_TENANT_ID?: string
}

export interface MetisEnrollConfig {
  publicKeys: readonly string[]
  issuers: readonly string[]
  domains: readonly string[]
  tenantId: string | null
  /** Issuers whose `trust: "unverified"` tokens are accepted. Empty = none. */
  unverifiedIssuers: readonly string[]
}

/** `null`: the Métis path is not set up (no Métis secret at all). `'malformed'`: a Métis secret is set but the set
 *  is unusable; the route answers `enroll-unconfigured` instead of quietly falling back to the Entra path. */
export type MetisEnrollConfigResult = MetisEnrollConfig | 'malformed' | null

/** How far in the future an enrolment token's `iat` may be (container clock ahead of the Worker). */
export const ENROLL_IAT_SKEW_SEC = 5

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISSUER_RE = /^metis-identity\/[a-z0-9][a-z0-9-]{0,62}$/

export function metisEnrollConfigFromEnv(env: MetisEnrollEnv): MetisEnrollConfigResult {
  const anySet = [env.ENROLL_METIS_PUBLIC_KEYS, env.ENROLL_METIS_ISSUERS, env.ENROLL_METIS_ALLOW_UNVERIFIED].some(
    (v) => (v ?? '').trim() !== ''
  )
  if (!anySet) return null
  const publicKeys = splitMetisList(env.ENROLL_METIS_PUBLIC_KEYS)
  if (publicKeys.length === 0 || !publicKeys.every(isMetisPublicKey)) return 'malformed'
  const issuers = splitMetisList(env.ENROLL_METIS_ISSUERS)
  if (issuers.length === 0 || !issuers.every((i) => ISSUER_RE.test(i))) return 'malformed'
  const domains = splitMetisList(env.ENROLL_SSO_ALLOWED_DOMAINS?.toLowerCase()).map((d) => d.replace(/^@/, ''))
  if (domains.length === 0 || !domains.every(isMetisDomain)) return 'malformed'
  const rawTenant = (env.ENROLL_SSO_TENANT_ID ?? '').trim().toLowerCase()
  if (rawTenant && !GUID_RE.test(rawTenant)) return 'malformed'
  const unverifiedIssuers = splitMetisList(env.ENROLL_METIS_ALLOW_UNVERIFIED)
  if (!unverifiedIssuers.every((i) => issuers.includes(i))) return 'malformed'
  return { publicKeys, issuers, domains, tenantId: rawTenant || null, unverifiedIssuers }
}

/** True when the token's header names the Métis algorithm. Only routing; nothing is trusted from it. */
export function looksLikeMetisToken(token: string): boolean {
  const head = typeof token === 'string' ? token.split('.', 1)[0] : ''
  if (!head || !/^[A-Za-z0-9_-]+$/.test(head) || head.length > 512) return false
  try {
    const header: unknown = JSON.parse(b64urlToString(head))
    return typeof header === 'object' && header !== null && (header as { alg?: unknown }).alg === METIS_IDENTITY_ALG
  } catch {
    return false
  }
}

const CODE: Record<MetisIdentityFailCode, EntraFailCode> = {
  invalid: 'sso-invalid',
  binding: 'sso-invalid',
  unverified: 'sso-invalid',
  stale: 'sso-stale',
  tenant: 'sso-tenant',
  domain: 'sso-domain'
}

export async function verifyMetisEnrollToken(
  token: string,
  cfg: MetisEnrollConfig,
  opts: { now: number; pkceVerifier: string }
): Promise<EntraVerifyResult> {
  const result = await verifyMetisIdentityToken(token, {
    publicKeys: cfg.publicKeys,
    issuers: cfg.issuers,
    audience: METIS_AUDIENCE_OPERATOR,
    domains: cfg.domains,
    tenantId: cfg.tenantId,
    // Checked per issuer below, once the signature and issuer are known.
    allowUnverified: cfg.unverifiedIssuers.length > 0,
    now: opts.now,
    maxAgeSec: METIS_OPERATOR_TOKEN_TTL_SEC,
    // Only the desktop that started the sign-in holds the verifier; a token captured on its way there is useless.
    pkceVerifier: opts.pkceVerifier
  })
  if (!result.ok) return { ok: false, code: CODE[result.code] }
  if (result.trust === 'unverified' && !cfg.unverifiedIssuers.includes(result.iss)) {
    return { ok: false, code: 'sso-invalid' }
  }
  // Almost no clock skew allowance: the single-use nonce is kept 10 minutes from first use, so a token dated further in
  // the future could outlive its nonce and be replayed. Five seconds bounds that window to five seconds.
  if (result.iat > Math.floor(opts.now / 1000) + ENROLL_IAT_SKEW_SEC) return { ok: false, code: 'sso-invalid' }
  return {
    ok: true,
    // The VibeApps user id stands where the Entra object id stood; the route only ever stores its salted hash.
    oid: result.sub.toLowerCase(),
    email: result.email,
    tid: result.tid,
    aud: METIS_AUDIENCE_OPERATOR,
    replayKey: `metis:${result.jti}`
  }
}
