import { PROVIDERS, type ProviderId } from './providers'

/** Providers the product no longer offers. Stored settings that name one fall back to the default. */
export const REMOVED_PROVIDER_IDS = [
  'nvidia',
  'deepseek',
  'qwen',
  'minimax',
  'kimi',
  'openrouter',
  'groq',
  'mistral',
  'grok',
  'together',
  'fireworks'
] as const

export const REMOVED_PROVIDER_NOTICE = 'That provider is no longer available. Métis is using Cloudflare.'
export const UNKNOWN_KEY_MESSAGE = 'This key is not from a supported provider.'
export const SHARED_KEY_MESSAGE = 'This key shape is shared, so Métis did not send it.'
export const EMPTY_KEY_MESSAGE = 'Paste an API key.'
export const REJECTED_KEY_MESSAGE = 'This key was rejected.'
export const VERIFY_FAILED_MESSAGE = 'Could not verify this key.'
export const VERIFY_TIMEOUT_MESSAGE = 'Could not verify this key. Check the connection and try again.'
export const ORG_KEY_MESSAGE = 'That provider is restricted by your organization.'
export const SAVE_KEY_MESSAGE = 'Could not save this key.'
export const CUSTOM_URL_MESSAGE = 'Add an https base URL in Advanced first.'
export const PROVIDER_LOCKED_MESSAGE = 'The provider is managed by your organization.'

export const PROVIDER_KEY_IPC = {
  verify: 'settings:verifyProviderKey',
  notice: 'settings:removedProviderNotice'
} as const

export type KeptKeyProvider = 'anthropic' | 'openai' | 'gemini'

export type KeyClassification =
  | { kind: 'empty'; message: string }
  | { kind: 'unknown'; message: string }
  | { kind: 'removed'; providerId: string; message: string }
  | { kind: 'match'; providerId: KeptKeyProvider }

export type VerifyKeyResult =
  | { ok: true; providerId: KeptKeyProvider; model: string; message: string }
  | { ok: false; message: string }

const REMOVED_MESSAGE = 'That provider is no longer available.'

const REMOVED_SHAPES: { id: string; test: (key: string) => boolean }[] = [
  { id: 'nvidia', test: (key) => /^nvapi-[A-Za-z0-9_-]{8,}$/.test(key) },
  { id: 'openrouter', test: (key) => /^sk-or-[A-Za-z0-9_-]{8,}$/.test(key) },
  { id: 'kimi', test: (key) => /^sk-kimi-[A-Za-z0-9_-]{4,}$/.test(key) },
  { id: 'groq', test: (key) => /^gsk_[A-Za-z0-9]{8,}$/.test(key) },
  { id: 'grok', test: (key) => /^xai-[A-Za-z0-9_-]{8,}$/.test(key) },
  { id: 'minimax', test: (key) => /^eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/.test(key) }
]

export function classifyApiKey(raw: string): KeyClassification {
  const key = raw.trim()
  if (!key) return { kind: 'empty', message: EMPTY_KEY_MESSAGE }
  if (/\s/.test(key)) return { kind: 'unknown', message: UNKNOWN_KEY_MESSAGE }
  for (const shape of REMOVED_SHAPES) {
    if (shape.test(key)) return { kind: 'removed', providerId: shape.id, message: REMOVED_MESSAGE }
  }
  if (/^sk-ant-[A-Za-z0-9_-]{10,}$/.test(key)) return { kind: 'match', providerId: 'anthropic' }
  if (/^AIza[A-Za-z0-9_-]{20,}$/.test(key)) return { kind: 'match', providerId: 'gemini' }
  if (/^sk-(?:proj-|svcacct-)[A-Za-z0-9_-]{10,}$/.test(key)) return { kind: 'match', providerId: 'openai' }
  if (/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) return { kind: 'unknown', message: SHARED_KEY_MESSAGE }
  return { kind: 'unknown', message: UNKNOWN_KEY_MESSAGE }
}

export function isRemovedProvider(id: unknown): boolean {
  return typeof id === 'string' && (REMOVED_PROVIDER_IDS as readonly string[]).includes(id)
}

/** Rewrites a stored provider and fallback chain. Returns the notice when anything changed. */
export function applyRemovedProviderFallback(
  raw: { provider?: unknown; providerFallbackOrder?: unknown },
  fallback: string
): string | null {
  let notice: string | null = null
  if (isRemovedProvider(raw.provider)) {
    raw.provider = fallback
    notice = REMOVED_PROVIDER_NOTICE
  }
  if (Array.isArray(raw.providerFallbackOrder)) {
    const next = raw.providerFallbackOrder.filter((id) => !isRemovedProvider(id))
    if (next.length !== raw.providerFallbackOrder.length) {
      raw.providerFallbackOrder = next
      notice = REMOVED_PROVIDER_NOTICE
    }
  }
  return notice
}

