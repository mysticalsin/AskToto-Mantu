/**
 * Erases the stored Cloudflare AI key, once per profile, now that nothing answers with it.
 *
 * Direct-token cloud speech reads the same stored key (cloud-stt/credentials.ts, readLegacyCloudflareToken), so a
 * profile whose speech route is that one keeps it.
 */
import { app } from 'electron'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickWorkingCliPrimary } from '@shared/ask-routing'
import { effectiveCloudSttProvider, legacyDirectTokenGated } from '@shared/cloud-stt-provider'
import { auditLog, mainLog } from './logger'
import { providerEnvironmentVariable } from './secrets'
import { getPublishedSettingsObservation } from './settings-observation'
import { providerWasNeverChosen } from './settings-origin'
import { clearApiKey, getAllowedProviders, getSettings, setSettings } from './store'

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

export async function retireCloudflareAiKey(): Promise<void> {
  try {
    const marker = join(app.getPath('userData'), '.cloudflare-key-retired')
    if (await exists(marker)) return
    const settings = getSettings()
    // Unreadable settings or policy cannot say whether speech needs the key: decide on a later launch.
    if (!getPublishedSettingsObservation()?.readable) return
    const speechReadsIt =
      !legacyDirectTokenGated(settings) &&
      effectiveCloudSttProvider(settings.enterpriseLive, settings.cloudSttProvider) === 'cloudflare-nova3'
    const keyFile = join(app.getPath('userData'), 'key-cloudflare.bin')
    const hadKey = await exists(keyFile)
    // Company AI answered for them: its key is here (file or environment), no layer names a provider and no CLI
    // the organization allows answers instead. Saved before the erase, so a failed save is tried again while the
    // key can still say who they are.
    const answered = hadKey || !!process.env[providerEnvironmentVariable('cloudflare')]
    const cli = pickWorkingCliPrimary({ cliConnected: settings.cliConnected, allowed: getAllowedProviders() })
    if (answered && providerWasNeverChosen(settings) && !cli) {
      setSettings({ companyAiRemovedNotice: true })
    }
    if (!speechReadsIt && hadKey) {
      clearApiKey('cloudflare')
      if (await exists(keyFile)) return // still on disk: try again next launch
      auditLog('key.removed', { provider: 'cloudflare' })
    }
    await writeFile(marker, new Date().toISOString(), { mode: 0o600 })
  } catch (e) {
    mainLog.warn('[removed-cloudflare-key] could not retire the stored key', e)
  }
}
