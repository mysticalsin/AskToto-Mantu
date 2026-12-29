import { url as inspectorUrl } from 'node:inspector'
import type { Settings } from '@shared/ipc'
import { readKeychainAzure } from './auth-keychain'
import { devEnv } from './dev-env'
import { mainLog } from './logger'
import { getSettings } from './store'

/** The configured value is one domain or a comma-separated list (`mantu.com,amaris.com`); a leading `@` is ignored. */
export function allowedDomainList(allowedDomain: unknown): string[] {
  if (typeof allowedDomain !== 'string') return []
  return allowedDomain
    .split(',')
    .map((d) => d.trim().replace(/^@/, '').toLowerCase())
    .filter((d) => d.length > 0)
}

export interface AzureConfig {
  clientId: string
  tenantId: string
  allowedDomain: string
}

function isSafeConfigValue(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 253 && /^[A-Za-z0-9.-]+$/.test(value)
}

function allowedDomainsPlausible(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 1024) return false
  const domains = allowedDomainList(value)
  return domains.length > 0 && domains.every(isSafeConfigValue)
}

const TENANT_GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

export function isPlausibleAzureConfig(config: AzureConfig): boolean {
  return (
    isSafeConfigValue(config.clientId) &&
    isSafeConfigValue(config.tenantId) &&
    TENANT_GUID_RE.test(config.tenantId) &&
    allowedDomainsPlausible(config.allowedDomain)
  )
}

export function usableAzureConfig(config: Partial<AzureConfig>): AzureConfig | null {
  if (!config.clientId || !config.tenantId || !config.allowedDomain) return null
  const result = { clientId: config.clientId, tenantId: config.tenantId, allowedDomain: config.allowedDomain }
  return isPlausibleAzureConfig(result) ? result : null
}

export function azureFromManagedContent(raw: string): Partial<AzureConfig> {
  try {
    const azure = JSON.parse(raw)?.azure
    if (azure?.clientId && azure?.tenantId && azure?.allowedDomain) {
      return { clientId: azure.clientId, tenantId: azure.tenantId, allowedDomain: azure.allowedDomain }
    }
  } catch {
    // An invalid managed document carries no usable Azure block.
  }
  return {}
}

/** True when `azure` is an object that carries at least one key, usable or not. */
export function managedDocumentClaimsAzure(raw: string): boolean {
  try {
    const azure = JSON.parse(raw)?.azure
    return !!azure && typeof azure === 'object' && !Array.isArray(azure) && Object.keys(azure).length > 0
  } catch {
    return false
  }
}

/** The triple from variables, for a development run only: they outrank company policy, and a person can set them. */
export const envAzure = (): Partial<AzureConfig> => ({
  clientId: devEnv('AZURE_CLIENT_ID'),
  tenantId: devEnv('AZURE_TENANT_ID'),
  allowedDomain: devEnv('ASKTOTO_ALLOWED_DOMAIN')
})

export function readSettingsAzure(settings?: Settings): Partial<AzureConfig> {
  try {
    const value = settings ?? getSettings()
    const clientId = (value.azureClientId || '').trim()
    const tenantId = (value.azureTenantId || '').trim()
    const allowedDomain = (value.azureAllowedDomain || '').trim().replace(/^@/, '')
    if (clientId && tenantId && allowedDomain) return { clientId, tenantId, allowedDomain }
  } catch {
    // Unreadable settings leave SSO unconfigured.
  }
  return {}
}

declare const __METIS_EMBEDDED_AZURE__: Partial<AzureConfig> | undefined

/**
 * PLATFORM-AC-22: a scripted release-harness launch (ASKTOTO_ALLOW_NO_SSO=1) ignores the build-time triple, and only
 * while the Node inspector is live. The shipped binary keeps EnableNodeCliInspectArguments off
 * (scripts/lib/electron-fuses.mjs), so --inspect and SIGUSR1 never start it there and this stays false on every
 * installed seat. Only the gate's throwaway copy (check-packaged-asr, one fuse byte flipped) runs with it, and an
 * attached inspector already controls the main process, so the wall protects nothing in that case.
 */
export function harnessIgnoresEmbeddedSso(
  env: NodeJS.ProcessEnv = process.env,
  liveInspector: string | undefined = inspectorUrl()
): boolean {
  return /^(1|true|yes)$/i.test(env.ASKTOTO_ALLOW_NO_SSO || '') && !!liveInspector
}

/** Build-time default triple (electron.vite.config.ts, METIS_SSO_* env). Empty outside such a build. */
export function embeddedAzure(ignore: boolean = harnessIgnoresEmbeddedSso()): Partial<AzureConfig> {
  if (ignore) return {}
  return typeof __METIS_EMBEDDED_AZURE__ === 'object' && __METIS_EMBEDDED_AZURE__ ? __METIS_EMBEDDED_AZURE__ : {}
}

export type AzureConfigSource = 'env' | 'managed' | 'embedded' | 'keychain' | 'settings' | 'lkg'

export interface RankedAzure {
  config: AzureConfig
  source: AzureConfigSource
}

