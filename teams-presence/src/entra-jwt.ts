import { allowedFetch } from './allowlist'
import { CLOCK_SKEW_MS, isGuid } from './contract'

export { CLOCK_SKEW_MS }

/**
 * Entra v2 issuer and JWKS.
 * VERIFIED: https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens
 * (`iss` is https://login.microsoftonline.com/{tid}/v2.0 and jwks_uri is the tenant discovery keys).
 */
const ENTRA_KEYS_PATH = '/discovery/v2.0/keys'

/**
 * Bot Connector tokens.
 * VERIFIED: https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
 */
export const BOT_JWKS_URL = 'https://login.botframework.com/v1/.well-known/keys'
export const BOT_ISSUER = 'https://api.botframework.com'

/**
 * Graph calling callback tokens.
 * VERIFIED: https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/call-notifications
 * jwks_uri VERIFIED from the OpenID document that page names:
 * https://api.aps.skype.com/v1/.well-known/OpenIdConfiguration → https://api.aps.skype.com/v1/keys
 * ASSUMED: that document's alg "RSA256" means RS256. A JWK may say RSA256; the JWT header we accept is only RS256.
 */
export const GRAPH_CALLBACK_JWKS_URL = 'https://api.aps.skype.com/v1/keys'
export const GRAPH_CALLBACK_ISSUER = 'https://api.botframework.com'

export const JWKS_CACHE_MAX = 8
export const JWKS_TTL_MS = 24 * 60 * 60 * 1000

export type VerifyResult =
  | { ok: true; oid: string; tid: string; deviceId?: string; serviceUrl?: string }
  | { ok: false; reason: 'unauthorized' | 'tenant' | 'scope' }

export interface PresenceProfile {
  kind: 'presence'
  appId: string
  tenants: readonly string[]
  requiredScope: string
}

export interface BotProfile {
  kind: 'bot'
  appId: string
  jwksUrl: string
  issuer: string
}

export interface GraphCallbackProfile {
  kind: 'graph-callback'
  appId: string
  jwksUrl: string
  issuer: string
  tenants: readonly string[]
}

export type VerifyProfile = PresenceProfile | BotProfile | GraphCallbackProfile

export function presenceProfile(appId: string, tenants: readonly string[]): PresenceProfile {
  return { kind: 'presence', appId, tenants, requiredScope: 'Presence.Join' }
}

export function botProfile(appId: string): BotProfile {
  return { kind: 'bot', appId, jwksUrl: BOT_JWKS_URL, issuer: BOT_ISSUER }
}

export function graphCallbackProfile(appId: string, tenants: readonly string[]): GraphCallbackProfile {
  return {
    kind: 'graph-callback',
    appId,
    tenants,
    jwksUrl: GRAPH_CALLBACK_JWKS_URL,
    issuer: GRAPH_CALLBACK_ISSUER
  }
}

interface CachedKey {
  key: CryptoKey
  endorsements: string[]
}

interface CacheEntry {
  fetchedAt: number
  keys: Map<string, CachedKey>
}

const cache = new Map<string, CacheEntry>()

export function clearJwksCache(): void {
  cache.clear()
}

const defaultFetch: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  return allowedFetch(url, init)
}

export async function verifyRs256Jwt(
  token: string,
  profile: VerifyProfile,
  nowMs = Date.now(),
  fetcher: typeof fetch = defaultFetch
): Promise<VerifyResult> {
  const parts = token.split('.')
  if (parts.length !== 3) return unauthorized()
  const header = parseJson(parts[0])
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length === 0) {
    return unauthorized()
  }
  const payload = parseJson(parts[1])
  if (!payload) return unauthorized()
  const early = await earlyClaims(profile, payload)
  if (early.kind === 'stop') return early.result
  const found = await keyFor(early.jwksUrl, header.kid, fetcher)
  if (!found) return unauthorized()
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  const signature = bytesFromBase64Url(parts[2])
  if (!signature) return unauthorized()
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    found.key,
    arrayBuffer(signature),
    arrayBuffer(signed)
  )
  if (!valid) return unauthorized()
  if (!fresh(payload, nowMs)) return unauthorized()
  if (!audienceOk(profile, payload.aud)) return unauthorized()
  return finish(profile, payload, found.endorsements)
}

