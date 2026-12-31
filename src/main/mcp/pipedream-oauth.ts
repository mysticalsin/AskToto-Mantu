/**
 * Pipedream MCP 1-click plug-and-play OAuth 2.1 + PKCE + Dynamic Client Registration (DCR)
 * and per-app account linking.
 *
 * Protocol verified live against https://mcp.pipedream.net/.well-known/oauth-authorization-server:
 *   - Issuer: https://mcp.pipedream.com
 *   - Registration: POST https://mcp.pipedream.com/api/oauth/register (public client, auth method "none")
 *   - Authorization: https://mcp.pipedream.com/api/oauth/authorize (PKCE S256)
 *   - Token / Refresh: POST https://mcp.pipedream.com/api/oauth/token
 *   - End-user MCP Server: https://mcp.pipedream.net/v2
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isNetworkFailure } from '@shared/bundle-response'
import { app, net } from 'electron'
import { appFetch } from '../net/app-request'
import { mcpEndpointError, redactConnectorToken } from '@shared/brain-connectors'
import {
  PIPEDREAM_MAX_APPS,
  PIPEDREAM_OAUTH_MCP_ENDPOINT,
  buildPipedreamExtraHeaders,
  isTrustedPipedreamUrl,
  normalizePipedreamAppSlug,
  pipedreamAppAccountUrl,
  prioritizePipedreamTools
} from '@shared/pipedream-apps'
import { mainLog } from '../logger'
import { withMcpClient } from './mcpClient'
import { getMcpApiKey, setMcpApiKey } from './mcpSecrets'

export const PIPEDREAM_OAUTH_ISSUER = 'https://mcp.pipedream.com'
export const PIPEDREAM_OAUTH_REGISTER_URL = 'https://mcp.pipedream.com/api/oauth/register'
export const PIPEDREAM_OAUTH_AUTHORIZE_URL = 'https://mcp.pipedream.com/api/oauth/authorize'
export const PIPEDREAM_OAUTH_TOKEN_URL = 'https://mcp.pipedream.com/api/oauth/token'
export const PIPEDREAM_OAUTH_SCOPE = 'openid profile email offline_access mcp'

const OAUTH_TIMEOUT_MS = 180_000
const HTTP_TIMEOUT_MS = 20_000
const MCP_PROBE_TIMEOUT_MS = 15_000
const REFRESH_BUFFER_MS = 60_000
const DEFAULT_EXPIRES_IN_SEC = 3600

const PIPEDREAM_CONNECT_URL_RE =
  /https:\/\/(?:pipedream\.com\/_static\/connect\.html[^\s"'<>)]*|mcp\.pipedream\.com[^\s"'<>)]*)/gi

export interface PipedreamOAuthCredential {
  readonly kind: 'oauth'
  readonly accessToken: string
  readonly refreshToken?: string
  readonly clientId: string
  readonly expiresAt: number
}

export type ParsedPipedreamCredential =
  | { readonly kind: 'oauth'; readonly cred: PipedreamOAuthCredential }
  | { readonly kind: 'bearer'; readonly token: string }

export interface PipedreamMcpProbeResult {
  readonly ok: boolean
  readonly tools?: string[]
  readonly connectUrl?: string
  readonly unauthorized?: boolean
  readonly error?: string
}

export interface PipedreamPlugAndPlayOptions {
  readonly appSlug: string
  readonly existingApps?: readonly string[]
  readonly existingEndpointUrl?: string
  readonly existingExtraHeaders?: Record<string, string>
  readonly openExternal: (url: string) => Promise<void>
  readonly fetchImpl?: typeof fetch
  readonly readSecret?: () => string
  readonly writeSecret?: (value: string) => void
  readonly probeMcp?: (
    endpointUrl: string,
    bearerToken: string,
    extraHeaders: Record<string, string>,
    label: string
  ) => Promise<PipedreamMcpProbeResult>
  readonly now?: () => number
  readonly timeoutMs?: number
}

export type PipedreamPlugAndPlayResult =
  | {
      readonly ok: true
      readonly appSlug: string
      readonly apps: string[]
      readonly endpointUrl: string
      readonly extraHeaders: Record<string, string>
      readonly tools: string[]
      readonly openedUrl?: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

interface ActiveAttempt {
  cancel(): void
}

let activeAttempt: ActiveAttempt | null = null

/** Cancel any in-flight Pipedream loopback OAuth sign-in cleanly. */
export function cancelActivePipedreamOAuth(): void {
  const current = activeAttempt
  activeAttempt = null
  current?.cancel()
}

