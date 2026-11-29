import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  ODOO_MCP_IPC,
  OdooCallPayloadSchema,
  OdooConnectPayloadSchema,
  type OdooCallInput,
  type OdooConnectInput
} from '@shared/odoo-mcp'
import type { createOdooHub } from '../mcp/odoo-hub'

type OdooHub = ReturnType<typeof createOdooHub>

export interface OdooMcpIpcDeps {
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  hub: Pick<OdooHub, 'catalog' | 'status' | 'test' | 'connect' | 'disconnect' | 'call'>
}

const AUTH = { ok: false, error: { code: 'auth_required', message: 'Sign in with your Mantu account first.' } } as const
const INVALID = { ok: false, error: { code: 'invalid_input', message: 'That connection could not be read.' } } as const
const FAILED = { ok: false, error: { code: 'call_failed', message: 'The Odoo call failed.' } } as const

function withoutOwner(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const { ownerWebContentsId: _ignored, ...rest } = raw as Record<string, unknown>
  void _ignored
  return rest
}

/**
 * Settings and call channels for the Odoo hub entry. Main-window sender only, signed-in only.
 * A write's owner id is the IPC sender, never a field the renderer can choose.
 * Failures stay closed: exception text is not forwarded.
 */
export function registerOdooMcpIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: OdooMcpIpcDeps): void {
  const handle = (
    channel: string,
    schema: { safeParse(raw: unknown): { success: true; data: unknown } | { success: false } } | null,
    run: (input: unknown, event: IpcMainInvokeEvent) => Promise<unknown> | unknown
  ): void => {
    ipcMain.handle(channel, async (event, raw) => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return AUTH
      const body = channel === ODOO_MCP_IPC.call ? withoutOwner(raw) : raw
      let input: unknown = {}
      if (schema) {
        const parsed = schema.safeParse(body ?? {})
        if (!parsed.success) return INVALID
        input = parsed.data
      } else if (
        body !== undefined &&
        body !== null &&
        !(typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0)
      ) {
        return INVALID
      }
      try {
        return await run(input, event)
      } catch {
        return FAILED
      }
    })
  }

  handle(ODOO_MCP_IPC.catalog, null, () => ({ ok: true, catalog: deps.hub.catalog() }))
  handle(ODOO_MCP_IPC.status, null, () => ({ ok: true, status: deps.hub.status() }))
  handle(ODOO_MCP_IPC.test, OdooConnectPayloadSchema, (input) => deps.hub.test(input as OdooConnectInput))
  handle(ODOO_MCP_IPC.connect, OdooConnectPayloadSchema, (input) => deps.hub.connect(input as OdooConnectInput))
  handle(ODOO_MCP_IPC.disconnect, null, () => deps.hub.disconnect())
  handle(ODOO_MCP_IPC.call, OdooCallPayloadSchema, (input, event) => {
    const call = input as OdooCallInput
    return deps.hub.call({ opId: call.opId, args: call.args, ownerWebContentsId: event.sender.id })
  })
}
