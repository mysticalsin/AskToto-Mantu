/**
 * Configuration of the VibeApps sign-in (docs/design/VIBEAPPS-AUTH.md §4.4).
 *
 * When an identity configuration resolves, Métis signs in through the Métis identity service on VibeApps instead of
 * Microsoft Entra. It comes from the environment or from managed configuration only, never from self-serve Settings:
 * whoever sets it chooses which keys sign valid sessions, so a renderer must never be able to write it.
 *
 *   env                              managed-config.json `identity` block
 *   METIS_IDENTITY_URL               url              app base on VibeApps, e.g. https://vibeapps.mantu.com/run/metis/
 *   METIS_IDENTITY_PUBLIC_KEYS       publicKeys       raw Ed25519 public keys, base64url (comma-separated in env)
 *   METIS_IDENTITY_ISSUER            issuer           e.g. metis-identity/metis
 *   AZURE_TENANT_ID                  tenantId         Mantu tenant id, must equal the token's `tid`
 *   ASKTOTO_ALLOWED_DOMAIN           allowedDomain    e.g. mantu.com
 *   METIS_IDENTITY_ALLOW_UNVERIFIED  allowUnverified  accept degraded-mode tokens (no proof of the VibeApps proxy)
 *
 * The rest of auth.ts keeps reasoning about an `AzureConfig` (tenant + domain policy). A VibeApps configuration maps to
 * one whose `clientId` is the VIBEAPPS_CLIENT_ID marker, so every MSAL path can tell it has nothing to do.
 */
import { isMetisPublicKey, splitMetisList } from '@shared/metis-identity-token'
import type { AzureConfig } from './auth-config'

export interface IdentityConfig {
  /** Base URL of the Métis app on VibeApps, always ending with `/`. */
  url: string
  publicKeys: readonly string[]
  issuer: string
  tenantId: string
  allowedDomain: string
  allowUnverified: boolean
}

/** Marker `clientId` of the policy config a VibeApps identity config maps to. Never a real Entra client id. */
export const VIBEAPPS_CLIENT_ID = 'metis-vibeapps'

const TENANT_GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const ISSUER_RE = /^metis-identity\/[a-z0-9][a-z0-9-]{0,62}$/

type RawIdentity = {
  url?: unknown
  publicKeys?: unknown
  issuer?: unknown
  tenantId?: unknown
  allowedDomain?: unknown
  allowUnverified?: unknown
}

function normaliseUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
    if (!url.pathname.endsWith('/')) url.pathname = `${url.pathname}/`
    return url.toString()
  } catch {
    return null
  }
}

/** A complete, well-formed identity config, or null. A partial block never half-enables the VibeApps path. */
export function usableIdentityConfig(raw: RawIdentity | null | undefined): IdentityConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const url = typeof raw.url === 'string' ? normaliseUrl(raw.url) : null
  const keys = Array.isArray(raw.publicKeys)
    ? raw.publicKeys.filter((k): k is string => typeof k === 'string').map((k) => k.trim())
    : typeof raw.publicKeys === 'string'
      ? splitMetisList(raw.publicKeys)
      : []
  const issuer = typeof raw.issuer === 'string' ? raw.issuer.trim() : ''
  const tenantId = typeof raw.tenantId === 'string' ? raw.tenantId.trim().toLowerCase() : ''
  const allowedDomain =
    typeof raw.allowedDomain === 'string' ? raw.allowedDomain.trim().toLowerCase().replace(/^@/, '') : ''
  if (!url || keys.length === 0 || !keys.every(isMetisPublicKey)) return null
  if (!ISSUER_RE.test(issuer) || !TENANT_GUID_RE.test(tenantId) || !DOMAIN_RE.test(allowedDomain)) return null
  const flag = raw.allowUnverified
  const allowUnverified = flag === true || (typeof flag === 'string' && /^(1|true|yes)$/i.test(flag))
  return { url, publicKeys: keys, issuer, tenantId, allowedDomain, allowUnverified }
}

export function identityFromEnv(env: NodeJS.ProcessEnv = process.env): IdentityConfig | null {
  if (!env.METIS_IDENTITY_URL) return null
  return usableIdentityConfig({
    url: env.METIS_IDENTITY_URL,
    publicKeys: env.METIS_IDENTITY_PUBLIC_KEYS,
    issuer: env.METIS_IDENTITY_ISSUER,
    tenantId: env.AZURE_TENANT_ID,
    allowedDomain: env.ASKTOTO_ALLOWED_DOMAIN,
    allowUnverified: env.METIS_IDENTITY_ALLOW_UNVERIFIED
  })
}

/** The `identity` block of a managed-config document (raw JSON text or an already parsed object). */
export function identityFromManaged(doc: string | Record<string, unknown> | null | undefined): IdentityConfig | null {
  try {
    const parsed = typeof doc === 'string' ? JSON.parse(doc) : doc
    const block = parsed && typeof parsed === 'object' ? (parsed as { identity?: unknown }).identity : undefined
    return usableIdentityConfig(block as RawIdentity | undefined)
  } catch {
    return null
  }
}

/** The tenant + domain policy the rest of auth.ts enforces, for a VibeApps identity config. */
export function policyFromIdentity(cfg: IdentityConfig): AzureConfig {
  return { clientId: VIBEAPPS_CLIENT_ID, tenantId: cfg.tenantId, allowedDomain: cfg.allowedDomain }
}

/** True for the policy config of a VibeApps sign-in: there is no Entra application and no MSAL cache behind it. */
export function isVibeAppsPolicy(cfg: AzureConfig | null | undefined): boolean {
  return cfg?.clientId === VIBEAPPS_CLIENT_ID
}

/** The sign-in hand-off URL on the identity service. */
export function identityStartUrl(cfg: IdentityConfig, q: { state: string; challenge: string; port: number }): string {
  const url = new URL('auth/desktop/start', cfg.url)
  url.searchParams.set('state', q.state)
  url.searchParams.set('challenge', q.challenge)
  url.searchParams.set('port', String(q.port))
  return url.toString()
}
