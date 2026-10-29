/**
 * Boot wiring for the N1 migration (see cloudflare-legacy-migration.ts). Runs once at startup, right after the
 * settings file migration and before any window or IPC handler can use the `cloudflare` slot.
 */
import { restoreEmbeddedCloudflareKey } from './embedded-cloudflare-key'
import { RETIRED_DIRECT_CLOUDFLARE_SETTING_KEYS, retireDirectCloudflareState } from './cloudflare-legacy-migration'
import { mainLog } from './logger'
import { providerEnvironmentVariable } from './provider-env'
import { clearApiKey, getApiKey, readUserRaw, setSettings } from './store'

/** True when the persisted profile still carries a retired key; the next write (setSettings) drops them. */
function scrubRetiredSettings(): boolean {
  const stored = readUserRaw()
  if (!stored || !RETIRED_DIRECT_CLOUDFLARE_SETTING_KEYS.some((key) => Object.hasOwn(stored, key))) return false
  setSettings({})
  return true
}

/** Reads the STORED secret only: an environment proxy key (METIS_PROXY_KEY) must not hide a stale file. */
function readStoredCloudflareSecret(): string {
  const name = providerEnvironmentVariable('cloudflare')
  const shadowed = name ? process.env[name] : undefined
  if (name && shadowed !== undefined) delete process.env[name]
  try {
    return getApiKey('cloudflare')
  } finally {
    if (name && shadowed !== undefined) process.env[name] = shadowed
  }
}

export function runCloudflareLegacyMigrationOnBoot(): void {
  try {
    const result = retireDirectCloudflareState({
      readCloudflareKey: readStoredCloudflareSecret,
      deleteCloudflareKey: () => clearApiKey('cloudflare'),
      scrubRetiredSettings,
      log: (line) => mainLog.info(line)
    })
    // The refused secret is gone; put the shipped Worker proxy key back when this build carries one.
    if (result.clearedKey) restoreEmbeddedCloudflareKey()
  } catch {
    mainLog.warn('[cloudflare-migration] boot migration failed')
  }
}
