import { holdQuitForWaitingSpeech } from './quit-waiting-speech'
import type { QuitTrace } from './quit-trace'
import { subscribeBeforeQuit, subscribeWillQuit, type BeforeQuitEvent } from './quit-listeners'

type QuitLifecycleApp = {
  on(event: 'window-all-closed' | 'quit', listener: () => void): unknown
  on(event: 'before-quit', listener: (event: BeforeQuitEvent) => void): unknown
  on(event: 'will-quit', listener: () => void): unknown
  quit(): void
  isReady(): boolean
  getPath(name: 'userData'): string
}
type QuitWindow = { isDestroyed(): boolean; webContents: { send(channel: string, ...args: unknown[]): void } }
type SpeechPackQuit = {
  beforeQuit(event: BeforeQuitEvent, quit: () => void, meetingFlushPending: boolean): void
} | null

/** Hard ceiling on how long quit waits for the renderer to flush a live meeting, and on any other
 *  before-quit gate (speech dispose, speech-pack shutdown). The ack ends the flush wait early. */
export const QUIT_FLUSH_CEILING_MS = 12_000

type ActiveQuitFlush = { cancel(): void }

/** The quit-flush wait hardExit must drop. app.exit skips will-quit, so the ceiling and a late ack
 *  would otherwise call app.quit() while the process is already leaving. Null when no flush is waiting. */
let activeQuitFlush: ActiveQuitFlush | null = null

/** Cancel an in-flight quit-flush without starting another quit. A no-op when nothing is waiting. */
export function settleQuitFlushForHardExit(): void {
  const active = activeQuitFlush
  activeQuitFlush = null
  if (!active) return
  try {
    active.cancel()
  } catch {
    /* hard exit must still reach app.exit */
  }
}

type QuitLifecycleDeps = {
  speechPackDesktop: () => SpeechPackQuit
  beginInputShutdown(): void
  quitTrace: QuitTrace
  isQuitFlushDone: () => boolean
  markQuitFlushDone: () => void
  meetingFlushPending: () => boolean
  window: () => QuitWindow | null
  hotkeyChannel: string
  speechDesktop: () => { dispose(): Promise<void> } | null
  invalidateCloudSttOwner(): void
  /** Permanently revoke microphone authority only after before-quit gates allow final shutdown. */
  shutdownInputSessions(): void
  setBootPowerSaveBlock(active: boolean): void
  endBootWatch(userData: string): void
  globalShortcut: { unregisterAll(): void }
  notifTimer: () => ReturnType<typeof setInterval> | null
  backgroundTimers: ReturnType<typeof setInterval>[]
  observability: () => { shutdownClean(uptimeSeconds: number): void } | null
  uptime(): number
  wrapLifecycleListener(name: string, listener: () => void): () => void
  warn(message: string, error: unknown): void
}

/** Drop direct app listeners without widening the public app type (Electron's overloads differ per event). */
function removeDirect(app: object, event: string, listener: () => void): void {
  const target = app as { removeListener?(event: string, listener: () => void): void }
  target.removeListener?.(event, listener)
}

const installed = new WeakMap<object, () => void>()

