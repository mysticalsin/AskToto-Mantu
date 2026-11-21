/**
 * Outbound URL check for Operator (METIS-01, METIS-03).
 *
 * Workers have no DNS API, and `fetch` resolves the name again at connect time.
 * A DNS-over-HTTPS lookup before that fetch is a time-of-check/time-of-use gap:
 * the name can change between the lookup and the connection. This module does
 * not resolve. The control is:
 *
 * 1. An allowlist when the destination set is known (Zoho's seven account hosts).
 * 2. Otherwise a URL check: https only, default port only, no userinfo, no
 *    single-label name, no `.local` / `.internal`, and no IP literal in
 *    loopback, private, link-local, CGNAT, benchmarking, IETF protocol,
 *    multicast, reserved, metadata, or IPv4-mapped ranges, nor NAT64, 6to4,
 *    SIIT, or site-local IPv6. `new URL()` folds decimal, octal, hex, and
 *    short IPv4 forms to a dotted address before that classification.
 * 3. `redirect: 'manual'`. `redirect: 'error'` throws on Workers. Each hop is
 *    checked again, at most 3 hops, and only when the next origin matches.
 *    A cross-origin hop is refused: 307 and 308 would resend the body.
 *    Authorization and Cookie are dropped on every hop after the first.
 *    Response size and the caller deadline are capped.
 *
 * Cloudflare's own refusal of private destinations is defence in depth, not
 * this control. The Node probe may resolve and pin only when the request URL
 * host is the address that was classified (`probe.ts`).
 */
import { tenantFieldPosition, validateTenantValue, type ConnectorCatalogEntry } from './catalog'
import { json } from '../http'

export const EGRESS_MAX_HOPS = 3
export const EGRESS_MAX_RESPONSE_BYTES = 1024 * 1024
export const EGRESS_TIMEOUT_MS = 30_000

const BLOCKED = 'This host cannot be reached.'

export interface EgressUrl {
  ok: true
  url: URL
}

export interface EgressUrlRefusal {
  ok: false
  code: 'bad-url' | 'scheme' | 'blocked-host'
  message: string
}

export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

export function parseIPv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])]
  return parts.every((part) => part >= 0 && part <= 255) ? parts : null
}

/** Loopback, RFC 1918, link-local, CGNAT (RFC 6598), and 0/8. */
export function isPrivateIPv4(parts: number[]): boolean {
  const [a, b] = parts
  if (a === 127 || a === 10 || a === 0) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

function isBlockedIPv4(parts: number[]): boolean {
  if (isPrivateIPv4(parts)) return true
  const [a, b, c] = parts
  // 198.18.0.0/15 benchmarking (RFC 2544), 192.0.0.0/24 IETF assignments (RFC 6890).
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 192 && b === 0 && c === 0) return true
  // Multicast and 240.0.0.0/4 reserved, including the limited broadcast.
  return a >= 224
}

function expandIPv6(host: string): string[] | null {
  if (!host.includes(':')) return null
  if ((host.match(/::/g) || []).length > 1) return null
  const [headPart, tailPart] = host.split('::')
  const head = headPart ? headPart.split(':') : []
  const tail = host.includes('::') ? (tailPart ? tailPart.split(':') : []) : []
  if (!host.includes('::')) {
    const full = host.split(':')
    return full.length === 8 && full.every((group) => /^[0-9a-f]{0,4}$/i.test(group)) ? full : null
  }
  const missing = 8 - head.length - tail.length
  if (missing < 0) return null
  const groups = [...head, ...Array(missing).fill('0'), ...tail]
  return groups.length === 8 && groups.every((group) => /^[0-9a-f]{0,4}$/i.test(group)) ? groups : null
}

function embeddedIPv4(host: string): string | null {
  const match = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host)
  return match ? match[2] : null
}

export function isIpLiteral(hostname: string): boolean {
  const host = normalizeHost(hostname)
  if (parseIPv4(host)) return true
  if (!host.includes(':')) return false
  const tail = embeddedIPv4(host)
  if (tail && parseIPv4(tail)) return true
  return expandIPv6(host) !== null
}

function isBlockedIPv6(host: string): boolean {
  const tail = embeddedIPv4(host)
  if (tail) {
    const parts = parseIPv4(tail)
    if (parts && isBlockedIPv4(parts)) return true
  }
  const hex = expandIPv6(host)
  if (!hex) return Boolean(tail)
  const groups = hex.map((group) => Number(`0x${group || '0'}`))
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  if (groups.every((group) => group === 0)) return true
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true
  // The whole IPv4-mapped range, plus the deprecated compatible form when the embedded address is blocked.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return true
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (isBlockedIPv4([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff])) return true
  }
  // NAT64 well-known prefix 64:ff9b::/96. The embedded IPv4 is the last 32 bits.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true
  // 6to4 2002::/16. The embedded IPv4 is bits 16-47, and the prefix itself is non-public.
  if (g0 === 0x2002) return true
  // SIIT IPv4-translated ::ffff:0:0:0/96 (RFC 7915). Embedded IPv4 is the last 32 bits.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true
  if (g0 >= 0xfe80 && g0 <= 0xfebf) return true
  // Deprecated site-local fec0::/10.
  if (g0 >= 0xfec0 && g0 <= 0xfeff) return true
  if (g0 >= 0xfc00 && g0 <= 0xfdff) return true
  if (g0 >= 0xff00) return true
  return false
}

