/**
 * metis-cloudflare-proxy — the Worker that lets Métis reach Cloudflare's AI REST API without the
 * desktop app ever holding a Cloudflare account token.
 *
 * Why this exists at all. Métis is a packaged Electron app: `npx asar extract` recovers every string
 * it ships, so any embedded credential is a published credential. A Cloudflare account token is a worse
 * thing to embed than a per-vendor model key — it reaches Workers AI, every third-party model behind
 * Unified Billing, and whatever else the token's scopes allow, all billed to the operator.
 *
 * So the token lives here instead, as a Wrangler secret on infrastructure the operator controls, and
 * Métis authenticates to THIS Worker with a key that is worthless anywhere else and can be rotated
 * without touching the Cloudflare account.
 *
 * This file is a forwarding shim and nothing more. Two routes, one upstream, no state, no framework,
 * no dependencies. Everything below that is longer than a line is either a security boundary or a
 * streaming requirement.
 */

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>
}

export interface Env {
  /** Native Workers AI binding (`"ai": { "binding": "AI" }` in wrangler.jsonc) for zero-token edge execution. */
  AI?: WorkersAiBinding
  /** Cloudflare API token allowed to run AI models. `wrangler secret put CLOUDFLARE_API_TOKEN`. */
  CLOUDFLARE_API_TOKEN?: string
  /** The account the models are billed to. `wrangler secret put CF_ACCOUNT_ID`. */
  CF_ACCOUNT_ID?: string
  /**
   * What Métis presents as its API key, single-org mode. `wrangler secret put METIS_PROXY_KEY`.
   * At least one of this and METIS_PROXY_KEYS must be set; both may be set at once (the keys union).
   */
  METIS_PROXY_KEY?: string
  /**
   * Per-user keys, for revoking one caller without rotating everyone else's. `wrangler secret put
   * METIS_PROXY_KEYS` with a JSON array of strings, each either a bare key or "label:key" — everything
   * before the first ':' is a free-form label for the operator's own bookkeeping (e.g. a username) and
   * plays no part in matching; only the text after it (or the whole entry, if there is no ':') is
   * compared against the bearer token. Example: `["tony:9f2c…","dana:71ab…"]`. See README § Per-user keys.
   */
  METIS_PROXY_KEYS?: string
  /** Optional dedicated revocable enterprise app key, independent of METIS_PROXY_KEY/METIS_PROXY_KEYS. */
  METIS_EMBEDDED_KEY?: string
  /**
   * Optional plain var (NOT a secret): pin one AI Gateway instead of the account default. Set it in
   * wrangler.jsonc `vars` when the operator wants this proxy's traffic isolated behind a gateway with
   * its own caching / rate-limit / guardrail rules.
   */
  CF_AI_GATEWAY_ID?: string
  /**
   * Durable Object namespace for the GLOBAL rate limiter (binding `RATE_LIMITER`, class
   * `ProxyRateLimiter`, declared in wrangler.jsonc). Required: authenticated traffic is refused (503)
   * while it is missing or unreachable, because the per-isolate counters alone are not a real limit.
   */
  RATE_LIMITER?: RateLimiterNamespace
  /**
   * Optional secret shared with the Operator, which signs short-lived per-device tokens
   * (`mdt1.<deviceId>.<expEpochSeconds>.<hmacSha256Hex>`). When set, such a token is accepted in place of
   * the embedded key and is rate-limited per device. `wrangler secret put METIS_DEVICE_TOKEN_SECRET`.
   */
  METIS_DEVICE_TOKEN_SECRET?: string
  /**
   * Optional plain var: requests per minute allowed across ALL callers of the shared embedded key, on top of the
   * per-caller-address window. Without it, rotating source addresses gives every request a fresh window and the
   * spend is unbounded. A missing, non-numeric or non-positive value falls back to PROXY_RL_FLEET_MAX (never
   * to "no ceiling"). Device tokens are per device and not part of this fleet bucket.
   */
  METIS_PROXY_FLEET_MAX?: string
}

/** Minimal Durable Object surface (no @cloudflare/workers-types dependency in this package). */
export interface RateLimiterStub {
  fetch(request: Request): Promise<Response>
}
export interface RateLimiterNamespace {
  idFromName(name: string): unknown
  get(id: unknown): RateLimiterStub
}
interface DurableStorageLike {
  get(key: string): Promise<unknown>
  put(key: string, value: unknown): Promise<void>
}

