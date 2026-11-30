import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  setBounds: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: class FakeBrowserWindow {
    setBounds = h.setBounds
    setAlwaysOnTop = vi.fn()
    setIgnoreMouseEvents = vi.fn()
    setFocusable = vi.fn()
    setContentProtection = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    loadURL = vi.fn()
    loadFile = vi.fn()
    showInactive = vi.fn()
    hide = vi.fn()
    destroy = vi.fn()
    isDestroyed = vi.fn(() => false)
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn()
    }
  }
}))

import { createAnnotationWindow } from './annotation-window'

const REAL_PLATFORM = process.platform
const setPlatform = (platform: NodeJS.Platform): void =>
  void Object.defineProperty(process, 'platform', { value: platform, configurable: true })

afterEach(() => {
  setPlatform(REAL_PLATFORM)
  h.setBounds.mockReset()
})

describe('createAnnotationWindow mixed-DPI placement', () => {
  it('applies setBounds twice on win32 via placeWindowOn so mixed-DPI monitors land at full size', () => {
    setPlatform('win32')
    const handle = createAnnotationWindow({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      preload: '/tmp/annotation.js',
      devUrl: null,
      file: '/tmp/annotation.html'
    })
    const target = { x: 1920, y: 0, width: 2560, height: 1440 }
    handle.setBounds(target)
    expect(h.setBounds).toHaveBeenCalledTimes(2)
    expect(h.setBounds).toHaveBeenNthCalledWith(1, target, false)
    expect(h.setBounds).toHaveBeenNthCalledWith(2, target, false)
  })

  it('applies setBounds once without animation on darwin', () => {
    setPlatform('darwin')
    const handle = createAnnotationWindow({
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      preload: '/tmp/annotation.js',
      devUrl: null,
      file: '/tmp/annotation.html'
    })
    const target = { x: 1440, y: 0, width: 2560, height: 1440 }
    handle.setBounds(target)
    expect(h.setBounds).toHaveBeenCalledTimes(1)
    expect(h.setBounds).toHaveBeenCalledWith(target, false)
  })
})
