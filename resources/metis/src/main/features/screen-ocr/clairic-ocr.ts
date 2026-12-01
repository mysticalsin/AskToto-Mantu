/**
 * Embedded Cloudflare Workers AI System One (`@cf/cloudflare/clairic`) screen intelligence extractor.
 *
 * Processes BOTH text (`state`) and screenshot images (`images`) in a single super-fast structured
 * extraction pass via the operator's embedded (or user-configured) Cloudflare credential:
 * - Direct Cloudflare account shape (`https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1`):
 *   derives `https://api.cloudflare.com/client/v4/accounts/<id>/ai/run/@cf/cloudflare/clairic`.
 * - Cloudflare Worker proxy shape (`https://<worker>/v1`):
 *   routes to `https://<worker>/v1/clairic` (authenticated with the same bearer proxy key).
 *
 * Privacy & reliability contract:
 * - Callers MUST pass all pre-screen and post-screen privacy gates (Private View, excluded apps,
 *   Incognito/InPrivate, password managers) BEFORE invoking `extractWithClairic`.
 * - Bounded in-memory LRU cache (`0 ms` repeat hit on unchanged frame + question) wiped immediately
 *   when Private View turns on via `clearClairicCache()`.
 * - Never throws: network/auth/timeout errors cleanly return `null` so Métis falls back instantly to
 *   on-device zero-copy 1920px OCR + Step-2 visual escalation.
 */
import { createHash } from 'node:crypto'

export const CLAIRIC_MODEL_ID = '@cf/cloudflare/clairic'
export const CLAIRIC_FLASH_MODEL_ID = '@cf/cloudflare/clairic-flash'
export type ClairicModelId = typeof CLAIRIC_MODEL_ID | typeof CLAIRIC_FLASH_MODEL_ID

export const CLAIRIC_DEFAULT_TIMEOUT_MS = 20_000
const CLAIRIC_MAX_CACHE_ENTRIES = 24
const CLAIRIC_CACHE_TTL_MS = 90_000
const CLAIRIC_MAX_IMAGE_BASE64_BYTES = 3_500_000

export interface ClairicEndpoint {
  url: string
  mode: 'direct' | 'proxy'
}

export interface ClairicFieldSpec {
  type: 'text' | 'number' | 'date' | 'time' | 'datetime' | 'duration' | 'list' | 'estimate' | 'forecast'
  instructions?: string
  decimals?: number
  unit?: string
}

export interface ClairicRequestPayload {
  model?: ClairicModelId
  state: string
  images?: string[]
  reference_date?: string
  fields: Record<string, ClairicFieldSpec>
}

export interface ClairicExtractionInput {
  token: string
  cloudflareBaseUrl: string
  /** Optional on-device OCR text, window context, or raw text input. */
  state?: string
  /** Optional base64 JPEG/PNG screenshot(s) (raw base64 or data URI). */
  imageBase64?: string
  images?: readonly string[]
  /** Optional user question so Clairic directly extracts/computes the answer from the screen. */
  question?: string
  /** Optional ISO YYYY-MM-DD baseline for relative date extraction. */
  referenceDate?: string
  model?: ClairicModelId
  timeoutMs?: number
  signal?: AbortSignal
  /** Injectable fetch for deterministic tests. Defaults to globalThis.fetch. */
  fetchFn?: typeof fetch
  /** Allow loopback http:// endpoints strictly in local unit/integration tests. */
  allowLoopbackHttp?: boolean
}

export interface ClairicExtractionResult {
  model: ClairicModelId
  formatted: string
  fields: Record<string, string | string[]>
  durationMs: number
  cached: boolean
}

interface CacheEntry {
  expiresAt: number
  result: Omit<ClairicExtractionResult, 'cached' | 'durationMs'>
}

const cache = new Map<string, CacheEntry>()
let cacheEpoch = 0

/** Immediately purge all cached Clairic extractions and invalidate any in-flight request's cache write. */
export function clearClairicCache(): void {
  cacheEpoch += 1
  cache.clear()
}

/** Pick the fastest Clairic System One model: 27B multimodal when an image is attached, 9B flash for text-only. */
export function selectClairicModel(hasImage: boolean): ClairicModelId {
  return hasImage ? CLAIRIC_MODEL_ID : CLAIRIC_FLASH_MODEL_ID
}

/**
 * Derive the exact `@cf/cloudflare/clairic` REST URL from `settings.cloudflareBaseUrl`.
 * - Direct account endpoint (`.../accounts/<id>/ai/v1`) -> `.../accounts/<id>/ai/run/@cf/cloudflare/clairic`
 * - Worker proxy endpoint (`.../v1`) -> `.../v1/clairic`
 * Rejects non-HTTPS URLs (except loopback when `allowLoopbackHttp` is explicitly true in tests).
 */
