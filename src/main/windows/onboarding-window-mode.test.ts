import { describe, expect, it, vi } from 'vitest'
import { createOnboardingWindowModeController, type OnboardingWindowLike } from './onboarding-window-mode'

function makeWindow(): OnboardingWindowLike {
  return {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1512, height: 982 }),
    setBounds: vi.fn(),
    setMovable: vi.fn(),
    setResizable: vi.fn(),
    blur: vi.fn(),
    hide: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setMinimumSize: vi.fn(),
    setFullScreenable: vi.fn(),
    setSimpleFullScreen: vi.fn(),
    isSimpleFullScreen: vi.fn(() => false),
    setKiosk: vi.fn(),
    isKiosk: vi.fn(() => false)
  }
}

describe('createOnboardingWindowModeController', () => {
  it('switches onboarding from full-screen to a movable, resizable, unpinned window and back', () => {
    const win = makeWindow()
    const stopExclusiveLocks = vi.fn()
    const restoreExclusiveStage = vi.fn()
    const applyAlwaysOnTop = vi.fn()
    const onBoundsChange = vi.fn()
    const ctrl = createOnboardingWindowModeController({
      getWindow: () => win,
      isOnboardingLive: () => true,
      getDisplayForWindow: () => ({
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        workArea: { x: 0, y: 38, width: 1512, height: 890 }
      }),
      stopExclusiveLocks,
      restoreExclusiveStage,
      applyAlwaysOnTop,
      onBoundsChange
    })

    expect(ctrl.getState()).toEqual({ windowed: false })

    expect(ctrl.toggle()).toEqual({ windowed: true })
    expect(ctrl.isWindowed()).toBe(true)
    expect(stopExclusiveLocks).toHaveBeenCalledTimes(1)
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(false)
    expect(win.setResizable).toHaveBeenCalledWith(true)
    expect(win.setMovable).toHaveBeenCalledWith(true)
    expect(win.setMinimumSize).toHaveBeenCalledWith(760, 560)
    expect(win.setBounds).toHaveBeenCalledWith({ x: 151, y: 109, width: 1210, height: 748 }, false)
    expect(onBoundsChange).toHaveBeenCalledWith({ x: 151, y: 109, width: 1210, height: 748 })

    expect(ctrl.toggle()).toEqual({ windowed: false })
    expect(ctrl.isWindowed()).toBe(false)
    expect(win.setResizable).toHaveBeenLastCalledWith(false)
    expect(win.setMovable).toHaveBeenLastCalledWith(false)
    expect(restoreExclusiveStage).toHaveBeenCalledWith(win)
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(win)
  })

  it('refuses windowed mode when onboarding is not active', () => {
    const win = makeWindow()
    const ctrl = createOnboardingWindowModeController({
      getWindow: () => win,
      isOnboardingLive: () => false,
      getDisplayForWindow: () => ({
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
        workArea: { x: 0, y: 0, width: 1280, height: 760 }
      }),
      stopExclusiveLocks: vi.fn(),
      restoreExclusiveStage: vi.fn(),
      applyAlwaysOnTop: vi.fn()
    })
    expect(ctrl.toggle()).toEqual({ windowed: false })
    expect(win.setBounds).not.toHaveBeenCalled()
  })

  it('yieldForExternalApp unpins onboarding into windowed mode and blurs so System Settings opens on top', () => {
    const win = makeWindow()
    const stopExclusiveLocks = vi.fn()
    const ctrl = createOnboardingWindowModeController({
      getWindow: () => win,
      isOnboardingLive: () => true,
      getDisplayForWindow: () => ({
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        workArea: { x: 0, y: 38, width: 1512, height: 890 }
      }),
      stopExclusiveLocks,
      restoreExclusiveStage: vi.fn(),
      applyAlwaysOnTop: vi.fn()
    })
    ctrl.yieldForExternalApp()
    expect(ctrl.isWindowed()).toBe(true)
    expect(stopExclusiveLocks).toHaveBeenCalledTimes(1)
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(false)
    expect(win.blur).toHaveBeenCalledTimes(1)
  })

  it('yieldSettingsForBrowser hides Settings so Dust OAuth opens in front and restores it on completion', () => {
    const win = makeWindow()
    const applyAlwaysOnTop = vi.fn()
    const ctrl = createOnboardingWindowModeController({
      getWindow: () => win,
      isOnboardingLive: () => false,
      getDisplayForWindow: () => ({
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        workArea: { x: 0, y: 38, width: 1512, height: 890 }
      }),
      stopExclusiveLocks: vi.fn(),
      restoreExclusiveStage: vi.fn(),
      applyAlwaysOnTop
    })
    ctrl.yieldSettingsForBrowser()
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(false)
    expect(win.blur).toHaveBeenCalledTimes(1)
    expect(win.hide).toHaveBeenCalledTimes(1)

    ctrl.restoreFromBrowserHandoff()
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(win)
    expect(win.show).toHaveBeenCalledTimes(1)
    expect(win.focus).toHaveBeenCalledTimes(1)
  })

  it('yieldForExternalApp while Settings is open drops alwaysOnTop so Windows/macOS Settings opens in front and restores on focus', () => {
    const focusHandlers: Array<() => void> = []
    const win: OnboardingWindowLike = {
      ...makeWindow(),
      once: vi.fn((event: string, cb: () => void) => {
        if (event === 'focus') focusHandlers.push(cb)
      }) as unknown as OnboardingWindowLike['once']
    }
    const applyAlwaysOnTop = vi.fn()
    const ctrl = createOnboardingWindowModeController({
      getWindow: () => win,
      isOnboardingLive: () => false,
      getDisplayForWindow: () => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 }
      }),
      stopExclusiveLocks: vi.fn(),
      restoreExclusiveStage: vi.fn(),
      applyAlwaysOnTop
    })
    ctrl.yieldForExternalApp()
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(false)
    expect(win.blur).toHaveBeenCalledTimes(1)
    expect(applyAlwaysOnTop).not.toHaveBeenCalled()
    for (const cb of focusHandlers) cb()
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(win)
  })
})
