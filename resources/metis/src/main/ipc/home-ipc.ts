import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  MarkReadRequestSchema,
  MarkUnreadRequestSchema,
  SearchRequestSchema,
  SelectRequestSchema,
  SetArchivedRequestSchema,
  SetPinnedRequestSchema
} from '@shared/conversation-workspace'
import { HistoryRequestSchema } from '@shared/conversations'
import { HOME_IPC, HomeSnapshotRequestSchema } from '@shared/home'
import type { ConversationService, WorkspaceService } from '../features/conversations'
import { readHomeSnapshot, type HomeReadModelDeps } from '../features/home/home-read-model'
import type { HomeRuntime } from '../features/home/home-runtime'

export interface HomeIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** The overlay's main-window top-frame gate (throws for any other sender). */
  assertMainWindow(event: IpcMainInvokeEvent): void
  runtime: Pick<HomeRuntime, 'open' | 'isHomeSender'>
  readModel: HomeReadModelDeps
  workspace: Pick<WorkspaceService, 'select' | 'markRead' | 'markUnread' | 'setArchived' | 'setPinned' | 'search'>
  conversations: Pick<ConversationService, 'history'>
  /** Content-free: the surface token of a refused sender. */
  denied?(surface: string): void
}

const INVALID = { ok: false, reason: 'invalid' } as const
const SIGNED_OUT = { ok: false, reason: 'signed-out' } as const
const UNAVAILABLE = { ok: false, reason: 'unavailable' } as const

type Schema = { safeParse(raw: unknown): { success: boolean } }

/**
 * Home's seam to main (G51). The overlay may only ask to open Home (`home:open`, main-window top frame). Every other
 * channel answers only the open Home window's own top frame on its own page; any other sender, the overlay included,
 * is refused with a thrown error before anything is read. Payloads are validated strictly here and again by the
 * services, and a failure is a typed refusal, never a stack. The same services the overlay's bridges use answer, so
 * Home and every other entry point see one selection and one unread state.
 */
export function registerHomeIpc(deps: HomeIpcDeps): void {
  const { ipcMain } = deps
  ipcMain.handle(HOME_IPC.open, (event: IpcMainInvokeEvent, raw: unknown) => {
    deps.assertMainWindow(event)
    if (raw !== undefined) return false
    return deps.runtime.open('notch') !== 'refused'
  })

  const handle = (channel: string, schema: Schema, run: (input: unknown) => Promise<unknown>): void => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      if (!deps.runtime.isHomeSender(event)) {
        try {
          deps.denied?.(channel)
        } catch {
          // an audit failure never changes the refusal
        }
        throw new Error('IPC denied: sender is not the Home window')
      }
      if (!deps.readModel.requireAuth()) return SIGNED_OUT
      if (!schema.safeParse(raw).success) return INVALID
      try {
        return await run(raw)
      } catch {
        return UNAVAILABLE
      }
    })
  }
  const { workspace, conversations } = deps
  handle(HOME_IPC.snapshot, HomeSnapshotRequestSchema, () => readHomeSnapshot(deps.readModel))
  handle(HOME_IPC.select, SelectRequestSchema, (input) => workspace.select(input))
  handle(HOME_IPC.markRead, MarkReadRequestSchema, (input) => workspace.markRead(input))
  handle(HOME_IPC.markUnread, MarkUnreadRequestSchema, (input) => workspace.markUnread(input))
  handle(HOME_IPC.setArchived, SetArchivedRequestSchema, (input) => workspace.setArchived(input))
  handle(HOME_IPC.setPinned, SetPinnedRequestSchema, (input) => workspace.setPinned(input))
  handle(HOME_IPC.search, SearchRequestSchema, (input) => workspace.search(input))
  handle(HOME_IPC.history, HistoryRequestSchema, (input) => conversations.history(input))
}
