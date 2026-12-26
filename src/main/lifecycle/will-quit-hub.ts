import { app } from 'electron'

type WillQuitListener = () => void

const listeners: WillQuitListener[] = []
let installed = false

/**
 * One Electron `will-quit` listener for teardown that registers after `installExitPaths`.
 * The listener is installed on the first subscription, so these callbacks stay after `stopAll`.
 * Screen-marks keeps its own `app.once`: it is registered earlier, and sharing this listener
 * would pull that later teardown in front of owned-child shutdown.
 */
function dispatch(): void {
  const pending = listeners.splice(0, listeners.length)
  let failure: unknown
  for (const listener of pending) {
    try {
      listener()
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
}

function ensureInstalled(): void {
  if (installed) return
  try {
    app.on('will-quit', dispatch)
    installed = true
  } catch {
    /* app may be unavailable (tests, or quit before ready) */
  }
}

/** One-shot subscriber. Further calls share the listener installed by the first. */
export function subscribeWillQuit(listener: WillQuitListener): void {
  listeners.push(listener)
  ensureInstalled()
}
