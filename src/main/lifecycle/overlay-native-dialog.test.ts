import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_WINDOW_MATRIX } from '@shared/window-layering'

const electron = vi.hoisted(() => ({
  showSaveDialog: vi.fn(),
  showMessageBox: vi.fn(),
  focus: vi.fn(),
  getFocusedWindow: vi.fn(),
  hosts: [] as FakeHost[]
}))
interface FakeHost {
  options: Electron.BaseWindowConstructorOptions
  level: unknown[]
  spaces: unknown[]
  gone: boolean
}
vi.mock('electron', () => ({
  dialog: { showSaveDialog: electron.showSaveDialog, showMessageBox: electron.showMessageBox },
  app: { focus: electron.focus },
  screen: {
    getCursorScreenPoint: () => ({ x: 2000, y: 40 }),
    getDisplayNearestPoint: ({ x }: { x: number }) =>
      x > 1440
        ? { workArea: { x: 1440, y: 25, width: 1920, height: 1000 } }
        : { workArea: { x: 0, y: 25, width: 1440, height: 800 } }
  },
  BrowserWindow: { getFocusedWindow: electron.getFocusedWindow },
  BaseWindow: class implements FakeHost {
    level: unknown[] = []
    spaces: unknown[] = []
    gone = false
    constructor(public options: Electron.BaseWindowConstructorOptions) {
      electron.hosts.push(this)
    }
    setAlwaysOnTop(...level: unknown[]): void {
      this.level = level
    }
    setVisibleOnAllWorkspaces(...spaces: unknown[]): void {
      this.spaces = spaces
    }
    isDestroyed(): boolean {
      return this.gone
    }
    destroy(): void {
      this.gone = true
    }
  }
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
  electron.hosts.length = 0
  electron.showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
  electron.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
  electron.getFocusedWindow.mockReturnValue(null)
})

describe('overlayDialogParent', () => {
  it.each([
    ['no window', null],
    ['a destroyed window', fake({ destroyed: true })],
    ['a hidden window', fake({ visible: false })],
    ['a minimized window', fake({ minimized: true })],
    ['a short overlay bar', fake({ h: 90 })]
  ])('does not take %s', (_name, win) => {
    expect(overlayDialogParent(win)).toBeNull()
  })

  it('takes a visible, large window', () => {
    const win = fake()
    expect(overlayDialogParent(win)).toBe(win)
  })
})

describe('presentOverlayDialog', () => {
  it('steps the focused window down, still opens after a focus failure, and restores on throw', async () => {
    const overlay = fake({ top: true })
    let during = true
    await expect(
      presentOverlayDialog({
        focused: overlay,
        focusApp: () => {
          throw new Error('no key window')
        },
        run: async (parent) => {
          during = overlay.isAlwaysOnTop()
          expect(parent).toBe(overlay)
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
      focusApp: () => undefined,
      run: async (chosen) => chosen
    })
    expect(parent).toBe(broken)
    expect(broken.setAlwaysOnTop).not.toHaveBeenCalled()
  })
})

describe('showOverlaySaveDialog and showOverlayMessageBox', () => {
  const saveOptions = { title: 'Export my Métis data', defaultPath: 'metis-data' }

  // Without a window a Mac message box stops the whole app until it is answered, and opens behind Métis.
  it.each([
    ['the page is in front', fake({ top: true })],
    ['another app is in front', null]
  ])('on a Mac each hangs on a window of its own, above all others, while %s', async (_name, focused) => {
    electron.getFocusedWindow.mockReturnValue(focused)
    const question = { message: 'Export your Métis data?', buttons: ['Export', 'Cancel'] }
    const open: boolean[] = []
    electron.showMessageBox.mockImplementation(async (host: FakeHost) => {
      open.push(!host.gone)
      return { response: 0, checkboxChecked: false }
    })
    await showOverlaySaveDialog(saveOptions, 'darwin')
    expect(await showOverlayMessageBox(question, 'darwin')).toEqual({ response: 0, checkboxChecked: false })
    const [panel, box] = electron.hosts
    expect(electron.showSaveDialog.mock.calls).toEqual([[panel, saveOptions]])
    expect(electron.showMessageBox.mock.calls).toEqual([[box, question]])
    expect(open).toEqual([true])
    for (const host of [panel, box]) {
      const [onTop, level, relative] = host.level
      expect([onTop, level]).toEqual([true, 'screen-saver'])
      for (const row of NATIVE_WINDOW_MATRIX) expect(relative, row.id).toBeGreaterThan(row.relativeLevel ?? 0)
      expect(host.spaces).toEqual([true, { visibleOnFullScreen: true, skipTransformProcessType: true }])
      // On the display of the pointer, below the bar, and nothing of it to see.
      expect(host.options).toMatchObject({ x: 2400, y: 225, width: 1, height: 1, transparent: true, frame: false })
      expect(host.gone).toBe(true)
    }
    expect(electron.focus).toHaveBeenCalledWith({ steal: true })
    if (focused) expect(focused.setAlwaysOnTop).not.toHaveBeenCalled()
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
    await expect(showOverlaySaveDialog({ title: 'Export' }, 'win32')).rejects.toThrow('no window server')
    expect(overlay.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver')
    await expect(showOverlaySaveDialog({ title: 'Export' }, 'darwin')).rejects.toThrow('no window server')
    expect(electron.hosts.map((host) => host.gone)).toEqual([true])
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
