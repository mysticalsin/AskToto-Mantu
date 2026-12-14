import type { BrowserWindow } from 'electron'
import {
  ONBOARDING_WINDOWED_MIN_HEIGHT,
  ONBOARDING_WINDOWED_MIN_WIDTH,
  onboardingWindowedBounds,
  type OnboardingRect,
  type OnboardingWindowState
} from '@shared/onboarding-window'

export interface OnboardingWindowLike
  extends Pick<BrowserWindow, 'isDestroyed' | 'getBounds' | 'setBounds' | 'setMovable' | 'setResizable'> {
  blur?: BrowserWindow['blur']
  hide?: BrowserWindow['hide']
  show?: BrowserWindow['show']
  focus?: BrowserWindow['focus']
  once?: BrowserWindow['once']
  setAlwaysOnTop?: BrowserWindow['setAlwaysOnTop']
  setMinimumSize?: BrowserWindow['setMinimumSize']
  setFullScreenable?: BrowserWindow['setFullScreenable']
  setSimpleFullScreen?: BrowserWindow['setSimpleFullScreen']
  isSimpleFullScreen?: BrowserWindow['isSimpleFullScreen']
  setKiosk?: BrowserWindow['setKiosk']
  isKiosk?: BrowserWindow['isKiosk']
}

export interface OnboardingWindowModeDeps {
  getWindow: () => OnboardingWindowLike | null
  isOnboardingLive: () => boolean
  getDisplayForWindow: (w: OnboardingWindowLike) => { bounds: OnboardingRect; workArea: OnboardingRect }
  stopExclusiveLocks: () => void
  restoreExclusiveStage: (w: OnboardingWindowLike) => void
  applyAlwaysOnTop: (w: OnboardingWindowLike) => void
  onBoundsChange?: (rect: OnboardingRect) => void
}

export interface OnboardingWindowModeController {
  isWindowed: () => boolean
  reset: () => void
  getState: () => OnboardingWindowState
  setWindowed: (next: boolean) => OnboardingWindowState
  toggle: () => OnboardingWindowState
  yieldForExternalApp: () => void
  yieldSettingsForBrowser: () => void
  restoreFromBrowserHandoff: () => void
}

/**
 * Manages the user-requested toggle between full-screen onboarding and a movable, resizable,
 * unpinned desktop window during onboarding across macOS and Windows.
 */
export function createOnboardingWindowModeController(deps: OnboardingWindowModeDeps): OnboardingWindowModeController {
  let windowed = false
  let browserHandoffHidden = false

  const reset = (): void => {
    windowed = false
    browserHandoffHidden = false
  }

  const getState = (): OnboardingWindowState => ({
    windowed: windowed && deps.isOnboardingLive()
  })

  const setWindowed = (next: boolean): OnboardingWindowState => {
    const w = deps.getWindow()
    if (!w || w.isDestroyed() || !deps.isOnboardingLive()) {
      windowed = false
      return { windowed: false }
    }
    if (next === windowed) return { windowed }

    if (next) {
      windowed = true
      deps.stopExclusiveLocks()
      try {
        if (typeof w.isSimpleFullScreen === 'function' && w.isSimpleFullScreen()) w.setSimpleFullScreen?.(false)
        if (typeof w.isKiosk === 'function' && w.isKiosk()) w.setKiosk?.(false)
      } catch {
        /* headless */
      }
      try {
        w.setAlwaysOnTop?.(false)
        w.setFullScreenable?.(false)
        w.setMinimumSize?.(ONBOARDING_WINDOWED_MIN_WIDTH, ONBOARDING_WINDOWED_MIN_HEIGHT)
        w.setResizable(true)
        w.setMovable(true)
      } catch {
        /* headless */
      }
      const display = deps.getDisplayForWindow(w)
      const rect = onboardingWindowedBounds(display.workArea)
      try {
        w.setBounds(rect, false)
        // Windows rescales setBounds when leaving full-screen/kiosk or crossing DPI boundaries; apply twice.
        if (process.platform === 'win32') w.setBounds(rect, false)
      } catch {
        /* headless */
      }
      deps.onBoundsChange?.(rect)
      return { windowed: true }
    }

    windowed = false
    try {
      w.setMinimumSize?.(1, 1)
      w.setResizable(false)
      w.setMovable(false)
    } catch {
      /* headless */
    }
    deps.restoreExclusiveStage(w)
    deps.applyAlwaysOnTop(w)
    return { windowed: false }
  }

  const toggle = (): OnboardingWindowState => setWindowed(!windowed)

  const yieldForExternalApp = (): void => {
    const w = deps.getWindow()
    if (!w || w.isDestroyed()) return
    if (deps.isOnboardingLive()) {
      if (!windowed) setWindowed(true)
    } else {
      // Settings/overlay may be pinned always-on-top (Windows keepOnTop or macOS screen-saver level).
      // Drop pinning temporarily so OS Settings / System Settings opens IN FRONT, and restore on focus.
      try {
        w.setAlwaysOnTop?.(false)
        w.once?.('focus', () => {
          if (!w.isDestroyed()) deps.applyAlwaysOnTop(w)
        })
      } catch {
        /* headless */
      }
    }
    try {
      w.blur?.()
    } catch {
      /* headless */
    }
  }

  /** Hide Settings/overlay when opening an external browser OAuth flow (e.g. Dust) so the browser opens in front. */
  const yieldSettingsForBrowser = (): void => {
    const w = deps.getWindow()
    if (!w || w.isDestroyed()) return
    if (deps.isOnboardingLive()) {
      yieldForExternalApp()
      return
    }
    browserHandoffHidden = true
    try {
      w.setAlwaysOnTop?.(false)
      w.blur?.()
      w.hide?.()
    } catch {
      /* headless */
    }
  }

  const restoreFromBrowserHandoff = (): void => {
    if (!browserHandoffHidden) return
    browserHandoffHidden = false
    const w = deps.getWindow()
    if (!w || w.isDestroyed()) return
    deps.applyAlwaysOnTop(w)
    try {
      w.show?.()
      w.focus?.()
    } catch {
      /* headless */
    }
  }

  return {
    isWindowed: () => windowed && deps.isOnboardingLive(),
    reset,
    getState,
    setWindowed,
    toggle,
    yieldForExternalApp,
    yieldSettingsForBrowser,
    restoreFromBrowserHandoff
  }
}
