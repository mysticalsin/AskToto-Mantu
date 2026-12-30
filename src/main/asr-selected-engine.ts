import { getSettings } from './store'

type AsrEngine = 'whisper' | 'parakeet' | 'apple'

let override: (() => AsrEngine) | null = null

/** Test seam: pin the selected engine without a settings store. Pass null to restore the store. */
export function setSelectedAsrEngineOverride(next: (() => AsrEngine) | null): void {
  override = next
}

export function selectedAsrEngine(): AsrEngine {
  if (override) return override()
  const raw = getSettings().asrEngine
  return raw === 'cohere' || raw === 'tinyasr' ? 'parakeet' : raw
}
