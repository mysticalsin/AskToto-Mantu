/**
 * Métis identity token: the session proof the Métis identity service on VibeApps signs after VibeApps has signed the
 * user in (docs/design/VIBEAPPS-AUTH.md). The desktop app verifies it at sign-in; Operator verifies it at enrolment.
 *
 * Format: compact JWS, header `{ alg: 'EdDSA', typ: 'JWT', kid }`, Ed25519 signature. The verifying side never
 * fetches keys: the accepted public keys are pinned in its own configuration, so a token can only be accepted under a
 * key someone deliberately trusted.
 *
 * `trust` says how the identity service learned who the user is:
 *   - `proxy`: the request carried proof that it came through the VibeApps proxy;
 *   - `unverified`: degraded mode. The service believed the `X-Forwarded-User-*` headers without proof, and a direct
 *     caller could have forged them. Every verifier refuses these unless its caller explicitly allows them.
 *
 * Runs on WebCrypto only (Node 22, Electron main and Cloudflare Workers). No claim is trusted before the signature.
 */

export const METIS_IDENTITY_ALG = 'EdDSA'
export const METIS_AUDIENCE_DESKTOP = 'metis-desktop'
export const METIS_AUDIENCE_OPERATOR = 'metis-operator'
export const METIS_IDENTITY_MAX_CHARS = 8 * 1024
/** A desktop session lasts as long as the session policy allows (auth-session-policy MAX_SESSION_AGE_MS). */
export const METIS_DESKTOP_TOKEN_TTL_SEC = 7 * 24 * 60 * 60
/** An enrolment token is single use and must be fresh, as the Entra ID token it replaces was. */
export const METIS_OPERATOR_TOKEN_TTL_SEC = 10 * 60
const CLOCK_SKEW_SEC = 60

export type MetisTrust = 'proxy' | 'unverified'

export type MetisIdentityFailCode =
  | 'invalid' // malformed, wrong algorithm, unknown key, bad signature, wrong issuer or audience
  | 'stale' // expired, or older than the caller's maximum age
  | 'tenant' // validly signed for another tenant
  | 'domain' // e-mail outside the allowed domains
  | 'unverified' // degraded-mode token and the caller does not allow those
  | 'binding' // the PKCE verifier does not match the token (a token from another sign-in)

export interface MetisIdentityClaims {
  iss: string
  sub: string
  email: string
  name: string
  tid: string
  trust: MetisTrust
  jti: string
  iat: number
  exp: number
}

export type MetisIdentityResult = ({ ok: true } & MetisIdentityClaims) | { ok: false; code: MetisIdentityFailCode }

export interface MetisIdentityVerifyOptions {
  /** Pinned Ed25519 public keys, raw 32 bytes encoded base64url. */
  publicKeys: readonly string[]
  /** Accepted `iss` values, e.g. `metis-identity/metis`. */
  issuers: readonly string[]
  audience: string
  /** Lower-case e-mail domains, without `@`. */
  domains: readonly string[]
  /** When set, `tid` must equal it (case-insensitive). */
  tenantId?: string | null
  allowUnverified: boolean
  now: number
  /** Refuse a token issued longer ago than this, even if `exp` is still ahead. */
  maxAgeSec?: number
  /** Desktop only: the PKCE verifier this process kept; the token's `pkce` must be its S256 challenge. */
  pkceVerifier?: string
}

const enc = new TextEncoder()
const dec = new TextDecoder()

export function base64urlEncode(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  // Copy into an ArrayBuffer-backed view: WebCrypto's BufferSource excludes SharedArrayBuffer-backed arrays (TS 5.9).
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))
}

/** `kid` of a raw Ed25519 public key: the first 16 characters of base64url(SHA-256(key)). */
export async function metisKeyId(rawPublicKey: Uint8Array): Promise<string> {
  return base64urlEncode(await sha256(rawPublicKey)).slice(0, 16)
}