/** Generate RFC 7636 PKCE S256 verifier/challenge and CSRF state nonce. */
export function generatePkcePair(): { codeVerifier: string; codeChallenge: string; state: string } {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  const state = randomBytes(24).toString('base64url')
  return { codeVerifier, codeChallenge, state }
}

/** Constant-time string comparison for OAuth CSRF state validation. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/** Parse a stored Pipedream secret (either JSON OAuth bundle or legacy manual bearer token). */
export function parsePipedreamCredential(raw: string): ParsedPipedreamCredential | null {
  const trimmed = (raw || '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<PipedreamOAuthCredential> | null
      if (
        parsed &&
        parsed.kind === 'oauth' &&
        typeof parsed.accessToken === 'string' &&
        parsed.accessToken.trim().length > 0 &&
        typeof parsed.clientId === 'string' &&
        parsed.clientId.trim().length > 0 &&
        typeof parsed.expiresAt === 'number' &&
        Number.isFinite(parsed.expiresAt)
      ) {
        return {
          kind: 'oauth',
          cred: {
            kind: 'oauth',
            accessToken: parsed.accessToken.trim(),
            ...(typeof parsed.refreshToken === 'string' && parsed.refreshToken.trim()
              ? { refreshToken: parsed.refreshToken.trim() }
              : {}),
            clientId: parsed.clientId.trim(),
            expiresAt: parsed.expiresAt
          }
        }
      }
    } catch {
      // Fall through to plain bearer string if a manually pasted token happened to begin with '{'.
    }
  }
  return { kind: 'bearer', token: trimmed }
}

export function serializePipedreamOAuthCredential(cred: PipedreamOAuthCredential): string {
  return JSON.stringify(cred)
}

function defaultFetchImpl(): typeof fetch {
  try {
    if (typeof app?.isReady === 'function' && app.isReady() && typeof net?.fetch === 'function') {
      return (input, init) => appFetch(input as Parameters<typeof appFetch>[0], init as Parameters<typeof appFetch>[1])
    }
  } catch {
    // Unit tests without a booted Electron app fall back to global fetch.
  }
  return globalThis.fetch
}

