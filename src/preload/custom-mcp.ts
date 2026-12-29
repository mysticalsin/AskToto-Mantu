import type { IpcRenderer } from 'electron'
import {
  CUSTOM_MCP_IPC,
  CustomMcpDraftFromCatalogPayloadSchema,
  CustomMcpDraftPayloadSchema,
  CustomMcpIdPayloadSchema,
  CustomMcpRequestEnablePayloadSchema,
  CustomMcpSetResearchToolsPayloadSchema,
  type CustomMcpCatalog,
  type CustomMcpDraftFromCatalogPayload,
  type CustomMcpDraftPayload,
  type CustomMcpResponse,
  type CustomMcpView
} from '../shared/custom-mcp'
import { IPC } from '../shared/ipc'
import {
  PipedreamConnectAppPayloadSchema,
  PipedreamDisconnectAppPayloadSchema,
  PipedreamOpenAccountPayloadSchema,
  type PipedreamConnectAppPayload,
  type PipedreamConnectAppResult,
  type PipedreamDisconnectAppPayload,
  type PipedreamDisconnectAppResult,
  type PipedreamOpenAccountPayload,
  type PipedreamOpenAccountResult
} from '../shared/mcp-connections'

const INVALID = { ok: false, error: 'invalid_input' } as const
type Schema<T> = { safeParse(raw: unknown): { success: true; data: T } | { success: false } }

export function createCustomMcpPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  customMcp: {
    list(): Promise<CustomMcpResponse<{ servers: CustomMcpView[] }>>
    draft(input: CustomMcpDraftPayload): Promise<CustomMcpResponse<{ server: CustomMcpView }>>
    /** Content-free tiles for the servers the admin policy admits, and its rule against a person's own servers. */
    catalog(): Promise<CustomMcpResponse<CustomMcpCatalog>>
    /** Draft one admitted server. The renderer sends a key, never a path or URL. */
    draftFromCatalog(input: CustomMcpDraftFromCatalogPayload): Promise<CustomMcpResponse<{ server: CustomMcpView }>>
    /** Asks main to show the confirm card; resolves with the owner's decision. The renderer never sees an approval id. */
    requestEnable(id: string, allowedTools?: string[]): Promise<CustomMcpResponse<{ server: CustomMcpView }>>
    refresh(id: string): Promise<CustomMcpResponse<{ server: CustomMcpView }>>
    disable(id: string): Promise<CustomMcpResponse<{ server: CustomMcpView }>>
    remove(id: string): Promise<CustomMcpResponse>
    /** Opts read tools in to Ask research ("Use for Ask"). Main refuses non-read or non-query tools. */
    setResearchTools(id: string, tools: string[]): Promise<CustomMcpResponse>
  }
  pipedreamConnectApp(payload: PipedreamConnectAppPayload): Promise<PipedreamConnectAppResult>
  pipedreamOpenAccount(payload?: PipedreamOpenAccountPayload): Promise<PipedreamOpenAccountResult>
  pipedreamDisconnectApp(payload: PipedreamDisconnectAppPayload): Promise<PipedreamDisconnectAppResult>
  pipedreamCancelConnect(): Promise<{ ok: boolean }>
} {
  // Validate on the way out so a malformed call never reaches main; main validates again and owns every decision.
  const call = async <T, R>(schema: Schema<T> | null, channel: string, payload: unknown): Promise<R> => {
    try {
      let data: unknown = {}
      if (schema) {
        const parsed = schema.safeParse(payload)
        if (!parsed.success) return INVALID as unknown as R
        data = parsed.data
      }
      return (await ipc.invoke(channel, data)) as R
    } catch {
      // The thrown text can name a host or a credential. The card maps this closed code to fixed copy.
      return { ok: false, error: 'call_failed' } as unknown as R
    }
  }
  return {
    customMcp: {
      list: () => call(null, CUSTOM_MCP_IPC.list, {}),
      draft: (input) => call(CustomMcpDraftPayloadSchema, CUSTOM_MCP_IPC.draft, input),
      catalog: () => call(null, CUSTOM_MCP_IPC.catalog, {}),
      draftFromCatalog: (input) => call(CustomMcpDraftFromCatalogPayloadSchema, CUSTOM_MCP_IPC.draftFromCatalog, input),
      requestEnable: (id, allowedTools) =>
        call(CustomMcpRequestEnablePayloadSchema, CUSTOM_MCP_IPC.requestEnable, {
          id,
          ...(allowedTools ? { allowedTools } : {})
        }),
      refresh: (id) => call(CustomMcpIdPayloadSchema, CUSTOM_MCP_IPC.refresh, { id }),
      disable: (id) => call(CustomMcpIdPayloadSchema, CUSTOM_MCP_IPC.disable, { id }),
      remove: (id) => call(CustomMcpIdPayloadSchema, CUSTOM_MCP_IPC.remove, { id }),
      setResearchTools: (id, tools) =>
        call(CustomMcpSetResearchToolsPayloadSchema, CUSTOM_MCP_IPC.setResearchTools, { id, tools })
    },
    pipedreamConnectApp: (payload) => call(PipedreamConnectAppPayloadSchema, IPC.pipedreamConnectApp, payload),
    pipedreamOpenAccount: (payload) => call(PipedreamOpenAccountPayloadSchema, IPC.pipedreamOpenAccount, payload ?? {}),
    pipedreamDisconnectApp: (payload) => call(PipedreamDisconnectAppPayloadSchema, IPC.pipedreamDisconnectApp, payload),
    pipedreamCancelConnect: () => call(null, IPC.pipedreamCancelConnect, {})
  }
}
