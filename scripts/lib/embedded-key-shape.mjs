// embedded-key-shape.mjs — what the installer may carry (NEW-2, Tony's decision of 27 Oct 2026).
//
// The installer carries ONLY a scoped Worker PROXY key: the value that goes into the Worker's METIS_PROXY_KEYS
// under the label "embedded-default". It NEVER carries a direct Cloudflare account/API token or global key, and
// never a Cloudflare account URL. This is the pure, dependency-free policy used by scripts/embed-cloudflare-key.mjs.
// The runtime reader (src/main/embedded-key-shape.ts) holds a parity copy; embedded-key-shape.test.ts pins both.
//
// Every message and result here is content-free: the input value is never echoed, logged or returned.

const PROXY_KEY_PATTERN = /^[A-Za-z0-9+/_=-]{20,}$/

// Cloudflare's documented credential prefixes (user token, account token, global-key style) ...
const CLOUDFLARE_PREFIX = /^cf(ut|at|k)_/i
// ... the legacy 37-hex Global API Key ...
const GLOBAL_KEY_HEX37 = /^[0-9a-f]{37}$/i
// ... and the legacy 40-character API token. A proxy key of exactly this shape is refused too (generate one with
// `openssl rand -base64 32`, 44 characters): refusing a lookalike is the safe direction.
const LEGACY_TOKEN_40 = /^[A-Za-z0-9_-]{40}$/

/** Inputs that only ever described the retired direct-account embed. Setting any of them refuses the build. */
export const RETIRED_DIRECT_ACCOUNT_ENV = [
  'METIS_CLOUDFLARE_API_TOKEN',
  'METIS_CLOUDFLARE_ACCOUNT_ID',
  'METIS_CLOUDFLARE_BASE_URL'
]

/** @param {unknown} value @returns {{ ok: true } | { ok: false, code: string }} */
export function classifyProxyKey(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return { ok: false, code: 'empty' }
  if (raw.startsWith('{') || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return { ok: false, code: 'json-or-url-shaped' }
  if (CLOUDFLARE_PREFIX.test(raw) || GLOBAL_KEY_HEX37.test(raw) || LEGACY_TOKEN_40.test(raw)) {
    return { ok: false, code: 'cloudflare-token-shaped' }
  }
  if (!PROXY_KEY_PATTERN.test(raw)) return { ok: false, code: 'not-a-proxy-key-shape' }
  return { ok: true }
}

/**
 * Decide what the embed step does for a given environment. Never throws, never returns the rejected value.
 * @param {Record<string, string | undefined>} env
 * @returns {{ action: 'skip' } | { action: 'embed', key: string } | { action: 'refuse', code: string, variable?: string }}
 */
export function planEmbed(env) {
  for (const variable of RETIRED_DIRECT_ACCOUNT_ENV) {
    if ((env[variable] ?? '').trim()) return { action: 'refuse', code: 'retired-direct-account-input', variable }
  }
  const key = (env.METIS_PROXY_KEY ?? '').trim()
  if (!key) return { action: 'skip' }
  const verdict = classifyProxyKey(key)
  if (!verdict.ok) return { action: 'refuse', code: verdict.code, variable: 'METIS_PROXY_KEY' }
  return { action: 'embed', key }
}