let removedProviderNotice: string | null = null

export function syncRemovedProviderNotice(notice: string | null): void {
  removedProviderNotice = notice
}

export function currentRemovedProviderNotice(): string | null {
  return removedProviderNotice
}

export interface VerifyRequest {
  url: string
  headers: Record<string, string>
  redirect: 'error'
}

export function verifyRequest(providerId: KeptKeyProvider, key: string): VerifyRequest {
  if (providerId === 'anthropic') {
    return {
      url: 'https://api.anthropic.com/v1/models',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      redirect: 'error'
    }
  }
  if (providerId === 'gemini') {
    return {
      url: 'https://generativelanguage.googleapis.com/v1beta/models',
      headers: { 'x-goog-api-key': key },
      redirect: 'error'
    }
  }
  return {
    url: 'https://api.openai.com/v1/models',
    headers: { authorization: `Bearer ${key}` },
    redirect: 'error'
  }
}

export function defaultModelFor(id: KeptKeyProvider): string {
  return PROVIDERS[id].defaultModel
}

export function connectedMessage(id: KeptKeyProvider): string {
  return `Connected to ${PROVIDERS[id].label}`
}

export function scrubKey(message: string, key: string): string {
  const secret = key.trim()
  if (!secret) return message
  return message.split(secret).join('')
}

export function shouldApplyConnect(started: number, latest: number): boolean {
  return started === latest
}

/** Reject before any network call. A removed or unknown key never leaves the renderer. */
export function decideConnect(
  key: string,
  allowed: readonly string[] | null
): { action: 'reject'; message: string } | { action: 'verify'; providerId: KeptKeyProvider } {
  const classified = classifyApiKey(key)
  if (classified.kind !== 'match') return { action: 'reject', message: classified.message }
  if (allowed && !allowed.includes(classified.providerId)) return { action: 'reject', message: ORG_KEY_MESSAGE }
  return { action: 'verify', providerId: classified.providerId }
}

export type PersistResult =
  | { state: 'stale' }
  | { state: 'saved'; providerId: KeptKeyProvider; model: string; message: string }
  | { state: 'error'; message: string }

/** Save only the paste that is still the latest one. A thrown save never echoes the key. */
export async function persistVerifiedKey(
  started: number,
  latest: number,
  key: string,
  result: VerifyKeyResult,
  save: (provider: KeptKeyProvider, key: string) => Promise<void> | void
): Promise<PersistResult> {
  if (!shouldApplyConnect(started, latest)) return { state: 'stale' }
  if (!result.ok) return { state: 'error', message: scrubKey(result.message, key).trim() || UNKNOWN_KEY_MESSAGE }
  try {
    await save(result.providerId, key.trim())
  } catch (err) {
    const raw = err instanceof Error ? err.message : ''
    return { state: 'error', message: scrubKey(raw, key).trim() || SAVE_KEY_MESSAGE }
  }
  if (!shouldApplyConnect(started, latest)) return { state: 'stale' }
  return {
    state: 'saved',
    providerId: result.providerId,
    model: result.model,
    message: scrubKey(result.message, key).trim() || result.message
  }
}

export function isKeptKeyProvider(id: ProviderId): id is KeptKeyProvider {
  return id === 'anthropic' || id === 'openai' || id === 'gemini'
}

/** Custom is Advanced-only. The key stays on the device until the URL is https and the org allows it. */
export function decideCustomConnect(
  key: string,
  baseUrl: string,
  allowed: readonly string[] | null
): { action: 'reject'; message: string } | { action: 'save'; key: string } {
  const trimmed = key.trim()
  if (!trimmed) return { action: 'reject', message: EMPTY_KEY_MESSAGE }
  const classified = classifyApiKey(trimmed)
  if (classified.kind === 'removed') return { action: 'reject', message: classified.message }
  if (allowed && !allowed.includes('custom')) return { action: 'reject', message: ORG_KEY_MESSAGE }
  if (!/^https:\/\//i.test(baseUrl.trim())) return { action: 'reject', message: CUSTOM_URL_MESSAGE }
  return { action: 'save', key: trimmed }
}

/** A managed provider can keep its own key, and cannot be switched to another one. */
export function connectBlocked(
  next: string,
  current: string,
  managedKeys: readonly string[],
  askChatLocked: boolean
): string | null {
  if (next === current) return null
  if (managedKeys.includes('provider') || askChatLocked) return PROVIDER_LOCKED_MESSAGE
  return null
}
