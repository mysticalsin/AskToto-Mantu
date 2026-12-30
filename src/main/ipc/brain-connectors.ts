/**
 * IPC for Odoo and a manual custom MCP connection. The caller checks the window.
 * Tokens are stored in the keystore and are not written to the audit line.
 */
import { randomBytes } from 'node:crypto'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { BRAIN_CONNECTOR_IPC, redactConnectorToken } from '@shared/brain-connectors'
import type { McpConnection } from '@shared/mcp-connections'
import {
  connectCustomMcp,
  type CustomConnectInput,
  connectOdooAccount,
  isLocalProgramRunning,
  stopLocalProgram
} from '../features/brain-connections/connect'
import type { StdioSpawn } from '../features/custom-mcp'
import { createOdooPinnedFetch, odooAuthenticate } from '../features/connectors'
import { clearMcpApiKey } from '../mcp/mcpSecrets'

const SIGN_IN = 'Sign in with your Mantu account first.'

const LOST_ROW = 'That connection is not saved. Add it again.'
const LOST = 'The local program stopped. Connect again.'

const OdooPayload = z.object({
  baseUrl: z.string().min(1).max(300),
  database: z.string().min(1).max(120),
  login: z.string().min(1).max(120),
  apiKey: z.string().min(1).max(500)
})

const CustomPayload = z.object({
  label: z.string().min(1).max(60),
  endpointUrl: z.string().max(300).default(''),
  apiKey: z.string().max(500).default(''),
  authHeaderName: z.string().max(40).default(''),
  commandArgv: z.array(z.string().max(200)).max(32).default([]),
  commandConfirmed: z.boolean().default(false),
  /** Reconnect a saved local row. Main uses the saved label and argument list, not the payload's. */
  connectionId: z
    .string()
    .regex(/^c-[a-f0-9]{16}$/)
    .optional()
})

type Probe = (
  url: string,
  apiKey: string,
  headers: Record<string, string>,
  label: string
) => Promise<{ ok: boolean; error?: string; tools?: string[] }>

export interface BrainConnectorIpcDeps {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  getSettings: () => { mcpConnections: readonly McpConnection[] }
  setSettings: (patch: { mcpConnections: McpConnection[] }) => void
  setMcpApiKey: (id: string, key: string) => void
  connectMcp: Probe
  auditLog: (event: 'mcp.connected', meta: Record<string, string | number | boolean>) => void
  /** The company's rule against servers of a person's own, or null. */
  ownServersRule: () => Promise<string | null>
  /** Test seams. Production uses the global fetch, the real spawn, and a random id. */
  fetch?: typeof fetch
  spawn?: StdioSpawn
  newId?: () => string
}

async function refusedByCompany(deps: BrainConnectorIpcDeps): Promise<{ ok: false; error: string } | null> {
  const rule = await deps.ownServersRule()
  return rule ? { ok: false, error: `Blocked by your organisation. (rule: ${rule})` } : null
}

export function releaseBrainConnection(connectionId: string): boolean {
  stopLocalProgram(connectionId)
  return clearMcpApiKey(connectionId)
}

/** A local program ended by itself: its row stops saying Connected. Once, for that row only. */
function idleRow(deps: BrainConnectorIpcDeps, id: string): void {
  const rows = deps.getSettings().mcpConnections
  if (!rows.some((row) => row.id === id && row.connected)) return
  deps.setSettings({
    mcpConnections: rows.map((row) => (row.id === id ? { ...row, connected: false, tools: [] } : row))
  })
}

function remember(
  deps: BrainConnectorIpcDeps,
  entry: McpConnection,
  apiKey: string,
  reconnected = false
): { ok: true } | { ok: false; error: string } {
  const current = deps.getSettings().mcpConnections
  const known = current.some((row) => row.id === entry.id)
  // A row that was removed while it connected stays away.
  if (reconnected && !known) return { ok: false, error: LOST_ROW }
  const next = known ? current.map((row) => (row.id === entry.id ? entry : row)) : [...current, entry]
  if (next.length > 10) return { ok: false, error: 'You have reached the maximum number of connections.' }
  if (apiKey.trim()) deps.setMcpApiKey(entry.id, apiKey)
  deps.setSettings({ mcpConnections: next })
  deps.auditLog('mcp.connected', { connectionId: entry.id, tools: entry.tools.length })
  return { ok: true }
}

