/**
 * The Métis Coach edge window. The overlay publishes the coach's view; only a coach that is switched on has a window
 * at all. The edge window may open or shut itself and send back the fixed set of taps, nothing else. Bounds come from
 * the display's right edge, and screen-capture protection follows the same setting as every other window.
 */
import { BrowserWindow, screen, type IpcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  COACH_EDGE_ACT,
  COACH_EDGE_IPC,
  COACH_EDGE_STATE,
  coachEdgeRect,
  isCoachEdgeAction,
  isCoachEdgeLive
} from '@shared/coach-edge'
import type { DisplayMetrics } from '../island/geometry'
import { devEnv } from '../dev-env'
import { getSettings } from '../store'
import { createCoachWindow } from '../windows/coach-window'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

let coachWin: BrowserWindow | null = null

/** Same decision as the overlay's: the dev-only escape hatch aside, the person's Hide-from-capture setting. */
const coachCpOn = (): boolean => !devEnv('ASKTOTO_DISABLE_CP') && getSettings().contentProtection


function metrics(display: Electron.Display): DisplayMetrics {
  return {
    bounds: display.bounds,
    workArea: display.workArea,
    hasNotch: false,
    notchWidth: 0,
    menuBarHeight: Math.max(0, display.bounds.height - display.workArea.height),
    source: 'heuristic'
  }
}

export function registerCoachEdgeIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
}): void {
  let overlay: WebContents | null = null
  let latest: unknown = null

  const close = (): void => {
    if (coachWin && !coachWin.isDestroyed()) coachWin.destroy()
    coachWin = null
    latest = null
  }

  const ensure = (): BrowserWindow => {
    if (coachWin && !coachWin.isDestroyed()) return coachWin
    const devServer = devEnv('ELECTRON_RENDERER_URL')
    const rect = coachEdgeRect(metrics(screen.getPrimaryDisplay()).workArea, false)
    const win = createCoachWindow({
      bounds: rect,
      preload: join(__dirname, '../preload/index.js'),
      devUrl: devServer ? new URL('/coach.html', devServer).toString() : null,
      file: join(__dirname, '../renderer/coach.html'),
      contentProtection: coachCpOn()
    })
    win.webContents.on('did-finish-load', () => {
      if (latest !== null && !win.isDestroyed()) win.webContents.send(COACH_EDGE_STATE, latest)
    })
    win.on('closed', () => {
      if (coachWin === win) coachWin = null
    })
    coachWin = win
    return win
  }

  const place = (open: boolean): void => {
    if (!coachWin || coachWin.isDestroyed()) return
    const display = screen.getDisplayMatching(coachWin.getBounds())
    coachWin.setBounds(coachEdgeRect(metrics(display).workArea, open), false)
    if (!coachWin.isVisible()) coachWin.showInactive()
  }

  deps.ipcMain.handle(COACH_EDGE_IPC, (event: IpcMainInvokeEvent, op: unknown, payload: unknown) => {
    if (op === 'state') {
      deps.authorizeSender(event as unknown as SenderEventLike, {
        surface: 'coach-edge.state',
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
      // Off, or anything unreadable: no window, no cached state.
      if (!isCoachEdgeLive(payload) || !getSettings().onboardingDone) return close()
      overlay = event.sender
      latest = payload
      const win = ensure()
      // Every publish re-asserts capture protection, so the edge window follows the setting within a render.
      win.setContentProtection(coachCpOn())
      if (!win.webContents.isLoading()) win.webContents.send(COACH_EDGE_STATE, payload)
      if (!win.isVisible()) win.showInactive()
      return
    }
    if (!coachWin || coachWin.isDestroyed() || event.sender !== coachWin.webContents) return
    if (op === 'open') place(true)
    else if (op === 'shut') place(false)
    else if (isCoachEdgeAction(payload) && op === 'act' && overlay && !overlay.isDestroyed()) {
      overlay.send(COACH_EDGE_ACT, payload)
    }
  })
}