export function resolveClairicEndpoint(
  cloudflareBaseUrl: string,
  model: ClairicModelId = CLAIRIC_MODEL_ID,
  allowLoopbackHttp = false
): ClairicEndpoint | null {
  const raw = (cloudflareBaseUrl ?? '').trim().replace(/\/+$/, '')
  if (!raw) return null
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  if (parsed.protocol !== 'https:' && !(allowLoopbackHttp && parsed.protocol === 'http:' && isLoopback)) {
    return null
  }

  // Direct Cloudflare account AI REST base: https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1
  const directMatch = /^(https?:\/\/[^/]+\/client\/v4\/accounts\/[^/]+\/ai)(?:\/v1)?$/i.exec(raw)
  if (directMatch) {
    return {
      url: `${directMatch[1]}/run/${model}`,
      mode: 'direct'
    }
  }

  // Already pointing at a /ai/run/@cf/cloudflare/clairic* URL
  if (/\/ai\/run\/@cf\/cloudflare\/clairic(?:-flash)?$/i.test(raw)) {
    return { url: raw, mode: 'direct' }
  }

  // Operator Cloudflare Worker proxy base: https://metis-cloudflare-proxy.<subd>.workers.dev/v1
  if (/\/v1$/i.test(raw)) {
    return { url: `${raw}/clairic`, mode: 'proxy' }
  }
  return { url: `${raw}/v1/clairic`, mode: 'proxy' }
}

function normalizeImageDataUri(img: string): string | null {
  const trimmed = img.trim()
  if (!trimmed || trimmed.length > CLAIRIC_MAX_IMAGE_BASE64_BYTES) return null
  if (/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(trimmed)) return trimmed
  return `data:image/jpeg;base64,${trimmed}`
}

/** Build the official Cloudflare Workers AI System One `@cf/cloudflare/clairic` extraction payload. */
export function buildClairicPayload(opts: {
  state?: string
  imageBase64?: string
  images?: readonly string[]
  question?: string
  referenceDate?: string
  model?: ClairicModelId
  includeModelField?: boolean
}): ClairicRequestPayload | null {
  const rawImages: string[] = []
  if (opts.imageBase64) rawImages.push(opts.imageBase64)
  if (opts.images) rawImages.push(...opts.images)
  const normalizedImages = rawImages
    .map(normalizeImageDataUri)
    .filter((u): u is string => u !== null)
    .slice(0, 4)

  const stateParts: string[] = []
  const trimmedState = (opts.state ?? '').trim()
  const trimmedQuestion = (opts.question ?? '').trim()
  if (trimmedQuestion) stateParts.push(`User question: ${trimmedQuestion}`)
  if (trimmedState) stateParts.push(trimmedState.slice(0, 14_000))
  const combinedState =
    stateParts.join('\n\n') || (normalizedImages.length > 0 ? 'Inspect the attached screen capture.' : '')

  if (!combinedState && normalizedImages.length === 0) return null

  const fields: Record<string, ClairicFieldSpec> = {
    application: {
      type: 'text',
      instructions: 'Active application, site, or document type visible on screen'
    },
    window_title: {
      type: 'text',
      instructions: 'Visible window, tab, slide, or document heading'
    },
    summary: {
      type: 'text',
      instructions:
        'Concise factual summary of what is shown on screen including charts, numbers, code, errors, or UI state'
    },
    extracted_text: {
      type: 'text',
      instructions: 'All important visible text, metrics, table figures, labels, and code verbatim'
    },
    visual_elements: {
      type: 'list',
      instructions: 'Key charts, diagrams, images, trends, or visual indicators visible on screen'
    },
    key_entities: {
      type: 'list',
      instructions: 'Named people, companies, deals, dates, amounts, or IDs visible on screen'
    }
  }

  if (trimmedQuestion) {
    fields.direct_answer = {
      type: 'text',
      instructions: 'Directly answer or compute the user question from the screen content; return null if not determinable'
    }
  }

  const payload: ClairicRequestPayload = {
    state: combinedState,
    ...(normalizedImages.length > 0 ? { images: normalizedImages } : {}),
    reference_date: opts.referenceDate ?? new Date().toISOString().slice(0, 10),
    fields
  }
  if (opts.includeModelField && opts.model) {
    payload.model = opts.model
  }
  return payload
}

function unwrapClairicField(raw: unknown): string | string[] | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string') {
    const s = raw.trim()
    return s.length > 0 ? s : null
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  if (Array.isArray(raw)) {
    const items = raw
      .map((item) => {
        const inner = unwrapClairicField(item)
        return typeof inner === 'string' ? inner : Array.isArray(inner) ? inner.join(', ') : ''
      })
      .filter(Boolean)
    return items.length > 0 ? items : null
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    // Clairic scalar envelope: { value, confidence, p_null }
    if ('p_null' in rec && typeof rec.p_null === 'number' && rec.p_null > 0.75) {
      return null
    }
    if ('value' in rec) {
      return unwrapClairicField(rec.value)
    }
  }
  return null
}

