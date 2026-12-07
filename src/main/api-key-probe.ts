import { PROVIDERS, requiresUserBaseUrl, type ProviderId } from '@shared/providers'

/**
 * Cheapest authenticated call that sends no prompt.
 * Most hosts are checked with GET {base}/models.
 * OpenRouter's models list is public, so the check is GET {base}/key.
 * A 200 from that route is success. Its body is account metadata and is never read.
 * NVIDIA's models list is public. A 200 from it is not success. The check then
 * POSTs {"model":"<id>","messages":[]} using an id from that list, skipping a
 * 404 or 410 and trying the next id. A 200 or 400 on that POST means the key
 * was accepted. A 400 is success only for that NVIDIA POST and for Cloudflare's
 * empty POST. xAI and Gemini still fail on a 400 from GET {base}/models.
 * Cloudflare's worker has no models route: an empty POST to chat completions
 * returns 400 after the key is accepted, and 401 when it is not.
 */
export const API_KEY_PROBE_TIMEOUT_MS = 8_000

const ANTHROPIC_MODELS = 'https://api.anthropic.com/v1/models?limit=1'
const NO_LIVE_MODEL = 'No live model was available to check this key. Nothing was saved.'
const MODEL_ID_MAX = 200

export interface ProbeInput {
  provider: ProviderId
  key: string
  baseUrl: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface ProbeResult {
  ok: boolean
  error?: string
}

export function scrubKey(text: string, key: string): string {
  const trimmed = key.trim()
  if (!trimmed) return text
  let out = text.split(trimmed).join('[redacted]')
  const encoded = encodeURIComponent(trimmed)
  if (encoded !== trimmed) out = out.split(encoded).join('[redacted]')
  return out
}

interface ProbeCall {
  url: string
  method: 'GET' | 'POST'
  body: string | null
}

function endpointUrl(baseUrl: string, relative: string): { url: string } | { error: string } {
  if (!baseUrl.trim()) return { error: 'This provider has no models address to check.' }
  let url: URL
  try {
    const trimmed = baseUrl.trim()
    const withSlash = trimmed.endsWith('/') ? trimmed : `${trimmed}/`
    url = new URL(relative, withSlash)
  } catch {
    return { error: 'The provider address is not a valid URL.' }
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return { error: 'The endpoint must be https, with no password in the address.' }
  }
  return { url: url.toString() }
}

function probeCall(provider: ProviderId, baseUrl: string): ProbeCall | { error: string } {
  if (provider === 'anthropic') return { url: ANTHROPIC_MODELS, method: 'GET', body: null }
  if (requiresUserBaseUrl(provider) && !baseUrl.trim()) {
    return {
      error:
        provider === 'cloudflare'
          ? 'Cloudflare needs your Worker URL in Advanced settings first.'
          : 'Custom provider requires a base URL in Advanced settings.'
    }
  }
  // The worker 404s every path except this POST, and it does that before reading the key.
  // An empty body names no model, so a valid key stops at 400 and is never forwarded.
  if (provider === 'cloudflare') {
    const target = endpointUrl(baseUrl, 'chat/completions')
    if ('error' in target) return target
    return { url: target.url, method: 'POST', body: '{}' }
  }
  // OpenRouter answers GET /models with 200 before it reads the bearer.
  if (provider === 'openrouter') {
    const target = endpointUrl(baseUrl, 'key')
    if ('error' in target) return target
    return { url: target.url, method: 'GET', body: null }
  }
  const target = endpointUrl(baseUrl, 'models')
  if ('error' in target) return target
  return { url: target.url, method: 'GET', body: null }
}

function failureText(status: number, body: string): string {
  const text = body.replace(/\s+/g, ' ').trim().slice(0, 240)
  if (status === 401 || status === 403) return text || 'This key was rejected.'
  if (status === 404) return 'This provider has no models list at that address.'
  if (status === 429) return text || 'The provider is rate-limiting this key.'
  return text || `Could not verify this key (HTTP ${status}).`
}

function isTimeout(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  return name === 'TimeoutError' || name === 'AbortError'
}

function networkFailure(error: unknown, key: string): ProbeResult {
  if (isTimeout(error)) return { ok: false, error: 'Timed out checking this key. Nothing was saved.' }
  const message = scrubKey(error instanceof Error ? error.message : 'Could not reach the provider.', key)
  return { ok: false, error: message || 'Could not reach the provider.' }
}

function bearerHeaders(key: string, json: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${key}`,
    accept: 'application/json'
  }
  if (json) headers['content-type'] = 'application/json'
  return headers
}

async function readText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}

/** Drop a body without turning it into a string. Used for account metadata and success pages. */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    /* unused body */
  }
}

function rejected(status: number, body: string, key: string): ProbeResult {
  return { ok: false, error: failureText(status, scrubKey(body, key)) }
}

function catalogIds(body: string, key: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const data = (parsed as { data?: unknown }).data
  if (!Array.isArray(data)) return []
  const ids: string[] = []
  for (const row of data) {
    if (!row || typeof row !== 'object') continue
    const id = (row as { id?: unknown }).id
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (!trimmed || trimmed.length > MODEL_ID_MAX) continue
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) continue
    if (key && trimmed.includes(key)) continue
    if (ids.includes(trimmed)) continue
    ids.push(trimmed)
  }
  return ids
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
 * Check the key with no prompt. The key travels only in a header.
 * Callers must not log the returned error before it has been through scrubKey.
 */
export async function probeApiKey(input: ProbeInput): Promise<ProbeResult> {
  const key = normalizeKeySecret(input.key)
  const def = PROVIDERS[input.provider]
  if (!def || def.kind === 'cli' || def.kind === 'local') {
    return { ok: false, error: 'This provider does not use a pasted API key.' }
  }
  if (input.provider === 'nvidia') return probeNvidia(input, key)
  return probeOnce(input, key)
}

async function probeOnce(input: ProbeInput, key: string): Promise<ProbeResult> {
  const target = probeCall(input.provider, input.baseUrl)
  if ('error' in target) return { ok: false, error: target.error }
  const headers: Record<string, string> =
    input.provider === 'anthropic'
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', accept: 'application/json' }
      : bearerHeaders(key, target.body !== null)
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  let response: Response
  try {
    response = await fetchImpl(target.url, {
      method: target.method,
      headers,
      body: target.body ?? undefined,
      signal: AbortSignal.timeout(input.timeoutMs ?? API_KEY_PROBE_TIMEOUT_MS)
    })
  } catch (error) {
    return networkFailure(error, key)
  }
  if (response.ok) {
    await discard(response)
    return { ok: true }
  }
  // A 400 is success only for this empty Cloudflare POST. NVIDIA handles its own POST.
  if (input.provider === 'cloudflare' && target.method === 'POST' && response.status === 400) {
    await discard(response)
    return { ok: true }
  }
  if (input.provider === 'cloudflare' && response.status === 404) {
    await discard(response)
    return { ok: false, error: 'This Worker URL has no key check at that address.' }
  }
  return rejected(response.status, await readText(response), key)
}

async function probeNvidia(input: ProbeInput, key: string): Promise<ProbeResult> {
  const models = endpointUrl(input.baseUrl, 'models')
  if ('error' in models) return { ok: false, error: models.error }
  const chat = endpointUrl(input.baseUrl, 'chat/completions')
  if ('error' in chat) return { ok: false, error: chat.error }
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  const signal = AbortSignal.timeout(input.timeoutMs ?? API_KEY_PROBE_TIMEOUT_MS)
  let listed: Response
  try {
    listed = await fetchImpl(models.url, {
      method: 'GET',
      headers: bearerHeaders(key, false),
      signal
    })
  } catch (error) {
    return networkFailure(error, key)
  }
  if (!listed.ok) return rejected(listed.status, await readText(listed), key)
  const ids = catalogIds(await readText(listed), key)
  if (ids.length === 0) return { ok: false, error: NO_LIVE_MODEL }
  const postHeaders = bearerHeaders(key, true)
  for (const id of ids) {
    const body = JSON.stringify({ model: id, messages: [] })
    let response: Response
    try {
      response = await fetchImpl(chat.url, {
        method: 'POST',
        headers: postHeaders,
        body,
        signal
      })
    } catch (error) {
      return networkFailure(error, key)
    }
    if (response.status === 404 || response.status === 410) {
      await discard(response)
      continue
    }
    if (response.status === 200 || response.status === 400) {
      await discard(response)
      return { ok: true }
    }
    return rejected(response.status, await readText(response), key)
  }
  return { ok: false, error: NO_LIVE_MODEL }
}
