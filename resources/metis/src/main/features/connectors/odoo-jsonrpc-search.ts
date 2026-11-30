/**
 * Coach read of a saved Odoo connection. Re-authenticates, then search_read on
 * res.partner and crm.lead. HTTPS only. The API key is never logged or returned.
 */
import type { McpConnection } from '@shared/mcp-connections'
import {
  ODOO_AUTHENTICATE_TIMEOUT_MS,
  odooAuthenticate,
  odooJsonRpcUrl,
  type OdooAuthenticateDeps
} from './odoo-jsonrpc-authenticate'
import { createOdooPinnedFetch } from './odoo-pinned-fetch'

const FIXED = 'Could not connect. Try again.'
const MODELS = ['res.partner', 'crm.lead'] as const

export interface OdooCoachDeps {
  fetch: OdooAuthenticateDeps['fetch']
  apiKey: string
}

export type OdooCoachResult = { ok: true; texts: string[] } | { ok: false; error: string }

function safe(message: string, key: string): string {
  const cleaned = key.trim()
  if (!message.trim() || (cleaned.length >= 4 && message.includes(cleaned))) return FIXED
  return message
}

function termOf(query: string): string {
  return query.replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

function namesOf(result: unknown, key: string): string[] {
  if (!Array.isArray(result)) return []
  const names: string[] = []
  for (const row of result) {
    if (!row || typeof row !== 'object') continue
    const name = (row as { name?: unknown }).name
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (!trimmed || (key.trim().length >= 4 && trimmed.includes(key.trim()))) continue
    names.push(trimmed)
  }
  return names
}

async function searchRead(
  url: string,
  fetchImpl: OdooAuthenticateDeps['fetch'],
  args: { database: string; uid: number; key: string; model: string; term: string }
): Promise<{ ok: true; names: string[] } | { ok: false; error: string }> {
  const payload = {
    jsonrpc: '2.0',
    method: 'call',
    id: 2,
    params: {
      service: 'object',
      method: 'execute_kw',
      args: [
        args.database,
        args.uid,
        args.key,
        args.model,
        'search_read',
        [[['name', 'ilike', args.term]]],
        { fields: ['name'], limit: 5 }
      ]
    }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ODOO_AUTHENTICATE_TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    const text = await res.text()
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) {
      return { ok: false, error: 'Redirects are not followed.' }
    }
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: safe(`The server responded with status ${res.status}.`, args.key) }
    }
    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      return { ok: false, error: 'The server did not return JSON.' }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'The server did not return a JSON-RPC object.' }
    }
    const reply = parsed as { error?: unknown; result?: unknown }
    if (reply.error != null) return { ok: false, error: 'The server rejected the request.' }
    if (!Array.isArray(reply.result)) return { ok: false, error: 'The server rejected the request.' }
    return { ok: true, names: namesOf(reply.result, args.key) }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: 'Timed out after 10 seconds.' }
    }
    return { ok: false, error: 'Network error reaching the server.' }
  } finally {
    clearTimeout(timer)
  }
}

export async function readOdooCoach(
  conn: Pick<McpConnection, 'endpointUrl' | 'odooDatabase' | 'odooLogin'>,
  query: string,
  deps: OdooCoachDeps
): Promise<OdooCoachResult> {
  const term = termOf(query)
  const key = deps.apiKey.trim()
  const database = conn.odooDatabase?.trim() ?? ''
  const login = conn.odooLogin?.trim() ?? ''
  if (!term) return { ok: true, texts: [] }
  if (!key || !database || !login) return { ok: false, error: 'Odoo needs a saved API key.' }
  const url = odooJsonRpcUrl(conn.endpointUrl)
  if (!url) return { ok: false, error: 'Only an https Odoo server URL can be used.' }

  let pinned: ReturnType<typeof createOdooPinnedFetch>
  try {
    pinned = createOdooPinnedFetch(deps.fetch)
  } catch (error) {
    const message = error instanceof Error ? error.message : FIXED
    return { ok: false, error: safe(message, key) }
  }
  try {
    let auth: Awaited<ReturnType<typeof odooAuthenticate>>
    try {
      auth = await odooAuthenticate(
        { baseUrl: conn.endpointUrl, database, login, credential: key },
        { fetch: pinned.fetch }
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : FIXED
      return { ok: false, error: safe(message, key) }
    }
    if (!auth.ok) return { ok: false, error: safe(auth.error.message, key) }

    const names: string[] = []
    let failure = ''
    for (const model of MODELS) {
      const read = await searchRead(url.toString(), pinned.fetch, {
        database,
        uid: auth.uid,
        key,
        model,
        term
      })
      if (!read.ok) {
        failure = safe(read.error, key)
        continue
      }
      for (const name of read.names) if (!names.includes(name)) names.push(name)
    }
    if (names.length > 0) return { ok: true, texts: [names.join('\n')] }
    if (failure) return { ok: false, error: failure }
    return { ok: true, texts: [] }
  } finally {
    await pinned.close()
  }
}
