/**
 * window-controls-ipc.ts — Minimize and windowed-mode toggle for the first-run window (owner,
 * 2026-11-19 / 2026-12-14). Quit uses the existing quit channel. Sender-checked; never touches settings.
 */
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { IPC } from '@shared/ipc'
import {
  ONBOARDING_WINDOW_STATE_IPC,
  ONBOARDING_WINDOW_TOGGLE_IPC,
  type OnboardingWindowState
} from '@shared/onboarding-window'

export interface WindowControlsIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  getWindow: () =>
    | (Pick<BrowserWindow, 'isDestroyed' | 'isMinimizable' | 'minimize'> &
        Partial<Pick<BrowserWindow, 'setAlwaysOnTop' | 'once'>>)
    | null
  platform?: NodeJS.Platform
  onRestore?: (w: BrowserWindow) => void
  toggleOnboardingWindowed?: () => OnboardingWindowState
  getOnboardingWindowed?: () => OnboardingWindowState
}

export function registerWindowControlsIpc(deps: WindowControlsIpcDependencies): void {
  deps.ipcMain.handle(IPC.windowMinimizeOs, (event) => {
    deps.assertMainWindow(event)
    const w = deps.getWindow()
    if (!w || w.isDestroyed() || !w.isMinimizable()) return
    const platform = deps.platform ?? process.platform
    if (platform === 'darwin' && typeof w.setAlwaysOnTop === 'function') {
      w.setAlwaysOnTop(false)
      if (typeof w.once === 'function') {
        w.once('restore', () => {
          if (!w.isDestroyed()) deps.onRestore?.(w as BrowserWindow)
        })
      }
    }
    w.minimize()
  })

  deps.ipcMain.handle(ONBOARDING_WINDOW_TOGGLE_IPC, (event): OnboardingWindowState => {
    deps.assertMainWindow(event)
    return deps.toggleOnboardingWindowed?.() ?? { windowed: false }
  })

  deps.ipcMain.handle(ONBOARDING_WINDOW_STATE_IPC, (event): OnboardingWindowState => {
    deps.assertMainWindow(event)
    return deps.getOnboardingWindowed?.() ?? { windowed: false }
  })
}
