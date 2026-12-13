/**
 * Foreground browser handoff for interactive SSO sign-in (macOS + Windows).
 *
 * Métis runs as an always-on-top ('screen-saver' level) floating overlay. Calling
 * `shell.openExternal(url)` while the overlay stays pinned at 'screen-saver' leaves the
 * system browser obscured or unfocused behind Métis so the user sits waiting.
 *
 * This helper yields the overlay right before launching the browser with `{ activate: true }`,
 * and provides a safe restore callback (run in `finally`) to bring Métis back to the front
 * once sign-in completes, fails, or is cancelled.
 */

export interface SsoOverlayBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface SsoOverlayWindow {
  isDestroyed(): boolean
  isAlwaysOnTop?(): boolean
  getBounds?(): SsoOverlayBounds
  setBounds?(bounds: SsoOverlayBounds, animate?: boolean): void
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver' | 'floating' | 'normal', relativeLevel?: number): void
  moveTop?(): void
  blur(): void
  show(): void
  focus(): void
}

export interface SsoBrowserHandoff {
  beforeOpenBrowser: () => void
  restoreOverlay: () => void
}

/**
 * Create a matched yield/restore pair for one interactive SSO attempt.
 * Idempotent and safe even if the window closes mid-flow.
 */
export function createSsoOverlayHandoff(
  getWindow: () => SsoOverlayWindow | null | undefined,
  relativeLevel = 0
): SsoBrowserHandoff {
  let yielded = false
  let wasPinned = true
  let savedBounds: SsoOverlayBounds | null = null
  return {
    beforeOpenBrowser() {
      const w = getWindow()
      if (!w || w.isDestroyed()) return
      yielded = true
      try {
        wasPinned = typeof w.isAlwaysOnTop === 'function' ? w.isAlwaysOnTop() : true
        savedBounds = typeof w.getBounds === 'function' ? { ...w.getBounds() } : null
        if (wasPinned) w.setAlwaysOnTop(false)
        w.blur()
      } catch {
        /* best-effort window handoff */
      }
    },
    restoreOverlay() {
      if (!yielded) return
      yielded = false
      const w = getWindow()
      if (!w || w.isDestroyed()) return
      try {
        if (wasPinned) {
          w.setAlwaysOnTop(true, 'screen-saver', relativeLevel)
          if (savedBounds) w.setBounds?.(savedBounds, false)
          w.moveTop?.()
        }
        w.show()
        w.focus()
      } catch {
        /* best-effort window restore */
      } finally {
        savedBounds = null
      }
    }
  }
}

/** Open the SSO authorization URL while explicitly activating the user's browser in the foreground. */
export async function openSsoUrlInForeground(
  url: string,
  deps: {
    openExternal: (target: string, options?: { activate?: boolean }) => Promise<void>
    beforeOpenBrowser?: () => void
  }
): Promise<void> {
  deps.beforeOpenBrowser?.()
  await deps.openExternal(url, { activate: true })
}