/**
 * Global fixed-window counter. One Durable Object instance per limiter id, so every isolate in every
 * colo counts against the same number. Durable Object requests are serialised per instance.
 */
export class ProxyRateLimiter {
  constructor(private readonly state: { storage: DurableStorageLike }) {}

  async fetch(request: Request): Promise<Response> {
    const input = (await request.json().catch(() => null)) as { max?: unknown; windowMs?: unknown } | null
    const max = input?.max
    const windowMs = input?.windowMs
    if (typeof max !== 'number' || typeof windowMs !== 'number' || max < 1 || windowMs < 1) {
      return new Response('bad request', { status: 400 })
    }
    const now = Date.now()
    const stored = (await this.state.storage.get('bucket')) as { start?: number; count?: number } | undefined
    let bucket =
      stored && typeof stored.start === 'number' && typeof stored.count === 'number' && now - stored.start < windowMs
        ? { start: stored.start, count: stored.count }
        : { start: now, count: 0 }
    const allowed = bucket.count < max
    if (allowed) bucket = { start: bucket.start, count: bucket.count + 1 }
    await this.state.storage.put('bucket', bucket)
    return new Response(JSON.stringify({ allowed }), { headers: { 'content-type': 'application/json' } })
  }
}

/** Highest completion budget the app itself ever requests (src/main/llm/openai.ts outputTokenBudget: 8192). */
export const PROXY_MAX_OUTPUT_TOKENS = 8192

/**
 * Models the app can send through this proxy: PROVIDERS.cloudflare.models in src/shared/providers.ts
 * (default, fast, think and deep tiers are all members). index.test.ts asserts this list equals the app's
 * config, so a model added there must be reviewed and added here deliberately.
 */
export const PROXY_ALLOWED_MODELS: readonly string[] = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/openai/gpt-oss-120b'
]

/** Longest a device token may stay valid from now, so a leaked one ages out. */
export const DEVICE_TOKEN_MAX_TTL_SECONDS = 7 * 24 * 3600
const DEVICE_TOKEN_RE = /^mdt1\.([A-Za-z0-9_-]{1,64})\.(\d{1,12})\.([0-9a-f]{64})$/

/** The device id when `token` is a valid, unexpired Operator-signed device token; otherwise null. */
async function verifyDeviceToken(token: string, secret: string, nowMs = Date.now()): Promise<string | null> {
  const m = DEVICE_TOKEN_RE.exec(token)
  if (!m) return null
  const exp = Number(m[2])
  const nowS = Math.floor(nowMs / 1000)
  if (exp <= nowS || exp - nowS > DEVICE_TOKEN_MAX_TTL_SECONDS) return null
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign'
  ])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`mdt1.${m[1]}.${m[2]}`)))
  let hex = ''
  for (const b of sig) hex += b.toString(16).padStart(2, '0')
  return (await secretsMatch(m[3], hex)) ? m[1] : null
}

/** Consume one unit from the global limiter. 'unavailable' means fail closed. */
async function consumeGlobal(env: Env, id: string, max: number): Promise<'ok' | 'limited' | 'unavailable'> {
  const ns = env.RATE_LIMITER
  if (!ns) return 'unavailable'
  try {
    const res = await ns.get(ns.idFromName(id)).fetch(
      new Request('https://metis-proxy-rl.internal/consume', {
        method: 'POST',
        body: JSON.stringify({ max, windowMs: PROXY_RL_WINDOW_MS })
      })
    )
    if (!res.ok) return 'unavailable'
    const parsed = (await res.json()) as { allowed?: unknown }
    if (typeof parsed.allowed !== 'boolean') return 'unavailable'
    return parsed.allowed ? 'ok' : 'limited'
  } catch {
    return 'unavailable'
  }
}

type BodyCheck = { ok: true; body: string } | { ok: false; message: string }

