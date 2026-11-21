import { QUIT_BUDGET_MS } from '@shared/window-visibility'
import type { QuitTrace } from './quit-trace'

type BeforeQuitEvent = { defaultPrevented: boolean; preventDefault(): void }
type QuitLifecycleApp = {
  on(event: 'window-all-closed' | 'quit', listener: () => void): unknown
  on(event: 'before-quit', listener: (event: BeforeQuitEvent) => void): unknown
  on(event: 'will-quit', listener: () => void): unknown
  quit(): void
  /** Skips before-quit. Used when a handler would preventDefault forever. */
  exit?(code?: number): void
  isReady(): boolean
  getPath(name: 'userData'): string
}
type QuitWindow = { isDestroyed(): boolean; webContents: { send(channel: string, ...args: unknown[]): void } }
type SpeechPackQuit = {
  beforeQuit(event: BeforeQuitEvent, quit: () => void, meetingFlushPending: boolean): void
} | null

/** Flush wait. The hard stop is QUIT_DEADLINE_MS, which is the same 3000 as QUIT_BUDGET_MS and does not ask before-quit again. */
export const QUIT_FLUSH_CEILING_MS = 2_000
export const QUIT_DEADLINE_MS = 3_000
export { QUIT_BUDGET_MS }

export function installAppQuitLifecycle(
  app: QuitLifecycleApp,
  deps: {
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
    /** SIGTERM then SIGKILL every owned child. Must finish inside the 3000 ms deadline, before app.exit. */
    stopOwnedChildren?(): void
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
): { acknowledgeQuitFlush(): void } {
  let inputShutdownBegun = false
  let resolveQuitFlush: (() => void) | null = null
  let forcing = false
  let deadline: ReturnType<typeof setTimeout> | null = null
  const clearDeadline = (): void => {
    if (deadline) clearTimeout(deadline)
    deadline = null
  }
  const guarded = (event: BeforeQuitEvent): BeforeQuitEvent => ({
    get defaultPrevented() {
      return event.defaultPrevented
    },
    preventDefault() {
      if (!forcing) event.preventDefault()
    }
  })
  const stopChildrenThenClearOwner = (): void => {
    try {
      deps.stopOwnedChildren?.()
    } catch (error) {
      deps.warn('[quit] stopping child processes failed', error)
    }
    try {
      deps.invalidateCloudSttOwner()
    } catch (error) {
      deps.warn('[quit] clearing the speech owner failed', error)
    }
  }
  app.on('window-all-closed', () => {
    deps.quitTrace.mark('WINDOW_ALL_CLOSED')
    // Overlay app: stay alive in tray; quit only via tray/menu.
  })

  app.on('before-quit', (event) => {
    deps.quitTrace.requestQuit()
    deps.quitTrace.mark('BEFORE_QUIT_ENTER')
    if (!deadline && !forcing) {
      deadline = setTimeout(() => {
        deadline = null
        forcing = true
        deps.markQuitFlushDone()
        resolveQuitFlush = null
        stopChildrenThenClearOwner()
        if (app.exit) app.exit(0)
        else app.quit()
      }, QUIT_DEADLINE_MS)
    }
    if (forcing) return
    if (!inputShutdownBegun) {
      inputShutdownBegun = true
      deps.beginInputShutdown()
    }
    deps.speechPackDesktop()?.beforeQuit(guarded(event), () => app.quit(), deps.meetingFlushPending())
  })

  app.on('before-quit', (event) => {
    if (forcing || deps.isQuitFlushDone() || !deps.meetingFlushPending()) return
    const window = deps.window()
    if (!window || window.isDestroyed()) return
    event.preventDefault()
    deps.markQuitFlushDone()
    let ceiling: ReturnType<typeof setTimeout> | null = null
    resolveQuitFlush = () => {
      resolveQuitFlush = null
      if (ceiling) clearTimeout(ceiling)
      app.quit()
    }
    try {
      window.webContents.send(deps.hotkeyChannel, 'quit-flush')
    } catch {
      /* window may already be gone: the ceiling still ends the wait */
    }
    ceiling = setTimeout(() => resolveQuitFlush?.(), QUIT_FLUSH_CEILING_MS)
  })

  let speechShutdownDone = false
  app.on('before-quit', (event) => {
    const speechDesktop = deps.speechDesktop()
    if (forcing || event.defaultPrevented || speechShutdownDone || !speechDesktop) return
    event.preventDefault()
    speechShutdownDone = true
    const disposal = speechDesktop.dispose()
    void disposal.then(
      () => {
        deps.quitTrace.mark('SPEECH_DISPOSE_SETTLED')
        deps.quitTrace.mark('SPEECH_QUIT_RESUME')
        deps.quitTrace.call('SPEECH_RESUME', () => app.quit())
      },
      (error: unknown) => {
        deps.quitTrace.mark('SPEECH_DISPOSE_REJECTED')
        deps.quitTrace.mark('SPEECH_QUIT_RESUME')
        deps.quitTrace.call('SPEECH_RESUME', () => app.quit())
        throw error
      }
    )
  })

  app.on('before-quit', (event) => {
    deps.quitTrace.mark(event.defaultPrevented ? 'BEFORE_QUIT_PREVENTED' : 'BEFORE_QUIT_ALLOWED')
  })
  app.on('quit', () => deps.quitTrace.mark('APP_QUIT'))

  app.on(
    'will-quit',
    deps.wrapLifecycleListener('app_quit', () => {
      clearDeadline()
      deps.quitTrace.mark('WILL_QUIT_CLEANUP_ENTER')
      stopChildrenThenClearOwner()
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
  )
  return {
    acknowledgeQuitFlush: () => resolveQuitFlush?.()
  }
}
