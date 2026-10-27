/**
 * proxy-key-shape.ts — what the `cloudflare` secret slot may hold (NEW-2, N1).
 *
 * Only a scoped Worker PROXY key (the value in the Worker's METIS_PROXY_KEYS). A direct Cloudflare account/API
 * token, a global key, a JSON {token,baseUrl} payload or any URL is refused. Shared so the main process, the
 * installer-embedded reader (src/main/embedded-key-shape.ts re-exports this) and the `setApiKey` IPC contract
 * classify identically; scripts/lib/embedded-key-shape.mjs is the build-time parity copy, pinned by a test.
 * Results are content-free — the input is never returned.
 */
const PROXY_KEY_PATTERN = /^[A-Za-z0-9+/_=-]{20,}$/
const CLOUDFLARE_PREFIX = /^cf(ut|at|k)_/i
const GLOBAL_KEY_HEX37 = /^[0-9a-f]{37}$/i
const LEGACY_TOKEN_40 = /^[A-Za-z0-9_-]{40}$/

export type ProxyKeyVerdict = { ok: true } | { ok: false; code: string }

/** True when `v` parses as a URL whose host is cloudflare.com or any subdomain (trailing dot tolerated). */
export function isCloudflareControlPlaneUrl(v: string): boolean {
  if (v === '') return false
  try {
    const host = new URL(v).hostname.toLowerCase().replace(/\.+$/, '')
    return host === 'cloudflare.com' || host.endsWith('.cloudflare.com')
  } catch {
    return false
  }
}

export function classifyProxyKey(value: unknown): ProxyKeyVerdict {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { ok: false, code: 'empty' }
  if (raw.startsWith('{') || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return { ok: false, code: 'json-or-url-shaped' }
  if (CLOUDFLARE_PREFIX.test(raw) || GLOBAL_KEY_HEX37.test(raw) || LEGACY_TOKEN_40.test(raw)) {
    return { ok: false, code: 'cloudflare-token-shaped' }
  }
  if (!PROXY_KEY_PATTERN.test(raw)) return { ok: false, code: 'not-a-proxy-key-shape' }
  return { ok: true }
}
