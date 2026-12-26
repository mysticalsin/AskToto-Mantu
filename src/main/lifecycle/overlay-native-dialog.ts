/**
 * Native save and message dialogs for Meetings export.
 *
 * The overlay is click-through, content-protected and always on top. A sheet attached to it never
 * appears, and the dialog promise never settles, so Export stays on "Exporting…". On a Mac the dialog
 * is a plain window. Windows may keep a large visible owner. The focused window steps down while the
 * dialog is open, then returns to the screen-saver level.
 */
import { app, BrowserWindow, dialog } from 'electron'
import type { MessageBoxOptions, MessageBoxReturnValue, SaveDialogOptions, SaveDialogReturnValue } from 'electron'

export interface OverlayDialogWindow {
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  isAlwaysOnTop(): boolean
  setAlwaysOnTop(flag: boolean, level?: 'screen-saver'): void
  getBounds(): { width: number; height: number }
}

const MIN_SHEET_WIDTH = 400
const MIN_SHEET_HEIGHT = 300

/** A Mac sheet on the overlay never shows. Other platforms need a window the person can see. */
export function overlayDialogParent<W extends OverlayDialogWindow>(
  focused: W | null,
  platform: NodeJS.Platform
): W | null {
  if (platform === 'darwin') return null
  if (!focused || focused.isDestroyed() || !focused.isVisible() || focused.isMinimized()) return null
  const { width, height } = focused.getBounds()
  if (width < MIN_SHEET_WIDTH || height < MIN_SHEET_HEIGHT) return null
  return focused
}

export async function presentOverlayDialog<W extends OverlayDialogWindow, T>(input: {
  focused: W | null
  platform?: NodeJS.Platform
  focusApp: () => void
  run: (parent: W | null) => Promise<T>
}): Promise<T> {
  const platform = input.platform ?? process.platform
  const win = input.focused
  let stepped: W | null = null
  try {
    if (win && !win.isDestroyed() && win.isAlwaysOnTop()) {
      win.setAlwaysOnTop(false)
      stepped = win
    }
  } catch {
    /* this window stays; the dialog still opens */
  }
  try {
    input.focusApp()
  } catch {
    /* focusing is a nicety; the dialog still opens */
  }
  try {
    return await input.run(overlayDialogParent(win, platform))
  } finally {
    try {
      if (stepped && !stepped.isDestroyed()) stepped.setAlwaysOnTop(true, 'screen-saver')
    } catch {
      /* the overlay re-asserts its level on the next move */
    }
  }
}

/** Save dialog for an export. Never a sheet on the Mac overlay. */
export function showOverlaySaveDialog(
  options: SaveDialogOptions,
  platform: NodeJS.Platform = process.platform
): Promise<SaveDialogReturnValue> {
  return presentOverlayDialog({
    focused: BrowserWindow.getFocusedWindow(),
    platform,
    focusApp: () => app.focus({ steal: true }),
    run: (parent) => (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
  })
}

/** Confirm box that follows the save dialog. Same window rules, so it cannot hang the spinner. */
export function showOverlayMessageBox(
  options: MessageBoxOptions,
  platform: NodeJS.Platform = process.platform
): Promise<MessageBoxReturnValue> {
  return presentOverlayDialog({
    focused: BrowserWindow.getFocusedWindow(),
    platform,
    focusApp: () => app.focus({ steal: true }),
    run: (parent) => (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
  })
}
