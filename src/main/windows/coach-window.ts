/**
 * The Métis Coach window. It is the display's right edge, not a second top bar.
 * Transparent, never focused on show, and it follows Hide from screen capture.
 */
import { BrowserWindow } from 'electron'
import { windowPolicy } from '@shared/window-layering'
import { devToolsEnabled } from '../dev-env'
import { installLinkPolicy } from '../features/links/install-link-policy'
import { pinWindowOnAllWorkspaces } from '../overlay-workspace-pinning'
import { rendererDeviceTierArgs } from '../renderer-device-tier'

export interface CoachWindowOptions {
  bounds: { x: number; y: number; width: number; height: number }
  preload: string
  devUrl: string | null
  file: string
  contentProtection: boolean
}

export function createCoachWindow(opts: CoachWindowOptions): BrowserWindow {
  const deviceTierArgs = rendererDeviceTierArgs()
  const coachWin = new BrowserWindow({
    ...opts.bounds,
    title: 'Métis Coach',
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    minWidth: 1,
    minHeight: 1,
    ...(process.platform === 'win32' ? { thickFrame: false } : {}),
    webPreferences: {
      preload: opts.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: devToolsEnabled(),
      webSecurity: true,
      // 004 FR-002: the coach renderer reads the tier main computed (Windows only; no key elsewhere).
      ...(deviceTierArgs.length > 0 ? { additionalArguments: deviceTierArgs } : {})
    }
  })
  const level = windowPolicy('coach').alwaysOnTop
  if (level) coachWin.setAlwaysOnTop(true, level, windowPolicy('coach').relativeLevel ?? 0)
  if (process.platform === 'darwin') pinWindowOnAllWorkspaces(coachWin, 'darwin')
  coachWin.setContentProtection(opts.contentProtection)
  installLinkPolicy(coachWin.webContents)
  if (opts.devUrl) void Promise.resolve(coachWin.loadURL(opts.devUrl)).catch(() => undefined)
  else void Promise.resolve(coachWin.loadFile(opts.file)).catch(() => undefined)
  return coachWin
}

/** Destroy the coach window. Electron still emits `closed`. A missing window is a no-op. */
export function destroyCoachWindow(win: BrowserWindow | null): void {
  if (win && !win.isDestroyed()) win.destroy()
}
