/**
 * Routing for brain extraction and the Update Intelligence button.
 * The company route only: connected CLIs, then the Operator-funded provider. There is no on-device model.
 * See docs/design/INTELLIGENCE-UPDATE.md.
 */
import type { Settings } from '@shared/ipc'
import { getAllowedProviders } from '../store'
import { operatorAskTransport, operatorFundedProviders } from '../operator-ingest'
import {
  backgroundUnavailableMessage,
  pickBackgroundCandidates,
  type BackgroundCandidate,
  type BackgroundRouteDeps
} from '../llm/background-route'
import { onDeviceOnlyRequested } from '../on-device-intent'

/** A background candidate plus an always-empty `key`: the seat holds no LLM key. */
export type IntelligencePassCandidate = BackgroundCandidate & { key: string }

export {
  INTELLIGENCE_PASS_NO_PROVIDER,
  INTELLIGENCE_PASS_BOTH_FAILED
} from '@shared/intelligence-pass'

const routeDeps = (): BackgroundRouteDeps => ({ getAllowedProviders, operatorFundedProviders, operatorAskTransport })

/**
 * Candidates in Ask order. A profile that requires on-device processing has none: nothing is sent to the cloud.
 * The Update Intelligence click sends one request per window to one provider, as it always did: it keeps only the
 * first candidate, so a failing CLI can never spend the company allowance on every window of every meeting.
 */
export function pickIntelligencePassCandidates(
  s: Settings,
  route: 'default' | 'intelligence-pass' = 'default'
): IntelligencePassCandidate[] {
  if (onDeviceOnlyRequested(s)) return []
  const candidates = pickBackgroundCandidates(s, { capability: 'recap', tier: 'deep' }, routeDeps())
  return (route === 'intelligence-pass' ? candidates.slice(0, 1) : candidates).map((c) => ({ ...c, key: '' }))
}

/** Why the route has no candidate for this seat: not set up (ask the administrator) or the company AI is offline. */
export function intelligencePassUnavailableMessage(s: Settings): string {
  return backgroundUnavailableMessage(s, routeDeps())
}