export function lkgWriteAllowed(source: AzureConfigSource): boolean {
  return source !== 'env' && source !== 'embedded' && source !== 'keychain'
}

export interface AzureRankInput {
  env: Partial<AzureConfig>
  managed: Partial<AzureConfig>
  /** Set when the admin document claims azure but the triple is not usable. It does not hide later sources. */
  managedOccupies?: boolean
  /** Build-time default; ranks after the admin document so policy still overrides it. */
  embedded?: Partial<AzureConfig>
  keychain: () => Partial<AzureConfig>
  settings: Partial<AzureConfig>
  sticky: boolean
  lkg: { clientId?: unknown; tenantId?: unknown; allowedDomain?: unknown }
}

function normalizedLkg(lkg: AzureRankInput['lkg']): Partial<AzureConfig> {
  return {
    clientId: String(lkg.clientId || '').trim(),
    tenantId: String(lkg.tenantId || '').trim(),
    allowedDomain: String(lkg.allowedDomain || '')
      .trim()
      .replace(/^@/, '')
  }
}

function rankedLkg(input: AzureRankInput): RankedAzure | null {
  if (!input.sticky) return null
  const lkg = usableAzureConfig(normalizedLkg(input.lkg))
  return lkg ? { config: lkg, source: 'lkg' } : null
}

let unusableAdminAzureLogged = false

/** Test-only: the unusable-admin diagnostic is once per process. */
export function resetUnusableAdminAzureLogForTests(): void {
  unusableAdminAzureLogged = false
}

function noteUnusableAdminAzure(): void {
  if (unusableAdminAzureLogged) return
  unusableAdminAzureLogged = true
  mainLog.warn('[auth-config] admin azure block is not usable; treating it as absent')
}

/**
 * Env (a development run only), then admin managed-config, then the build-time default, then Keychain, then Settings, then sticky LKG.
 * A per-user file cannot supply Entra fields. An unusable admin azure block is absent.
 */
export function rankAzureConfig(input: AzureRankInput): RankedAzure | null {
  const env = usableAzureConfig(input.env)
  if (env) return { config: env, source: 'env' }
  const managed = usableAzureConfig(input.managed)
  if (managed) return { config: managed, source: 'managed' }
  if (input.managedOccupies) noteUnusableAdminAzure()
  const embedded = usableAzureConfig(input.embedded ?? {})
  if (embedded) return { config: embedded, source: 'embedded' }
  const keychain = usableAzureConfig(input.keychain())
  if (keychain) return { config: keychain, source: 'keychain' }
  const settings = usableAzureConfig(input.settings)
  if (settings) return { config: settings, source: 'settings' }
  return rankedLkg(input)
}

/**
 * Only the admin-trusted document can supply clientId, tenantId, or allowedDomain.
 * `userRaw` is accepted so callers stay stable, and is never read as an Azure source.
 */
export function managedRankFields(
  adminRaw: string | null,
  userRaw: string | null
): { managed: Partial<AzureConfig>; managedOccupies: boolean } {
  void userRaw
  const admin = adminRaw ?? ''
  const usable = usableAzureConfig(admin ? azureFromManagedContent(admin) : {})
  if (usable) return { managed: usable, managedOccupies: false }
  return { managed: {}, managedOccupies: managedDocumentClaimsAzure(admin) }
}

export interface SsoResolutionInput {
  env: Partial<AzureConfig>
  adminRaw: string | null
  userRaw: string | null
  settings: Partial<AzureConfig>
  sticky: boolean
  lkg: Partial<AzureConfig>
  keychain?: () => Partial<AzureConfig>
  embedded?: Partial<AzureConfig>
}

/** Document adapter over `rankAzureConfig`. One ranker, including Keychain. */
export function resolveSsoConfig(input: SsoResolutionInput): AzureConfig | null {
  return (
    rankAzureConfig({
      env: input.env,
      ...managedRankFields(input.adminRaw, input.userRaw),
      embedded: input.embedded ?? embeddedAzure(),
      keychain: input.keychain ?? (() => ({})),
      settings: input.settings,
      sticky: input.sticky,
      lkg: input.lkg
    })?.config ?? null
  )
}

export function resolveLeaseConfig(
  settings: Settings,
  admin: Record<string, unknown>,
  user: Record<string, unknown>,
  sticky: boolean,
  lkg: Record<string, unknown>
): AzureConfig | null {
  return (
    rankAzureConfig({
      env: envAzure(),
      ...managedRankFields(JSON.stringify(admin), JSON.stringify(user)),
      embedded: embeddedAzure(),
      keychain: readKeychainAzure,
      settings: readSettingsAzure(settings),
      sticky,
      lkg
    })?.config ?? null
  )
}

export function leaseEnforced(admin: Record<string, unknown>, user: Record<string, unknown>): boolean {
  return (
    /^(1|true|yes)$/i.test(process.env.ASKTOTO_REQUIRE_AUTH || '') ||
    admin.requireAuth === true ||
    user.requireAuth === true
  )
}
