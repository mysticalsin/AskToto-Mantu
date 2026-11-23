import type { QuitTrace } from './quit-trace'
import { crashDialogButtons, decideCrashRestart, deliverCrashReport } from './crash-fallback'

type FatalKind = 'uncaughtException' | 'unhandledRejection'
type FatalDialogOptions = {
  type: 'error'
  title: string
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
}

/** Own the existing first-fatal decision and dialog behavior while exposing only fixed quit observations. */
export function createFatalHandler(deps: {
  quitTrace: QuitTrace
  platform: string
  crashesInWindow?: number | (() => number)
  appVersion?: string | (() => string)
  operatorUrl?: string | null | (() => string | null | undefined)
  isOrphanScreenSourcesRejection(error: unknown, platform: string): boolean
  persistCrash(kind: FatalKind, detail: string, shortMessage: string): void
  warnCaptureRefusal(): void
  showMessageBox(options: FatalDialogOptions): Promise<{ response: number }>
  exitAndRelaunch(): void
}): { onFatal(kind: FatalKind, error: unknown): void } {
  let fatalHandled = false

  async function showFatalDialog(traceDuringQuit: boolean): Promise<void> {
    try {
      const crashes = typeof deps.crashesInWindow === 'function' ? deps.crashesInWindow() : (deps.crashesInWindow ?? 1)
      const decision = decideCrashRestart({ crashesInWindow: crashes })
      const choice = crashDialogButtons(decision)
      const dialogOpts: FatalDialogOptions = {
        type: 'error',
        title: 'Métis hit a problem',
        message: 'Métis ran into an unexpected error.',
        detail: choice.detail,
        buttons: choice.buttons,
        defaultId: choice.defaultId,
        cancelId: choice.cancelId
      }
      if (traceDuringQuit) deps.quitTrace.mark('FATAL_DIALOG_CALL_ENTER')
      const dialogPromise = deps.showMessageBox(dialogOpts)
      if (traceDuringQuit) deps.quitTrace.mark('FATAL_DIALOG_CALL_RETURNED')
      const { response } = await dialogPromise
      if (traceDuringQuit) deps.quitTrace.mark('FATAL_DIALOG_SETTLED')
      if (decision === 'restart' && response === 0) deps.exitAndRelaunch()
    } catch {
      if (traceDuringQuit) deps.quitTrace.mark('FATAL_DIALOG_REJECTED')
    }
  }

  function onFatal(kind: FatalKind, error: unknown): void {
    if (kind === 'unhandledRejection' && deps.isOrphanScreenSourcesRejection(error, deps.platform)) {
      deps.warnCaptureRefusal()
      return
    }
    const duringQuit = deps.quitTrace.quitRequested
    if (duringQuit)
      deps.quitTrace.mark(kind === 'uncaughtException' ? 'FATAL_UNCAUGHT_DURING_QUIT' : 'FATAL_REJECTION_DURING_QUIT')
    const detail = error instanceof Error ? error.stack || error.message : String(error)
    deps.persistCrash(kind, detail, error instanceof Error ? error.message : String(error))
    const errorName = error instanceof Error ? error.name : 'Error'
    const configured = typeof deps.operatorUrl === 'function' ? deps.operatorUrl() : deps.operatorUrl
    const version = typeof deps.appVersion === 'function' ? deps.appVersion() : deps.appVersion
    void deliverCrashReport({
      version: version || 'app',
      os: deps.platform,
      errorName,
      stack: detail,
      operatorUrl: configured
    })
    if (duringQuit) deps.quitTrace.mark('FATAL_PERSIST_RETURNED')
    if (kind !== 'uncaughtException') return
    if (fatalHandled) {
      if (duringQuit) deps.quitTrace.mark('FATAL_ALREADY_HANDLED')
      return
    }
    fatalHandled = true
    if (duringQuit) deps.quitTrace.mark('FATAL_FIRST_DIALOG')
    void showFatalDialog(duringQuit)
  }

  return { onFatal }
}
