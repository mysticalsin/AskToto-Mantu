/**
 * Configuration of the VibeApps sign-in (docs/design/VIBEAPPS-AUTH.md, revision 2: no identity service).
 *
 * When it resolves, Métis signs the person in to VibeApps inside its own window and reads who they are from the
 * platform's `/api/me`, instead of using Métis's own Entra app. It comes from the environment or the admin-trusted
 * managed config only, never Settings or the per-user managed-config file: it names the server whose answer about the
 * user is believed, so a user-writable source would let its writer point Métis at a server that names anyone.
 *
 *   env                      managed-config `identity` block
 *   METIS_IDENTITY_URL       url            the Métis app on VibeApps, e.g. https://vibeapps.mantu.com/run/metis/
 *   AZURE_TENANT_ID          tenantId       Mantu tenant id; VibeApps admits this tenant only, so it is the session's
 *   ASKTOTO_ALLOWED_DOMAIN   allowedDomain  e.g. mantu.com
 *
 * The rest of auth.ts keeps reasoning about an `AzureConfig` (tenant + domain policy). A VibeApps configuration maps to
 * one whose `clientId` is the VIBEAPPS_CLIENT_ID marker, so every MSAL path can tell it has nothing to do.
 */
import type { AzureConfig } from './auth-config'

export interface IdentityConfig {
  /** The Métis app on VibeApps, always https and ending with `/`. Opening it starts the VibeApps sign-in. */
  url: string
  tenantId: string
  allowedDomain: string
}

/** Marker `clientId` of the policy config a VibeApps identity config maps to. Never a real Entra client id. */
export const VIBEAPPS_CLIENT_ID = 'metis-vibeapps'

const TENANT_GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

type RawIdentity = { url?: unknown; tenantId?: unknown; allowedDomain?: unknown }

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
  const tenantId = typeof raw.tenantId === 'string' ? raw.tenantId.trim().toLowerCase() : ''
  const allowedDomain =
    typeof raw.allowedDomain === 'string' ? raw.allowedDomain.trim().toLowerCase().replace(/^@/, '') : ''
  if (!url || !TENANT_GUID_RE.test(tenantId) || !DOMAIN_RE.test(allowedDomain)) return null
  return { url, tenantId, allowedDomain }
}

export function identityFromEnv(env: NodeJS.ProcessEnv = process.env): IdentityConfig | null {
  if (!env.METIS_IDENTITY_URL) return null
  return usableIdentityConfig({
    url: env.METIS_IDENTITY_URL,
    tenantId: env.AZURE_TENANT_ID,
    allowedDomain: env.ASKTOTO_ALLOWED_DOMAIN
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

/** The platform's "who is signed in" endpoint, at the root of the VibeApps origin. */
export function identityMeUrl(cfg: IdentityConfig): string {
  return new URL('/api/me', cfg.url).toString()
}
