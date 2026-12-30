/**
 * Guards for the renderer-reachable `settings:set` patch (SEC-T M1).
 *
 * - A provider base URL decides where that provider's bearer token and the meeting content are sent. The
 *   renderer may choose an address, but never move a stored credential to it: changing a base URL detaches the
 *   credential bound to it (same rule as operatorUrl), so a new key has to be entered deliberately.
 * - `meetingsFolder` is set only by the main-process folder picker (workspace-ipc.ts), never by a patch.
 * - `licenseServerUrl` is set only by activateLicense (license.ts) together with a deliberately entered key. A patch
 *   could otherwise point the stored licence key and machine id at any https host on the next heartbeat.
 * Main-side flows (OAuth mint, embedded Cloudflare seed, folder picker) call setSettings() directly and skip this.
 * - `monidVaultSyncFolder` is saved only when it names a folder that is there: the field says "saved" on success.
 */
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { ProviderId } from '@shared/providers'

const URL_KEY_PROVIDER = {
  customBaseUrl: 'custom',
  dustBaseUrl: 'dust'
} as const satisfies Record<string, ProviderId>

const MISSING_FOLDER = "Métis can't find that folder. Enter the full path of a folder that exists."

async function isFolder(path: string): Promise<boolean> {
  return (
    isAbsolute(path) &&
    stat(path).then(
      (s) => s.isDirectory(),
      () => false
    )
  )
}

export async function applySettingsSetGuards(
  p: Record<string, unknown>,
  cur: object,
  disconnect: (provider: ProviderId) => Promise<unknown>
): Promise<void> {
  delete p.meetingsFolder
  delete p.licenseServerUrl
  const vault = typeof p.monidVaultSyncFolder === 'string' ? p.monidVaultSyncFolder.trim() : ''
  if (vault && !(await isFolder(vault))) throw new Error(MISSING_FOLDER)
  const stored = cur as Record<string, unknown>
  for (const [key, provider] of Object.entries(URL_KEY_PROVIDER)) {
    if (key in p && p[key] !== stored[key]) await disconnect(provider)
  }
}
