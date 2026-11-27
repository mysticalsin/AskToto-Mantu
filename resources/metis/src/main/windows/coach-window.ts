/**
 * The Métis Coach window. Its own surface, stuck to the display's right edge for the full work-area height.
 * Not a chip on the top bar. Transparent, never focused on show (the caller uses showInactive), and it follows
 * Hide from screen capture.
 */
import { BrowserWindow } from 'electron'
import { windowPolicy } from '@shared/window-layering'
import { devToolsEnabled } from '../dev-env'

export interface CoachWindowOptions {
  bounds: { x: number; y: number; width: number; height: number }
  preload: string
  devUrl: string | null
  file: string
  contentProtection: boolean
}

export function createCoachWindow(opts: CoachWindowOptions): BrowserWindow {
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
    webPreferences: {
      preload: opts.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: devToolsEnabled(),
      webSecurity: true
    }
  })
  const level = windowPolicy('coach').alwaysOnTop
  if (level) coachWin.setAlwaysOnTop(true, level)
  coachWin.setContentProtection(opts.contentProtection)
  coachWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  coachWin.webContents.on('will-navigate', (event) => event.preventDefault())
  if (opts.devUrl) void coachWin.loadURL(opts.devUrl)
  else void coachWin.loadFile(opts.file)
  return coachWin
}