/** Enforces the model allowlist and the output-token ceiling; injects the ceiling when none was sent. */
function checkChatBody(raw: string): BodyCheck {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: 'Request body must be JSON.' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'Request body must be a JSON object.' }
  }
  const obj = parsed as Record<string, unknown>
  if (typeof obj.model !== 'string' || !PROXY_ALLOWED_MODELS.includes(obj.model)) {
    return { ok: false, message: 'Model is not allowed through this proxy.' }
  }
  let changed = false
  for (const field of ['max_tokens', 'max_completion_tokens'] as const) {
    const v = obj[field]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > PROXY_MAX_OUTPUT_TOKENS) {
      return { ok: false, message: `${field} must be an integer between 1 and ${PROXY_MAX_OUTPUT_TOKENS}.` }
    }
  }
  if (obj.max_tokens === undefined && obj.max_completion_tokens === undefined) {
    obj.max_tokens = PROXY_MAX_OUTPUT_TOKENS
    changed = true
  }
  return { ok: true, body: changed ? JSON.stringify(obj) : raw }
}

/** Allowed Cloudflare System One extraction models served by POST /v1/clairic. */
export const PROXY_CLAIRIC_MODELS: readonly string[] = ['@cf/cloudflare/clairic', '@cf/cloudflare/clairic-flash']

type ClairicBodyCheck = { ok: true; model: string; body: string } | { ok: false; message: string }

/** Validates a System One `@cf/cloudflare/clairic` extraction payload (text + up to 4 images + fields schema). */
function checkClairicBody(raw: string): ClairicBodyCheck {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: 'Request body must be JSON.' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'Request body must be a JSON object.' }
  }
  const obj = { ...(parsed as Record<string, unknown>) }
  const model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : '@cf/cloudflare/clairic'
  if (!PROXY_CLAIRIC_MODELS.includes(model)) {
    return { ok: false, message: 'Clairic model is not allowed through this proxy.' }
  }
  delete obj.model
  if (!obj.fields || typeof obj.fields !== 'object' || Array.isArray(obj.fields) || Object.keys(obj.fields).length === 0) {
    return { ok: false, message: 'fields must be a non-empty object.' }
  }
  const hasState = typeof obj.state === 'string' && obj.state.trim().length > 0
  const hasImage = typeof obj.image === 'string' && obj.image.trim().length > 0
  const hasImages = Array.isArray(obj.images) && obj.images.length > 0 && obj.images.length <= 4 && obj.images.every((i) => typeof i === 'string')
  if (!hasState && !hasImage && !hasImages) {
    return { ok: false, message: 'Request must provide state, image, or images (max 4).' }
  }
  return { ok: true, model, body: JSON.stringify(obj) }
}

/** Routes Métis calls: OpenAI-shaped chat + Cloudflare System One Clairic extraction. */
const CHAT_ROUTE = '/v1/chat/completions'
const CLAIRIC_ROUTE = '/v1/clairic'
const HEALTH_ROUTE = '/health'

const encoder = new TextEncoder()

/**
 * Constant-time secret comparison.
 *
 * The Workers runtime ships `crypto.subtle.timingSafeEqual`, and Cloudflare's own auth examples use
 * it — but Node does not have it, and index.test.ts (this file's only proof that runs without a
 * deploy) executes in Node. Using the Workers-only primitive would make the authentication check the
 * single piece of logic here that cannot be verified before it is live, which is exactly backwards.
 *
 * SHA-256 first, then compare digests: the two buffers are 32 bytes by construction, so there is no
 * length to leak and no early return to time. One implementation, both runtimes, no dependency.
 */
async function secretsMatch(presented: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(presented)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected))
  ])
  const left = new Uint8Array(a)
  const right = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i]
  return diff === 0
}

/** The bearer token the CALLER presented, or '' when the header is missing or malformed. */
function presentedKey(request: Request): string {
  const match = /^Bearer\s+(\S.*)$/i.exec((request.headers.get('authorization') ?? '').trim())
  return match ? match[1].trim() : ''
}

const HSTS = 'max-age=31536000; includeSubDomains'

function securityHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'strict-transport-security': HSTS,
    'referrer-policy': 'no-referrer',
    ...extra
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    })
  })
}

/** OpenAI-shaped error body, so the client surfaces the message instead of an opaque status. */
function errorResponse(status: number, message: string): Response {
  return jsonResponse(status, { error: { message, type: 'metis_proxy_error' } })
}

/** Largest chat body forwarded upstream; matches the Operator's own `/v1/use` and `/v1/ask` cap so a
 *  screenshot-bearing Ask that fits there fits here, while an unbounded body cannot be buffered. */
export const PROXY_MAX_BODY_BYTES = 6_000_000