/** Extract the first trusted Pipedream Connect or Portal URL embedded in MCP tool metadata or text. */
export function extractPipedreamConnectUrl(value: unknown): string | null {
  const text = typeof value === 'string' ? value : safeStringify(value)
  if (!text) return null
  PIPEDREAM_CONNECT_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null = PIPEDREAM_CONNECT_URL_RE.exec(text)
  while (match) {
    const candidate = match[0].replace(/[.,;!?]+$/, '')
    if (isTrustedPipedreamUrl(candidate)) return candidate
    match = PIPEDREAM_CONNECT_URL_RE.exec(text)
  }
  return null
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

interface TokenEndpointResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

async function refreshPipedreamOAuthToken(
  cred: PipedreamOAuthCredential,
  fetchImpl: typeof fetch,
  now: () => number
): Promise<PipedreamOAuthCredential | null> {
  if (!cred.refreshToken) return null
  try {
    const res = await fetchImpl(PIPEDREAM_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: cred.refreshToken,
        client_id: cred.clientId
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const data = (await res.json()) as TokenEndpointResponse
    const accessToken = typeof data.access_token === 'string' ? data.access_token.trim() : ''
    if (!accessToken) return null
    const expiresInSec =
      typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
        ? data.expires_in
        : DEFAULT_EXPIRES_IN_SEC
    const nextRefresh =
      typeof data.refresh_token === 'string' && data.refresh_token.trim()
        ? data.refresh_token.trim()
        : cred.refreshToken
    return {
      kind: 'oauth',
      accessToken,
      ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
      clientId: cred.clientId,
      expiresAt: now() + expiresInSec * 1000
    }
  } catch (err) {
    mainLog.warn('[mcp:pipedream] OAuth token refresh failed', err instanceof Error ? err.message : String(err))
    return null
  }
}

/**
 * Resolve a clean bearer access token for Pipedream MCP.
 * Supports both legacy/manual plain bearer keys and encrypted OAuth JSON bundles, refreshing
 * automatically when within 60 seconds of expiry.
 */
export async function resolvePipedreamBearerToken(
  deps: {
    readonly readSecret?: () => string
    readonly writeSecret?: (value: string) => void
    readonly fetchImpl?: typeof fetch
    readonly now?: () => number
  } = {}
): Promise<string> {
  const readSecret = deps.readSecret ?? (() => getMcpApiKey('pipedream'))
  const writeSecret = deps.writeSecret ?? ((value: string) => setMcpApiKey('pipedream', value))
  const fetchImpl = deps.fetchImpl ?? defaultFetchImpl()
  const now = deps.now ?? (() => Date.now())

  const parsed = parsePipedreamCredential(readSecret())
  if (!parsed) return ''
  if (parsed.kind === 'bearer') return parsed.token

  const { cred } = parsed
  if (cred.expiresAt > now() + REFRESH_BUFFER_MS) {
    return cred.accessToken
  }
  const refreshed = await refreshPipedreamOAuthToken(cred, fetchImpl, now)
  if (refreshed) {
    try {
      writeSecret(serializePipedreamOAuthCredential(refreshed))
    } catch (err) {
      mainLog.warn(
        '[mcp:pipedream] could not persist refreshed OAuth token',
        err instanceof Error ? err.message : String(err)
      )
    }
    return refreshed.accessToken
  }
  return cred.expiresAt > now() ? cred.accessToken : ''
}

function callbackHtmlPage(title: string, body: string, autoClose: boolean): string {
  const closeScript = autoClose ? '<script>setTimeout(function(){window.close()},1200)</script>' : ''
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: Canvas;
      color: CanvasText;
    }
    main {
      max-width: 420px;
      padding: 28px 32px;
      border-radius: 14px;
      border: 1px solid color-mix(in srgb, CanvasText 16%, transparent);
      background: color-mix(in srgb, Canvas 92%, CanvasText 8%);
      text-align: center;
    }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0; font-size: 13px; opacity: 0.8; line-height: 1.5; }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>${body}</p>
  </main>
  ${closeScript}
</body>
</html>`
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(html)
}

function startLoopbackServer(
  expectedState: string,
  timeoutMs: number
): Promise<{
  port: number
  redirectUri: string
  waitForCode: Promise<{ ok: true; code: string } | { ok: false; error: string }>
  close(): void
}> {
  return new Promise((resolveStart, rejectStart) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let resolveCode!: (result: { ok: true; code: string } | { ok: false; error: string }) => void

    const waitForCode = new Promise<{ ok: true; code: string } | { ok: false; error: string }>((resolve) => {
      resolveCode = resolve
    })

    const finish = (result: { ok: true; code: string } | { ok: false; error: string }): void => {
      if (settled) return
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      resolveCode(result)
      closeServer()
    }

    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not found')
        return
      }
      const errParam = url.searchParams.get('error')
      if (errParam) {
        sendHtml(
          res,
          400,
          callbackHtmlPage('Pipedream sign-in cancelled', 'You can close this tab and try again from Métis.', false)
        )
        finish({ ok: false, error: 'Sign-in was cancelled or denied in Pipedream.' })
        return
      }
      const returnedState = url.searchParams.get('state') || ''
      if (!constantTimeEqual(returnedState, expectedState)) {
        sendHtml(
          res,
          400,
          callbackHtmlPage(
            'Could not verify sign-in',
            'State verification failed. Return to Métis and try again.',
            false
          )
        )
        finish({ ok: false, error: 'Sign-in could not be verified (state mismatch). Try again.' })
        return
      }
      const code = (url.searchParams.get('code') || '').trim()
      if (!code) {
        sendHtml(
          res,
          400,
          callbackHtmlPage('Missing authorization code', 'Return to Métis and try connecting again.', false)
        )
        finish({ ok: false, error: 'Pipedream did not return an authorization code. Try again.' })
        return
      }
      sendHtml(
        res,
        200,
        callbackHtmlPage('Connected to Métis', 'Account connected to Métis. You can return to Métis now.', true)
      )
      finish({ ok: true, code })
    })

    const closeServer = (): void => {
      try {
        server.closeAllConnections?.()
        server.close()
      } catch {
        // Best-effort cleanup.
      }
    }

    server.once('error', (err) => {
      if (!settled) rejectStart(err)
    })

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo | null
      if (!addr || typeof addr.port !== 'number') {
        closeServer()
        rejectStart(new Error('Could not bind local OAuth callback port.'))
        return
      }
      timer = setTimeout(() => {
        finish({ ok: false, error: 'Pipedream sign-in timed out. Click the app again to retry.' })
      }, timeoutMs)

      resolveStart({
        port: addr.port,
        redirectUri: `http://127.0.0.1:${addr.port}/callback`,
        waitForCode,
        close: () => finish({ ok: false, error: 'Pipedream sign-in was cancelled.' })
      })
    })
  })
}

