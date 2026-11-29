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

export interface StageRect {
  x: number
  y: number
  width: number
  height: number
}

/** The slice of a window whose first opaque frame must already be its final rect. */
export interface SettledShowWindow {
  isDestroyed(): boolean
  setOpacity(opacity: number): void
  getBounds(): StageRect
  /** Present when this is a real BrowserWindow. The poster probe is skipped for fakes that omit it. */
  webContents?: {
    executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
    /** When present, the first opaque frame must already show the hero, not the bare shell. */
    capturePage?: () => Promise<{ toBitmap?: () => Uint8Array }>
  }
}

/**
 * True once the static hero bed, or the React poster that replaces it, has decoded.
 * A broken image fails open. An empty document stays false so about:blank is not the first frame.
 * The hero mp4 is intentionally not consulted.
 */
export const EXCLUSIVE_POSTER_READY =
  '(() => { try {' +
  ' const ready = (img) => !!img && img.complete && img.naturalWidth > 0;' +
  ' const failed = (img) => !!img && img.complete && img.naturalWidth === 0;' +
  " const bed = document.getElementById('boot-bed-img');" +
  " const hero = document.querySelector('img.onboard-hero-poster');" +
  ' const imgs = [bed, hero].filter(Boolean);' +
  ' if (imgs.some(ready)) return true;' +
  ' if (imgs.length > 0 && imgs.every(failed)) return true;' +
  ' return false; } catch (e) { return true; } })()'

const presentedExclusive = new WeakSet<object>()
const settlingExclusive = new WeakSet<object>()

const sameStage = (a: StageRect, b: StageRect): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** Bare shell frames measured about 6–20. The hero poster measures about 89. */
export const EXCLUSIVE_POSTER_MIN_LUMA = 40

/** Mean luma of a BGRA bitmap. Null when the capture is empty. */
export function bitmapLuma(bitmap: Uint8Array | undefined): number | null {
  if (!bitmap || bitmap.length < 4) return null
  const pixels = Math.floor(bitmap.length / 4)
  const stride = Math.max(1, Math.floor(pixels / 80))
  let sum = 0
  let n = 0
  for (let pixel = 0; pixel < pixels; pixel += stride) {
    const i = pixel * 4
    sum += bitmap[i] * 0.07 + bitmap[i + 1] * 0.72 + bitmap[i + 2] * 0.21
    n += 1
  }
  return n ? sum / n : null
}

/**
 * macOS fits a full-display window into the work area, or nudges it by a pixel, in the first few hundred
 * milliseconds after show. Measured on the built-in panel: the wrong rect arrived as late as 261 ms, and
 * the correcting setBounds is itself a visible resize if the window is already opaque.
 */
export const EXCLUSIVE_SETTLE_MIN_MS = 280
export const EXCLUSIVE_SETTLE_HOLD_MS = 128
/** Reveal anyway so a display that never accepts the rect cannot leave the tour invisible. */
export const EXCLUSIVE_SETTLE_BUDGET_MS = 1200

/** 0 until the first opaque frame is allowed. Callers that repaint chrome during the hold stay transparent. */
export function exclusiveFirstFrameOpacity(win: object): 0 | 1 {
  if (presentedExclusive.has(win)) return 1
  return 0
}

function releaseExclusive(win: SettledShowWindow): void {
  settlingExclusive.delete(win)
  presentedExclusive.add(win)
  try {
    win.setOpacity(1)
  } catch {
    /* headless */
  }
}

function abandonExclusive(win: object): void {
  settlingExclusive.delete(win)
}

/**
 * Show the exclusive stage immediately (FITO-185-Z) and keep it transparent until the repaired rect has
 * held. A show that lands while a hold is in progress does not raise opacity. A later show of a window
 * that already settled does not dip it again.
 */
export function presentExclusiveOnboarding(
  win: SettledShowWindow,
  show: () => void,
  repair: () => StageRect,
  schedule: (fn: () => void, ms: number) => void = (fn, ms) => {
    const timer = setTimeout(fn, ms)
    if (typeof timer.unref === 'function') timer.unref()
  },
  now: () => number = Date.now,
  budgetMs = EXCLUSIVE_SETTLE_BUDGET_MS,
  minMs = EXCLUSIVE_SETTLE_MIN_MS,
  holdMs = EXCLUSIVE_SETTLE_HOLD_MS
): void {
  if (win.isDestroyed()) return
  if (settlingExclusive.has(win)) {
    try {
      win.setOpacity(0)
    } catch {
      /* headless */
    }
    try {
      show()
    } catch {
      /* headless */
    }
    return
  }
  if (presentedExclusive.has(win)) {
    try {
      win.setOpacity(1)
    } catch {
      /* headless */
    }
    try {
      show()
    } catch {
      /* headless */
    }
    return
  }
  settlingExclusive.add(win)
  try {
    win.setOpacity(0)
  } catch {
    /* headless */
  }
  try {
    show()
  } catch {
    /* headless: still settle, so a later successful show is not the inset frame */
  }
  if (win.isDestroyed()) {
    abandonExclusive(win)
    return
  }
  const start = now()
  let stableSince: number | null = null
  let sawMismatch = false
  let failedStreak = 0
  const probe = win.webContents?.executeJavaScript
  let poster: boolean | null = typeof probe === 'function' ? null : true
  let posterFlight: Promise<void> | null = null
  const askPoster = (): void => {
    if (poster === true || posterFlight || typeof probe !== 'function') return
    const contents = win.webContents
    if (!contents) return
    posterFlight = Promise.resolve()
      .then(() => contents.executeJavaScript(EXCLUSIVE_POSTER_READY, true))
      .then(async (value) => {
        if (value !== true) return
        if (typeof contents.capturePage !== 'function') {
          poster = true
          return
        }
        const image = await contents.capturePage()
        const luma = bitmapLuma(image?.toBitmap?.())
        if (luma != null && luma >= EXCLUSIVE_POSTER_MIN_LUMA) poster = true
      })
      .catch(() => {
        /* page not ready yet: the budget still reveals */
      })
      .then(() => {
        posterFlight = null
      })
  }
  const tick = (): void => {
    if (win.isDestroyed()) {
      abandonExclusive(win)
      return
    }
    let settled = false
    try {
      // getBounds is the rect from before this repair. A repair that only sticks on the next read
      // must not count as already held.
      settled = sameStage(win.getBounds(), repair())
      failedStreak = 0
    } catch {
      failedStreak += 1
    }
    askPoster()
    const t = now()
    if (!settled) {
      if (failedStreak === 0) sawMismatch = true
      stableSince = null
    } else if (stableSince === null) {
      stableSince = t
    }
    const elapsed = t - start
    const held = stableSince === null ? 0 : t - stableSince
    const matched = settled && held >= holdMs && (sawMismatch || elapsed >= minMs)
    const painted = poster === true
    const boundsReady = matched || failedStreak >= 2
    if ((boundsReady && painted) || elapsed >= budgetMs) {
      releaseExclusive(win)
      return
    }
    schedule(tick, 16)
  }
  schedule(tick, 0)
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
