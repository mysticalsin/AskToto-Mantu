import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import {
  createConversationService,
  createConversationStore,
  createWorkspaceService,
  createWorkspaceStore,
  withoutConversation,
  type ConversationAuditPhase,
  type WorkspaceAuditPhase
} from '../features/conversations'
import { foldedModeId } from '@shared/meeting-mode'
import type { AssistantService } from '../features/assistants'
import { atomicSavedWrite } from '../infra/storage/atomic-saved-write'
import type { SealedScopedIo } from '../infra/storage/sealed-scoped-store'
import { registerConversationWorkspaceIpc } from '../ipc/conversation-workspace-ipc'
import { registerConversationsIpc } from '../ipc/conversations-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'
import { getPublishedSettingsObservation } from '../settings-observation'
import { bindAskAttachmentLedger } from '../features/history-merge'
import { asksFromConversationService } from '../features/history-merge/ask-source'
import { installAskHistorySource } from '../features/history-merge/install'
import { ownerPartitionScope } from './owner-partition-scope'

export interface ConversationsWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null }
  userDataPath(): string
  /** The app's own secret sealing (`encryptSecret` / `decryptSecret`). */
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  /** The owner's assistants (system assistants included), read only. */
  assistants: Pick<AssistantService, 'list'>
  /** The saved meetings, read only. Null while their folder does not answer. */
  meetings(): Promise<ReadonlyArray<{ file: string }> | null>
  /** The remote (Dust) conversation epoch, whether one is held, and its time to live. */
  remote(): { epoch: number; active: boolean; ttlMs: number }
  audit(record: { phase: ConversationAuditPhase; reason?: string; count?: number }): void
  /** The workspace-state audit (G50): phase tokens and counts only. */
  workspaceAudit?(record: { phase: WorkspaceAuditPhase; reason?: string; count?: number }): void
  /** askSaveConversations from the last published settings (default off); a test seam. */
  saveEnabled?(): boolean
  /** Defaults to G19's partition in force; a test seam. */
  partition?(): string | null
  now?(): number
}

/** Off unless the last published settings are readable and say so. */
function savedChatsEnabled(): boolean {
  const published = getPublishedSettingsObservation()
  return published?.readable === true && published.settings.askSaveConversations === true
}

const PARTITION = /^(?:legacy|[0-9a-f]{24})$/
const CONVERSATION = /^c_[0-9a-f]{32}$/

/** By assistant: the last turn of the chat the window opened, so of the turns it may send again. */
const openedAskAt = new Map<string, number>()
/** The follow-up clock after a restart or a page crash, per conversation mode. Read without a wait, so a Stop or
 *  New chat cannot slip in before the question is registered. 0 = none. */
export const lastSavedAskAt = (mode: string): number => openedAskAt.get(`sys-${foldedModeId(mode)}`) ?? 0

/**
 * Builds the conversation store and service (G49) under `<userData>/conversations/<partition>.bin` (the index: records
 * and drafts) and `<userData>/conversations/<partition>/<conversationId>.bin` (one turn file per conversation), both
 * sealed, and registers its IPC behind the shared sender authorizer. Both path segments are validated by pattern, so no
 * renderer-influenced string can escape the directory. Hangs off `createOwnerSessionWiring`, so index.ts gains no lines.
 *
 * With no verified owner key, tenant key and open partition there is no scope and every call is refused as signed out.
 * The service holds no state between calls, so an owner switch needs no reset: a call in flight when the scope changes
 * is refused as stale by the store.
 */