/** Reads the request body, or returns null once it exceeds `PROXY_MAX_BODY_BYTES` (declared or streamed). */
async function readCappedBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > PROXY_MAX_BODY_BYTES) {
    await request.body?.cancel().catch(() => undefined)
    return null
  }
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.byteLength
    if (bytes > PROXY_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    text += decoder.decode(chunk.value, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * Marker for failures ONLY THE OPERATOR can fix — a dead account token, a half-deployed Worker.
 *
 * It lives in the message text, not just `type`, because that is the only field that survives the trip:
 * the OpenAI SDK folds an error into `${status} ${message}` and Métis's adapter passes just `e.message`
 * on, dropping `.status` and `.type`. Without a marker in the text, these land in Métis as a bare 502,
 * match its transient-retry pattern, and get rewritten to "Connection issue — check your network" —
 * pointing every user in the org at their wifi while the real cause is a secret in this Worker.
 *
 * Deliberately NOT stamped on transient upstream failures (a 5xx blip, a fetch error). Those SHOULD be
 * treated as transient and retried; marking them would let a 30-second outage read as a misconfiguration.
 */
const OPERATOR_FAULT = '[metis-proxy-config]'

/** An error the operator, and only the operator, can clear. */
function configErrorResponse(status: number, message: string): Response {
  return jsonResponse(status, { error: { message: `${OPERATOR_FAULT} ${message}`, type: 'metis_proxy_config_error' } })
}

/**
 * Parses METIS_PROXY_KEYS into the literal key material to compare against.
 *
 * Format: a JSON array of strings, each either a bare key or "label:key" (see the Env doc comment for
 * the label rule). `null` means the secret is set but does not parse as that shape — malformed JSON, a
 * non-array, or an entry that is not a non-empty string. That is distinct from "no entries" and must be
 * treated as a configuration error, never as "fall back to single-key mode": a typo in this secret must
 * fail closed, not silently widen to whatever METIS_PROXY_KEY happens to be.
 */
function parseProxyKeys(raw: string): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const keys: string[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string') return null
    const colon = entry.indexOf(':')
    const key = colon === -1 ? entry : entry.slice(colon + 1)
    if (!key) return null
    keys.push(key)
  }
  return keys
}

/**
 * Every configured proxy key, from either secret, as one flat list to match the presented bearer
 * against. `null` propagates a malformed METIS_PROXY_KEYS so the caller fails closed instead of quietly
 * running in single-key (or no-key) mode.
 */
function configuredKeys(env: Env): string[] | null {
  const keys: string[] = []
  if (env.METIS_PROXY_KEY) keys.push(env.METIS_PROXY_KEY)
  if (env.METIS_EMBEDDED_KEY) keys.push(env.METIS_EMBEDDED_KEY)
  if (env.METIS_PROXY_KEYS) {
    const parsed = parseProxyKeys(env.METIS_PROXY_KEYS)
    if (parsed === null) return null
    keys.push(...parsed)
  }
  return keys
}

/** True when `presented` constant-time-matches ANY configured key. Never short-circuits on the first
 * match, so response timing cannot leak which key — or how many — it was. */
async function matchesAnyKey(presented: string, keys: string[]): Promise<boolean> {
  const results = await Promise.all(keys.map((key) => secretsMatch(presented, key)))
  return results.some(Boolean)
}

function hasUpstreamRest(env: Env): boolean {
  return Boolean(env.CLOUDFLARE_API_TOKEN && env.CF_ACCOUNT_ID)
}

function hasAiBinding(env: Env): boolean {
  return Boolean(env.AI && typeof env.AI.run === 'function')
}

function isConfigured(env: Env): boolean {
  const keys = configuredKeys(env)
  return Boolean((hasUpstreamRest(env) || hasAiBinding(env)) && keys && keys.length > 0 && env.RATE_LIMITER)
}

/** Best-effort durable window. Memory is the floor inside one isolate. `caches.default` (Cache API)
 *  is the colo-local store so a new isolate still sees a recent count. AI Gateway remains the
 *  operator's fleet-wide cap when they configured one. */
export const PROXY_RL_WINDOW_MS = 60_000
export const PROXY_RL_AUTH_MAX = 60
export const PROXY_RL_UNAUTH_MAX = 30
/** In-isolate ceiling. Past this, expired buckets are dropped, then the oldest insertions. */
export const PROXY_RL_MEMORY_CAP = 10_000
/** Default fleet-wide per-minute ceiling for the shared embedded key: a spend bound, set high so normal fleet use (~50 req/s) never trips it; a leaked key can still exhaust it (outage), so tune METIS_PROXY_FLEET_MAX to real traffic. */
export const PROXY_RL_FLEET_MAX = 3000

function fleetMax(env: Env): number {
  const n = Number(env.METIS_PROXY_FLEET_MAX)
  return Number.isInteger(n) && n > 0 ? n : PROXY_RL_FLEET_MAX
}

type RateBucket = { start: number; count: number }
const rateBuckets = new Map<string, RateBucket>()

export type ProxyRateCache = {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

let injectedRateCache: ProxyRateCache | null = null

/** Test seam. Production never calls this. */
export function setProxyRateLimitCache(cache: ProxyRateCache | null): void {
  injectedRateCache = cache
}

/** Test seam. Production never calls this. */
export function resetProxyRateLimits(): void {
  rateBuckets.clear()
}

/** Test seam. Production never calls this. */
export function proxyRateLimitBucketCount(): number {
  return rateBuckets.size
}

/** Test seam. Production never calls this; live requests enter consumeRateBucket directly. */
export function consumeProxyRateBucketForTests(id: string, max: number, now = Date.now()): Promise<boolean> {
  return consumeRateBucket(id, max, now)
}

const RL_CACHE_ORIGIN = 'https://metis-proxy-rl.internal'

function resolveRateCache(): ProxyRateCache | undefined {
  if (injectedRateCache) return injectedRateCache
  const cachesObj = (globalThis as { caches?: { default?: ProxyRateCache } }).caches
  return cachesObj?.default
}

function rateCacheRequest(id: string): Request {
  return new Request(`${RL_CACHE_ORIGIN}/${encodeURIComponent(id)}`)
}

async function readCachedBucket(cache: ProxyRateCache, id: string, now: number): Promise<RateBucket | null> {
  try {
    const hit = await cache.match(rateCacheRequest(id))
    if (!hit) return null
    const parsed = (await hit.json()) as { start?: unknown; count?: unknown }
    if (typeof parsed.start !== 'number' || typeof parsed.count !== 'number') return null
    if (now - parsed.start >= PROXY_RL_WINDOW_MS) return null
    return { start: parsed.start, count: parsed.count }
  } catch {
    return null
  }
}

async function writeCachedBucket(cache: ProxyRateCache, id: string, bucket: RateBucket): Promise<void> {
  try {
    await cache.put(
      rateCacheRequest(id),
      new Response(JSON.stringify(bucket), {
        headers: {
          'content-type': 'application/json',
          'cache-control': `max-age=${Math.ceil(PROXY_RL_WINDOW_MS / 1000)}`
        }
      })
    )
  } catch {
    /* memory still holds this isolate's count */
  }
}

/** Remember this bucket. Over the cap, drop elapsed windows, then the oldest insertions. */
function rememberRateBucket(id: string, bucket: RateBucket, now: number): void {
  rateBuckets.set(id, bucket)
  if (rateBuckets.size <= PROXY_RL_MEMORY_CAP) return
  for (const [key, stored] of rateBuckets) {
    if (now - stored.start >= PROXY_RL_WINDOW_MS) rateBuckets.delete(key)
  }
  // Map keeps insertion order. A repeat set does not move its key, so the oldest caller goes first.
  while (rateBuckets.size > PROXY_RL_MEMORY_CAP) {
    const oldest = rateBuckets.keys().next().value
    if (oldest === undefined) break
    rateBuckets.delete(oldest)
  }
}

async function consumeRateBucket(id: string, max: number, now = Date.now()): Promise<boolean> {
  const cache = resolveRateCache()
  const cached = cache ? await readCachedBucket(cache, id, now) : null
  const memory = rateBuckets.get(id)
  const memoryFresh = memory && now - memory.start < PROXY_RL_WINDOW_MS ? memory : null
  const existing =
    cached && memoryFresh
      ? { start: Math.min(cached.start, memoryFresh.start), count: Math.max(cached.count, memoryFresh.count) }
      : cached || memoryFresh

  if (!existing) {
    const next = { start: now, count: 1 }
    rememberRateBucket(id, next, now)
    if (cache) await writeCachedBucket(cache, id, next)
    return true
  }
  if (existing.count >= max) {
    rememberRateBucket(id, existing, now)
    return false
  }
  const next = { start: existing.start, count: existing.count + 1 }
  rememberRateBucket(id, next, now)
  if (cache) await writeCachedBucket(cache, id, next)
  return true
}

function callerIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  )
}

