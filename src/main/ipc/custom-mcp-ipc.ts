import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  CUSTOM_MCP_IPC,
  CustomMcpDraftFromCatalogPayloadSchema,
  CustomMcpDraftPayloadSchema,
  CustomMcpIdPayloadSchema,
  CustomMcpRequestEnablePayloadSchema,
  CustomMcpSetResearchToolsPayloadSchema,
  type CustomMcpCatalogEntry,
  type CustomMcpDraftFromCatalogPayload
} from '@shared/custom-mcp'
import type { CustomMcpService } from '../features/custom-mcp/custom-mcp-service'
import type { CustomMcpRegistry } from '../features/custom-mcp/registry'

export interface CustomMcpIpcDeps {
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  /**
   * `requestEnable` only asks main to draw the confirm card; it returns after the owner's decision on that card and
   * never hands the renderer an id. There is no channel for a write call: those are main-initiated.
   */
  service: Pick<CustomMcpService, 'list' | 'draft' | 'refresh' | 'disable' | 'remove' | 'requestEnable'>
  /** Only the opt-in of research tools: main re-validates class and shape; nothing here can call a tool. */
  registry: Pick<CustomMcpRegistry, 'setResearchTools'>
  /**
   * Admitted servers and draft-from-catalog. Missing means nothing is admitted, so older callers stay closed.
   */
  catalog?: {
    list(): Promise<CustomMcpCatalogEntry[]>
    draft(input: CustomMcpDraftFromCatalogPayload): Promise<unknown>
    /** The company's rule against servers of a person's own, or null. */
    ownServersRule(): Promise<string | null>
  }
}

const AUTH = { ok: false, error: 'auth_required' } as const
const INVALID = { ok: false, error: 'invalid_input' } as const
const FAILED = { ok: false, error: 'call_failed' } as const

/**
 * Settings-owned custom MCP management. Every channel is main-window-gated and signed-in only, payloads are strict,
 * and the renderer can never approve anything: enabling and writing wait for the main-drawn confirm card (G64
 * broker), whose proposal id and nonce main keeps (a proposal id returned over IPC could be replayed, G63-1).
 */
export function registerCustomMcpIpc(ipcMain: Pick<IpcMain, 'handle'>, deps: CustomMcpIpcDeps): void {
  const handle = <T>(
    channel: string,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } } | null,
    run: (input: T, event: IpcMainInvokeEvent) => Promise<unknown>
  ): void => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      deps.assertMainWindow(event)
      if (!deps.requireAuth()) return AUTH
      let input = undefined as T
      if (schema) {
        const parsed = schema.safeParse(raw ?? {})
        if (!parsed.success) return INVALID
        input = parsed.data
      } else if (raw !== undefined && raw !== null && !(typeof raw === 'object' && Object.keys(raw).length === 0)) {
        return INVALID
      }
      try {
        return await run(input, event)
      } catch {
        // Nothing from the failure (it may carry a URL or server text) is forwarded.
        return FAILED
      }
    })
  }

  handle(CUSTOM_MCP_IPC.list, null, () => deps.service.list())
  handle(CUSTOM_MCP_IPC.draft, CustomMcpDraftPayloadSchema, (input) => deps.service.draft(input))
  handle(CUSTOM_MCP_IPC.refresh, CustomMcpIdPayloadSchema, (input) => deps.service.refresh(input.id))
  handle(CUSTOM_MCP_IPC.requestEnable, CustomMcpRequestEnablePayloadSchema, (input, event) =>
    // The owner window is the IPC sender, never a payload field.
    deps.service.requestEnable({ ...input, ownerWebContentsId: event.sender.id })
  )
  handle(CUSTOM_MCP_IPC.disable, CustomMcpIdPayloadSchema, (input) => deps.service.disable(input.id))
  handle(CUSTOM_MCP_IPC.remove, CustomMcpIdPayloadSchema, (input) => deps.service.remove(input.id))
  handle(CUSTOM_MCP_IPC.setResearchTools, CustomMcpSetResearchToolsPayloadSchema, async (input) => {
    const r = await deps.registry.setResearchTools(input.id, input.tools)
    if (r.ok) return { ok: true }
    // A closed code only; a non-read or non-query tool is refused, never stored.
    if (r.error === 'not_found' || r.error === 'too_many_tools') return { ok: false, error: r.error }
    return { ok: false, error: r.error === 'not_researchable' ? 'invalid_input' : 'tool_not_allowed' }
  })
  const catalog = deps.catalog
  handle(CUSTOM_MCP_IPC.catalog, null, async () => {
    if (!catalog) return { ok: true, entries: [] }
    const ownServersRule = await catalog.ownServersRule()
    return { ok: true, entries: await catalog.list(), ...(ownServersRule ? { ownServersRule } : {}) }
  })
  handle(CUSTOM_MCP_IPC.draftFromCatalog, CustomMcpDraftFromCatalogPayloadSchema, (input) =>
    catalog ? catalog.draft(input) : Promise.resolve({ ok: false, error: 'not_found' })
  )
}