export function bootstrapConversations(deps: ConversationsWiringDeps) {
  const scope = ownerPartitionScope({ ownerSession: deps.ownerSession, partition: deps.partition })
  const root = (): string => join(deps.userDataPath(), 'conversations')
  bindAskAttachmentLedger(root())
  const partitionOf = (partitionId: string): string => {
    if (!PARTITION.test(partitionId)) throw new Error('invalid memory partition')
    return partitionId
  }
  const fileOf = (partitionId: string, name?: string): { dir: string; target: string } => {
    const partition = partitionOf(partitionId)
    if (name === undefined) return { dir: root(), target: join(root(), `${partition}.bin`) }
    if (!CONVERSATION.test(name)) throw new Error('invalid conversation id')
    return { dir: join(root(), partition), target: join(root(), partition, `${name}.bin`) }
  }
  const io: SealedScopedIo = {
    async read(partitionId, name) {
      try {
        return await readFile(fileOf(partitionId, name).target)
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'ENOENT') return null
        throw error
      }
    },
    async write(partitionId, data, name) {
      const { dir, target } = fileOf(partitionId, name)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await atomicSavedWrite(target, data)
    }
  }
  // G50 workspace state: one sealed file per partition under its own directory; no `name` is ever accepted.
  const workspaceRoot = (): string => join(deps.userDataPath(), 'conversation-workspace')
  const workspaceFileOf = (partitionId: string, name?: string): { dir: string; target: string } => {
    if (name !== undefined) throw new Error('invalid workspace document')
    return { dir: workspaceRoot(), target: join(workspaceRoot(), `${partitionOf(partitionId)}.bin`) }
  }
  const workspaceIo: SealedScopedIo = {
    async read(partitionId, name) {
      try {
        return await readFile(workspaceFileOf(partitionId, name).target)
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'ENOENT') return null
        throw error
      }
    },
    async write(partitionId, data, name) {
      const { dir, target } = workspaceFileOf(partitionId, name)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await atomicSavedWrite(target, data)
    }
  }
  const assistantRows = async (): Promise<Array<{ id: string; archived: boolean; name: string }>> => {
    const listed = await deps.assistants.list()
    if (!listed.ok) throw new Error('assistants unavailable')
    return listed.assistants.map((a) => ({ id: a.assistantId, archived: a.archived, name: a.name }))
  }
  const turnIo = {
    ...io,
    remove: (partitionId: string, name: string) => rm(fileOf(partitionId, name).target, { force: true })
  }
  const conversationStore = createConversationStore({
    indexIo: io,
    turnIo,
    seal: deps.seal,
    open: deps.open,
    scope
  })
  const meetingFiles = async (): Promise<string[] | null> => (await deps.meetings())?.map((row) => row.file) ?? null
  const workspaceStore = createWorkspaceStore({ io: workspaceIo, seal: deps.seal, open: deps.open, scope })
  const workspace = createWorkspaceService({
    conversations: conversationStore,
    workspace: workspaceStore,
    scope,
    now: deps.now ?? Date.now,
    assistants: assistantRows,
    meetings: meetingFiles,
    remote: deps.remote,
    audit: (phase, detail) => deps.workspaceAudit?.({ phase, ...detail })
  })
  registerConversationWorkspaceIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    service: workspace
  })
  const service = createConversationService({
    store: conversationStore,
    scope,
    now: deps.now ?? Date.now,
    saveEnabled: deps.saveEnabled ?? savedChatsEnabled,
    assistants: assistantRows,
    meetings: meetingFiles,
    remote: deps.remote,
    forgetRows: (at, id) =>
      workspaceStore.transact((doc) => ({ commit: true, doc: withoutConversation(doc, at, id), value: null }), at),
    audit: (phase, detail) => deps.audit({ phase, ...detail })
  })
  installAskHistorySource(asksFromConversationService(service), async (id) => (await service.remove(id)).ok)
  openedAskAt.clear()
  const open: typeof service.open = async (input) => {
    const opened = await service.open(input)
    // A meeting's own thread is not the chat on screen.
    if (opened.ok && !(input as { meetingFile?: string }).meetingFile) {
      const { assistantId, turnCount, updatedAt } = opened.conversation
      openedAskAt.set(assistantId, turnCount > 0 ? updatedAt : 0)
    }
    return opened
  }
  registerConversationsIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    service: { ...service, open }
  })
  return { service, workspace }
}
