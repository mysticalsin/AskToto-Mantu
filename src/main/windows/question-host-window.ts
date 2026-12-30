/**
 * question-host-window.ts: the window that a native question or save panel hangs on, on a Mac.
 *
 * With no window of its own, a message box there stops the whole main process until somebody answers: no timer runs, no
 * speech is transcribed and Métis cannot be quit. It also opens at the level of the system, below the bar and the
 * set-up page, where nobody sees it. A save panel opens there too. Hung on this one transparent pixel, either one is a
 * sheet above every other Métis window, and the app goes on. The pixel is not the bar itself: the bar folds, hides and
 * is made anew after the set-up, and would take the question with it.
 */
import { BaseWindow, screen } from 'electron'
import { NATIVE_WINDOW_MATRIX } from '@shared/window-layering'
import { pinWindowOnAllWorkspaces } from '../overlay-workspace-pinning'

const ABOVE_ALL = Math.max(...NATIVE_WINDOW_MATRIX.map((row) => row.relativeLevel ?? 0)) + 1

export async function withQuestionHost<T>(run: (host: BaseWindow) => Promise<T>): Promise<T> {
  // Where the person is looking: the display of the pointer, a little below the bar.
  const { x, y, width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const host = new BaseWindow({
    title: 'Métis',
    x: x + Math.round(width / 2),
    y: y + Math.round(height / 5),
    width: 1,
    height: 1,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true
  })
  host.setAlwaysOnTop(true, 'screen-saver', ABOVE_ALL)
  pinWindowOnAllWorkspaces(host, 'darwin')
  try {
    return await run(host)
  } finally {
    if (!host.isDestroyed()) host.destroy()
  }
}