/** Lexical host check. Non-literal names are not resolved. */
export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHost(hostname)
  if (!host || host === 'localhost' || host === 'metadata.google.internal') return true
  if (host.endsWith('.local') || host.endsWith('.internal')) return true
  if (isIpLiteral(host)) return isBlockedIPv6(host) || Boolean(parseIPv4(host) && isBlockedIPv4(parseIPv4(host)!))
  if (!host.includes('.')) return true
  return false
}

/** https, default port, no userinfo, host classified above. Decimal and octal forms are folded by `new URL()`. */
export function checkEgressUrl(raw: string): EgressUrl | EgressUrlRefusal {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, code: 'bad-url', message: 'That is not a valid URL.' }
  }
  if (url.protocol !== 'https:') return { ok: false, code: 'scheme', message: 'Only https is allowed.' }
  if (url.username || url.password) return { ok: false, code: 'blocked-host', message: BLOCKED }
  if (url.port && url.port !== '443') return { ok: false, code: 'blocked-host', message: BLOCKED }
  if (isBlockedHostname(url.hostname)) return { ok: false, code: 'blocked-host', message: BLOCKED }
  return { ok: true, url }
}

export function hostAllowlist(entry: ConnectorCatalogEntry): readonly string[] | undefined {
  const oauth = entry.oauth
  if (!oauth?.tenantField?.allowedValues?.length) return undefined
  if (tenantFieldPosition(oauth) !== 'host') return undefined
  return oauth.tenantField.allowedValues
}

export function tenantHostAllowed(entry: ConnectorCatalogEntry, config: Record<string, string>): boolean {
  const oauth = entry.oauth
  if (!oauth?.tenantField) return true
  return validateTenantValue(oauth, config[oauth.tenantField.key] ?? '').ok
}

export function refuseUnsafeIntegrationConfig(entry: ConnectorCatalogEntry, config: Record<string, string>): Response | null {
  if (!tenantHostAllowed(entry, config)) {
    const field = entry.oauth?.tenantField?.key ?? 'config'
    return json({ ok: false, error: BLOCKED, code: 'blocked-host', field }, 400)
  }
  if (!entry.fields.some((field) => field.key === 'baseUrl')) return null
  const raw = (config.baseUrl || '').trim()
  if (!raw) return null
  const check = checkEgressUrl(raw)
  if (!check.ok) return json({ ok: false, error: check.message, code: check.code }, 400)
  return null
}

export type EgressFetchResult =
  | { ok: true; response: Response }
  | { ok: false; code: 'bad-url' | 'scheme' | 'blocked-host' | 'redirect' | 'capped'; message: string }

function dropHopCredentials(headers: Headers): void {
  headers.delete('authorization')
  headers.delete('cookie')
  headers.delete('proxy-authorization')
}

function capResponse(response: Response): EgressFetchResult {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > EGRESS_MAX_RESPONSE_BYTES) {
    void response.body?.cancel?.()
    return { ok: false, code: 'capped', message: 'The upstream response is too large.' }
  }
  const body = response.body
  if (!body || typeof body.pipeThrough !== 'function') return { ok: true, response }
  let seen = 0
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength
        if (seen > EGRESS_MAX_RESPONSE_BYTES) {
          controller.error(new Error('egress-body-cap'))
          return
        }
        controller.enqueue(chunk)
      }
    })
  )
  return { ok: true, response: new Response(stream, { status: response.status, headers: response.headers }) }
}

/**
 * Follows at most EGRESS_MAX_HOPS requests on the same origin. Every Location
 * is passed through `checkEgressUrl` before the next request. A different
 * origin is refused, so a 307 or 308 cannot resend the body to another host.
 * Auth and cookie headers do not cross a hop. `redirect` is always `manual`.
 */
export async function guardedEgressFetch(fetchImpl: typeof fetch, rawUrl: string, init: RequestInit): Promise<EgressFetchResult> {
  let current = rawUrl
  let method = init.method ?? 'GET'
  let body = init.body
  const headers = new Headers(init.headers)
  const signal = init.signal ?? AbortSignal.timeout(EGRESS_TIMEOUT_MS)
  for (let hop = 1; hop <= EGRESS_MAX_HOPS; hop++) {
    if (hop > 1) dropHopCredentials(headers)
    const check = checkEgressUrl(current)
    if (!check.ok) return check
    const response = await fetchImpl(check.url.toString(), {
      ...init,
      method,
      body,
      headers: new Headers(headers),
      redirect: 'manual',
      signal
    })
    if (response.status < 300 || response.status >= 400) return capResponse(response)
    if (hop === EGRESS_MAX_HOPS) return { ok: false, code: 'redirect', message: 'Too many redirects.' }
    const location = response.headers.get('location')
    if (!location) return { ok: false, code: 'redirect', message: 'Redirects are not followed.' }
    let next: URL
    try {
      next = new URL(location, check.url)
    } catch {
      return { ok: false, code: 'bad-url', message: 'That is not a valid URL.' }
    }
    const nextCheck = checkEgressUrl(next.toString())
    if (!nextCheck.ok) {
      await response.body?.cancel?.()
      return nextCheck
    }
    if (nextCheck.url.origin !== check.url.origin) {
      await response.body?.cancel?.()
      return { ok: false, code: 'redirect', message: 'Redirects are not followed.' }
    }
    if (response.status === 301 || response.status === 302 || response.status === 303) {
      method = 'GET'
      body = undefined
    }
    await response.body?.cancel?.()
    current = nextCheck.url.toString()
  }
  return { ok: false, code: 'redirect', message: 'Too many redirects.' }
}
