// Request handling for the Métis VibeApps app, kept free of sockets so it can be tested as a pure function.
//
//   GET <base>/                      the Métis landing page
//   GET <base>/healthz               liveness for the container platform
//   GET <base>/auth/desktop/start    desktop sign-in hand-off (docs/design/VIBEAPPS-AUTH.md §4.1)
//
// The VibeApps proxy may or may not strip the /run/<slug>/ prefix before forwarding, so both forms are accepted.

import { createHash, timingSafeEqual } from 'node:crypto'
import { issueSignInTokens } from './tokens.mjs'

const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/
const EMAIL_RE = /^[^@\s]{1,256}@[^@\s]{1,253}$/
const PROXY_HEADER = 'x-metis-proxy-secret'

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin'
}

function text(status, body, extra = {}) {
  return {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
    body
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function sameSecret(presented, expected) {
  if (typeof presented !== 'string' || !expected) return false
  // Compare digests so the comparison is constant-time whatever the presented length.
  const a = createHash('sha256').update(presented).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

function header(headers, name) {
  const value = headers[name]
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined
  return typeof value === 'string' ? value : undefined
}

function stripBase(pathname, basePath) {
  if (basePath !== '/' && (pathname === basePath.slice(0, -1) || pathname.startsWith(basePath))) {
    return `/${pathname.slice(basePath.length)}`
  }
  return pathname
}

/** The signed-in user as VibeApps forwards it, or null when any part is missing or malformed. */
export function forwardedIdentity(headers, domains) {
  const email = header(headers, 'x-forwarded-user-email')?.trim().toLowerCase()
  const id = header(headers, 'x-forwarded-user-id')?.trim()
  const name = header(headers, 'x-forwarded-user-name')?.trim()
  if (!email || !EMAIL_RE.test(email) || !id || id.length > 256) return { ok: false, reason: 'missing' }
  const domain = email.split('@')[1]
  if (!domains.includes(domain)) return { ok: false, reason: 'domain' }
  return { ok: true, identity: { email, id, name: name && name.length <= 256 ? name : email } }
}

// The hand-off never submits by itself. Any web page can open the start URL in a signed-in browser, choosing its own
// state, challenge and loopback port; an automatic post would hand the tokens to whatever listens on that port. A
// person must click, on a page that says which account it signs in and that cannot be framed.
function handOffPage({ port, state, session, enrollment, email }) {
  const action = `http://127.0.0.1:${port}/callback`
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Métis sign-in</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f7f7f5;color:#1d1d1b}
main{max-width:480px;background:#fff;border:1px solid #e3e3de;border-radius:14px;padding:28px}
h1{margin:0 0 12px;font-size:1.4rem}p{margin:0 0 14px}.warn{color:#5f5f5a;font-size:.9rem}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:8px;border:0;background:#2f4fd8;color:#fff;cursor:pointer}
@media (prefers-color-scheme:dark){body{background:#141413;color:#f2f2ee}main{background:#1e1e1c;border-color:#33332f}.warn{color:#a5a59e}button{background:#8ea2ff;color:#141413}}
</style></head>
<body><main>
<h1>Sign in to Métis</h1>
<p>Métis on this computer will be signed in as <strong>${escapeHtml(email)}</strong>.</p>
<p class="warn">Only continue if you just started signing in from the Métis app. If you did not, close this page.</p>
<form method="post" action="${escapeHtml(action)}">
<input type="hidden" name="state" value="${escapeHtml(state)}">
<input type="hidden" name="token" value="${escapeHtml(session)}">
<input type="hidden" name="enrollment" value="${escapeHtml(enrollment)}">
<button type="submit">Continue to Métis</button>
</form>
</main></body></html>`
  return {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${action}; base-uri 'none'; frame-ancestors 'none'`,
      'X-Frame-Options': 'DENY'
    },
    body
  }
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./config.mjs').readConfig>} deps.config
 * @param {() => Promise<object | null>} deps.loadSecrets
 * @param {string} deps.landingHtml
 * @param {() => number} [deps.now] milliseconds
 * @param {() => string} [deps.randomId]
 */
export function createHandler({ config, loadSecrets, landingHtml, now = Date.now, randomId }) {
  return async function handle({ method, url, headers }) {
    let parsed
    try {
      parsed = new URL(url, 'http://app.invalid')
    } catch {
      return text(400, 'Bad request.')
    }
    const path = stripBase(parsed.pathname, config.basePath)

    if (path === '/healthz') return text(200, 'ok')
    if (method !== 'GET' && method !== 'HEAD') return text(405, 'Method not allowed.', { Allow: 'GET, HEAD' })

    if (path === '/' || path === '/index.html') {
      return {
        status: 200,
        headers: {
          ...BASE_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
        },
        body: landingHtml
      }
    }

    if (path !== '/auth/desktop/start') return text(404, 'Not found.')

    const q = parsed.searchParams
    const state = q.get('state') ?? ''
    const challenge = q.get('challenge') ?? ''
    const port = Number(q.get('port'))
    if (!STATE_RE.test(state) || !CHALLENGE_RE.test(challenge) || !Number.isInteger(port) || port < 1024 || port > 65535) {
      return text(400, 'This sign-in link is not valid. Start the sign-in again from Métis.')
    }

    const secrets = await loadSecrets()
    if (!secrets) return text(503, 'Métis sign-in is not available right now. Try again in a minute.', { 'Retry-After': '60' })

    let trust
    if (config.trustMode === 'proxy') {
      if (!sameSecret(header(headers, PROXY_HEADER), secrets.proxySecret)) {
        return text(403, 'Sign in through VibeApps to continue.')
      }
      trust = 'proxy'
    } else {
      trust = 'unverified'
    }

    const who = forwardedIdentity(headers, config.domains)
    if (!who.ok) {
      return who.reason === 'domain'
        ? text(403, 'This account cannot use Métis. Sign in with your company account.')
        : text(401, 'Sign in through VibeApps to continue.')
    }

    const tokens = issueSignInTokens({
      secrets,
      issuer: config.issuer,
      identity: who.identity,
      trust,
      challenge,
      nowSec: Math.floor(now() / 1000),
      ...(randomId ? { randomId } : {})
    })
    return handOffPage({
      port,
      state,
      session: tokens.session,
      enrollment: tokens.enrollment,
      email: who.identity.email
    })
  }
}
