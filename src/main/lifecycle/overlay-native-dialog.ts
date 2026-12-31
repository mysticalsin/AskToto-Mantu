/**
 * Native questions and save panels of the app itself.
 *
 * On a Mac each hangs on a small window of its own; windows/question-host-window.ts says why. Elsewhere a large visible
 * window may own it, and the focused one steps down while it is open, then returns to the screen-saver level.
 */
import { app, BrowserWindow, dialog } from 'electron'
import type {
  BaseWindow,
  MessageBoxOptions,
  MessageBoxReturnValue,
  SaveDialogOptions,
  SaveDialogReturnValue
} from 'electron'
import { withQuestionHost } from '../windows/question-host-window'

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

/** Only a window the person can see, large enough for the dialog. */
export function overlayDialogParent<W extends OverlayDialogWindow>(focused: W | null): W | null {
  if (!focused || focused.isDestroyed() || !focused.isVisible() || focused.isMinimized()) return null
  const { width, height } = focused.getBounds()
  if (width < MIN_SHEET_WIDTH || height < MIN_SHEET_HEIGHT) return null
  return focused
}

function focusQuietly(focusApp: () => void): void {
  try {
    focusApp()
  } catch {
    /* focusing is a nicety; the dialog still opens */
  }
}

export async function presentOverlayDialog<W extends OverlayDialogWindow, T>(input: {
  focused: W | null
  focusApp: () => void
  run: (parent: W | null) => Promise<T>
}): Promise<T> {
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
  focusQuietly(input.focusApp)
  try {
    return await input.run(overlayDialogParent(win))
  } finally {
    try {
      if (stepped && !stepped.isDestroyed()) stepped.setAlwaysOnTop(true, 'screen-saver')
    } catch {
      /* the overlay re-asserts its level on the next move */
    }
  }
}

/** In front of everything of Métis, also when another app is the active one. */
function present<T>(platform: NodeJS.Platform, run: (parent: BaseWindow | null) => Promise<T>): Promise<T> {
  const focusApp = (): void => app.focus({ steal: true })
  if (platform !== 'darwin') return presentOverlayDialog({ focused: BrowserWindow.getFocusedWindow(), focusApp, run })
  return withQuestionHost((host) => {
    focusQuietly(focusApp)
    return run(host)
  })
}

/** Save dialog for an export. */
export function showOverlaySaveDialog(
  options: SaveDialogOptions,
  platform: NodeJS.Platform = process.platform
): Promise<SaveDialogReturnValue> {
  return present(platform, (parent) =>
    parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
  )
}

/** A question or a notice. */
export function showOverlayMessageBox(
  options: MessageBoxOptions,
  platform: NodeJS.Platform = process.platform
): Promise<MessageBoxReturnValue> {
  return present(platform, (parent) =>
    parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  )
}