export function installAppQuitLifecycle(
  app: QuitLifecycleApp,
  deps: QuitLifecycleDeps
): { acknowledgeQuitFlush(): void } {
  installed.get(app)?.()

  let inputShutdownBegun = false
  let resolveQuitFlush: (() => void) | null = null
  let flushCeiling: ReturnType<typeof setTimeout> | null = null
  let speechShutdownDone = false
  let speechResumed = false
  let speechCeiling: ReturnType<typeof setTimeout> | null = null

  function disarmFlush(): void {
    if (resolveQuitFlush === finishFlush) resolveQuitFlush = null
    if (flushCeiling) clearTimeout(flushCeiling)
    flushCeiling = null
    if (activeQuitFlush?.cancel === disarmFlush) activeQuitFlush = null
  }

  function finishFlush(): void {
    if (resolveQuitFlush !== finishFlush) return
    disarmFlush()
    app.quit()
  }

  /**
   * Quits again once a gate has let go, always in a later task. macOS (Cmd+Q, logging out, shutting down) and a
   * termination signal ask from native code, which runs our promise callbacks before it notes that this request was
   * refused. A quit called in there is forgotten with that note: the windows close, will-quit never comes, and the app
   * stays without a window.
   */
  const quitAgain = (): void => {
    setImmediate(() => app.quit())
  }

  const onWindowAllClosed = (): void => {
    deps.quitTrace.mark('WINDOW_ALL_CLOSED')
    // Overlay app: stay alive in tray; quit only via tray/menu.
  }

  const onBeforeQuit = (event: BeforeQuitEvent): void => {
    deps.quitTrace.requestQuit()
    deps.quitTrace.mark('BEFORE_QUIT_ENTER')
    // Asked before anything is torn down, so keeping Métis open leaves the meeting as it was.
    if (holdQuitForWaitingSpeech(event, deps.window(), deps.meetingFlushPending, quitAgain)) return
    if (!inputShutdownBegun) {
      inputShutdownBegun = true
      deps.beginInputShutdown()
    }
    deps.speechPackDesktop()?.beforeQuit(event, quitAgain, deps.meetingFlushPending())

    // A flush already asked the renderer. A later quit (speech-pack's own resume, a second
    // app.quit()) must not walk past that wait: isQuitFlushDone is set when the flush STARTS.
    if (resolveQuitFlush) {
      event.preventDefault()
    } else if (!deps.isQuitFlushDone() && deps.meetingFlushPending()) {
      const window = deps.window()
      if (window && !window.isDestroyed()) {
        event.preventDefault()
        deps.markQuitFlushDone()
        resolveQuitFlush = finishFlush
        activeQuitFlush = { cancel: disarmFlush }
        try {
          window.webContents.send(deps.hotkeyChannel, 'quit-flush')
        } catch {
          /* window may already be gone: the ceiling still ends the wait */
        }
        flushCeiling = setTimeout(() => finishFlush(), QUIT_FLUSH_CEILING_MS)
      }
    }

    const speechDesktop = deps.speechDesktop()
    if (!event.defaultPrevented && !speechShutdownDone && speechDesktop) {
      event.preventDefault()
      speechShutdownDone = true
      const resumeSpeech = (outcome: 'settled' | 'rejected', error?: unknown): void => {
        if (speechResumed) return
        speechResumed = true
        if (speechCeiling) clearTimeout(speechCeiling)
        speechCeiling = null
        deps.quitTrace.mark(outcome === 'settled' ? 'SPEECH_DISPOSE_SETTLED' : 'SPEECH_DISPOSE_REJECTED')
        deps.quitTrace.mark('SPEECH_QUIT_RESUME')
        deps.quitTrace.call('SPEECH_RESUME', quitAgain)
        if (error !== undefined) throw error
      }
      // dispose() has no deadline of its own. Without this ceiling a hung worker holds quit forever.
      speechCeiling = setTimeout(() => resumeSpeech('rejected'), QUIT_FLUSH_CEILING_MS)
      const disposal = speechDesktop.dispose()
      void disposal.then(
        () => resumeSpeech('settled'),
        (error: unknown) => resumeSpeech('rejected', error)
      )
    }

    deps.quitTrace.mark(event.defaultPrevented ? 'BEFORE_QUIT_PREVENTED' : 'BEFORE_QUIT_ALLOWED')
  }

  const onQuit = (): void => deps.quitTrace.mark('APP_QUIT')

  const onWillQuit = deps.wrapLifecycleListener('app_quit', () => {
    deps.quitTrace.mark('WILL_QUIT_CLEANUP_ENTER')
    deps.invalidateCloudSttOwner()
    // before-quit may be prevented while the live meeting flushes. Keep capture authority available
    // through that graceful Stop/drain window; will-quit is the final, non-preventable teardown edge.
    deps.shutdownInputSessions()
    try {
      deps.setBootPowerSaveBlock(false)
      deps.endBootWatch(app.getPath('userData'))
    } catch (error) {
      deps.warn('[will-quit] endBootWatch failed', error)
    }
    if (app.isReady()) {
      try {
        deps.globalShortcut.unregisterAll()
      } catch (error) {
        deps.warn('[will-quit] globalShortcut.unregisterAll failed', error)
      }
    }
    const notifTimer = deps.notifTimer()
    if (notifTimer) clearInterval(notifTimer)
    for (const timer of deps.backgroundTimers) {
      try {
        clearInterval(timer)
      } catch {
        /* already cleared */
      }
    }
    deps.backgroundTimers.length = 0
    try {
      deps.observability()?.shutdownClean(deps.uptime())
    } catch (error) {
      deps.warn('[will-quit] observability.shutdownClean failed', error)
    }
    deps.quitTrace.mark('WILL_QUIT_CLEANUP_EXIT')
  })

  app.on('window-all-closed', onWindowAllClosed)
  app.on('quit', onQuit)
  const unsubscribeBefore = subscribeBeforeQuit(app, onBeforeQuit)
  const unsubscribeWill = subscribeWillQuit(app, onWillQuit)

  const dispose = (): void => {
    disarmFlush()
    if (speechCeiling) clearTimeout(speechCeiling)
    speechCeiling = null
    resolveQuitFlush = null
    removeDirect(app, 'window-all-closed', onWindowAllClosed)
    removeDirect(app, 'quit', onQuit)
    unsubscribeBefore()
    unsubscribeWill()
    if (installed.get(app) === dispose) installed.delete(app)
  }
  installed.set(app, dispose)

  return {
    acknowledgeQuitFlush: () => resolveQuitFlush?.()
  }
}
