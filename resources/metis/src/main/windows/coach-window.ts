/**
 * coach-window.ts — the right-edge coach, a non-activating panel.
 *
 * The window stays one fixed size. The card animates inside it. Clicks outside
 * the card pass through. It never takes keyboard focus. Pattern follows the
 * annotation window. Spring numbers live in shared/coach-edge.ts and are the
 * codenotch NotchMotion values (MIT, Copyright (c) 2026 Vinz).
 */
import { BrowserWindow, ipcMain, screen } from 'electron'
import { coachWindowBounds } from '@shared/coach-edge'
import { devToolsEnabled } from '../dev-env'

let coachWin: BrowserWindow | null = null
let ownerWin: BrowserWindow | null = null

function place(getBarBottom: () => number): void {
  if (!coachWin || coachWin.isDestroyed()) return
  const display = screen.getPrimaryDisplay().bounds
  coachWin.setBounds(coachWindowBounds(display, 'open', display.y + getBarBottom()))
}

function liftOwnerIfOverlapping(): void {
  if (!ownerWin || ownerWin.isDestroyed() || !coachWin || coachWin.isDestroyed()) return
  const a = ownerWin.getBounds()
  const b = coachWin.getBounds()
  const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
  if (overlap) ownerWin.moveTop()
}

export function syncCoachContentProtection(on: boolean): void {
  if (coachWin && !coachWin.isDestroyed()) coachWin.setContentProtection(on)
}

export function attachCoachWindow(
  owner: BrowserWindow,
  rendererUrl: string,
  contentProtection: boolean,
  preload: string,
  getBarBottom: () => number
): void {
  ownerWin = owner
  if (coachWin && !coachWin.isDestroyed()) {
    liftOwnerIfOverlapping()
    return
  }
  const display = screen.getPrimaryDisplay().bounds
  const bounds = coachWindowBounds(display, 'open', display.y + getBarBottom())
  coachWin = new BrowserWindow({
    ...bounds,
    title: 'Métis',
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: devToolsEnabled(),
      webSecurity: true
    }
  })
  coachWin.setAlwaysOnTop(true, 'screen-saver')
  coachWin.setFocusable(false)
  coachWin.setContentProtection(contentProtection)
  coachWin.setIgnoreMouseEvents(true, { forward: true })
  coachWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  coachWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  coachWin.webContents.on('will-navigate', (event) => event.preventDefault())
  const url = new URL(rendererUrl)
  url.searchParams.set('surface', 'coach')
  const onboarding = url.searchParams.get('exclusiveOnboarding') === '1'
  void coachWin.loadURL(url.href)
  if (!onboarding) coachWin.once('ready-to-show', () => coachWin?.showInactive())
  owner.on('resize', liftOwnerIfOverlapping)
  owner.on('move', liftOwnerIfOverlapping)
  screen.on('display-metrics-changed', () => place(getBarBottom))
  owner.on('resize', () => place(getBarBottom))
  ipcMain.on('coach-edge:hit', (event, inside: unknown) => {
    if (!coachWin || coachWin.isDestroyed() || event.sender.id !== coachWin.webContents.id) return
    coachWin.setIgnoreMouseEvents(inside !== true, { forward: true })
    liftOwnerIfOverlapping()
  })
}

/** The coach pin's webContents, or null once that window is gone. */
export function coachWebContents(): Electron.WebContents | null {
  if (!coachWin || coachWin.isDestroyed()) return null
  return coachWin.webContents
}
