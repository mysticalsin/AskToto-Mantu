import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  showSaveDialog: vi.fn(),
  showMessageBox: vi.fn(),
  focus: vi.fn(),
  getFocusedWindow: vi.fn()
}))
vi.mock('electron', () => ({
  dialog: { showSaveDialog: electron.showSaveDialog, showMessageBox: electron.showMessageBox },
  app: { focus: electron.focus },
  BrowserWindow: { getFocusedWindow: electron.getFocusedWindow }
}))

import {
  overlayDialogParent,
  presentOverlayDialog,
  showOverlayMessageBox,
  showOverlaySaveDialog,
  type OverlayDialogWindow
} from './overlay-native-dialog'

function fake(
  over: Partial<{
    destroyed: boolean
    visible: boolean
    minimized: boolean
    w: number
    h: number
    top: boolean
  }> = {}
): OverlayDialogWindow & { setAlwaysOnTop: ReturnType<typeof vi.fn>; destroy: () => void } {
  const state = { destroyed: over.destroyed ?? false, top: over.top ?? false }
  return {
    isDestroyed: () => state.destroyed,
    isVisible: () => over.visible ?? true,
    isMinimized: () => over.minimized ?? false,
    isAlwaysOnTop: () => state.top,
    setAlwaysOnTop: vi.fn((flag: boolean) => {
      state.top = flag
    }),
    getBounds: () => ({ width: over.w ?? 900, height: over.h ?? 700 }),
    destroy: () => {
      state.destroyed = true
    }
  }
}

beforeEach(() => {
  electron.showSaveDialog.mockReset()
  electron.showMessageBox.mockReset()
  electron.focus.mockReset()
  electron.getFocusedWindow.mockReset()
  electron.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
  electron.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
  electron.getFocusedWindow.mockReturnValue(null)
})

describe('overlayDialogParent', () => {
  it('never parents on a Mac, even when the focused window is large', () => {
    expect(overlayDialogParent(fake(), 'darwin')).toBeNull()
  })

  it.each([
    ['no window', null],
    ['a destroyed window', fake({ destroyed: true })],
    ['a hidden window', fake({ visible: false })],
    ['a minimized window', fake({ minimized: true })],
    ['a short overlay bar', fake({ h: 90 })]
  ])('does not parent on Windows for %s', (_name, win) => {
    expect(overlayDialogParent(win, 'win32')).toBeNull()
  })

  it('parents a visible, large window on Windows', () => {
    const win = fake()
    expect(overlayDialogParent(win, 'win32')).toBe(win)
  })
})

describe('presentOverlayDialog', () => {
  it('steps the focused window down, still opens after a focus failure, and restores on throw', async () => {
    const overlay = fake({ top: true })
    let during = true
    await expect(
      presentOverlayDialog({
        focused: overlay,
        platform: 'darwin',
        focusApp: () => {
          throw new Error('no key window')
        },
        run: async (parent) => {
          during = overlay.isAlwaysOnTop()
          expect(parent).toBeNull()
          throw new Error('dialog failed')
        }
      })
    ).rejects.toThrow('dialog failed')
    expect(during).toBe(false)
    expect(overlay.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver')
  })

  it('does not raise a window that was destroyed while the dialog was open', async () => {
    const overlay = fake({ top: true })
    await presentOverlayDialog({
      focused: overlay,
      platform: 'darwin',
      focusApp: () => undefined,
      run: async () => {
        overlay.destroy()
        return 'ok'
      }
    })
    expect(overlay.setAlwaysOnTop.mock.calls).toEqual([[false]])
  })

  it('leaves a window that is not always on top alone', async () => {
    const overlay = fake({ top: false })
    const parent = await presentOverlayDialog({
      focused: overlay,
      platform: 'win32',
      focusApp: () => undefined,
      run: async (chosen) => chosen
    })
    expect(parent).toBe(overlay)
    expect(overlay.setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it('skips a window whose always-on-top query throws and still opens the dialog', async () => {
    const broken = fake()
    broken.isAlwaysOnTop = () => {
      throw new Error('gone')
    }
    const parent = await presentOverlayDialog({
      focused: broken,
      platform: 'win32',
      focusApp: () => undefined,
      run: async (chosen) => chosen
    })
    expect(parent).toBe(broken)
    expect(broken.setAlwaysOnTop).not.toHaveBeenCalled()
  })
})

describe('showOverlaySaveDialog and showOverlayMessageBox', () => {
  const saveOptions = { title: 'Export my Métis data', defaultPath: 'metis-data' }

  it('on a Mac both dialogs are unparented and the app is brought forward', async () => {
    const overlay = fake({ top: true })
    electron.getFocusedWindow.mockReturnValue(overlay)
    await showOverlaySaveDialog(saveOptions, 'darwin')
    await showOverlayMessageBox({ message: 'Export your Métis data?', buttons: ['Export', 'Cancel'] }, 'darwin')
    expect(electron.showSaveDialog.mock.calls[0]).toEqual([saveOptions])
    expect(electron.showMessageBox.mock.calls[0]).toHaveLength(1)
    expect(electron.focus).toHaveBeenCalledWith({ steal: true })
    expect(overlay.isAlwaysOnTop()).toBe(true)
  })

  it('on Windows a large focused window owns both dialogs', async () => {
    const overlay = fake({ top: true })
    electron.getFocusedWindow.mockReturnValue(overlay)
    await showOverlaySaveDialog({ title: 'Export' }, 'win32')
    await showOverlayMessageBox({ message: 'Export?', buttons: ['Export', 'Cancel'] }, 'win32')
    expect(electron.showSaveDialog.mock.calls[0]?.[0]).toBe(overlay)
    expect(electron.showMessageBox.mock.calls[0]?.[0]).toBe(overlay)
  })

  it('on Windows a short bar stays unparented so the dialog is not clipped', async () => {
    const bar = fake({ h: 80, top: true })
    electron.getFocusedWindow.mockReturnValue(bar)
    await showOverlaySaveDialog({}, 'win32')
    expect(electron.showSaveDialog.mock.calls[0]).toEqual([{}])
    expect(bar.isAlwaysOnTop()).toBe(true)
  })

  it('a rejected save dialog still restores the overlay', async () => {
    const overlay = fake({ top: true })
    electron.getFocusedWindow.mockReturnValue(overlay)
    electron.showSaveDialog.mockRejectedValue(new Error('no window server'))
    await expect(showOverlaySaveDialog({ title: 'Export' }, 'darwin')).rejects.toThrow('no window server')
    expect(overlay.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver')
  })

  it('passes a cancelled save dialog through without inventing a path', async () => {
    electron.showSaveDialog.mockResolvedValue({ canceled: true })
    await expect(showOverlaySaveDialog({ title: 'Export' }, 'darwin')).resolves.toEqual({ canceled: true })
  })

  it('with no focused window the dialog is unparented on Windows too', async () => {
    electron.getFocusedWindow.mockReturnValue(null)
    await showOverlaySaveDialog({ title: 'Export' }, 'win32')
    expect(electron.showSaveDialog.mock.calls[0]).toEqual([{ title: 'Export' }])
    expect(electron.focus).toHaveBeenCalledWith({ steal: true })
  })
})
