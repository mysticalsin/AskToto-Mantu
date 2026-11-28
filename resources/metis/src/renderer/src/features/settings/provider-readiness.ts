import { PROVIDERS, PROVIDER_IDS, isDustReady, type ProviderId } from '@shared/providers'
import { isRemovedProvider } from '@shared/provider-key-detect'

/**
 * After disconnecting/removing the active provider, pick another provider that is actually ready
 * (CLI providers need a live connection; the rest need a saved key) so the user is never left on a
 * provider that can't answer. Falls back to Anthropic, which then shows the normal "add a key" prompt.
 * MQA-095: `allowed` is the org data-residency allowlist (null = unrestricted) — a provider outside it
 * is never "ready", because the main process rejects every ask sent to it. Exported for a focused test.
 */
export function pickReadyProvider(
  exclude: ProviderId,
  hasKeys: Record<string, boolean>,
  cliConnected: Record<string, boolean>,
  dustWorkspaceId: string,
  providerModels: Partial<Record<string, string>>,
  allowed: string[] | null
): ProviderId {
  const permitted = (p: ProviderId): boolean => !allowed || allowed.includes(p)
  const kept = (p: ProviderId): boolean => permitted(p) && !isRemovedProvider(p)
  const ready = PROVIDER_IDS.find((p) => {
    if (p === exclude || !kept(p)) return false
    if (p === 'dust') return isDustReady(hasKeys, dustWorkspaceId, providerModels)
    return PROVIDERS[p].kind === 'cli' ? !!cliConnected[p] : !!hasKeys[p]
  })
  if (ready) return ready
  // Nothing kept is ready. Anthropic is the normal landing spot. A removed id is never a landing spot,
  // even when it is the only name left on a stale organisation list. Cloudflare is the product default.
  if (kept('anthropic')) return 'anthropic'
  return PROVIDER_IDS.find((p) => kept(p)) ?? 'cloudflare'
}

/** Is any metered API provider ready for chat?
 *  CLI tools, the on-device model, Dust, and a removed provider do not count. */
export function hasApiProvider(s: { hasKeys?: Record<string, boolean>; allowedProviders?: string[] | null }): boolean {
  return PROVIDER_IDS.some((p) => {
    if (isRemovedProvider(p) || PROVIDERS[p].kind === 'cli' || PROVIDERS[p].kind === 'local' || p === 'dust') {
      return false
    }
    return !!s.hasKeys?.[p] && (!s.allowedProviders || s.allowedProviders.includes(p))
  })
}

/**
 * The CLI-vs-API priority the Settings control shows. With no API provider configured there is nothing to put
 * first or fall back to, so the default reads "CLI first"; once an API provider exists the saved choice rules.
 */
export function effectiveProviderPriority(s: {
  providerPriority: 'cli' | 'api'
  hasKeys?: Record<string, boolean>
  allowedProviders?: string[] | null
}): 'cli' | 'api' {
  return hasApiProvider(s) ? s.providerPriority : 'cli'
}
