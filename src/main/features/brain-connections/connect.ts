/**
 * Connect Odoo and a manual custom MCP server. Secrets stay in the keystore.
 * A confirmed local program starts here, once, and is not started on boot or settings load.
 */
import type { McpConnection } from '@shared/mcp-connections'
import {
  customConnectionId,
  isReadOnlyMcpKind,
  mcpEndpointError,
  redactConnectorToken,
  refuseUnpinnedHost,
  validateCustomCommand
} from '@shared/brain-connectors'
import type { StdioSpawn } from '../custom-mcp'
import {
  ODOO_JSONRPC_WRITE_TOOLS,
  type OdooAuthenticateDeps,
  type OdooAuthenticateInput,
  type OdooAuthenticateResult
} from '../connectors'
import { isLocalProgramRunning, onLocalProgramExit, openLocalProgram, stopLocalProgram } from './local-program'

export { isLocalProgramRunning, onLocalProgramExit, stopLocalProgram }

export interface OdooConnectInput {
  baseUrl: string
  database: string
  login: string
  apiKey: string
}

export interface CustomConnectInput {
  label: string
  endpointUrl: string
  apiKey: string
  authHeaderName: string
  commandArgv: string[]
  commandConfirmed: boolean
  /** A saved local row being connected again. Its id is kept, so no second row is made. */
  reuseId?: string
}

type ConnectProbe = (
  url: string,
  apiKey: string,
  headers: Record<string, string>,
  label: string
) => Promise<{ ok: boolean; error?: string; tools?: string[] }>

export interface CustomConnectDeps {
  connect: ConnectProbe
  observeHost: (host: string) => Promise<string>
  now: () => number
  newId: () => string
  spawn?: StdioSpawn
  /** A saved local program that ends by itself. Not called for Disconnect or app exit. */
  onExit?: (id: string) => void
}

const FIXED = 'Could not connect. Try again.'

function safeError(message: string, token: string): string {
  const redacted = redactConnectorToken(message, token)
  if (!redacted.trim() || redacted.includes(token.trim())) return FIXED
  return redacted
}

export async function connectOdooAccount(
  input: OdooConnectInput,
  deps: {
    authenticate: (input: OdooAuthenticateInput, auth: OdooAuthenticateDeps) => Promise<OdooAuthenticateResult>
    now: () => number
    fetch: OdooAuthenticateDeps['fetch']
  }
): Promise<{ ok: true; entry: McpConnection } | { ok: false; error: string }> {
  const endpointError = mcpEndpointError('odoo', input.baseUrl)
  if (endpointError) return { ok: false, error: endpointError }
  if (!input.database.trim() || !input.login.trim() || !input.apiKey.trim()) {
    return { ok: false, error: 'Odoo needs a server URL, database, login, and API key.' }
  }
  let result: OdooAuthenticateResult
  try {
    result = await deps.authenticate(
      {
        baseUrl: input.baseUrl.trim(),
        database: input.database.trim(),
        login: input.login.trim(),
        credential: input.apiKey
      },
      { fetch: deps.fetch }
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : FIXED
    return { ok: false, error: safeError(message, input.apiKey) }
  }
  if (!result.ok) return { ok: false, error: safeError(result.error.message, input.apiKey) }
  const entry: McpConnection = {
    id: 'odoo',
    kind: 'odoo',
    label: 'Odoo',
    endpointUrl: input.baseUrl.trim(),
    connected: true,
    tools: [...ODOO_JSONRPC_WRITE_TOOLS],
    extraHeaders: {},
    odooDatabase: input.database.trim(),
    odooLogin: input.login.trim(),
    lastSyncAt: deps.now()
  }
  return { ok: true, entry }
}

export async function connectCustomMcp(
  input: CustomConnectInput,
  deps: CustomConnectDeps
): Promise<{ ok: true; entry: McpConnection } | { ok: false; error: string }> {
  const label = input.label.trim()
  if (!label || label.length > 60) return { ok: false, error: 'Give this connection a name.' }
  if (input.commandArgv.length > 0) {
    const command = validateCustomCommand(input.commandArgv, input.commandConfirmed)
    if (!command.ok) return { ok: false, error: command.message }
    const id = input.reuseId ? customConnectionId(input.reuseId.replace(/^c-/, '')) : customConnectionId(deps.newId())
    if (!id || !isReadOnlyMcpKind('custom')) return { ok: false, error: 'Could not save the connection. Try again.' }
    const opened = await openLocalProgram(id, input.commandArgv, deps.spawn, deps.onExit)
    if (!opened.ok) return { ok: false, error: safeError(opened.error, input.apiKey) }
    const entry: McpConnection = {
      id,
      kind: 'custom',
      label,
      endpointUrl: '',
      connected: true,
      tools: opened.tools,
      extraHeaders: {},
      commandArgv: [...input.commandArgv],
      lastSyncAt: deps.now()
    }
    if (input.apiKey && JSON.stringify(entry).includes(input.apiKey)) {
      stopLocalProgram(id)
      return { ok: false, error: FIXED }
    }
    return { ok: true, entry }
  }
  const urlError = mcpEndpointError('custom', input.endpointUrl)
  if (urlError) return { ok: false, error: urlError }
  let url: URL
  try {
    url = new URL(input.endpointUrl.trim())
  } catch {
    return { ok: false, error: 'Enter an https server URL.' }
  }
  const observed = await deps.observeHost(url.hostname)
  const pinError = refuseUnpinnedHost(url.hostname, observed)
  if (pinError) return { ok: false, error: pinError }
  const id = customConnectionId(deps.newId())
  if (!id || !isReadOnlyMcpKind('custom')) return { ok: false, error: 'Could not save the connection. Try again.' }
  const headerName = input.authHeaderName.trim()
  if (headerName && !/^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(headerName)) {
    return { ok: false, error: 'The auth header name is not valid.' }
  }
  const headers: Record<string, string> = {}
  if (headerName && input.apiKey.trim()) headers[headerName] = input.apiKey
  let probed: { ok: boolean; error?: string; tools?: string[] }
  try {
    probed = await deps.connect(url.toString(), input.apiKey, headers, label)
  } catch (error) {
    const message = error instanceof Error ? error.message : FIXED
    return { ok: false, error: safeError(message, input.apiKey) }
  }
  if (!probed.ok) return { ok: false, error: safeError(probed.error || FIXED, input.apiKey) }
  const entry: McpConnection = {
    id,
    kind: 'custom',
    label,
    endpointUrl: url.toString(),
    connected: true,
    tools: (probed.tools ?? []).filter((tool) => typeof tool === 'string'),
    extraHeaders: {},
    ...(headerName ? { authHeaderName: headerName } : {}),
    lastSyncAt: deps.now()
  }
  if (input.apiKey && JSON.stringify(entry).includes(input.apiKey)) {
    return { ok: false, error: FIXED }
  }
  return { ok: true, entry }
}
