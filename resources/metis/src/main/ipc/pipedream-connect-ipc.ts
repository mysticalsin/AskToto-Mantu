/**
 * IPC handlers for 1-click plug-and-play Pipedream MCP app & account connection.
 * Sender, auth, and outbound rate limits are enforced in main; OAuth credentials stay encrypted
 * in mcpSecrets.ts and never cross IPC or enter audit logs.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import {
  PipedreamConnectAppPayloadSchema,
  PipedreamDisconnectAppPayloadSchema,
  PipedreamOpenAccountPayloadSchema,
  type McpConnection,
  type PipedreamConnectAppResult,
  type PipedreamDisconnectAppResult,
  type PipedreamOpenAccountResult
} from '@shared/mcp-connections'
import {
  buildPipedreamExtraHeaders,
  isTrustedPipedreamUrl,
  normalizePipedreamAppSlug,
  pipedreamAppAccountUrl
} from '@shared/pipedream-apps'
import {
  cancelActivePipedreamOAuth,
  connectPipedreamAppPlugAndPlay,
  type PipedreamPlugAndPlayOptions,
  type PipedreamPlugAndPlayResult
} from '../mcp/pipedream-oauth'

const SIGN_IN = 'Sign in with your Mantu account first.'

export interface PipedreamConnectIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  denyIfLimited: (bucket: 'mcp-outbound') => boolean
  rateLimitMessage: string
  getSettings: () => { mcpConnections: readonly McpConnection[] }
  setSettings: (patch: { mcpConnections: McpConnection[] }) => void
  openExternal: (url: string) => Promise<void>
  auditLog: (
    event: 'mcp.pipedream.app_connected' | 'mcp.pipedream.app_disconnected',
    meta: Record<string, string | number | boolean>
  ) => void
  connectApp?: (options: PipedreamPlugAndPlayOptions) => Promise<PipedreamPlugAndPlayResult>
  cancelConnect?: () => void
  now?: () => number
}

export function registerPipedreamConnectIpc(deps: PipedreamConnectIpcDeps): void {
  const connectApp = deps.connectApp ?? connectPipedreamAppPlugAndPlay
  const cancelConnect = deps.cancelConnect ?? cancelActivePipedreamOAuth
  const now = deps.now ?? (() => Date.now())

  deps.ipcMain.handle(
    IPC.pipedreamConnectApp,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<PipedreamConnectAppResult> => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return { ok: false, error: SIGN_IN }
      if (deps.denyIfLimited('mcp-outbound')) return { ok: false, error: deps.rateLimitMessage }

      const parsed = PipedreamConnectAppPayloadSchema.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, error: parsed.error.issues[0]?.message || 'Choose a valid Pipedream app.' }
      }
      const slug = normalizePipedreamAppSlug(parsed.data.appSlug)
      if (!slug) return { ok: false, error: 'Choose a valid Pipedream app slug.' }

      const currentRows = deps.getSettings().mcpConnections
      const previous = currentRows.find((row) => row.id === 'pipedream')

      const result = await connectApp({
        appSlug: slug,
        existingApps: previous?.pipedreamApps ?? [],
        existingEndpointUrl: previous?.endpointUrl,
        existingExtraHeaders: previous?.extraHeaders,
        openExternal: deps.openExternal
      })
      if (!result.ok) return { ok: false, error: result.error }

      const entry: McpConnection = {
        id: 'pipedream',
        kind: 'pipedream',
        label: previous?.label || 'Pipedream',
        endpointUrl: result.endpointUrl,
        connected: true,
        tools: result.tools,
        extraHeaders: result.extraHeaders,
        pipedreamApps: result.apps,
        lastSyncAt: now()
      }
      const nextConnections: McpConnection[] = [...currentRows.filter((row) => row.id !== 'pipedream'), entry]
      if (result.appSlug === 'odoo') {
        const odooTools = result.tools.filter((name) => name.toLowerCase().includes('odoo'))
        const odooEntry: McpConnection = {
          id: 'odoo',
          kind: 'odoo',
          label: 'Odoo',
          endpointUrl: result.endpointUrl,
          connected: true,
          tools: odooTools.length > 0 ? odooTools : result.tools,
          extraHeaders: buildPipedreamExtraHeaders({
            projectId: previous?.extraHeaders?.['x-pd-project-id'],
            environment: previous?.extraHeaders?.['x-pd-environment'],
            externalUserId: previous?.extraHeaders?.['x-pd-external-user-id'],
            apps: ['odoo']
          }),
          pipedreamApps: ['odoo'],
          lastSyncAt: entry.lastSyncAt
        }
        const withoutOdoo = nextConnections.filter((row) => row.id !== 'odoo')
        withoutOdoo.push(odooEntry)
        deps.setSettings({ mcpConnections: withoutOdoo })
      } else {
        deps.setSettings({ mcpConnections: nextConnections })
      }
      deps.auditLog('mcp.pipedream.app_connected', {
        appSlug: result.appSlug,
        appsCount: result.apps.length,
        tools: result.tools.length
      })
      return {
        ok: true,
        connection: entry,
        tools: result.tools,
        ...(result.openedUrl ? { openedUrl: result.openedUrl } : {})
      }
    }
  )

  deps.ipcMain.handle(
    IPC.pipedreamOpenAccount,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<PipedreamOpenAccountResult> => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return { ok: false, error: SIGN_IN }

      const parsed = PipedreamOpenAccountPayloadSchema.safeParse(raw ?? {})
      if (!parsed.success) return { ok: false, error: 'Invalid Pipedream app.' }

      const url = pipedreamAppAccountUrl(parsed.data.appSlug)
      if (!isTrustedPipedreamUrl(url)) {
        return { ok: false, error: 'Refused to open an untrusted Pipedream URL.' }
      }
      try {
        await deps.openExternal(url)
        return { ok: true, openedUrl: url }
      } catch {
        return { ok: false, error: 'Could not open Pipedream in your browser.' }
      }
    }
  )

  deps.ipcMain.handle(
    IPC.pipedreamDisconnectApp,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<PipedreamDisconnectAppResult> => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return { ok: false, error: SIGN_IN }

      const parsed = PipedreamDisconnectAppPayloadSchema.safeParse(raw)
      if (!parsed.success) return { ok: false, error: 'Choose a valid Pipedream app.' }
      const slug = normalizePipedreamAppSlug(parsed.data.appSlug)
      if (!slug) return { ok: false, error: 'Choose a valid Pipedream app slug.' }

      const currentRows = deps.getSettings().mcpConnections
      const previous = currentRows.find((row) => row.id === 'pipedream')
      if (!previous) return { ok: false, error: 'Pipedream is not connected.' }

      const nextApps = (previous.pipedreamApps ?? []).filter((item) => item !== slug)
      const nextHeaders = buildPipedreamExtraHeaders({
        projectId: previous.extraHeaders?.['x-pd-project-id'],
        environment: previous.extraHeaders?.['x-pd-environment'],
        externalUserId: previous.extraHeaders?.['x-pd-external-user-id'],
        apps: nextApps
      })
      const entry: McpConnection = {
        ...previous,
        extraHeaders: nextHeaders,
        ...(nextApps.length > 0 ? { pipedreamApps: nextApps } : { pipedreamApps: [] }),
        lastSyncAt: now()
      }
      const nextConnections: McpConnection[] = [...currentRows.filter((row) => row.id !== 'pipedream'), entry].map(
        (row) => (slug === 'odoo' && row.id === 'odoo' ? { ...row, connected: false, tools: [] } : row)
      )
      deps.setSettings({ mcpConnections: nextConnections })
      deps.auditLog('mcp.pipedream.app_disconnected', {
        appSlug: slug,
        appsCount: nextApps.length
      })
      return { ok: true, connection: entry }
    }
  )

  deps.ipcMain.handle(IPC.pipedreamCancelConnect, (event: IpcMainInvokeEvent): { ok: boolean } => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return { ok: false }
    cancelConnect()
    return { ok: true }
  })
}
