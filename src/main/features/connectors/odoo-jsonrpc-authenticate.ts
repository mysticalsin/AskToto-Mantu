/**
 * Odoo external API `common.authenticate` over JSON-RPC (`POST {server}/jsonrpc`).
 * The numeric uid is the response `result` only. This module never calls the object
 * service and never supplies a model or record id.
 *
 * Documented signature: authenticate(db, login, password, user_agent_env).
 * A blank server URL, database, login, or credential fails closed before any request.
 */

export const ODOO_AUTHENTICATE_TIMEOUT_MS = 10_000

export interface OdooAuthenticateInput {
  baseUrl: string
  database: string
  login: string
  credential: string
}

export interface OdooAuthenticateDeps {
  fetch: typeof fetch
}

export type OdooAuthenticateErrorCode =
  | 'missing-credentials'
  | 'bad-url'
  | 'redirect'
  | 'bad-status'
  | 'bad-body'
  | 'rpc-error'
  | 'rejected'
  | 'network'
  | 'timeout'

export type OdooAuthenticateResult =
  | { ok: true; uid: number }
  | { ok: false; error: { code: OdooAuthenticateErrorCode; message: string } }

const MISSING_MESSAGE = 'Odoo server URL, database, login, and credential are required.'

function blank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

function failure(code: OdooAuthenticateErrorCode, message: string): OdooAuthenticateResult {
  return { ok: false, error: { code, message } }
}

/** Documented endpoint is `{server}/jsonrpc`. A URL that already ends there is left alone. */
export function odooJsonRpcUrl(baseUrl: string): URL | null {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path === '/jsonrpc' || path.endsWith('/jsonrpc') ? path : `${path}/jsonrpc`
  url.search = ''
  url.hash = ''
  return url
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function numericUid(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export async function odooAuthenticate(input: OdooAuthenticateInput, deps: OdooAuthenticateDeps): Promise<OdooAuthenticateResult> {
  if (blank(input.baseUrl) || blank(input.database) || blank(input.login) || blank(input.credential)) {
    return failure('missing-credentials', MISSING_MESSAGE)
  }

  const url = odooJsonRpcUrl(input.baseUrl)
  if (!url) return failure('bad-url', 'Only an https Odoo server URL can be used.')

  const payload = {
    jsonrpc: '2.0',
    method: 'call',
    id: 1,
    params: {
      service: 'common',
      method: 'authenticate',
      args: [input.database, input.login, input.credential, {}]
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ODOO_AUTHENTICATE_TIMEOUT_MS)
  try {
    const res = await deps.fetch(url.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    const text = await res.text()
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      return failure('redirect', 'Redirects are not followed.')
    }
    if (res.status < 200 || res.status >= 300) {
      return failure('bad-status', `The server responded with status ${res.status}.`)
    }

    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      return failure('bad-body', 'The server did not return JSON.')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return failure('bad-body', 'The server did not return a JSON-RPC object.')
    }
    const reply = parsed as { error?: unknown; result?: unknown }
    if (reply.error != null) return failure('rpc-error', 'The server rejected the request.')
    if (reply.result === false) return failure('rejected', 'The server rejected the credential.')
    const uid = numericUid(reply.result)
    if (uid === null) return failure('rejected', 'The server did not return a numeric user id.')
    return { ok: true, uid }
  } catch (error) {
    if (isAbort(error)) return failure('timeout', 'Timed out after 10 seconds.')
    return failure('network', 'Network error reaching the server.')
  } finally {
    clearTimeout(timer)
  }
}