async function rateLimitIdForKey(presented: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(presented)))
  let hex = ''
  for (let i = 0; i < 8; i++) hex += digest[i]!.toString(16).padStart(2, '0')
  return `auth:${hex}`
}

function rateLimitedResponse(): Response {
  return errorResponse(429, 'Rate limited. Try again shortly.')
}

/**
 * Upstream failures are RE-STATED, never relayed.
 *
 * A Cloudflare error body can quote the request it rejected, headers included, so piping it back to
 * the caller is a live path for the account token to leave this Worker. Nothing upstream sends is
 * copied out; only a status this side chose and a sentence this file wrote.
 *
 * The status is picked for what the caller can actually act on:
 *   401 / 403 — the OPERATOR's account token is wrong, expired or under-scoped. The caller's own key
 *               was already accepted, so answering 401 would send Métis off to re-prompt the user for
 *               a proxy key that is perfectly fine. 502: the failure is behind us, not in front.
 *   429       — preserved. Métis backs off and fails over to another provider on this exact status.
 *   other 4xx — preserved (402 out of credit, 404 unknown model, 400 malformed body). These describe
 *               the caller's own request, and collapsing them to 502 would hide a fixable mistake.
 *   5xx       — 502. Cloudflare is broken, not the caller.
 */
function mapUpstreamFailure(status: number): Response {
  if (status === 401 || status === 403) {
    return configErrorResponse(
      502,
      'Cloudflare rejected this proxy account credential. The operator needs to check CLOUDFLARE_API_TOKEN and CF_ACCOUNT_ID.'
    )
  }
  if (status >= 500) return errorResponse(502, `Cloudflare AI is unavailable (upstream status ${status}).`)
  return errorResponse(status, `Cloudflare AI rejected the request (upstream status ${status}).`)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url)

    if (pathname === HEALTH_ROUTE) {
      if (request.method !== 'GET') return errorResponse(405, 'Use GET for /health.')
      // Unauthenticated on purpose: it is the operator's "did the deploy land" check, and it answers
      // whether the three secrets are PRESENT — never what they are, and never the account id.
      return jsonResponse(200, {
        ok: true,
        service: 'metis-cloudflare-proxy',
        configured: isConfigured(env)
      })
    }

    if (pathname !== CHAT_ROUTE && pathname !== CLAIRIC_ROUTE) {
      return errorResponse(404, 'Not found. This proxy serves POST /v1/chat/completions, POST /v1/clairic and GET /health.')
    }
    if (request.method !== 'POST') return errorResponse(405, `Use POST for ${pathname}.`)

    // Checked before the key compare so a half-deployed Worker says so plainly instead of rejecting
    // every correct key as invalid — and, more importantly, so an unset key set can never be matched by
    // an empty presented key. A malformed METIS_PROXY_KEYS is its own case: it must fail exactly the
    // same closed way, never silently drop back to whatever METIS_PROXY_KEY happens to hold.
    const keys = configuredKeys(env)
    if (keys === null) {
      return configErrorResponse(
        500,
        'METIS_PROXY_KEYS is set but is not valid JSON (expected an array of key strings). The operator must fix or unset it.'
      )
    }
    if ((!hasUpstreamRest(env) && !hasAiBinding(env)) || keys.length === 0) {
      return configErrorResponse(
        503,
        'This proxy is not configured. The operator must bind AI (or set CLOUDFLARE_API_TOKEN + CF_ACCOUNT_ID) and at least one of METIS_PROXY_KEY / METIS_PROXY_KEYS / METIS_EMBEDDED_KEY.'
      )
    }

    // The gate that stops this being an open relay. Without it, anyone who learns the URL spends the
    // operator's Cloudflare balance, and AI Gateway's rate limits would be the only thing standing
    // between a scraped hostname and the bill.
    const presented = presentedKey(request)
    const deviceId =
      presented && env.METIS_DEVICE_TOKEN_SECRET
        ? await verifyDeviceToken(presented, env.METIS_DEVICE_TOKEN_SECRET)
        : null
    if (!presented || (!deviceId && !(await matchesAnyKey(presented, keys)))) {
      if (!(await consumeRateBucket(`unauth:${callerIp(request)}`, PROXY_RL_UNAUTH_MAX))) {
        return rateLimitedResponse()
      }
      return errorResponse(401, 'Invalid proxy key.')
    }

    // The embedded key is shared by every install, so its window is per caller address too: one global bucket for the
    // whole fleet would let any single caller (or ordinary load) lock every user out. A device token is per device.
    const limiterId = deviceId ? `dev:${deviceId}` : `${await rateLimitIdForKey(presented)}:${callerIp(request)}`
    if (!(await consumeRateBucket(limiterId, PROXY_RL_AUTH_MAX))) {
      return rateLimitedResponse()
    }
    // Global (cross-isolate) limit. Fails closed: no binding or an unreachable limiter refuses the call.
    let global = await consumeGlobal(env, limiterId, PROXY_RL_AUTH_MAX)
    // The embedded key is shared by every install: rotating caller addresses must not buy a fresh window each time,
    // so the whole key also shares one coarse fleet-wide bucket (SEC-A3-N5).
    if (global === 'ok' && !deviceId) {
      global = await consumeGlobal(env, `fleet:${await rateLimitIdForKey(presented)}`, fleetMax(env))
    }
    if (global === 'limited') return rateLimitedResponse()
    if (global === 'unavailable') {
      return env.RATE_LIMITER
        ? errorResponse(503, 'Rate limiter unavailable. Try again shortly.')
        : configErrorResponse(503, 'The RATE_LIMITER Durable Object binding is missing. The operator must deploy it.')
    }

    const body = await readCappedBody(request)
    if (body === null) return errorResponse(413, 'Request is too large.')

    let upstreamUrl: string
    let upstreamBody: string
    if (pathname === CLAIRIC_ROUTE) {
      const checked = checkClairicBody(body)
      if (!checked.ok) return errorResponse(400, checked.message)
      if (!hasUpstreamRest(env) && hasAiBinding(env)) {
        try {
          const parsedInput = JSON.parse(checked.body) as Record<string, unknown>
          const aiResult = await env.AI!.run(checked.model, parsedInput)
          return jsonResponse(200, { success: true, result: aiResult })
        } catch {
          return errorResponse(502, 'Could not run Cloudflare Clairic via Workers AI binding.')
        }
      }
      upstreamUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
        env.CF_ACCOUNT_ID!
      )}/ai/run/${checked.model}`
      upstreamBody = checked.body
    } else {
      const checked = checkChatBody(body)
      if (!checked.ok) return errorResponse(400, checked.message)
      if (!hasUpstreamRest(env)) {
        return configErrorResponse(
          503,
          'Chat completions require CLOUDFLARE_API_TOKEN and CF_ACCOUNT_ID secrets on this Worker.'
        )
      }
      upstreamUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
        env.CF_ACCOUNT_ID!
      )}/ai/v1/chat/completions`
      upstreamBody = checked.body
    }

    // Built fresh rather than copied from the incoming request: the caller's Authorization header must
    // not travel upstream, and nothing the caller sends can be smuggled into the account's request.
    const upstreamHeaders = new Headers({
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      'content-type': 'application/json'
    })
    // Gateway selection is the OPERATOR's, not the caller's: honouring a client-supplied
    // cf-aig-gateway-id would let a caller pick a gateway without the rate limits or guardrails this
    // proxy is deployed behind. Unset = the account's default gateway, which still logs and meters.
    const gatewayId = env.CF_AI_GATEWAY_ID?.trim()
    if (gatewayId) upstreamHeaders.set('cf-aig-gateway-id', gatewayId)

    let upstream: Response
    try {
      upstream = await fetch(upstreamUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: upstreamBody
      })
    } catch {
      // The thrown error is deliberately not read: a fetch failure can stringify the request it was
      // making, and that request carries the account token in a header.
      return errorResponse(502, 'Could not reach Cloudflare AI.')
    }

    if (!upstream.ok) return mapUpstreamFailure(upstream.status)

    // Stream through, do not buffer. Métis renders answers token by token, so `await upstream.text()`
    // here would turn every reply into one long pause followed by a wall of text. `upstream.body` is
    // handed to the client Response untouched — SSE frame for SSE frame when the request set
    // "stream": true, a single JSON body when it did not.
    //
    // Response headers are synthesised, not forwarded, for the same reason the request headers were:
    // whatever Cloudflare attaches (gateway ids, ray ids, cookies) stays on this side of the Worker.
    return new Response(upstream.body, {
      status: upstream.status,
      headers: securityHeaders({
        'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      })
    })
  }
}