/** Parse and format a `@cf/cloudflare/clairic` Workers AI JSON response into compact screen context. */
export function formatClairicResponse(
  rawJson: unknown,
  model: ClairicModelId = CLAIRIC_MODEL_ID
): { formatted: string; fields: Record<string, string | string[]> } | null {
  if (!rawJson || typeof rawJson !== 'object') return null
  const top = rawJson as Record<string, unknown>
  if (top.success === false) return null
  const resultObj =
    top.result && typeof top.result === 'object' && !Array.isArray(top.result)
      ? (top.result as Record<string, unknown>)
      : top

  const source =
    resultObj.answers && typeof resultObj.answers === 'object' && !Array.isArray(resultObj.answers)
      ? (resultObj.answers as Record<string, unknown>)
      : resultObj.fields && typeof resultObj.fields === 'object' && !Array.isArray(resultObj.fields)
        ? (resultObj.fields as Record<string, unknown>)
        : resultObj

  const fields: Record<string, string | string[]> = {}
  for (const [key, val] of Object.entries(source)) {
    if (key === 'success' || key === 'errors' || key === 'messages' || key === 'usage' || key === 'model') continue
    const unwrapped = unwrapClairicField(val)
    if (unwrapped !== null) fields[key] = unwrapped
  }

  const lines: string[] = []
  const headerBits = [fields.application, fields.window_title]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
  lines.push(
    headerBits.length > 0
      ? `Screen understanding (${model} — ${headerBits.join(' · ')}):`
      : `Screen understanding (${model}):`
  )
  if (typeof fields.summary === 'string') lines.push(`Summary: ${fields.summary}`)
  if (typeof fields.direct_answer === 'string') lines.push(`Direct answer: ${fields.direct_answer}`)
  if (Array.isArray(fields.visual_elements) && fields.visual_elements.length > 0) {
    lines.push(`Visuals & charts: ${fields.visual_elements.join(' | ')}`)
  }
  if (Array.isArray(fields.key_entities) && fields.key_entities.length > 0) {
    lines.push(`Entities: ${fields.key_entities.join(', ')}`)
  }
  if (typeof fields.extracted_text === 'string') {
    lines.push(`Visible text:\n${fields.extracted_text}`)
  }

  if (lines.length <= 1) return null
  return { formatted: lines.join('\n'), fields }
}

function cacheKeyFor(payload: ClairicRequestPayload, model: ClairicModelId): string {
  const hash = createHash('sha256')
  hash.update(model)
  hash.update('\0')
  hash.update(payload.state)
  for (const img of payload.images ?? []) {
    hash.update('\0')
    hash.update(img)
  }
  return hash.digest('hex')
}

function rememberCache(key: string, value: Omit<ClairicExtractionResult, 'cached' | 'durationMs'>): void {
  if (cache.size >= CLAIRIC_MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { expiresAt: Date.now() + CLAIRIC_CACHE_TTL_MS, result: value })
}

/**
 * Run Cloudflare Workers AI `@cf/cloudflare/clairic` for fast System One multimodal extraction
 * (text + screenshot image). Never throws — returns `null` if unconfigured, timed out, or offline.
 */
export async function extractWithClairic(opts: ClairicExtractionInput): Promise<ClairicExtractionResult | null> {
  const token = (opts.token ?? '').trim()
  if (!token) return null

  const model: ClairicModelId = opts.model ?? CLAIRIC_MODEL_ID
  const endpoint = resolveClairicEndpoint(opts.cloudflareBaseUrl, model, opts.allowLoopbackHttp ?? false)
  if (!endpoint) return null

  const payload = buildClairicPayload({
    state: opts.state,
    imageBase64: opts.imageBase64,
    images: opts.images,
    question: opts.question,
    referenceDate: opts.referenceDate,
    model,
    includeModelField: endpoint.mode === 'proxy'
  })
  if (!payload) return null

  const key = cacheKeyFor(payload, model)
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) {
    return { ...hit.result, durationMs: 0, cached: true }
  }
  if (hit) cache.delete(key)

  const controller = new AbortController()
  const timeoutMs = Math.max(500, Math.min(opts.timeoutMs ?? CLAIRIC_DEFAULT_TIMEOUT_MS, 20_000))
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onOuterAbort = (): void => controller.abort()
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer)
      return null
    }
    opts.signal.addEventListener('abort', onOuterAbort, { once: true })
  }

  const startedAt = Date.now()
  const reqEpoch = cacheEpoch
  try {
    const fetchImpl = opts.fetchFn ?? globalThis.fetch
    const res = await fetchImpl(endpoint.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    if (!res.ok) return null
    const json = (await res.json().catch(() => null)) as unknown
    const parsed = formatClairicResponse(json, model)
    if (!parsed) return null

    // If Private View / sign-out called clearClairicCache() while this request was in flight,
    // drop the result and NEVER repopulate the cache.
    if (cacheEpoch !== reqEpoch) return null

    const out = { model, formatted: parsed.formatted, fields: parsed.fields }
    rememberCache(key, out)
    return { ...out, durationMs: Math.max(1, Date.now() - startedAt), cached: false }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onOuterAbort)
  }
}
