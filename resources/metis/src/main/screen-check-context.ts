/**
 * screen-check-context.ts — the facts the Settings "screen capture check" needs to pick a vision backend.
 * Extracted from index.ts so the entry file shrinks (FF-04). The API backend is ready when the company route
 * (a connected CLI, or the Operator-funded vision model) has a candidate that can read an image.
 */
import type { VisionCheckContext } from '@shared/screen-capture-check'
import { pickBackgroundCandidates } from './llm/background-route'
import { operatorAskTransport, operatorFundedProviders } from './operator-ingest'
import { getAllowedProviders, getSettings } from './store'

export function visionCheckContextFromSettings(): VisionCheckContext {
  const s = getSettings()
  const candidates = pickBackgroundCandidates(
    s,
    { capability: 'askChat', tier: 'base', vision: true },
    { getAllowedProviders, operatorFundedProviders, operatorAskTransport }
  )
  return {
    localWeightsReady: false,
    localEnabled: false,
    apiVisionReady: candidates.length > 0,
    activeProvider: candidates[0]?.provider ?? s.provider
  }
}
