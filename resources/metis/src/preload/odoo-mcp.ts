import type { IpcRenderer } from 'electron'
import {
  ODOO_MCP_IPC,
  OdooCallPayloadSchema,
  OdooConnectPayloadSchema,
  type OdooCallInput,
  type OdooConnectInput,
  type OdooFailure,
  type OdooPublicStatus
} from '@shared/odoo-mcp'

const INVALID: OdooFailure = {
  ok: false,
  error: { code: 'invalid_input', message: 'That connection could not be read.' }
}

type Schema<T> = { safeParse(raw: unknown): { success: true; data: T } | { success: false } }

export function createOdooMcpPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>) {
  const call = async (schema: Schema<unknown> | null, channel: string, payload: unknown): Promise<unknown> => {
    try {
      let data: unknown = {}
      if (schema) {
        const parsed = schema.safeParse(payload)
        if (!parsed.success) return INVALID
        data = parsed.data
      }
      return await ipc.invoke(channel, data)
    } catch {
      return INVALID
    }
  }
  return {
    odooMcp: {
      catalog: () => call(null, ODOO_MCP_IPC.catalog, {}),
      status: () =>
        call(null, ODOO_MCP_IPC.status, {}) as Promise<{ ok: true; status: OdooPublicStatus } | OdooFailure>,
      test: (input: OdooConnectInput) =>
        call(OdooConnectPayloadSchema, ODOO_MCP_IPC.test, input) as Promise<{ ok: true; uid: number } | OdooFailure>,
      connect: (input: OdooConnectInput) =>
        call(OdooConnectPayloadSchema, ODOO_MCP_IPC.connect, input) as Promise<
          { ok: true; status: OdooPublicStatus } | OdooFailure
        >,
      disconnect: () =>
        call(null, ODOO_MCP_IPC.disconnect, {}) as Promise<{ ok: true; status: OdooPublicStatus } | OdooFailure>,
      call: (input: OdooCallInput) => call(OdooCallPayloadSchema, ODOO_MCP_IPC.call, input)
    }
  }
}
