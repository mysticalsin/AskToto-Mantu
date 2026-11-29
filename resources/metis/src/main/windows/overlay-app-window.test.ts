import { describe, expect, it } from 'vitest'
import { overlayAppWindow } from './overlay-app-window'

// Owner report (2026-11-18, Windows): Métis covered everything, could not be minimized and had no taskbar button
// (only the tray icon by the clock). On Windows it is now an ordinary app window; staying above other windows is an
// explicit setting. macOS keeps the overlay chrome it had.
describe('overlayAppWindow', () => {
  const win = (onboardingLive: boolean, transparent: boolean, keepOnTop = false) =>
    overlayAppWindow({ platform: 'win32', onboardingLive, transparent, keepOnTop })

  it('Windows overlay by default: taskbar button, minimizable, not pinned above other apps', () => {
    expect(win(false, true)).toEqual({ skipTaskbar: false, minimizable: true, pinnedOnTop: false })
  })

  it('Windows overlay with "Keep Métis above other windows": pinned, still in the taskbar and minimizable', () => {
    expect(win(false, true, true)).toEqual({ skipTaskbar: false, minimizable: true, pinnedOnTop: true })
  })

  it('Windows full-screen first-run tour is never pinned, even with keepOnTop', () => {
    expect(win(true, false, true)).toEqual({ skipTaskbar: false, minimizable: true, pinnedOnTop: false })
  })

  it('Linux matches Windows: a taskbar button, minimizable, pinned only when asked', () => {
    expect(overlayAppWindow({ platform: 'linux', onboardingLive: false, transparent: true, keepOnTop: false })).toEqual({
      skipTaskbar: false,
      minimizable: true,
      pinnedOnTop: false
    })
    expect(overlayAppWindow({ platform: 'linux', onboardingLive: false, transparent: true, keepOnTop: true })).toEqual({
      skipTaskbar: false,
      minimizable: true,
      pinnedOnTop: true
    })
    expect(overlayAppWindow({ platform: 'linux', onboardingLive: true, transparent: false, keepOnTop: true })).toEqual({
      skipTaskbar: false,
      minimizable: true,
      pinnedOnTop: false
    })
  })

  it('macOS keeps the overlay chrome: out of the Dock switcher, not minimizable, pinned', () => {
    for (const onboardingLive of [true, false]) {
      expect(overlayAppWindow({ platform: 'darwin', onboardingLive, transparent: !onboardingLive, keepOnTop: false })).toEqual({
        skipTaskbar: true,
        minimizable: false,
        pinnedOnTop: true
      })
    }
  })
})
