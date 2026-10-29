import { IPC } from '@shared/ipc'
import type { SpeechPackActionResult } from '@shared/speech-pack'
import type { SpeechPackService } from '../features/components'

type SpeechPackIpcEvent = Electron.IpcMainInvokeEvent
type SpeechPackIpcMain = Pick<Electron.IpcMain, 'handle' | 'removeHandler'>

const SIGNED_OUT_REFUSAL: SpeechPackActionResult = { ok: false, reason: 'unavailable' }

/** Register the renderer-facing speech-pack surface after validating the trusted main-window sender. */
export function registerSpeechPackIpc(options: {
  ipcMain: SpeechPackIpcMain
  assertMainWindow: (event: SpeechPackIpcEvent) => void
  /** Sign-in gate for every handler that installs, removes or plans a download (SEC-212 W10). */
  requireAuth: () => boolean
  sendProgress: Parameters<SpeechPackService['subscribe']>[0]
  service: SpeechPackService
  /** The lean backup's `backup-*` actions; resolves null for any other request, which the service then handles. */
  backupAction?: (request: unknown) => Promise<SpeechPackActionResult | null>
}): () => void {
  const channels = [
    IPC.speechPackState,
    IPC.speechPackAction,
    IPC.speechPackPlanPreview,
    IPC.speechPackInstallWithPlan
  ] as const
  for (const channel of channels) {
    try {
      options.ipcMain.removeHandler(channel)
    } catch {
      // The first registration has no old handler to remove.
    }
  }

  let unsubscribe: (() => void) | null = null
  try {
    options.ipcMain.handle(IPC.speechPackState, (event) => {
      // Deliberately NOT behind sign-in (SEC-212 W10): a read-only snapshot that onboarding shows before the
      // user has signed in. It installs and removes nothing; every mutating handler below requires sign-in.
      options.assertMainWindow(event)
      return options.service.snapshot()
    })
    options.ipcMain.handle(IPC.speechPackAction, (event, request) => {
      options.assertMainWindow(event)
      if (!options.requireAuth()) return SIGNED_OUT_REFUSAL
      const backup = options.backupAction?.(request)
      return backup
        ? backup.then((result) => result ?? options.service.action(request))
        : options.service.action(request)
    })
    options.ipcMain.handle(IPC.speechPackPlanPreview, (event, request) => {
      options.assertMainWindow(event)
      if (!options.requireAuth()) return SIGNED_OUT_REFUSAL
      return options.service.planPreview(request)
    })
    options.ipcMain.handle(IPC.speechPackInstallWithPlan, (event, request) => {
      options.assertMainWindow(event)
      if (!options.requireAuth()) return SIGNED_OUT_REFUSAL
      return options.service.installWithPlan(request)
    })
    unsubscribe = options.service.subscribe(options.sendProgress)
  } catch (error) {
    for (const channel of channels) {
      try {
        options.ipcMain.removeHandler(channel)
      } catch {
        // Continue removing the rest of the adapter if one channel was already absent.
      }
    }
    throw error
  }

  let cleaned = false
  return () => {
    if (cleaned) return
    cleaned = true
    let cleanupFailed = false
    let cleanupError: unknown
    try {
      unsubscribe?.()
    } catch (error) {
      cleanupFailed = true
      cleanupError = error
    }
    for (const channel of channels) {
      try {
        options.ipcMain.removeHandler(channel)
      } catch (error) {
        if (!cleanupFailed) {
          cleanupFailed = true
          cleanupError = error
        }
      }
    }
    if (cleanupFailed) throw cleanupError
  }
}