/** RFC 7636 S256 challenge of a PKCE verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64urlEncode(await sha256(enc.encode(verifier)))
}

const B64URL_RE = /^[A-Za-z0-9_-]+$/
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** Parse a comma-separated list of lower-case values; empty entries dropped, duplicates removed. */
export function splitMetisList(raw: string | undefined | null): string[] {
  return Array.from(
    new Set(
      (raw ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  )
}

/** A raw Ed25519 public key in base64url is exactly 43 characters (32 bytes). */
export function isMetisPublicKey(value: string): boolean {
  return value.length === 43 && B64URL_RE.test(value)
}

export function isMetisDomain(value: string): boolean {
  return DOMAIN_RE.test(value)
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown, max = 256): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function emailDomain(email: string): string | null {
  const m = /^[^@\s]+@([^@\s]+)$/.exec(email)
  return m ? m[1] : null
}

/** Constant-time comparison of two short ASCII strings. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function keyFor(kid: string, publicKeys: readonly string[]): Promise<Uint8Array<ArrayBuffer> | null> {
  for (const encoded of publicKeys) {
    if (!isMetisPublicKey(encoded)) continue
    const raw = base64urlDecode(encoded)
    if (raw.length === 32 && (await metisKeyId(raw)) === kid) return raw
  }
  return null
}

export async function verifyMetisIdentityToken(
  token: string,
  opts: MetisIdentityVerifyOptions
): Promise<MetisIdentityResult> {
  const fail = (code: MetisIdentityFailCode): MetisIdentityResult => ({ ok: false, code })
  if (typeof token !== 'string' || token.length === 0 || token.length > METIS_IDENTITY_MAX_CHARS) return fail('invalid')
  const parts = token.split('.')
  if (parts.length !== 3 || !parts.every((p) => B64URL_RE.test(p))) return fail('invalid')

  let header: unknown
  let payload: unknown
  let signature: Uint8Array<ArrayBuffer>
  try {
    header = JSON.parse(dec.decode(base64urlDecode(parts[0])))
    payload = JSON.parse(dec.decode(base64urlDecode(parts[1])))
    signature = base64urlDecode(parts[2])
  } catch {
    return fail('invalid')
  }
  if (!plainObject(header) || !plainObject(payload)) return fail('invalid')
  if (header.alg !== METIS_IDENTITY_ALG || signature.length !== 64) return fail('invalid')
  const kid = str(header.kid, 64)
  if (!kid) return fail('invalid')

  const raw = await keyFor(kid, opts.publicKeys)
  if (!raw) return fail('invalid')
  let valid = false
  try {
    const key = await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify'])
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, enc.encode(`${parts[0]}.${parts[1]}`))
  } catch {
    valid = false
  }
  if (!valid) return fail('invalid')

  // Signed by a trusted key from here on. Issuer and audience before anything else.
  const claims = payload
  const iss = str(claims.iss)
  if (!iss || !opts.issuers.includes(iss)) return fail('invalid')
  if (claims.aud !== opts.audience) return fail('invalid')

  const nowSec = Math.floor(opts.now / 1000)
  const iat = num(claims.iat)
  const exp = num(claims.exp)
  if (iat === null || exp === null || iat > nowSec + CLOCK_SKEW_SEC || exp <= iat) return fail('invalid')
  if (nowSec >= exp) return fail('stale')
  if (opts.maxAgeSec !== undefined && nowSec - iat > opts.maxAgeSec) return fail('stale')

  const tid = str(claims.tid, 64)?.toLowerCase() ?? null
  if (!tid) return fail('invalid')
  if (opts.tenantId && tid !== opts.tenantId.toLowerCase()) return fail('tenant')

  const email = str(claims.email, 320)?.trim().toLowerCase() ?? null
  const domain = email ? emailDomain(email) : null
  if (!email || !domain || !opts.domains.includes(domain)) return fail('domain')

  const trust = claims.trust
  if (trust !== 'proxy' && trust !== 'unverified') return fail('invalid')
  if (trust === 'unverified' && !opts.allowUnverified) return fail('unverified')

  const sub = str(claims.sub)
  const jti = str(claims.jti, 128)
  if (!sub || !jti) return fail('invalid')
  const name = str(claims.name, 256) ?? email

  if (opts.pkceVerifier !== undefined) {
    const bound = str(claims.pkce, 64)
    if (!bound || !sameString(bound, await pkceChallenge(opts.pkceVerifier))) return fail('binding')
  }

  return { ok: true, iss, sub, email, name, tid, trust, jti, iat, exp }
}
