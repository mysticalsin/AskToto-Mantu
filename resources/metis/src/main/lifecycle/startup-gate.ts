/**
 * startup-gate.ts — the first thing a launch does, before any window, microphone, sidecar or usage event (G85/CAP-38).
 *
 *  1. Minimum OS (D-26): on an unsupported OS show the honest sentence once and quit; no lock, no user data touched.
 *  2. Single instance: take the lock; the losing launch quits having created nothing, and the running instance
 *     only receives the second launch's argv (reveal + deeplink handoff), never a second boot.
 *
 * Returns true when this launch may continue booting.
 */
import { evaluatePlatformSupport } from '../../shared/platform-support'
import type { StartupReasonCode } from './startup-reason'

export interface StartupApp {
  requestSingleInstanceLock(): boolean
  quit(): void
  on(
    event: 'second-instance',
    listener: (event: unknown, commandLine: string[], workingDirectory: string) => void
  ): unknown
}

export interface ClaimStartupArgs {
  app: StartupApp
  dialog: { showErrorBox(title: string, content: string): void }
  platform?: NodeJS.Platform
  systemVersion?: string
  /** A second launch focuses the existing window... */
  reveal: () => void
  /** ...and forwards only its argv (smoke probe, deeplink handoff); it never boots anything. */
  argv: (commandLine: readonly string[]) => unknown
  /** Resolved userData path; only its length is ever recorded. */
  userData?: string
  /** Leaves a content-free reason when the launch quits (WIN-LONGPATH). Quit waits for it when it returns a promise. */
  report?: (code: StartupReasonCode, userData: string | undefined) => Promise<void> | void
}

export function claimStartup({
  app,
  dialog,
  platform = process.platform,
  systemVersion = process.getSystemVersion?.(),
  reveal,
  argv,
  userData,
  report
}: ClaimStartupArgs): boolean {
  const quitWith = (code: StartupReasonCode): void => {
    let pending: Promise<void> | void
    try {
      pending = report?.(code, userData)
    } catch {
      pending = undefined
    }
    if (pending)
      void pending.then(
        () => app.quit(),
        () => app.quit()
      )
    else app.quit()
  }
  const support = evaluatePlatformSupport(platform, systemVersion)
  if (!support.supported) {
    try {
      dialog.showErrorBox('Métis can’t open', support.message)
    } catch {
      /* no display to show it on; still quit */
    }
    quitWith('unsupported_os')
    return false
  }
  if (!app.requestSingleInstanceLock()) {
    quitWith('single_instance_lock_denied')
    return false
  }
  app.on('second-instance', (_event, commandLine) => {
    reveal()
    argv(commandLine)
  })
  return true
}
