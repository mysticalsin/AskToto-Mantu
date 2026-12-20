import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import {
  IPC,
  OutlookDraftPayloadSchema,
  OutlookEventPayloadSchema,
  TimeSavedRecordPayloadSchema,
  type Settings
} from '@shared/ipc'
import { openFollowupMailDraft } from '../features/followup/followup-mail-draft'
import { openEmlInDesktopOutlook } from '../platform/outlook-desktop'

export interface ConnectorsTimeIpcDeps {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  getSettings: () => Settings
  summarizeTimeSaved: () => unknown
  appendTimeSavedEvent: (event: { kind: 'email-summary'; estimatedMinutes: number }) => unknown
  estimateEmailSummaryMinutes: () => number
  outlookWriteStatus: () => Promise<{ signedIn: boolean; canDraft: boolean; canEvent: boolean }>
  runConnectorWrite: (
    action: 'outlook.draft.create' | 'outlook.event.create',
    data: unknown,
    context: { ownerWebContentsId: number }
  ) => Promise<unknown>
  resolveWriteTargets: (input: {
    connections: Settings['mcpConnections']
    outlookSignedIn: boolean
    outlookCanWrite: boolean
  }) => unknown
  writeClipboardText: (text: string) => void
  openExternal: (url: string) => Promise<void>
}

export function registerConnectorsTimeIpc(deps: ConnectorsTimeIpcDeps): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    getSettings,
    summarizeTimeSaved,
    appendTimeSavedEvent,
    estimateEmailSummaryMinutes,
    outlookWriteStatus,
    runConnectorWrite,
    resolveWriteTargets,
    writeClipboardText,
    openExternal
  } = deps

  ipcMain.handle(IPC.timeSavedRead, (e) => {
    assertMainWindow(e)
    if (!requireAuth()) {
      return {
        savedMinutes: 0,
        byKind: { 'note-taking': 0, 'second-brain': 0, 'email-summary': 0, 'mcp-push': 0 },
        events: 0,
        recent: []
      }
    }
    return summarizeTimeSaved()
  })

  ipcMain.handle(IPC.timeSavedRecord, (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = TimeSavedRecordPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid time-saved event.' }
    return appendTimeSavedEvent({ kind: parsed.data.kind, estimatedMinutes: estimateEmailSummaryMinutes() })
  })

  ipcMain.handle(IPC.outlookWriteStatus, async (e) => {
    assertMainWindow(e)
    if (getSettings().microsoftAuth === 'skipped') return { signedIn: false, canDraft: false, canEvent: false }
    if (!requireAuth()) return { signedIn: false, canDraft: false, canEvent: false }
    return outlookWriteStatus()
  })

  ipcMain.handle(IPC.outlookCreateDraft, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = OutlookDraftPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid draft.' }
    return runConnectorWrite('outlook.draft.create', parsed.data, { ownerWebContentsId: e.sender.id })
  })

  ipcMain.handle(IPC.outlookCreateEvent, async (e, payload: unknown) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
    const parsed = OutlookEventPayloadSchema.safeParse(payload)
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || 'Invalid event.' }
    return runConnectorWrite('outlook.event.create', parsed.data, { ownerWebContentsId: e.sender.id })
  })

  ipcMain.handle(IPC.mcpWriteTargets, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return []
    const outlook = await outlookWriteStatus()
    return resolveWriteTargets({
      connections: getSettings().mcpConnections,
      outlookSignedIn: outlook.signedIn,
      outlookCanWrite: outlook.canDraft || outlook.canEvent
    })
  })

  // Follow-up email: an unsent .eml in desktop Outlook on macOS, else mailto: with the full body,
  // else the full text on the clipboard with a paste prompt. Sending stays manual; text is never cut.
  ipcMain.handle(IPC.openMailDraft, (e, input: { subject?: string; body?: string }) => {
    assertMainWindow(e)
    if (!requireAuth()) throw new Error('Not signed in.')
    return openFollowupMailDraft(
      {
        subject: typeof input?.subject === 'string' ? input.subject : '',
        body: typeof input?.body === 'string' ? input.body : ''
      },
      {
        platform: process.platform,
        draftsDir: join(app.getPath('userData'), 'mail-drafts'),
        now: Date.now,
        openEml: openEmlInDesktopOutlook,
        openExternal,
        writeClipboard: writeClipboardText,
        fs: { mkdir, writeFile, readdir, stat, rm }
      }
    )
  })
}
