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

const fakeWin = (over: Partial<{ destroyed: boolean; visible: boolean; minimized: boolean; w: number; h: number }> = {}) =>
  ({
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

  it('parents the dialog to a visible window', async () => {
    electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const w = fakeWin()
    await pickAudioFile(w)
    expect(electron.showOpenDialog.mock.calls[0][0]).toBe(w)
  })

  it('a dialog that cannot open reports an error, never a silent hang', async () => {
    electron.showOpenDialog.mockRejectedValue(new Error('no window'))
    const r = await pickAudioFile(fakeWin())
    expect(r.error).toMatch(/file window|open/i)
  })
})
