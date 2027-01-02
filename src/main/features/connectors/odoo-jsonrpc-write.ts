/**
 * Odoo CRM write over JSON-RPC (`POST {server}/jsonrpc`).
 *
 * Used when an Odoo connection was configured with Server URL + Database + Login + API key
 * (JSON-RPC mode). When Odoo is connected via an MCP server URL (`https://.../mcp`), the
 * standard MCP transport runs instead. HTTPS only, pinned DNS, never logs the API key.
 */
import type { McpConnection } from '@shared/mcp-connections'
import type { McpPushResult } from '../../mcp/mcpClient'
import {
  ODOO_AUTHENTICATE_TIMEOUT_MS,
  odooAuthenticate,
  odooJsonRpcUrl,
  type OdooAuthenticateDeps
} from './odoo-jsonrpc-authenticate'
import { createOdooPinnedFetch } from './odoo-pinned-fetch'

export const ODOO_JSONRPC_WRITE_TOOLS = ['odoo_log_meeting_note', 'odoo_create_crm_lead'] as const
export type OdooJsonRpcWriteTool = (typeof ODOO_JSONRPC_WRITE_TOOLS)[number]

const FIXED = 'Could not send to Odoo. Try again.'

function safe(message: string, key: string): string {
  const cleaned = key.trim()
  if (!message.trim() || (cleaned.length >= 4 && message.includes(cleaned))) return FIXED
  return message
}

async function rpcCall(
  url: string,
  fetchImpl: OdooAuthenticateDeps['fetch'],
  args: {
    database: string
    uid: number
    key: string
    model: string
    method: string
    params: unknown[]
    kwargs?: Record<string, unknown>
  }
): Promise<{ ok: true; result: unknown } | { ok: false; error: string; toolRefused?: true }> {
  const callArgs: unknown[] = [args.database, args.uid, args.key, args.model, args.method, args.params]
  if (args.kwargs) callArgs.push(args.kwargs)
  const payload = {
    jsonrpc: '2.0',
    method: 'call',
    id: 3,
    params: {
      service: 'object',
      method: 'execute_kw',
      args: callArgs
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
      return { ok: false, error: safe(`Odoo responded with status ${res.status}.`, args.key) }
    }
    let parsed: unknown
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      return { ok: false, error: 'Odoo did not return JSON.' }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Odoo did not return a JSON-RPC object.' }
    }
    const reply = parsed as { error?: unknown; result?: unknown }
    if (reply.error != null) return { ok: false, error: 'Odoo rejected the write request.', toolRefused: true }
    return { ok: true, result: reply.result }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, error: 'Timed out after 10 seconds.' }
    }
    return { ok: false, error: 'Network error reaching Odoo.' }
  } finally {
    clearTimeout(timer)
  }
}

export interface OdooWriteDeps {
  fetch: OdooAuthenticateDeps['fetch']
  apiKey: string
}

/**
 * Push a meeting recap or note to Odoo CRM over JSON-RPC:
 * - `odoo_log_meeting_note`: posts an internal note via `message_post` on the one `crm.lead` named
 *   exactly like the meeting; creates a `crm.lead` entry when none or several are.
 * - `odoo_create_crm_lead`: creates a new `crm.lead` record with title and recap summary.
 */
export async function writeOdooMeeting(
  conn: Pick<McpConnection, 'endpointUrl' | 'odooDatabase' | 'odooLogin'>,
  toolName: string,
  rawArgs: Record<string, unknown>,
  deps: OdooWriteDeps
): Promise<McpPushResult> {
  const key = deps.apiKey.trim()
  const database = conn.odooDatabase?.trim() ?? ''
  const login = conn.odooLogin?.trim() ?? ''
  const rpcUrl = odooJsonRpcUrl(conn.endpointUrl)
  if (!rpcUrl || !database || !login || !key) {
    return { ok: false, error: 'Odoo is missing its server URL, database, login, or API key.' }
  }
  const title =
    String(rawArgs.title ?? 'Meeting recap')
      .trim()
      .slice(0, 240) || 'Meeting recap'
  const date = String(rawArgs.date ?? '').trim()
  const summary = String(rawArgs.summary ?? rawArgs.description ?? '').trim()
  const bodyText = [title, date ? `Date: ${date}` : '', '', summary]
    .filter((line, i) => i === 2 || Boolean(line))
    .join('\n')

  const pinned = createOdooPinnedFetch(deps.fetch)
  try {
    const auth = await odooAuthenticate(
      { baseUrl: conn.endpointUrl, database, login, credential: key },
      { fetch: pinned.fetch }
    )
    if (!auth.ok) return { ok: false, error: safe(auth.error.message, key) }

    if (toolName === 'odoo_log_meeting_note') {
      // A stand-in title names no meeting, so it never picks an existing lead.
      if (!/^(meeting recap|untitled meeting)$/i.test(title)) {
        const found = await rpcCall(rpcUrl.toString(), pinned.fetch, {
          database,
          uid: auth.uid,
          key,
          model: 'crm.lead',
          method: 'search_read',
          // =ilike is the whole name, case ignored; its wildcards are escaped. Two rows mean the name is not unique.
          params: [[['name', '=ilike', title.replace(/[%_\\]/g, '\\$&')]]],
          kwargs: { fields: ['name'], limit: 2 }
        })
        const leads =
          found.ok && Array.isArray(found.result) ? (found.result as { id?: unknown; name?: unknown }[]) : []
        const leadId = leads.length === 1 ? leads[0]?.id : null
        if (typeof leadId === 'number') {
          const posted = await rpcCall(rpcUrl.toString(), pinned.fetch, {
            database,
            uid: auth.uid,
            key,
            model: 'crm.lead',
            method: 'message_post',
            params: [[leadId]],
            kwargs: { body: bodyText, message_type: 'comment' }
          })
          if (!posted.ok) return posted
          const name = String(leads[0]?.name ?? title)
          return { ok: true, result: { model: 'crm.lead', id: leadId, name, action: 'message_post' } }
        }
      }
    }

    const created = await rpcCall(rpcUrl.toString(), pinned.fetch, {
      database,
      uid: auth.uid,
      key,
      model: 'crm.lead',
      method: 'create',
      params: [{ name: title, description: bodyText }]
    })
    if (!created.ok) return created
    return { ok: true, result: { model: 'crm.lead', id: created.result, name: title, action: 'create' } }
  } finally {
    await pinned.close()
  }
}
