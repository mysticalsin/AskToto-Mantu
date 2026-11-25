/** The slice of BrowserWindow the first-show scheduler reads. */
export interface FirstShowWindow {
  isDestroyed(): boolean
  once(event: 'ready-to-show', listener: () => void): unknown
  removeListener(event: 'ready-to-show', listener: () => void): unknown
}

/** How long a window waits for 'ready-to-show' before it is shown anyway. Act 1 still appears promptly. */
export const FIRST_SHOW_FALLBACK_MS = 150

export interface FirstShowOptions {
  /** Runs immediately before `show`, on either trigger: the window's last setBounds, so none follows its first show. */
  settleBounds?: () => void
  fallbackMs?: number
  /** For a window built with paintWhenInitiallyHidden:false, which never emits 'ready-to-show': show in the next task
   *  (setImmediate) instead of waiting for the fallback timer. */
  nextTask?: boolean
}

/** M2-0031, F11: the boot overlay (and the coach edge) is constructed hidden and shown by this, so the native
 *  construction and the native first show never share one main-thread task, and a transparent frameless window is
 *  never shown half painted or at bounds that are not final. `show` runs at most once, on 'ready-to-show' or after
 *  `fallbackMs`, whichever comes first, and always right after `settleBounds`. It is never gated on renderer JS
 *  or a load event, so Act 1 still appears. A destroyed window is not shown. */
export function scheduleFirstShow(win: FirstShowWindow, show: () => void, options: FirstShowOptions = {}): void {
  let done = false
  const run = (): void => {
    if (done) return
    done = true
    if (options.nextTask) clearImmediate(pending as ReturnType<typeof setImmediate>)
    else clearTimeout(pending as ReturnType<typeof setTimeout>)
    win.removeListener('ready-to-show', run)
    if (win.isDestroyed()) return
    try {
      options.settleBounds?.()
    } catch {
      /* headless, or the window went away: the show below decides */
    }
    if (win.isDestroyed()) return
    show()
  }
  const pending = options.nextTask ? setImmediate(run) : setTimeout(run, options.fallbackMs ?? FIRST_SHOW_FALLBACK_MS)
  win.once('ready-to-show', run)
}

let bootFirstShowDeferred = false

/** True only while withBootFirstShowDeferred runs boot's createWindow, so only the boot window is built hidden.
 *  Every other createWindow caller (replay handoff, recovery) keeps the synchronous constructor show. */
export function isBootFirstShowDeferred(): boolean {
  return bootFirstShowDeferred
}

/** Runs boot's createWindow so its native construction is one task and its first show the next. */
export function withBootFirstShowDeferred(create: () => void): void {
  bootFirstShowDeferred = true
  try {
    create()
  } finally {
    bootFirstShowDeferred = false
  }
}

/** M2-0516: runs `navigate` for a window just constructed. Deferred (boot's window only), it runs in its own
 *  task, the one right after the constructor's, and ahead of a first show scheduled after this call: immediates
 *  run in order, and 'ready-to-show' cannot come before a navigation. A deferred navigation is skipped when the
 *  window was replaced or destroyed before its turn, and its throw goes to `fail` instead of escaping the task.
 *  Not deferred (replay handoff, recovery), it runs synchronously in the constructing task, throws included. */
export function navigateWindow<W extends FirstShowWindow>(
  deferred: boolean,
  win: W,
  current: () => unknown,
  navigate: (win: W) => void,
  fail: (error: unknown) => void
): void {
  if (!deferred) return navigate(win)
  setImmediate(() => {
    if (current() !== win || win.isDestroyed()) return
    try {
      navigate(win)
    } catch (error) {
      fail(error)
    }
  })
}

/** scheduleFirstShow for a window that may be replaced before its first show: `show` runs only while
 *  `current()` is still this window, and a throwing show (headless) is swallowed. */
export function scheduleCurrentFirstShow<W extends FirstShowWindow>(
  win: W,
  current: () => unknown,
  show: (win: W) => void,
  settleBounds?: (win: W) => void
): void {
  scheduleFirstShow(
    win,
    () => {
      if (current() !== win) return
      try {
        show(win)
      } catch {
        /* headless */
      }
    },
    { nextTask: true, settleBounds: settleBounds ? () => current() === win && settleBounds(win) : undefined }
  )
}
