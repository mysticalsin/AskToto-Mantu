/**
 * Routing for brain extraction and the Update Intelligence button.
 * The company route only: connected CLIs, then the Operator-funded provider. There is no on-device model.
 * See docs/design/INTELLIGENCE-UPDATE.md.
 */
import type { Settings } from '@shared/ipc'
import { getAllowedProviders } from '../store'
import { operatorAskTransport, operatorFundedProviders } from '../operator-ingest'
import { pickBackgroundCandidates, type BackgroundCandidate } from '../llm/background-route'
import { onDeviceOnlyRequested } from '../on-device-intent'

/** A background candidate plus an always-empty `key`: the seat holds no LLM key. */
export type IntelligencePassCandidate = BackgroundCandidate & { key: string }

export {
  INTELLIGENCE_PASS_NO_PROVIDER,
  INTELLIGENCE_PASS_BOTH_FAILED
} from '@shared/intelligence-pass'

/**
 * Candidates in Ask order. A profile that requires on-device processing has none: nothing is sent to the cloud.
 */
export function pickIntelligencePassCandidates(s: Settings): IntelligencePassCandidate[] {
  if (onDeviceOnlyRequested(s)) return []
  return pickBackgroundCandidates(
    s,
    { capability: 'recap', tier: 'deep' },
    { getAllowedProviders, operatorFundedProviders, operatorAskTransport }
  ).map((c) => ({ ...c, key: '' }))
}
