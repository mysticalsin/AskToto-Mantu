/**
 * failover-order.ts: the order backup providers are tried in: the person's own order when they set one, then the
 * cheapest ready provider first.
 */
import { PROVIDERS, type ProviderId } from '@shared/providers'

// Approximate rank of each paid provider's cheap model by list price; free tiers come ahead of all of them.
const BY_PRICE: readonly ProviderId[] = [
  'nvidia',
  'groq',
  'mistral',
  'gemini',
  'openrouter',
  'deepseek',
  'openai',
  'minimax',
  'grok',
  'kimi',
  'anthropic'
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
