/**
 * N1 migration: retire the user-pasted direct Cloudflare account-token path (legacy Nova-3 cloud speech).
 *
 * - The settings keys of that path are removed from the schema; this list lets the settings:set guard drop them
 *   and the settings writer scrub them from an existing profile file.
 * - The `cloudflare` secret slot may only hold a Worker proxy key. A stored value the shape check refuses
 *   (account-token-shaped, JSON, URL, ...) is deleted; the embedded-key restore path then re-seeds the shipped key.
 *
 * Pure and dependency-injected so it is unit-testable with a fake store. Idempotent, never throws, and never logs
 * the secret (only the content-free shape code).
 */
import { classifyProxyKey } from '../shared/proxy-key-shape'

export { RETIRED_DIRECT_CLOUDFLARE_SETTING_KEYS } from '../shared/settings-migrations'

export interface RetireDirectCloudflareDeps {
  readCloudflareKey: () => string
  deleteCloudflareKey: () => void
  /** Remove the retired keys from the persisted profile; true when something was removed. */
  scrubRetiredSettings: () => boolean
  log?: (line: string) => void
}

export function retireDirectCloudflareState(deps: RetireDirectCloudflareDeps): {
  clearedKey: boolean
  clearedSettings: boolean
} {
  const log = deps.log ?? (() => {})
  let clearedKey = false
  let clearedSettings = false
  try {
    const stored = deps.readCloudflareKey()
    if (stored.trim()) {
      const verdict = classifyProxyKey(stored)
      if (!verdict.ok) {
        deps.deleteCloudflareKey()
        clearedKey = true
        log(
          `[cloudflare-migration] removed a stored Cloudflare secret that is not a Worker proxy key (${verdict.code})`
        )
      }
    }
  } catch {
    log('[cloudflare-migration] could not inspect or remove the stored Cloudflare secret')
  }
  try {
    clearedSettings = deps.scrubRetiredSettings()
    if (clearedSettings) log('[cloudflare-migration] cleared retired Cloudflare account/gateway settings')
  } catch {
    log('[cloudflare-migration] could not clear the retired Cloudflare settings')
  }
  return { clearedKey, clearedSettings }
}