function unauthorized(): VerifyResult {
  return { ok: false, reason: 'unauthorized' }
}

function earlyClaims(
  profile: VerifyProfile,
  payload: Json
): { kind: 'go'; jwksUrl: string } | { kind: 'stop'; result: VerifyResult } {
  if (profile.kind !== 'presence') return { kind: 'go', jwksUrl: profile.jwksUrl }
  const tid = typeof payload.tid === 'string' ? payload.tid.toLowerCase() : ''
  if (!isGuid(tid)) return { kind: 'stop', result: unauthorized() }
  const allowed = profile.tenants.map(item => item.toLowerCase())
  if (!allowed.includes(tid)) return { kind: 'stop', result: { ok: false, reason: 'tenant' } }
  return { kind: 'go', jwksUrl: `https://login.microsoftonline.com/${tid}${ENTRA_KEYS_PATH}` }
}

/**
 * ASSUMED: Entra access tokens may carry optional claim `deviceid`.
 * Check: https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims
 */
export function deviceClaim(value: unknown): string {
  if (typeof value !== 'string' || !isGuid(value)) return ''
  return value.toLowerCase()
}

function finish(profile: VerifyProfile, payload: Json, endorsements: string[]): VerifyResult {
  if (profile.kind === 'presence') return finishPresence(profile, payload)
  if (profile.kind === 'bot') return finishBot(profile, payload, endorsements)
  return finishCallback(profile, payload)
}

function finishPresence(profile: PresenceProfile, payload: Json): VerifyResult {
  const tid = typeof payload.tid === 'string' ? payload.tid.toLowerCase() : ''
  const allowed = profile.tenants.map(item => item.toLowerCase())
  if (!allowed.includes(tid)) return { ok: false, reason: 'tenant' }
  const iss = typeof payload.iss === 'string' ? payload.iss.replace(/\/$/, '') : ''
  if (iss !== `https://login.microsoftonline.com/${tid}/v2.0`) return { ok: false, reason: 'tenant' }
  const scopes = typeof payload.scp === 'string' ? payload.scp.split(' ') : []
  if (!scopes.includes(profile.requiredScope)) return { ok: false, reason: 'scope' }
  if (typeof payload.oid !== 'string' || !isGuid(payload.oid)) return unauthorized()
  return { ok: true, oid: payload.oid.toLowerCase(), tid, deviceId: deviceClaim(payload.deviceid) }
}

function finishBot(profile: BotProfile, payload: Json, endorsements: string[]): VerifyResult {
  if (payload.iss !== profile.issuer) return unauthorized()
  // ASSUMED: the signing-key endorsement list uses the string "msteams".
  // Check: https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
  if (!endorsements.includes('msteams')) return unauthorized()
  if (typeof payload.serviceUrl !== 'string' || payload.serviceUrl.length === 0) return unauthorized()
  const tid = typeof payload.tid === 'string' ? payload.tid : ''
  const oid = typeof payload.oid === 'string' ? payload.oid : ''
  return { ok: true, oid, tid, serviceUrl: payload.serviceUrl }
}

function finishCallback(profile: GraphCallbackProfile, payload: Json): VerifyResult {
  if (payload.iss !== profile.issuer) return unauthorized()
  const tid = typeof payload.tid === 'string' ? payload.tid.toLowerCase() : ''
  if (tid && (!isGuid(tid) || !profile.tenants.map(item => item.toLowerCase()).includes(tid))) {
    return unauthorized()
  }
  const oid = typeof payload.oid === 'string' ? payload.oid : ''
  return { ok: true, oid, tid }
}

