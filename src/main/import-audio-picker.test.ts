import { beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  focus: vi.fn()
}))
vi.mock('electron', () => ({
  dialog: { showOpenDialog: electron.showOpenDialog },
  app: { focus: electron.focus }
}))

import type { BrowserWindow } from 'electron'
import { audioPickerParent, pickAudioFile } from './import-audio'

const fakeWin = (
  over: Partial<{ destroyed: boolean; visible: boolean; minimized: boolean; w: number; h: number; top: boolean }> = {}
) =>
  ({
    isAlwaysOnTop: () => over.top ?? false,
    setAlwaysOnTop: vi.fn(),
    isDestroyed: () => over.destroyed ?? false,
    isVisible: () => over.visible ?? true,
    isMinimized: () => over.minimized ?? false,
    getBounds: () => ({ x: 0, y: 0, width: over.w ?? 900, height: over.h ?? 600 })
  }) as unknown as BrowserWindow

beforeEach(() => {
  electron.showOpenDialog.mockReset()
  electron.focus.mockReset()
})

describe('audioPickerParent: only a window the dialog can really sit on', () => {
  it('uses a visible, normal-size window', () => {
    const w = fakeWin()
    expect(audioPickerParent(w)).toBe(w)
  })
  it.each([
    ['no window', null],
    ['a destroyed window', fakeWin({ destroyed: true })],
    ['a hidden overlay', fakeWin({ visible: false })],
    ['a minimized window', fakeWin({ minimized: true })],
    ['a small overlay bar', fakeWin({ h: 90 })]
  ])('falls back to an unparented dialog for %s', (_n, w) => {
    expect(audioPickerParent(w as BrowserWindow | null)).toBeNull()
  })
})

describe('pickAudioFile always shows the native dialog', () => {
  it('shows an unparented dialog and brings the app forward when the overlay is hidden', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const r = await pickAudioFile(fakeWin({ visible: false }))
    expect(electron.focus).toHaveBeenCalled()
    expect(electron.showOpenDialog).toHaveBeenCalledTimes(1)
    expect(electron.showOpenDialog.mock.calls[0]).toHaveLength(1)
    expect(r).toEqual({ cancelled: true })
  })

  it('parents the dialog to a visible window on Windows', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const w = fakeWin()
    await pickAudioFile(w, 'win32')
    expect(electron.showOpenDialog.mock.calls[0][0]).toBe(w)
  })

  it('on a Mac the dialog is never a sheet on the overlay: a sheet on a click-through, content-protected window never shows', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    await pickAudioFile(fakeWin(), 'darwin')
    expect(electron.showOpenDialog.mock.calls[0]).toHaveLength(1)
    expect(electron.focus).toHaveBeenCalledWith({ steal: true })
  })

  it('an always-on-top overlay steps down while the dialog is open and is put back after, even on cancel or error', async () => {
    const w = fakeWin({ top: true }) as unknown as { setAlwaysOnTop: ReturnType<typeof vi.fn> }
    let during: unknown[][] = []
    electron.showOpenDialog.mockImplementation(async () => {
      during = [...w.setAlwaysOnTop.mock.calls]
      throw new Error('boom')
    })
    await pickAudioFile(w as unknown as BrowserWindow, 'darwin')
    expect(during).toEqual([[false]])
    expect(w.setAlwaysOnTop.mock.calls.at(-1)).toEqual([true, 'screen-saver'])
  })

  it('a window that was not on top is left alone', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const w = fakeWin({ top: false }) as unknown as { setAlwaysOnTop: ReturnType<typeof vi.fn> }
    await pickAudioFile(w as unknown as BrowserWindow, 'darwin')
    expect(w.setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it('blurs the overlay on macOS before presenting the dialog so NSOpenPanel appears above Metis', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const blur = vi.fn()
    const w = Object.assign(fakeWin({ top: true }), { blur }) as unknown as BrowserWindow
    await pickAudioFile(w, 'darwin')
    expect(blur).toHaveBeenCalledTimes(1)
    expect(electron.focus).toHaveBeenCalledWith({ steal: true })
  })

  it('a dialog that cannot open reports an error, never a silent hang', async () => {
    electron.showOpenDialog.mockRejectedValue(new Error('no window'))
    const r = await pickAudioFile(fakeWin())
    expect(r.error).toMatch(/file window|open/i)
  })
})
