import { classifyApiKey } from '@shared/api-key-shape'
import type { DetectApiKeyResponse } from '@shared/ipc'
import { PROVIDERS, requiresUserBaseUrl, type ProviderId } from '@shared/providers'
import { probeApiKey, scrubKey } from './api-key-probe'

/** Bare `sk-` keys can belong to any of these standard OpenAI-compatible labs. Never auto-probe `custom` or `cloudflare`. */
export const AUTO_PROBE_PROVIDERS: readonly ProviderId[] = ['openai', 'deepseek', 'mistral']

export const DETECT_TIMEOUT_MS = 8_000
export const MODEL_FETCH_TIMEOUT_MS = 8_000
const MAX_DISCOVERED_MODELS = 60
const MODEL_ID_MAX = 200
const ANTHROPIC_MODELS_LIST_URL = 'https://api.anthropic.com/v1/models'

const NON_CHAT_MODEL_RE =
  /(?:^|[-/_:.])(embed|embedding|embeddings|whisper|tts|dall-e|imagen|veo|moderation|realtime|transcribe|transcription|audio|speech|sora|aqa|rerank|babbage|davinci|curie|ada|text-davinci|text-curie|text-babbage|text-ada|computer-use-preview|codex-edit)(?:$|[-/_:.0-9])/i

export interface FetchModelsDeps {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}

export interface DetectApiKeyDeps {
  allowedProviders?: readonly string[] | null
  baseUrlFor?: (provider: ProviderId) => string
  testProvider?: (provider: ProviderId, key: string) => Promise<{ ok: boolean; error?: string; models?: string[] }>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

function normalizeModelId(provider: ProviderId, raw: string): string {
  const trimmed = raw.trim()
  if (provider === 'gemini') return trimmed.replace(/^models\//, '')
  return trimmed
}

export function isChatCapableModelId(id: string): boolean {
  if (!id || id.length > MODEL_ID_MAX) return false
  if (/[\u0000-\u001f\u007f]/.test(id)) return false
  return !NON_CHAT_MODEL_RE.test(id)
}

function parseModelIdsFromBody(provider: ProviderId, body: string, key: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const record = parsed as { data?: unknown; models?: unknown }
  const list = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : null
  if (!list) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const entry = row as { id?: unknown; name?: unknown }
    const raw = typeof entry.id === 'string' ? entry.id : typeof entry.name === 'string' ? entry.name : ''
    if (!raw) continue
    const id = normalizeModelId(provider, raw)
    if (!isChatCapableModelId(id)) continue
    if (key && id.includes(key)) continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function mergeProviderModels(provider: ProviderId, liveIds: readonly string[]): string[] {
  const curated = PROVIDERS[provider]?.models ?? []
  const merged: string[] = []
  const seen = new Set<string>()
  for (const id of curated) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  for (const id of liveIds) {
    if (merged.length >= MAX_DISCOVERED_MODELS) break
    if (!isChatCapableModelId(id) || seen.has(id)) continue
    seen.add(id)
    merged.push(id)
  }
  return merged
}

function resolveModelsEndpoint(
  provider: ProviderId,
  baseUrl: string | undefined
): { url: string; headers: (key: string) => Record<string, string> } | null {
  if (provider === 'anthropic') {
    return {
      url: ANTHROPIC_MODELS_LIST_URL,
      headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', accept: 'application/json' })
    }
  }
  const rawBase = (baseUrl ?? '').trim() || PROVIDERS[provider]?.baseUrl || ''
  if (!rawBase) return null
  let url: URL
  try {
    const withSlash = rawBase.endsWith('/') ? rawBase : `${rawBase}/`
    url = new URL('models', withSlash)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  return {
    url: url.toString(),
    headers: (key) => ({ authorization: `Bearer ${key}`, accept: 'application/json' })
  }
}

function combinedSignal(timeoutMs: number, caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!caller) return timeout
  return AbortSignal.any([timeout, caller])
}

async function readSafeText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    /* unused body */
  }
}

function normalizeKeySecret(raw: string): string {
  let key = raw.replace(/[\r\n\u200B-\u200D\uFEFF]/g, '').trim()
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim()
  }
  if (/^bearer\s+/i.test(key)) {
    key = key.replace(/^bearer\s+/i, '').trim()
  }
  return key
}

/**
 * Best-effort live model discovery. Returns curated recommended models first, followed by
 * deduplicated chat-capable live models. Never throws and never fails key verification.
 */
