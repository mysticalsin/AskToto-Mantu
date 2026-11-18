/**
 * The one provider order for background AI (recap, ingest, polish, translation, screen check).
 * Stub: no caller uses it yet, so today's behaviour is unchanged.
 */
import type { Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { StreamOptions } from './shared'

export type BackgroundCapability = 'recap' | 'askChat'

export type BackgroundCandidate = {
  provider: ProviderId
  kind: 'cli' | 'operator'
  model: string
  operatorTransport?: { url: string; secret: string }
}

export interface BackgroundRouteDeps {
  getAllowedProviders(): string[] | null
  operatorFundedProviders(): string[]
  operatorAskTransport(s: Settings): { url: string; secret: string } | null
}

export function pickBackgroundCandidates(
  _s: Settings,
  _opts: { capability: BackgroundCapability; tier: 'base' | 'deep'; vision?: boolean },
  _deps: BackgroundRouteDeps
): BackgroundCandidate[] {
  return []
}

export function backgroundStreamFields(
  c: BackgroundCandidate
): Pick<StreamOptions, 'providerId' | 'kind' | 'apiKey' | 'viaOperator' | 'operatorTransport' | 'model'> {
  return { providerId: c.provider, kind: 'cli', apiKey: 'unset', viaOperator: false, model: c.model }
}

export function backgroundUnavailableMessage(): string {
  return ''
}
