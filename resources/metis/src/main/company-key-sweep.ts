/**
 * First-launch removal of personal LLM credentials left by an earlier build (company upgrade).
 *
 * Idempotent with no marker: each boot lists the key files, disconnects every provider the policy does not
 * keep, and removes the old on-device model folder. A boot that finds nothing writes nothing. A provider counts
 * as removed only once its file is gone; a failed step is counted, audited and retried on the next boot. The
 * Cloudflare key file and settings are left alone because the direct speech token lives there (see the policy).
 * The audit line carries provider ids and counts only, never a value or a path.
 */
import { PROVIDER_IDS, type ProviderId } from '@shared/providers'
import { SWEEP_SPARED_PROVIDERS, personalKeyAllowed } from './company-key-policy'
import { auditLog, mainLog } from './logger'

export interface CompanyKeySweepDeps {
  listProfileFiles(): Promise<string[]>
  disconnect(provider: ProviderId): Promise<unknown>
  removeLocalModels(): Promise<boolean>
}

export interface CompanyKeySweepResult {
  removed: ProviderId[]
  modelsRemoved: boolean
  failed: number
}

const providerOfKeyFile = (name: string): ProviderId | null => {
  const id = /^key-(.+)\.bin$/.exec(name)?.[1]
  return PROVIDER_IDS.find((p) => p === id) ?? null
}

const sweepable = (provider: ProviderId): boolean =>
  !personalKeyAllowed(provider) && !SWEEP_SPARED_PROVIDERS.includes(provider)

export async function sweepPersonalLlmKeys(deps: CompanyKeySweepDeps): Promise<CompanyKeySweepResult> {
  const result: CompanyKeySweepResult = { removed: [], modelsRemoved: false, failed: 0 }
  const keyProviders = async (): Promise<Set<ProviderId>> => {
    const found = new Set<ProviderId>()
    for (const name of await deps.listProfileFiles()) {
      const provider = providerOfKeyFile(name)
      if (provider && sweepable(provider)) found.add(provider)
    }
    return found
  }
  let targets = new Set<ProviderId>()
  try {
    targets = await keyProviders()
  } catch {
    result.failed++
  }
  const attempted: ProviderId[] = []
  for (const provider of targets) {
    try {
      await deps.disconnect(provider)
      attempted.push(provider)
    } catch {
      result.failed++
    }
  }
  if (attempted.length > 0) {
    try {
      const left = await keyProviders()
      for (const provider of attempted) {
        if (left.has(provider)) result.failed++
        else result.removed.push(provider)
      }
    } catch {
      result.failed += attempted.length // cannot confirm any deletion: report none as removed
    }
  }
  try {
    result.modelsRemoved = await deps.removeLocalModels()
  } catch {
    result.failed++
  }
  if (result.removed.length > 0 || result.modelsRemoved || result.failed > 0) {
    auditLog('credential.cleanup', {
      trigger: 'companyUpgrade',
      providers: result.removed,
      modelsRemoved: result.modelsRemoved,
      failed: result.failed
    })
  }
  return result
}

/** Boot entry: the sweep over the real profile folder and the real clearer. Never rejects. */
export async function runCompanyKeySweep(): Promise<void> {
  try {
    const [{ app }, { readdir, rm, stat }, { join }, { disconnectProvider }] = await Promise.all([
      import('electron'),
      import('node:fs/promises'),
      import('node:path'),
      import('./credential-clearers')
    ])
    const userData = app.getPath('userData')
    await sweepPersonalLlmKeys({
      listProfileFiles: () => readdir(userData),
      disconnect: (provider) => disconnectProvider(provider, { quiet: true }),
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
    mainLog.warn('[company-key-sweep] sweep could not run; the next launch retries')
  }
}
