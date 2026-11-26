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
 */
import type { ProviderId } from '@shared/providers'

const URL_KEY_PROVIDER = {
  customBaseUrl: 'custom',
  cloudflareBaseUrl: 'cloudflare',
  dustBaseUrl: 'dust'
} as const satisfies Record<string, ProviderId>

export async function applySettingsSetGuards(
  p: Record<string, unknown>,
  cur: object,
  disconnect: (provider: ProviderId) => Promise<unknown>
): Promise<void> {
  delete p.meetingsFolder
  delete p.licenseServerUrl
  const stored = cur as Record<string, unknown>
  for (const [key, provider] of Object.entries(URL_KEY_PROVIDER)) {
    if (key in p && p[key] !== stored[key]) await disconnect(provider)
  }
}
