/**
 * failover-order.ts: the order backup providers are tried in: the person's own order when they set one, then the
 * cheapest ready provider first, free ones ahead.
 */
import { PROVIDERS, type ProviderId } from '@shared/providers'

// Rank of each provider's cheap model by list price (model-prices.ts, unknown ones last); free tiers come first.
const BY_PRICE: readonly ProviderId[] = [
  'nvidia',
  'groq',
  'mistral',
  'gemini',
  'openrouter',
  'openai',
  'anthropic',
  'deepseek',
  'minimax',
  'grok',
  'kimi'
]

export function failoverOrder(input: { userOrder: readonly string[]; cliFirst: boolean }): ProviderId[] {
  // A stale profile may name a retired provider, or name one twice.
  const chosen = input.userOrder.filter((p, i, a) => p in PROVIDERS && a.indexOf(p) === i) as ProviderId[]
  const rank = (p: ProviderId): number => {
    const at = BY_PRICE.indexOf(p)
    return (PROVIDERS[p].freeTier ? 0 : BY_PRICE.length) + (at < 0 ? BY_PRICE.length : at)
  }
  const cli = (p: ProviderId): number => (input.cliFirst && PROVIDERS[p].kind === 'cli' ? 0 : 1)
  const rest = (Object.keys(PROVIDERS) as ProviderId[])
    .filter((p) => !chosen.includes(p))
    .sort((a, b) => (chosen.length ? 0 : cli(a) - cli(b)) || rank(a) - rank(b))
  return [...chosen, ...rest]
}

/** The next backup. An order the person wrote is followed as it stands; without one, a connected CLI and then a
 *  provider the company pays for go ahead of it. */
export function nextBackup(input: {
  order: readonly ProviderId[]
  ownOrder: boolean
  clis: readonly ProviderId[]
  funded: readonly string[]
  ready: (p: ProviderId) => boolean
}): ProviderId | undefined {
  const funded = input.funded.filter((p): p is ProviderId => p in PROVIDERS)
  const ahead = input.ownOrder ? [] : [...input.clis, ...funded]
  return [...ahead, ...input.order].find(input.ready)
}
