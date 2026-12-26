import { describe, expect, it } from 'vitest'
import { overlayAppWindow } from './overlay-app-window'

// Métis stays out of both the Windows Taskbar and the macOS Dock/app switcher while open.
describe('overlayAppWindow', () => {
  const win = (onboardingLive: boolean, transparent: boolean, keepOnTop = false) =>
    overlayAppWindow({ platform: 'win32', onboardingLive, transparent, keepOnTop })

  it('Windows overlay by default: hidden from taskbar, minimizable, not pinned above other apps', () => {
    expect(win(false, true)).toEqual({ skipTaskbar: true, minimizable: true, pinnedOnTop: false })
  })

  it('Windows overlay with "Keep Métis above other windows": pinned, hidden from taskbar, minimizable', () => {
    expect(win(false, true, true)).toEqual({ skipTaskbar: true, minimizable: true, pinnedOnTop: true })
  })

  it('Windows full-screen first-run tour is never pinned and stays hidden from taskbar', () => {
    expect(win(true, false, true)).toEqual({ skipTaskbar: true, minimizable: true, pinnedOnTop: false })
  })

  it('macOS overlay keeps the overlay chrome: out of the Dock switcher, not minimizable, pinned', () => {
    expect(
      overlayAppWindow({ platform: 'darwin', onboardingLive: false, transparent: true, keepOnTop: false })
    ).toEqual({
      skipTaskbar: true,
      minimizable: false,
      pinnedOnTop: true
    })
  })

  // macOS full-screen stage (tour, lady screen, post-SSO return) stays pinned at screen-saver level so it covers
  // the macOS menu bar and Dock edge-to-edge on Electron 43+, while allowing OS minimize so users can step away
  // to another app and restore from the Dock or menu-bar tray; auth-browser-focus yields before launching SSO.
  it('macOS full-screen stage stays pinned above menu bar and Dock while remaining minimizable', () => {
    for (const keepOnTop of [false, true]) {
      expect(overlayAppWindow({ platform: 'darwin', onboardingLive: true, transparent: false, keepOnTop })).toEqual({
        skipTaskbar: true,
        minimizable: true,
        pinnedOnTop: true
      })
    }
  })

  it('macOS windowed onboarding drops always-on-top pinning so users can switch apps freely', () => {
    expect(
      overlayAppWindow({
        platform: 'darwin',
        onboardingLive: true,
        transparent: false,
        keepOnTop: true,
        onboardingWindowed: true
      })
    ).toEqual({
      skipTaskbar: true,
      minimizable: true,
      pinnedOnTop: false
    })
  })
})
