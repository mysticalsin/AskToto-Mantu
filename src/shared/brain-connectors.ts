/**
 * Data connections that live in Settings, Brain. Tokens stay out of logs.
 * A local program is an argument list the owner confirms. This module never starts one.
 */
import { redactSecrets } from './redact'

export const HUBSPOT_MCP_ENDPOINT = 'https://mcp.hubspot.com/mcp'

export const BRAIN_CONNECTOR_IPC = {
  odooConnect: 'brain:odooConnect',
  customConnect: 'brain:customConnect'
} as const

export const READ_ONLY_MCP_KINDS = ['hubspot', 'spotlight-ref', 'custom'] as const
export type ReadOnlyMcpKind = (typeof READ_ONLY_MCP_KINDS)[number]

const SHELLS = new Set(['sh', 'bash', 'zsh', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'])

/** A server on this computer, the one place a key may go over plain http. */
const THIS_COMPUTER = /^(localhost|\[::1\]|127(\.\d+){3})$/

/**
 * A key never leaves this computer unencrypted: https, with no password in the URL. BidStack (and an address the
 * Operator delivers, which is held to the same rule) may stay on an http endpoint of this computer.
 */
export function mcpEndpointError(kind: string, raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return 'Enter an https server URL.'
  }
  if (url.protocol !== 'https:') {
    if (kind !== 'bidstack') return 'Only an https server URL can be used.'
    if (url.protocol !== 'http:' || !THIS_COMPUTER.test(url.hostname)) {
      return 'Use an https server address. Plain http works only for a server on this computer.'
    }
  }
  if (url.username || url.password) return 'The server URL cannot contain a password.'
  if (!url.hostname) return 'Enter an https server URL.'
  return null
}

/** Drop a pasted token from a sentence, then the shared secret scan. */
export function redactConnectorToken(text: string, token: string): string {
  const cleaned = token.trim()
  const stripped = cleaned.length >= 4 ? text.split(cleaned).join('[redacted]') : text
  return redactSecrets(stripped)
}

/**
 * The host the owner typed is the pin. A different host means the name moved under us.
 * DNS pinning for the live call stays in the MCP client.
 */
export function refuseUnpinnedHost(pinnedHost: string, observedHost: string): string | null {
  const pin = pinnedHost.trim().toLowerCase().replace(/\.$/, '')
  const next = observedHost.trim().toLowerCase().replace(/\.$/, '')
  if (!pin || !next || pin !== next) return 'The server host changed during connect. Nothing was sent.'
  return null
}

const READ_TOOL = /^(?:search|query|q|text)$|(?:^|_)search(?:_|$)/i

/** Odoo is read over JSON-RPC. Every other connection needs a real read tool. */
export function connectionFeedsCoach(conn: { kind: string; tools: readonly string[] }): boolean {
  if (conn.kind === 'odoo') return true
  return pickReadTool(conn.tools) !== null
}

/** The one read tool the coach may call. Anything else is not a coach lookup. */
export function pickReadTool(tools: readonly string[]): string | null {
  for (const tool of tools) {
    if (READ_TOOL.test(tool)) return tool
  }
  return null
}

/** The tool an action proposal names: one that records something. A read or a removal is never proposed. */
export function pickActionTool(tools: readonly string[]): string | null {
  const records = /note|recap|meeting|log|comment|push|create/i
  const never = /search|get|list|read|fetch|delete|remove/i
  return tools.find((tool) => records.test(tool) && !never.test(tool)) ?? null
}

export function customConnectionId(hex: string): string | null {
  const id = `c-${hex.trim().toLowerCase()}`
  return /^c-[a-f0-9]{16}$/.test(id) ? id : null
}

export function validateCustomCommand(
  argv: readonly string[],
  confirmed: boolean
): { ok: true } | { ok: false; message: string } {
  if (!confirmed) return { ok: false, message: 'Confirm the advanced local program before it can be saved.' }
  if (argv.length < 1 || argv.length > 32) {
    return { ok: false, message: 'A local program needs one command and a short argument list.' }
  }
  const base = argv[0]?.replace(/^.*[/\\]/, '').toLowerCase() ?? ''
  if (SHELLS.has(base)) return { ok: false, message: 'A local program cannot be a shell.' }
  const unsafe = argv.some(
    (arg) => arg === '-c' || arg === '/c' || arg.includes('\0') || /[\r\n]/.test(arg) || arg.length > 200
  )
  if (unsafe) return { ok: false, message: 'A local program is an argument list, not a shell command.' }
  return { ok: true }
}

export function isReadOnlyMcpKind(kind: string): boolean {
  return (READ_ONLY_MCP_KINDS as readonly string[]).includes(kind)
}

/** Drop Plane and ClickUp settings. Other keys, including a Polo connection, stay. */
export function withoutRetiredPlaneClickup(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw }
  delete next.clickupClientId
  delete next.planeClientId
  if (!Array.isArray(next.mcpConnections)) return next
  next.mcpConnections = next.mcpConnections.filter((row) => {
    if (!row || typeof row !== 'object') return true
    const id = (row as { id?: unknown }).id
    const kind = (row as { kind?: unknown }).kind
    return id !== 'clickup' && id !== 'plane' && kind !== 'clickup' && kind !== 'plane'
  })
  return next
}

export function lastSyncLabel(at: number | undefined): string {
  if (!at) return 'Not synced yet'
  const iso = new Date(at).toISOString()
  return `Last sync ${iso.slice(0, 16).replace('T', ' ')} UTC`
}