/** Run full OAuth 2.1 + PKCE + Dynamic Client Registration against Pipedream MCP. */
export async function runPipedreamOAuthPkce(options: {
  readonly appSlug: string
  readonly openExternal: (url: string) => Promise<void>
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly timeoutMs?: number
}): Promise<{ ok: true; credential: PipedreamOAuthCredential; authorizeUrl: string } | { ok: false; error: string }> {
  const fetchImpl = options.fetchImpl ?? defaultFetchImpl()
  const now = options.now ?? (() => Date.now())
  const timeoutMs = options.timeoutMs ?? OAUTH_TIMEOUT_MS
  const { codeVerifier, codeChallenge, state } = generatePkcePair()

  cancelActivePipedreamOAuth()

  let loopback: Awaited<ReturnType<typeof startLoopbackServer>>
  try {
    loopback = await startLoopbackServer(state, timeoutMs)
  } catch {
    return { ok: false, error: 'Could not start local sign-in listener. Try again.' }
  }

  let cancelled = false
  const attempt: ActiveAttempt = {
    cancel: () => {
      cancelled = true
      loopback.close()
    }
  }
  activeAttempt = attempt

  try {
    const regRes = await fetchImpl(PIPEDREAM_OAUTH_REGISTER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Métis',
        redirect_uris: [loopback.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
    })
    if (!regRes.ok) {
      return { ok: false, error: `Could not register Pipedream sign-in client (HTTP ${regRes.status}).` }
    }
    const regData = (await regRes.json()) as { client_id?: unknown }
    const clientId = typeof regData.client_id === 'string' ? regData.client_id.trim() : ''
    if (!clientId) {
      return { ok: false, error: 'Pipedream did not return an OAuth client ID.' }
    }
    if (cancelled || activeAttempt !== attempt) {
      return { ok: false, error: 'Pipedream sign-in was cancelled.' }
    }

    const authorize = new URL(PIPEDREAM_OAUTH_AUTHORIZE_URL)
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('client_id', clientId)
    authorize.searchParams.set('redirect_uri', loopback.redirectUri)
    authorize.searchParams.set('code_challenge', codeChallenge)
    authorize.searchParams.set('code_challenge_method', 'S256')
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('scope', PIPEDREAM_OAUTH_SCOPE)
    authorize.searchParams.set('app', options.appSlug)

    const authorizeUrl = authorize.toString()
    if (!isTrustedPipedreamUrl(authorizeUrl)) {
      return { ok: false, error: 'Refused to open an untrusted Pipedream sign-in URL.' }
    }

    try {
      await options.openExternal(authorizeUrl)
    } catch {
      return { ok: false, error: 'Could not open your browser for Pipedream sign-in.' }
    }

    const callback = await loopback.waitForCode
    if (!callback.ok) return callback
    if (cancelled || activeAttempt !== attempt) {
      return { ok: false, error: 'Pipedream sign-in was cancelled.' }
    }

    const tokenRes = await fetchImpl(PIPEDREAM_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: callback.code,
        redirect_uri: loopback.redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
    })
    if (!tokenRes.ok) {
      return { ok: false, error: `Could not finish Pipedream sign-in (HTTP ${tokenRes.status}).` }
    }
    const tokenData = (await tokenRes.json()) as TokenEndpointResponse
    const accessToken = typeof tokenData.access_token === 'string' ? tokenData.access_token.trim() : ''
    if (!accessToken) {
      return { ok: false, error: 'Pipedream sign-in did not return an access token.' }
    }
    const expiresInSec =
      typeof tokenData.expires_in === 'number' && Number.isFinite(tokenData.expires_in) && tokenData.expires_in > 0
        ? tokenData.expires_in
        : DEFAULT_EXPIRES_IN_SEC
    const refreshToken =
      typeof tokenData.refresh_token === 'string' && tokenData.refresh_token.trim()
        ? tokenData.refresh_token.trim()
        : undefined

    return {
      ok: true,
      authorizeUrl,
      credential: {
        kind: 'oauth',
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
        clientId,
        expiresAt: now() + expiresInSec * 1000
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (isNetworkFailure(msg))
      return { ok: false, error: 'Could not reach Pipedream. Check your connection and try again.' }
    return { ok: false, error: redactConnectorToken(`Pipedream sign-in failed (${msg}).`, codeVerifier) }
  } finally {
    loopback.close()
    if (activeAttempt === attempt) activeAttempt = null
  }
}

async function defaultProbePipedreamMcp(
  endpointUrl: string,
  bearerToken: string,
  extraHeaders: Record<string, string>,
  label: string
): Promise<PipedreamMcpProbeResult> {
  const urlErr = mcpEndpointError('pipedream', endpointUrl)
  if (urlErr) return { ok: false, error: urlErr }
  try {
    const headers = { Authorization: `Bearer ${bearerToken}`, ...extraHeaders }
    const listed = await withMcpClient(endpointUrl, headers, MCP_PROBE_TIMEOUT_MS, (client, opts) =>
      client.listTools(undefined, opts)
    )
    const tools = listed.tools.map((t) => t.name)
    const connectUrl = extractPipedreamConnectUrl(listed.tools) ?? undefined
    return { ok: true, tools, ...(connectUrl ? { connectUrl } : {}) }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const lower = raw.toLowerCase()
    const unauthorized =
      lower.includes('401') || lower.includes('403') || lower.includes('unauthor') || lower.includes('forbidden')
    mainLog.warn(`[mcp:${label}] probe failed`, redactConnectorToken(raw, bearerToken))
    return {
      ok: false,
      unauthorized,
      error: unauthorized
        ? 'Pipedream session expired. Click the app again to reconnect.'
        : 'Could not reach Pipedream MCP. Check your network and try again.'
    }
  }
}

/**
 * 1-click plug-and-play Pipedream app connection:
 * 1. Validates the app slug.
 * 2. Reuses/refreshes an existing Pipedream token, or runs OAuth 2.1 + PKCE + DCR in the browser.
 * 3. Probes Pipedream MCP tools and opens the app account connection link in the browser whenever
 *    the user still needs to link that app account on Pipedream.
 */
export async function connectPipedreamAppPlugAndPlay(
  options: PipedreamPlugAndPlayOptions
): Promise<PipedreamPlugAndPlayResult> {
  const slug = normalizePipedreamAppSlug(options.appSlug)
  if (!slug) {
    return { ok: false, error: 'Choose a valid Pipedream app slug.' }
  }

  const existingApps: string[] = []
  for (const raw of options.existingApps ?? []) {
    const clean = normalizePipedreamAppSlug(raw)
    if (clean && !existingApps.includes(clean)) existingApps.push(clean)
  }
  if (!existingApps.includes(slug) && existingApps.length >= PIPEDREAM_MAX_APPS) {
    return { ok: false, error: `You can connect up to ${PIPEDREAM_MAX_APPS} apps at once.` }
  }

  const fetchImpl = options.fetchImpl ?? defaultFetchImpl()
  const readSecret = options.readSecret ?? (() => getMcpApiKey('pipedream'))
  const writeSecret = options.writeSecret ?? ((value: string) => setMcpApiKey('pipedream', value))
  const probeMcp = options.probeMcp ?? defaultProbePipedreamMcp
  const now = options.now ?? (() => Date.now())

  let bearerToken = await resolvePipedreamBearerToken({ readSecret, writeSecret, fetchImpl, now })
  let didOAuth = false
  let openedUrl: string | undefined

  const performOAuth = async (): Promise<{ ok: true; token: string } | { ok: false; error: string }> => {
    const oauth = await runPipedreamOAuthPkce({
      appSlug: slug,
      openExternal: options.openExternal,
      fetchImpl,
      now,
      timeoutMs: options.timeoutMs
    })
    if (!oauth.ok) return oauth
    try {
      writeSecret(serializePipedreamOAuthCredential(oauth.credential))
    } catch (err) {
      return {
        ok: false,
        error: redactConnectorToken(
          err instanceof Error ? err.message : 'Could not store your Pipedream session.',
          oauth.credential.accessToken
        )
      }
    }
    didOAuth = true
    openedUrl = oauth.authorizeUrl
    return { ok: true, token: oauth.credential.accessToken }
  }

  if (!bearerToken) {
    const auth = await performOAuth()
    if (!auth.ok) return auth
    bearerToken = auth.token
  }

  const nextApps = existingApps.includes(slug) ? existingApps : [...existingApps, slug]
  const baseHeaders = options.existingExtraHeaders ?? {}
  const extraHeaders = buildPipedreamExtraHeaders({
    projectId: baseHeaders['x-pd-project-id'],
    environment: baseHeaders['x-pd-environment'],
    externalUserId: baseHeaders['x-pd-external-user-id'],
    apps: nextApps
  })

  let endpointUrl =
    !didOAuth && options.existingEndpointUrl && mcpEndpointError('pipedream', options.existingEndpointUrl) === null
      ? options.existingEndpointUrl
      : PIPEDREAM_OAUTH_MCP_ENDPOINT

  let probe = await probeMcp(endpointUrl, bearerToken, extraHeaders, 'Pipedream')
  if (!probe.ok && probe.unauthorized && !didOAuth) {
    const reauth = await performOAuth()
    if (!reauth.ok) return reauth
    bearerToken = reauth.token
    endpointUrl = PIPEDREAM_OAUTH_MCP_ENDPOINT
    probe = await probeMcp(endpointUrl, bearerToken, extraHeaders, 'Pipedream')
  }

  if (!probe.ok) {
    return {
      ok: false,
      error: redactConnectorToken(probe.error || 'Could not reach Pipedream MCP. Try again.', bearerToken)
    }
  }

  const tools = probe.tools ?? []
  const hasMatchedTool = prioritizePipedreamTools(tools, [slug]).some((tool) => tool.matched)
  const connectCandidate = probe.connectUrl && isTrustedPipedreamUrl(probe.connectUrl) ? probe.connectUrl : null

  // If the user already had a Pipedream MCP session, opening the Connect link or app account page ensures
  // clicking an app tile always launches the browser to connect that specific app account.
  if (!didOAuth && (connectCandidate !== null || !existingApps.includes(slug) || !hasMatchedTool)) {
    const targetUrl = connectCandidate ?? pipedreamAppAccountUrl(slug)
    try {
      await options.openExternal(targetUrl)
      openedUrl = targetUrl
    } catch {
      return { ok: false, error: 'Could not open your browser to link this app account in Pipedream.' }
    }
  }

  return {
    ok: true,
    appSlug: slug,
    apps: nextApps,
    endpointUrl,
    extraHeaders,
    tools,
    ...(openedUrl ? { openedUrl } : {})
  }
}