function audienceOk(profile: VerifyProfile, aud: unknown): boolean {
  const accepted =
    profile.kind === 'presence' ? [profile.appId, `api://${profile.appId}`] : [profile.appId]
  if (typeof aud === 'string') return accepted.includes(aud)
  if (Array.isArray(aud)) return aud.some(item => typeof item === 'string' && accepted.includes(item))
  return false
}

function fresh(payload: Json, nowMs: number): boolean {
  if (typeof payload.exp !== 'number' || typeof payload.nbf !== 'number') return false
  if (!Number.isFinite(payload.exp) || !Number.isFinite(payload.nbf)) return false
  if (nowMs > payload.exp * 1000 + CLOCK_SKEW_MS) return false
  if (nowMs + CLOCK_SKEW_MS < payload.nbf * 1000) return false
  return true
}

type Json = Record<string, unknown>

function parseJson(part: string): Json | null {
  const bytes = bytesFromBase64Url(part)
  if (!bytes) return null
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Json
  } catch {
    return null
  }
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function bytesFromBase64Url(part: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) return null
  const pad = part.length % 4 === 0 ? '' : '='.repeat(4 - (part.length % 4))
  try {
    const binary = atob(part.replace(/-/g, '+').replace(/_/g, '/') + pad)
    const out = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
    return out
  } catch {
    return null
  }
}

function remember(url: string, entry: CacheEntry): void {
  cache.delete(url)
  cache.set(url, entry)
  while (cache.size > JWKS_CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

async function keyFor(url: string, kid: string, fetcher: typeof fetch): Promise<CachedKey | null> {
  const cached = cache.get(url)
  const fresh = cached !== undefined && Date.now() - cached.fetchedAt <= JWKS_TTL_MS
  let entry = cached
  if (!fresh) {
    const loaded = await loadKeys(url, fetcher)
    if (!cached || loaded.keys.size > 0) {
      entry = loaded
      remember(url, loaded)
    } else if (cached) {
      entry = cached
      remember(url, cached)
    }
  } else if (cached) {
    remember(url, cached)
  }
  if (!entry) return null
  const hit = entry.keys.get(kid)
  if (hit) return hit
  const refreshed = await loadKeys(url, fetcher)
  if (refreshed.keys.size === 0) return null
  remember(url, refreshed)
  return refreshed.keys.get(kid) ?? null
}

async function loadKeys(url: string, fetcher: typeof fetch): Promise<CacheEntry> {
  const keys = new Map<string, CachedKey>()
  try {
    const response = await fetcher(url)
    if (!response.ok) {
      await response.body?.cancel()
      return { fetchedAt: Date.now(), keys }
    }
    const parsed = (await response.json()) as { keys?: unknown }
    if (!Array.isArray(parsed.keys)) return { fetchedAt: Date.now(), keys }
    for (const item of parsed.keys) {
      const imported = await importJwk(item)
      if (imported) keys.set(imported.kid, imported.cached)
    }
  } catch {
    return { fetchedAt: Date.now(), keys }
  }
  return { fetchedAt: Date.now(), keys }
}

async function importJwk(
  item: unknown
): Promise<{ kid: string; cached: CachedKey } | null> {
  if (!item || typeof item !== 'object') return null
  const jwk = item as { kty?: unknown; n?: unknown; e?: unknown; kid?: unknown; alg?: unknown; endorsements?: unknown }
  if (jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return null
  if (typeof jwk.kid !== 'string' || jwk.kid.length === 0) return null
  if (jwk.alg !== undefined && jwk.alg !== 'RS256' && jwk.alg !== 'RSA256') return null
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256' },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    )
    const endorsements = Array.isArray(jwk.endorsements)
      ? jwk.endorsements.filter((entry): entry is string => typeof entry === 'string')
      : []
    return { kid: jwk.kid, cached: { key, endorsements } }
  } catch {
    return null
  }
}
