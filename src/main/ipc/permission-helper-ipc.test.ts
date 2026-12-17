import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION_HELPER_IPC } from '@shared/permission-helper'

const mocks = vi.hoisted(() => {
  const openExternal = vi.fn(async () => {})
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const closedListeners: Array<() => void> = []
  const fakeContents = {
    id: 42,
    getURL: () => 'file:///permission-helper.html',
    mainFrame: { parent: null, url: 'file:///permission-helper.html' },
    send: vi.fn()
  }
  const state = { destroyed: false }
  const fakeClose = vi.fn(() => {
    state.destroyed = true
    for (const fn of [...closedListeners]) fn()
  })
  return { openExternal, ipcHandlers, closedListeners, fakeContents, state, fakeClose }
})

vi.mock('electron', () => ({
  app: {
    getName: () => 'asktoto',
    getFileIcon: async () => ({ isEmpty: () => true, toDataURL: () => '' }),
    on: vi.fn()
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => mocks.ipcHandlers.set(ch, fn),
    on: vi.fn()
  },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 25, width: 1512, height: 900 } })
  },
  shell: { openExternal: mocks.openExternal, showItemInFolder: vi.fn() },
  systemPreferences: { isTrustedAccessibilityClient: () => false }
}))

vi.mock('../windows/permission-helper-window', () => ({
  createPermissionHelperWindow: () => {
    mocks.state.destroyed = false
    mocks.closedListeners.length = 0
    return {
      isDestroyed: () => mocks.state.destroyed,
      close: mocks.fakeClose,
      on: (ev: string, fn: () => void) => {
        if (ev === 'closed') mocks.closedListeners.push(fn)
      },
      get webContents() {
        // Mirror Electron: touching win.webContents after 'closed' throws Object has been destroyed.
        if (mocks.state.destroyed) throw new TypeError('Object has been destroyed')
        return mocks.fakeContents
      }
    }
  }
}))

vi.mock('../platform-perms', () => ({
  getPlatformPermissions: () => ({ microphone: 'denied', screenRecording: 'denied' }),
  probeScreenCapture: async () => false
}))

vi.mock('../store', () => ({ getSettings: () => ({ contentProtection: true }) }))

import { registerPermissionHelperIpc } from './permission-helper-ipc'

// The helper is the macOS System Settings (and Windows) companion; registerPermissionHelperIpc reads the platform when
// it is called. Pin darwin so the Linux and Windows CI runners exercise the same path a Mac does.
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

describe('registerPermissionHelperIpc', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...realPlatform, value: 'darwin' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    mocks.ipcHandlers.clear()
    mocks.openExternal.mockClear()
    mocks.fakeClose.mockClear()
    mocks.fakeContents.send.mockClear()
  })

  it('brands appName as Métis, yields overlay before opening System Settings, and never crashes on Cancel', async () => {
    const order: string[] = []
    mocks.openExternal.mockImplementationOnce(async () => {
      order.push('openExternal')
    })
    registerPermissionHelperIpc({
      assertMainWindow: () => {},
      paneUrl: () => 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      relaunch: () => {},
      beforeOpenExternal: () => order.push('yield')
    })

    const open = mocks.ipcHandlers.get(PERMISSION_HELPER_IPC.open)!
    const getState = mocks.ipcHandlers.get(PERMISSION_HELPER_IPC.getState)!
    const cancel = mocks.ipcHandlers.get(PERMISSION_HELPER_IPC.cancel)!

    await open({}, 'accessibility')
    expect(order).toEqual(['yield', 'openExternal'])
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      { activate: true }
    )

    const helperEvent = { sender: mocks.fakeContents, senderFrame: mocks.fakeContents.mainFrame }
    const view = getState(helperEvent) as { appName: string }
    expect(view.appName).toBe('Métis')

    // Cancel must not synchronously close during invoke and must never touch win.webContents in 'closed'.
    expect(() => cancel(helperEvent)).not.toThrow()
    expect(mocks.fakeClose).not.toHaveBeenCalled()
    await new Promise((r) => setImmediate(r))
    expect(mocks.fakeClose).toHaveBeenCalledTimes(1)
  })
})
