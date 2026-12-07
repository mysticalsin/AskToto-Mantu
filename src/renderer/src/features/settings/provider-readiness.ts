import { PROVIDERS, PROVIDER_IDS, isDustReady, type ProviderId } from '@shared/providers'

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
  const ready = PROVIDER_IDS.find((p) => {
    if (p === exclude || !permitted(p)) return false
    if (p === 'dust') return isDustReady(hasKeys, dustWorkspaceId, providerModels)
    return PROVIDERS[p].kind === 'cli' ? !!cliConnected[p] : !!hasKeys[p]
  })
  if (ready) return ready
  // Nothing is ready. Anthropic's "add a key" prompt is the normal landing spot, but when the org
  // excludes it, land on an approved provider instead — otherwise the panel sits on a provider that has
  // no tile in the grid and that every ask then rejects.
  return permitted('anthropic') ? 'anthropic' : (PROVIDER_IDS.find(permitted) ?? 'anthropic')
}

/** Is any metered API provider ready for chat? CLI tools, the on-device model and Dust (retrieval only) do not count. */
export function hasApiProvider(s: { hasKeys?: Record<string, boolean>; allowedProviders?: string[] | null }): boolean {
  return PROVIDER_IDS.some((p) => {
    if (PROVIDERS[p].kind === 'cli' || PROVIDERS[p].kind === 'local' || p === 'dust') return false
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
