/**
 * Odoo external API over JSON-RPC (`POST {server}/jsonrpc`).
 * Authenticate reads the numeric uid from `result` only. Object calls are built by the hub.
 * A blank server URL, database, login, or credential fails closed before any request.
 */

export const ODOO_AUTHENTICATE_TIMEOUT_MS = 10_000
export const ODOO_RESPONSE_MAX_CHARS = 100_000

export interface OdooAuthenticateInput {
  baseUrl: string
  database: string
  login: string
  credential: string
}

export interface OdooRpcDeps {
  fetch: typeof fetch
  timeoutMs?: number
}

export type OdooAuthenticateDeps = OdooRpcDeps

export type OdooRpcErrorCode =
  | 'missing-credentials'
  | 'bad-url'
  | 'redirect'
  | 'bad-status'
  | 'bad-body'
  | 'rpc-error'
  | 'rejected'
  | 'network'
  | 'timeout'
  | 'too-large'

export type OdooRpcFailure = { ok: false; error: { code: OdooRpcErrorCode; message: string } }

export type OdooAuthenticateResult = { ok: true; uid: number } | OdooRpcFailure

export type OdooRpcResult = { ok: true; result: unknown } | OdooRpcFailure

const MISSING_MESSAGE = 'Odoo server URL, database, login, and credential are required.'

function blank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

function failure(code: OdooRpcErrorCode, message: string): OdooRpcFailure {
  return { ok: false, error: { code, message } }
}

/** `{server}/jsonrpc`. A URL that already ends there is left alone. Query and hash are dropped. */
export function odooJsonRpcUrl(baseUrl: string): URL | null {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const path = url.pathname.replace(/\/+$/, '')
  const already = path === '/jsonrpc' || path.endsWith('/jsonrpc')
  url.pathname = already ? path : `${path}/jsonrpc`
  url.search = ''
  url.hash = ''
  return url
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Read at most `max` bytes. A longer body is cancelled so a huge reply is not buffered. */
async function readCapped(
  res: Response,
  max: number,
  signal: AbortSignal
): Promise<{ ok: true; text: string } | { ok: false; reason: 'too-large' | 'aborted' }> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) return { ok: false, reason: 'too-large' }
  const reader = res.body?.getReader()
  if (!reader) {
    const text = await res.text()
    if (signal.aborted) return { ok: false, reason: 'aborted' }
    return text.length > max ? { ok: false, reason: 'too-large' } : { ok: true, text }
  }
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (!signal.aborted) {
      const step = await reader.read()
      if (step.done) break
      total += step.value.byteLength
      if (total > max) return { ok: false, reason: 'too-large' }
      chunks.push(step.value)
    }
    if (signal.aborted) return { ok: false, reason: 'aborted' }
  } catch (error) {
    if (signal.aborted || isAbort(error)) return { ok: false, reason: 'aborted' }
    throw error
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const text = new TextDecoder().decode(concatBytes(chunks))
  return text.length > max ? { ok: false, reason: 'too-large' } : { ok: true, text }
}

function numericUid(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

export async function odooJsonRpc(
  baseUrl: string,
  params: { service: 'common' | 'object'; method: string; args: unknown[] },
  deps: OdooRpcDeps
): Promise<OdooRpcResult> {
  const url = odooJsonRpcUrl(baseUrl)
  if (!url) return failure('bad-url', 'Only an https Odoo server URL can be used.')

  const payload = { jsonrpc: '2.0', method: 'call', id: 1, params }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? ODOO_AUTHENTICATE_TIMEOUT_MS)
  try {
    const res = await deps.fetch(url.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      return failure('redirect', 'Redirects are not followed.')
    }
    if (res.status < 200 || res.status >= 300) {
      return failure('bad-status', `The server responded with status ${res.status}.`)
    }
    const capped = await readCapped(res, ODOO_RESPONSE_MAX_CHARS, controller.signal)
    if (!capped.ok) {
      if (capped.reason === 'aborted') return failure('timeout', 'Timed out after 10 seconds.')
      return failure('too-large', 'The server response was too large.')
    }
    const text = capped.text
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
    return { ok: true, result: reply.result }
  } catch (error) {
    if (isAbort(error)) return failure('timeout', 'Timed out after 10 seconds.')
    return failure('network', 'Network error reaching the server.')
  } finally {
    clearTimeout(timer)
  }
}

export async function odooAuthenticate(
  input: OdooAuthenticateInput,
  deps: OdooAuthenticateDeps
): Promise<OdooAuthenticateResult> {
  if (blank(input.baseUrl) || blank(input.database) || blank(input.login) || blank(input.credential)) {
    return failure('missing-credentials', MISSING_MESSAGE)
  }
  const rpc = await odooJsonRpc(
    input.baseUrl,
    {
      service: 'common',
      method: 'authenticate',
      args: [input.database.trim(), input.login.trim(), input.credential.trim(), {}]
    },
    deps
  )
  if (!rpc.ok) return rpc
  if (rpc.result === false) return failure('rejected', 'The server rejected the credential.')
  const uid = numericUid(rpc.result)
  if (uid === null) return failure('rejected', 'The server did not return a numeric user id.')
  return { ok: true, uid }
}
