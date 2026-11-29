import { PROVIDERS, type ProviderId } from './providers'

/**
 * One paste box for every provider key this app already stores.
 * A unique prefix resolves to one provider. A shape several providers share
 * stays a choice. Nothing here guesses a provider the registry does not list.
 */
export type KeyVerdict =
  | { kind: 'empty' }
  | { kind: 'short' }
  | { kind: 'blocked' }
  | { kind: 'one'; provider: ProviderId }
  | { kind: 'choice'; providers: ProviderId[] }

interface UniquePrefix {
  provider: ProviderId
  test: (key: string) => boolean
}

/** Longer, provider-specific prefixes before any shared `sk-` shape. */
const UNIQUE: readonly UniquePrefix[] = [
  { provider: 'anthropic', test: (key) => key.startsWith('sk-ant-') && key.length >= 16 },
  { provider: 'kimi', test: (key) => key.startsWith('sk-kimi-') && key.length >= 16 },
  { provider: 'openrouter', test: (key) => key.startsWith('sk-or-') && key.length >= 16 },
  { provider: 'openai', test: (key) => /^sk-(?:proj|admin|svcacct)-/.test(key) && key.length >= 16 },
  { provider: 'nvidia', test: (key) => key.startsWith('nvapi-') && key.length >= 16 },
  { provider: 'groq', test: (key) => key.startsWith('gsk_') && key.length >= 16 },
  { provider: 'grok', test: (key) => key.startsWith('xai-') && key.length >= 10 },
  { provider: 'gemini', test: (key) => /^AIza[0-9A-Za-z_-]{20,}$/.test(key) },
  {
    provider: 'minimax',
    test: (key) => /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(key)
  }
]

/** Bare `sk-` keys. Dust, DeepSeek, Qwen, Mistral and legacy OpenAI keys share this shape. */
const SHARED_SK: readonly ProviderId[] = ['openai', 'deepseek', 'qwen', 'mistral', 'dust', 'cloudflare', 'custom']

/** No reliable prefix. The user picks. Cloudflare's operator secret is one of these. */
const UNPREFIXED: readonly ProviderId[] = ['mistral', 'cloudflare', 'custom']

function allowedOnly(ids: readonly ProviderId[], allowed: readonly string[] | null): ProviderId[] {
  return ids.filter((id) => PROVIDERS[id] && (!allowed || allowed.includes(id)))
}

function looksLikeToken(key: string): boolean {
  return key.length >= 20 && /^[A-Za-z0-9._-]{20,}$/.test(key)
}

export function classifyApiKey(raw: string, allowed: readonly string[] | null): KeyVerdict {
  const key = raw.trim()
  if (!key) return { kind: 'empty' }
  if (key.length < 8) return { kind: 'short' }
  for (const row of UNIQUE) {
    if (!row.test(key)) continue
    if (allowed && !allowed.includes(row.provider)) return { kind: 'blocked' }
    return { kind: 'one', provider: row.provider }
  }
  const pool = /^sk-[A-Za-z0-9]/.test(key) ? SHARED_SK : looksLikeToken(key) ? UNPREFIXED : null
  if (!pool) return { kind: 'short' }
  const providers = allowedOnly(pool, allowed)
  if (providers.length === 0) return { kind: 'blocked' }
  if (providers.length === 1) return { kind: 'one', provider: providers[0] }
  return { kind: 'choice', providers }
}

/** Last four characters, and only when the secret is long enough that four characters are not the secret. */
export function apiKeyTail(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.length < 8) return ''
  const tail = trimmed.slice(-4)
  return /^[A-Za-z0-9_-]{4}$/.test(tail) ? tail : ''
}
