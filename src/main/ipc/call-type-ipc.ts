import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import { CALL_TYPE_IPC, SetCallTypePayloadSchema, type SetCallTypeResult } from '@shared/call-type-ipc'
import { getSettings } from '../store'
import { authStatus } from '../auth'
import { liveCallTypePort } from '../brain/call-type-port'
import { listCallTypes, reclassifyFile, retractAllRecruiting, type CallTypeIngestPort } from '../brain/call-type-wiring'
import { deriveOwnDomains } from '../brain/own-domains'
import { setEmploymentExcludedHandler, setOwnDomainsProvider } from '../brain/retention-stage'

const SIGNED_OUT: SetCallTypeResult = { ok: false, error: 'Sign in with your Mantu account first.' }

export interface CallTypeIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  /** Overlay main window, top frame only (throws for any other sender). */
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  /** Mantu Intelligence window or the overlay (throws for any other sender). */
  assertBrainReader: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  settings?: () => Settings
  port?: CallTypeIngestPort
  /** The organisation's own e-mail domains. Defaults to the signed-in account and the configured sign-in domain. */
  ownDomains?: () => readonly string[]
}

/**
 * Call-type channels (plan D9). Reading and changing a meeting's call type are available to both windows that show
 * meetings: the overlay's History and Review (main-window gate) and the Intelligence Meetings view (reader gate).
 * Every channel checks the sender first, then the sign-in, then a strict payload; the renderer sends a meeting
 * basename and a closed-vocabulary label, never a path, and main decides everything else.
 */
export function registerCallTypeIpc(deps: CallTypeIpcDeps): void {
  const settings = deps.settings ?? getSettings
  const port = deps.port ?? liveCallTypePort
  const list = (gate: (e: IpcMainInvokeEvent) => void) => async (e: IpcMainInvokeEvent) => {
    gate(e)
    return deps.requireAuth() ? listCallTypes(settings()) : {}
  }
  const set = (gate: (e: IpcMainInvokeEvent) => void) => async (e: IpcMainInvokeEvent, raw: unknown) => {
    gate(e)
    if (!deps.requireAuth()) return SIGNED_OUT
    const parsed = SetCallTypePayloadSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, error: 'Invalid request.' } satisfies SetCallTypeResult
    return reclassifyFile(settings(), parsed.data.file, parsed.data.callType, port)
  }
  setOwnDomainsProvider(deps.ownDomains ?? (() => deriveOwnDomains(authStatus())))
  // An admin switching recruiting ingest off retracts what is already stored (plan D4e), with S1's retraction.
  setEmploymentExcludedHandler(() => retractAllRecruiting(settings(), port))
  deps.ipcMain.handle(CALL_TYPE_IPC.list, list(deps.assertMainWindow))
  deps.ipcMain.handle(CALL_TYPE_IPC.set, set(deps.assertMainWindow))
  deps.ipcMain.handle(CALL_TYPE_IPC.intelligenceList, list(deps.assertBrainReader))
  deps.ipcMain.handle(CALL_TYPE_IPC.intelligenceSet, set(deps.assertBrainReader))
}
