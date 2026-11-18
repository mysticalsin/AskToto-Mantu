/**
 * First-launch removal of personal LLM credentials left by an earlier build (company upgrade).
 *
 * Idempotent with no marker: each boot lists the key files, disconnects every provider the policy does not
 * keep, resets the two Cloudflare settings fields and removes the old on-device model folder. A boot that
 * finds nothing writes nothing. A failed step is counted and retried on the next boot. The audit line carries
 * provider ids and counts only, never a value or a path.
 */
import { PROVIDER_IDS, type ProviderId } from '@shared/providers'
import { personalKeyAllowed } from './company-key-policy'
import { auditLog } from './logger'

export interface CompanyKeySweepDeps {
  listProfileFiles(): Promise<string[]>
  disconnect(provider: ProviderId): Promise<unknown>
  resetCloudflareSettings(): boolean
  removeLocalModels(): Promise<boolean>
}

export interface CompanyKeySweepResult {
  removed: ProviderId[]
  settingsReset: boolean
  modelsRemoved: boolean
  failed: number
}

const providerOfKeyFile = (name: string): ProviderId | null => {
  const id = /^key-(.+)\.bin$/.exec(name)?.[1]
  return PROVIDER_IDS.find((p) => p === id) ?? null
}

export async function sweepPersonalLlmKeys(deps: CompanyKeySweepDeps): Promise<CompanyKeySweepResult> {
  const result: CompanyKeySweepResult = { removed: [], settingsReset: false, modelsRemoved: false, failed: 0 }
  let names: string[] = []
  try {
    names = await deps.listProfileFiles()
  } catch {
    result.failed++
  }
  const providers = new Set<ProviderId>()
  for (const name of names) {
    const provider = providerOfKeyFile(name)
    if (provider && !personalKeyAllowed(provider)) providers.add(provider)
  }
  for (const provider of providers) {
    try {
      await deps.disconnect(provider)
      result.removed.push(provider)
    } catch {
      result.failed++
    }
  }
  try {
    result.settingsReset = deps.resetCloudflareSettings()
  } catch {
    result.failed++
  }
  try {
    result.modelsRemoved = await deps.removeLocalModels()
  } catch {
    result.failed++
  }
  if (result.removed.length > 0 || result.settingsReset || result.modelsRemoved) {
    auditLog('credential.cleanup', {
      trigger: 'companyUpgrade',
      providers: result.removed,
      settingsReset: result.settingsReset,
      modelsRemoved: result.modelsRemoved,
      failed: result.failed
    })
  }
  return result
}

/** Boot entry: the sweep over the real profile folder, the real clearer and the real settings. Never rejects. */
export async function runCompanyKeySweep(): Promise<void> {
  try {
    const [{ app }, { readdir, rm, stat }, { join }, { disconnectProvider }, { getSettings, setSettings }, ipc] =
      await Promise.all([
        import('electron'),
        import('node:fs/promises'),
        import('node:path'),
        import('./credential-clearers'),
        import('./store'),
        import('@shared/ipc')
      ])
    const userData = app.getPath('userData')
    const defaults = ipc.DEFAULT_SETTINGS
    await sweepPersonalLlmKeys({
      listProfileFiles: () => readdir(userData),
      disconnect: disconnectProvider,
      resetCloudflareSettings: () => {
        const s = getSettings()
        if (
          s.cloudflareBaseUrl === defaults.cloudflareBaseUrl &&
          s.cloudflareAccountId === defaults.cloudflareAccountId
        )
          return false
        setSettings({
          cloudflareBaseUrl: defaults.cloudflareBaseUrl,
          cloudflareAccountId: defaults.cloudflareAccountId
        })
        return true
      },
      removeLocalModels: async () => {
        const folder = join(userData, 'local-llm')
        const present = await stat(folder).then(
          () => true,
          () => false
        )
        if (!present) return false
        await rm(folder, { recursive: true, force: true })
        return true
      }
    })
  } catch {
    /* best effort: the next boot retries */
  }
}