export async function fetchProviderModels(
  provider: ProviderId,
  secret: string,
  baseUrl?: string,
  deps: FetchModelsDeps = {}
): Promise<string[]> {
  const curated = [...(PROVIDERS[provider]?.models ?? [])]
  const key = normalizeKeySecret(secret)
  const def = PROVIDERS[provider]
  if (!key || !def || def.kind === 'cli' || def.kind === 'local' || def.kind === 'dust' || provider === 'cloudflare') {
    return curated
  }
  const target = resolveModelsEndpoint(provider, baseUrl)
  if (!target) return curated
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  try {
    const response = await fetchImpl(target.url, {
      method: 'GET',
      headers: target.headers(key),
      signal: combinedSignal(deps.timeoutMs ?? MODEL_FETCH_TIMEOUT_MS, deps.signal)
    })
    if (!response.ok) {
      await discardBody(response)
      return curated
    }
    const body = await readSafeText(response)
    const liveIds = parseModelIdsFromBody(provider, body, key)
    return mergeProviderModels(provider, liveIds)
  } catch {
    return curated
  }
}

async function probeOpenAiModelsCandidate(
  provider: ProviderId,
  key: string,
  baseUrl: string,
  signal: AbortSignal,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{ provider: ProviderId; models: string[] } | null> {
  const target = resolveModelsEndpoint(provider, baseUrl)
  if (!target) return null
  try {
    const response = await fetchImpl(target.url, {
      method: 'GET',
      headers: target.headers(key),
      signal: combinedSignal(timeoutMs, signal)
    })
    if (!response.ok) {
      await discardBody(response)
      return null
    }
    const body = await readSafeText(response)
    const liveIds = parseModelIdsFromBody(provider, body, key)
    return { provider, models: mergeProviderModels(provider, liveIds) }
  } catch {
    return null
  }
}

/**
 * Classify a pasted API key, verify it against the matching provider (or probe ambiguous `sk-`
 * candidates in parallel, aborting losers on first 200 match), and return live chat-capable models.
 */
export async function detectAndFetchModels(secret: string, deps: DetectApiKeyDeps = {}): Promise<DetectApiKeyResponse> {
  const key = normalizeKeySecret(secret)
  const allowed = deps.allowedProviders ?? null
  const verdict = classifyApiKey(key, allowed)

  if (verdict.kind === 'blocked') {
    return { ok: false, error: 'That provider is restricted by your organization.' }
  }
  if (verdict.kind === 'empty' || verdict.kind === 'short') {
    return { ok: false, error: 'Paste a complete API key.' }
  }

  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const timeoutMs = deps.timeoutMs ?? DETECT_TIMEOUT_MS
  const baseUrlFor = (id: ProviderId): string => deps.baseUrlFor?.(id) ?? PROVIDERS[id].baseUrl

  if (verdict.kind === 'one') {
    const provider = verdict.provider
    const baseUrl = baseUrlFor(provider)
    const verified = deps.testProvider
      ? await deps.testProvider(provider, key)
      : await probeApiKey({ provider, key, baseUrl, timeoutMs, fetchImpl })
    if (!verified.ok) {
      return { ok: false, error: scrubKey(verified.error || 'This key was rejected.', key) }
    }
    const existingModels = 'models' in verified && Array.isArray(verified.models) ? verified.models : null
    const models =
      existingModels && existingModels.length > 0
        ? mergeProviderModels(provider, existingModels)
        : await fetchProviderModels(provider, key, baseUrl, { fetchImpl, timeoutMs })
    return {
      ok: true,
      provider,
      models,
      defaultModel: PROVIDERS[provider].defaultModel || models[0] || ''
    }
  }

  // Shared shape (e.g. bare `sk-...`): probe auto-probable candidates in parallel, never probing
  // `custom` without a URL, `cloudflare`, `dust`, or disallowed providers.
  const candidates = AUTO_PROBE_PROVIDERS.filter(
    (id) => verdict.providers.includes(id) && !requiresUserBaseUrl(id) && (!allowed || allowed.includes(id))
  )

  if (candidates.length === 0) {
    return {
      ok: false,
      error: 'Could not verify this key automatically. Pick a provider below.',
      candidates: verdict.providers
    }
  }

  const controllers = new Map<ProviderId, AbortController>()
  for (const id of candidates) controllers.set(id, new AbortController())

  const winner = await new Promise<{ provider: ProviderId; models: string[] } | null>((resolve) => {
    let settled = false
    let remaining = candidates.length

    for (const id of candidates) {
      const controller = controllers.get(id)!
      const baseUrl = baseUrlFor(id)
      const task = probeOpenAiModelsCandidate(id, key, baseUrl, controller.signal, timeoutMs, fetchImpl)

      void task.then((hit) => {
        if (settled) return
        if (hit) {
          settled = true
          for (const [otherId, otherCtrl] of controllers) {
            if (otherId !== id) otherCtrl.abort()
          }
          resolve(hit)
          return
        }
        remaining -= 1
        if (remaining === 0) {
          settled = true
          resolve(null)
        }
      })
    }
  })

  if (!winner) {
    return {
      ok: false,
      error: 'Could not verify this key automatically. Pick a provider below.',
      candidates: verdict.providers
    }
  }

  return {
    ok: true,
    provider: winner.provider,
    models: winner.models,
    defaultModel: PROVIDERS[winner.provider].defaultModel || winner.models[0] || ''
  }
}
