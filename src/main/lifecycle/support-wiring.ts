/**
 * Support IPC: the diagnostics export and the feedback reporter, registered together so index.ts
 * does not grow. The tray calls openReporter(), which asks the overlay to show the form.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { app, shell, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { FEEDBACK_IPC } from '@shared/feedback-ipc'
import { registerExportIpc, type ExportIpcDependencies } from '../ipc/export-ipc'
import { registerFeedbackIpc, type FeedbackIpcDependencies } from '../ipc/feedback-ipc'
import { dispatchFeedbackTicketAndEmail } from '../features/feedback/ticket-email-dispatch'
import type { ExportService } from '../features/export/export-service'
import { getDurableMachineId } from '../license'
import { operatorAskTransport } from '../operator-ingest'
import { hashOperatorId } from '../operator-hmac-sign'
import { decryptSecret, encryptSecret } from '../secrets'
import { encryptionAvailable, getSettings } from '../store'
import { withoutVerbatimPrefix } from './profile-path'

let bootEarlyDeath: { consecutive: number } | null = null
let heartbeatDrain: (() => Promise<void>) | null = null

/** Drain queued reports after a successful Operator heartbeat. A failed beat leaves the outbox waiting. */
export function drainFeedbackOnHeartbeat(beat: { ok: boolean }): Promise<void> {
  if (!beat.ok || heartbeatDrain === null) return Promise.resolve()
  return heartbeatDrain()
}

/** Remember an early death for the crash offer, and hand the same value back to the boot sequence. */
export function noteBootEarlyDeath<T extends { consecutive: number } | null>(value: T): T {
  bootEarlyDeath = value === null ? null : { consecutive: value.consecutive }
  return value
}

export interface SupportIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  exporter: ExportService
  receiptLogPath: () => string
  audit: (event: 'diagnostics.export' | 'feedback.send' | 'feedback.save', data: Record<string, unknown>) => void
  overlay: FeedbackIpcDependencies['overlay']
  priorShutdown: () => 'clean' | 'unclean' | 'unknown'
  captureActive: () => boolean
}

export function registerSupportIpc(deps: SupportIpcDependencies): { openReporter: () => void } {
  const exportDeps: ExportIpcDependencies = {
    ipcMain: deps.ipcMain,
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    exporter: deps.exporter,
    receiptLogPath: deps.receiptLogPath,
    downloadsPath: () => app.getPath('downloads'),
    userDataPath: () => app.getPath('userData'),
    appInfo: () => ({
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged
    }),
    openPath: (path) => shell.openPath(withoutVerbatimPrefix(path)),
    showItemInFolder: (path) => shell.showItemInFolder(withoutVerbatimPrefix(path)),
    audit: deps.audit
  }
  registerExportIpc(exportDeps)
  const feedback = registerFeedbackIpc({
    ipcMain: deps.ipcMain,
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    overlay: deps.overlay,
    userDataPath: exportDeps.userDataPath,
    downloadsPath: exportDeps.downloadsPath,
    appInfo: exportDeps.appInfo,
    osVersion: readOsVersion,
    priorShutdown: deps.priorShutdown,
    captureActive: deps.captureActive,
    earlyDeath: () => bootEarlyDeath,
    exporter: deps.exporter,
    audit: deps.audit,
    transport: () => operatorAskTransport(getSettings()),
    deviceId: () => {
      const machine = getDurableMachineId()
      return machine ? hashOperatorId(machine) : null
    },
    enrollState: () => getSettings().operatorEnrollState,
    encrypt: (plain) => encryptSecret(plain),
    decrypt: (buf) => decryptSecret(buf),
    encryptionAvailable,
    localTicketDispatch: (report, rawBody, zip) =>
      dispatchFeedbackTicketAndEmail(
        report,
        rawBody,
        {
          userDataPath: exportDeps.userDataPath(),
          downloadsPath: exportDeps.downloadsPath(),
          openEmlDraft: openFeedbackEmlInDesktopOutlook,
          revealLogFile: (logPath) => shell.showItemInFolder(withoutVerbatimPrefix(logPath)),
          openExternal: (url) => shell.openExternal(url).catch(() => undefined)
        },
        zip
      ),
    fetchImpl: globalThis.fetch.bind(globalThis)
  })
  heartbeatDrain = feedback ? () => feedback.drain() : null
  if (feedback) {
    const bootDrain = setTimeout(() => {
      void feedback.drain()
    }, 60_000)
    bootDrain.unref?.()
  }
  return {
    openReporter: () => {
      const overlay = deps.overlay()
      if (!overlay || overlay.isDestroyed?.()) return
      overlay.webContents.send?.(FEEDBACK_IPC.open, {})
    }
  }
}

function openFeedbackEmlInDesktopOutlook(emlPath: string): Promise<boolean> {
  if (process.platform !== 'darwin' || !existsSync('/Applications/Microsoft Outlook.app')) {
    return Promise.resolve(false)
  }
  const clean = withoutVerbatimPrefix(emlPath)
  return new Promise((resolve) => {
    execFile('open', ['-a', 'Microsoft Outlook', clean], { timeout: 5_000 }, (err) => {
      resolve(!err)
    })
  })
}

function readOsVersion(): string {
  const read = (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion
  const value = read?.call(process)?.trim() ?? ''
  return value.length > 0 ? value.slice(0, 40) : 'unknown'
}
