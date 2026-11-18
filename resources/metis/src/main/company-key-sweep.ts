/**
 * First-launch removal of personal LLM credentials left by an earlier build (company upgrade).
 * Interface only at this stage: the sweep removes nothing yet.
 */
import type { ProviderId } from '@shared/providers'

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

export async function sweepPersonalLlmKeys(_deps: CompanyKeySweepDeps): Promise<CompanyKeySweepResult> {
  return { removed: [], settingsReset: false, modelsRemoved: false, failed: 0 }
}
