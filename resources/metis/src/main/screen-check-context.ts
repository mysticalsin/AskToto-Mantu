/**
 * screen-check-context.ts — the facts the Settings "screen capture check" needs to pick a vision backend.
 * Extracted from index.ts so the entry file shrinks (FF-04). The API backend is ready when the company route
 * (a connected CLI, or the Operator-funded vision model) has a candidate that can read an image, and the seat has not
 * chosen on-device processing: then there is no candidate and the active provider stays the seat's own.
 */
import type { VisionCheckContext } from '@shared/screen-capture-check'
import { pickVisionCheckCandidates } from './llm/background-route'
import { operatorAskTransport, operatorFundedProviders } from './operator-ingest'
import { getAllowedProviders, getSettings } from './store'

export function visionCheckContextFromSettings(): VisionCheckContext {
  const s = getSettings()
  const candidates = pickVisionCheckCandidates(s, {
    getAllowedProviders,
    operatorFundedProviders,
    operatorAskTransport
  })
  return {
    localWeightsReady: false,
    localEnabled: false,
    apiVisionReady: candidates.length > 0,
    activeProvider: candidates[0]?.provider ?? s.provider
  }
}
