/**
 * screen-check-context.ts — facts for the Settings screen-capture check.
 * The check reads on-device OCR text. No provider is asked to look at pixels.
 */
import type { VisionCheckContext } from '@shared/screen-capture-check'
import { isDownloaded as localModelDownloaded } from './llm/local-models'
import { localRuntimeBinaryPresent } from './llm/local-routing'
import { getSettings } from './store'

export function visionCheckContextFromSettings(): VisionCheckContext {
  const s = getSettings()
  let localWeightsReady = false
  try {
    localWeightsReady = localModelDownloaded(s.localLlm.modelId) && localRuntimeBinaryPresent()
  } catch {
    localWeightsReady = false
  }
  return {
    localWeightsReady,
    localEnabled: s.localLlm.enabled,
    apiVisionReady: false,
    activeProvider: s.provider
  }
}