export function registerBrainConnectorIpc(deps: BrainConnectorIpcDeps): void {
  deps.ipcMain.handle(BRAIN_CONNECTOR_IPC.odooConnect, async (event, payload: unknown) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return { ok: false, error: SIGN_IN }
    const parsed = OdooPayload.safeParse(payload)
    if (!parsed.success) return { ok: false, error: 'Odoo needs a server URL, database, login, and API key.' }
    const pinned = createOdooPinnedFetch(deps.fetch ?? fetch)
    let result: Awaited<ReturnType<typeof connectOdooAccount>>
    try {
      result = await connectOdooAccount(parsed.data, {
        authenticate: odooAuthenticate,
        now: () => Date.now(),
        fetch: pinned.fetch
      })
    } finally {
      await pinned.close()
    }
    if (!result.ok) return result
    try {
      const saved = remember(deps, result.entry, parsed.data.apiKey)
      if (!saved.ok) return saved
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not store the Odoo API key.'
      return { ok: false, error: redactConnectorToken(message, parsed.data.apiKey) }
    }
    return { ok: true as const, tools: result.entry.tools, lastSyncAt: result.entry.lastSyncAt }
  })

  deps.ipcMain.handle(BRAIN_CONNECTOR_IPC.customConnect, async (event, payload: unknown) => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return { ok: false, error: SIGN_IN }
    const parsed = CustomPayload.safeParse(payload)
    if (!parsed.success) return { ok: false, error: 'Enter a name and an https server URL.' }
    const refused = await refusedByCompany(deps)
    if (refused) return refused
    let input: CustomConnectInput = parsed.data
    if (parsed.data.connectionId) {
      const saved = deps.getSettings().mcpConnections.find((row) => row.id === parsed.data.connectionId)
      const argv = saved?.commandArgv ?? []
      if (!saved || saved.kind !== 'custom' || argv.length === 0) return { ok: false, error: LOST_ROW }
      if (isLocalProgramRunning(saved.id)) return { ok: false, error: 'This program is already running.' }
      input = {
        label: saved.label,
        endpointUrl: '',
        apiKey: '',
        authHeaderName: '',
        commandArgv: [...argv],
        commandConfirmed: true,
        reuseId: saved.id
      }
    }
    const result = await connectCustomMcp(input, {
      connect: deps.connectMcp,
      observeHost: async (host) => host,
      now: () => Date.now(),
      newId: deps.newId ?? (() => randomBytes(8).toString('hex')),
      onExit: (id) => idleRow(deps, id),
      ...(deps.spawn ? { spawn: deps.spawn } : {})
    })
    if (!result.ok) return result
    // Connecting takes seconds. A rule that arrived meanwhile counts, and asking for it has stopped the program.
    const refusedMeanwhile = await refusedByCompany(deps)
    if (refusedMeanwhile) return refusedMeanwhile
    const local = (result.entry.commandArgv?.length ?? 0) > 0
    // The row says Connected only while its own program is alive. A save that does not happen
    // stops that program, and no other row's program is touched.
    if (local && !isLocalProgramRunning(result.entry.id)) return { ok: false, error: LOST }
    try {
      const saved = remember(deps, result.entry, input.apiKey, parsed.data.connectionId !== undefined)
      if (!saved.ok) {
        if (local) stopLocalProgram(result.entry.id)
        return saved
      }
    } catch (error) {
      if (local) stopLocalProgram(result.entry.id)
      const message = error instanceof Error ? error.message : 'Could not store the connection.'
      return { ok: false, error: redactConnectorToken(message, input.apiKey) }
    }
    return {
      ok: true as const,
      connections: deps.getSettings().mcpConnections,
      id: result.entry.id,
      endpointUrl: result.entry.endpointUrl,
      tools: result.entry.tools,
      lastSyncAt: result.entry.lastSyncAt
    }
  })
}
