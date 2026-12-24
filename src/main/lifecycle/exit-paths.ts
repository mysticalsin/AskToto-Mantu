import { flushHeldWrites } from '../infra/storage/held-writes'
import { finishLog } from '../logger'
import { cleanupDecryptedTemps } from '../transcripts'
import { settleQuitFlushForHardExit } from './app-quit-lifecycle'
import { subscribeWillQuit, type QuitListenerTarget } from './quit-listeners'

/**
 * Every deliberate way this process ends, each routed through one stopAll() (infra/process/stop-all.ts).
 *
 * app.quit() reaches will-quit, where the listener installed here stops every owned child. app.exit() skips
 * before-quit and will-quit, so the emergency hard exit and the fatal relaunch run stopAll() themselves,
 * immediately before app.exit(). hardExit also cancels an in-flight quit-flush. Temps, the updater, and auth
 * run once before exit: the caller's cleanupQuitResources when index supplies it, otherwise the tracked-temp
 * sweep. This module holds the only app.exit() calls in src/main. Nothing here waits for a child.
 *
 * Windows ends every process itself at a shutdown, a restart or a sign-out, and Electron then emits no will-quit. Its
 * windows still say session-end: what waits in memory for the disk is written there.
 */

interface SessionWindow {
  on(event: 'session-end', listener: () => void): unknown
}

/** The part of Electron's `app` the exit paths drive. */
export interface ExitApp {
  on(event: 'will-quit', listener: () => void): unknown
  on(event: 'browser-window-created', listener: (event: unknown, window: SessionWindow) => void): unknown
  removeListener?(event: 'will-quit', listener: () => void): unknown
  quit(): void
  exit(exitCode: number): void
  relaunch(): void
}

export interface ExitPathDeps {
  /** Stop every owned child process. */
  stopAll: () => void
  /** Mark this exit as deliberate, so the next boot does not count it as an early death. */
  closeBootWatch: () => void
  /** Temps, updater, and auth. will-quit runs the same work; app.exit() does not emit it. */
  cleanupQuitResources?: () => void
  warn: (...args: unknown[]) => void
}

export interface ExitPaths {
  /** The emergency quit (Cmd+Ctrl+Esc and the tray item). It is polite first: before-quit still flushes a live
   *  meeting. It exits hard after the grace, or at once on a second press. */
  forceQuit: () => void
  /** Exit now and start a fresh instance (onFatal's "Relaunch Métis"). A fatal is not a deliberate exit, so the
   *  boot watch stays open: a fatal during boot still counts as an early death. */
  exitAndRelaunch: () => void
}

/** before-quit gives a live meeting time to flush. Past this grace, politeness is the bug: a wedged renderer
 *  never answers and can keep the quit from completing. The 12s flush ceiling stays; hardExit cancels it. */
export const EMERGENCY_FORCE_QUIT_GRACE_MS = 4000

/** Run each quit cleanup on its own. One throw cannot skip the remaining steps or the exit that follows. */
export function runQuitCleanups(steps: readonly (() => void)[], warn: (message: string, error: unknown) => void): void {
  for (const step of steps) {
    try {
      step()
    } catch (error) {
      warn('[quit] resource cleanup failed', error)
    }
  }
}

const exitUnsubscribers = new WeakMap<object, () => void>()

/**
 * Register the will-quit teardown and build the two app.exit() paths. index.ts calls this once, at module top
 * level, so this will-quit subscriber is the first: a throwing listener registered later cannot skip it.
 * A second install on the same app replaces that subscriber instead of stacking another.
 */
export function installExitPaths(
  app: ExitApp,
  { stopAll, closeBootWatch, cleanupQuitResources, warn }: ExitPathDeps
): ExitPaths {
  exitUnsubscribers.get(app)?.()
  // ExitApp only types will-quit. The hub's target also names before-quit; Electron's app has both.
  const unsubscribe = subscribeWillQuit(app as unknown as QuitListenerTarget, () => {
    try {
      stopAll()
    } finally {
      // Last, so a save refused while the children stop is written too: Windows may still have held a file.
      flushHeldWrites()
      finishLog()
    }
  })
  exitUnsubscribers.set(app, unsubscribe)
  app.on('browser-window-created', (_event, window) => {
    window.on('session-end', () => {
      flushHeldWrites()
      finishLog()
    })
  })

  const releaseResources = (): void => {
    try {
      settleQuitFlushForHardExit()
    } catch (error) {
      warn('[force-quit] cancelling the quit flush failed', error)
    }
    if (cleanupQuitResources) {
      try {
        cleanupQuitResources()
      } catch (error) {
        warn('[force-quit] quit resource cleanup failed', error)
      }
      return
    }
    try {
      cleanupDecryptedTemps()
    } catch (error) {
      warn('[force-quit] sweeping decrypted temps failed', error)
    }
  }

  const hardExit = (): void => {
    // app.exit skips will-quit. Drop the flush continuation, then temps, updater, and auth, once.
    releaseResources()
    stopAll()
    flushHeldWrites() // app.exit() does not emit will-quit
    finishLog()
    try {
      closeBootWatch()
    } catch (error) {
      warn('[force-quit] closing the boot watch failed', error)
    }
    app.exit(0)
  }

  let watchdog: NodeJS.Timeout | null = null
  return {
    forceQuit: () => {
      // A second press means the first one did not get the process down. Stop asking.
      if (watchdog) {
        warn('[lifecycle] emergency quit pressed again — exiting now')
        hardExit()
        return
      }
      warn('[lifecycle] emergency graceful quit requested')
      app.quit()
      watchdog = setTimeout(() => {
        warn('[lifecycle] graceful quit did not complete — forcing exit')
        hardExit()
      }, EMERGENCY_FORCE_QUIT_GRACE_MS)
      // The watchdog must never be the handle that keeps a quitting process alive.
      watchdog.unref()
    },
    exitAndRelaunch: () => {
      // Same resource cleanup as forceQuit. Do not close the boot watch: a fatal is not a deliberate exit.
      releaseResources()
      stopAll()
      flushHeldWrites()
      finishLog()
      app.relaunch()
      app.exit(0)
    }
  }
}
