/**
 * Routing for the Update Intelligence button only.
 * Configured API once. There is no on-device model. See docs/design/INTELLIGENCE-UPDATE.md.
 */
import type { Settings } from '@shared/ipc'
import { PROVIDERS, providerBaseUrl, requiresUserBaseUrl, resolveModelTier, type ProviderId } from '@shared/providers'
import { getApiKey, getAllowedProviders } from '../store'
import { operatorAskTransport, operatorFundedProviders } from '../operator-ingest'
import { CLI_PROVIDER_IDS, resolvePortalCloudflareModel } from '@shared/ask-routing'
import { narrowAllowedForCapability, resolveManagedModel } from '../model-policy-client'
import { intelligenceRequiresLocal } from '@shared/intelligence-pass'

export type IntelligencePassCandidate = {
  provider: ProviderId
  model: string
  key: string
  operatorTransport?: { url: string; secret: string }
}

export {
  INTELLIGENCE_PASS_NO_PROVIDER,
  INTELLIGENCE_PASS_BOTH_FAILED
} from '@shared/intelligence-pass'

function pickConfiguredApiCandidate(s: Settings, allowed: string[] | null): IntelligencePassCandidate | null {
  const order = [s.provider, ...(Object.keys(PROVIDERS) as ProviderId[])]
  const seen = new Set<ProviderId>()
  const funded = operatorFundedProviders()
  const transport = operatorAskTransport(s)
  for (const p of order) {
    if (p === 'local' || seen.has(p)) continue
    seen.add(p)
    if (allowed && !allowed.includes(p)) continue
    const def = PROVIDERS[p]
    if (!def) continue
    const key = getApiKey(p)
    const operatorTransport = !key && def.kind !== 'cli' && funded.includes(p) ? transport : null
    const connected = def.kind === 'cli' ? !!s.cliConnected[p] : key.length > 0 || !!operatorTransport
    if (!connected) continue
    if (p === 'dust' && !s.dustWorkspaceId) continue
    if (!operatorTransport && requiresUserBaseUrl(p) && !providerBaseUrl(p, s)) continue
    let model = resolveModelTier(p, s.providerModels, s.providerModelsThinking, 'deep', s.providerModelsDeep)
    if (operatorTransport && p === 'cloudflare') model = resolvePortalCloudflareModel(model, 'deep')
    if (def.kind !== 'cli' && !model) continue
    // M2-0412: fleet policy pins the final model for a provider it governs, same as the ask/ingest paths.
    if (def.kind !== 'cli') model = resolveManagedModel(s, 'recap', p, model)
    return { provider: p, model, key, ...(operatorTransport ? { operatorTransport } : {}) }
  }
  return null
}

/**
 * Candidates for the Update Intelligence pass only: the configured API once. A profile that requires on-device
 * processing has none. Never the full cloud waterfall.
 */
export function pickIntelligencePassCandidates(s: Settings): IntelligencePassCandidate[] {
  const allowed = narrowAllowedForCapability(s, getAllowedProviders(), 'recap', [...CLI_PROVIDER_IDS, 'local'])
  if (intelligenceRequiresLocal(s)) return []
  const api = pickConfiguredApiCandidate(s, allowed)
  return api ? [api] : []
}
