/**
 * The Métis Coach edge window. The overlay publishes the coach's view. A live view is the coach switched on. The
 * quiet payload is the same window with one sentence, and it does not listen. Anything else closes the window. The
 * edge window may open or shut itself and send back the fixed set of taps, nothing else. Bounds come from the
 * display's right edge, and screen-capture protection follows the same setting as every other window. Show is
 * inactive: the panel never takes focus.
 */
import { BrowserWindow, screen, type IpcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  COACH_EDGE_ACT,
  COACH_EDGE_IPC,
  COACH_EDGE_STATE,
  COACH_MAX_OPEN_HEIGHT,
  COACH_MIN_OPEN_HEIGHT,
  coachEdgeRect,
  isCoachEdgeAction,
  isCoachEdgeLive,
  isCoachEdgeQuiet,
  isCoachEdgeRecap
} from '@shared/coach-edge'
import { devEnv } from '../dev-env'
import { getSettings } from '../store'
import { clampToDisplays } from '@shared/display-target'
import { placeWindowOn } from '../display-target'
import { scheduleFirstShow } from '../lifecycle/first-show'
import { createCoachWindow } from '../windows/coach-window'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

let coachWin: BrowserWindow | null = null
/** Auth generation captured at revoke. A matching generation must not open the coach again. */
let blockedEpoch: number | null = null
let readGeneration: () => number = () => 0
let tearDown: (() => void) | null = null

function sessionBlocked(): boolean {
  return blockedEpoch !== null && blockedEpoch === readGeneration()
}

/** End the coach with the session. A late publish cannot rebuild it until the generation moves. */
export function revokeCoachSurface(): void {
  blockedEpoch = readGeneration()
  tearDown?.()
}

/** Same decision as the overlay's: the dev-only escape hatch aside, the person's Hide-from-capture setting. */
const coachCpOn = (): boolean => !devEnv('ASKTOTO_DISABLE_CP') && getSettings().contentProtection

/** A usable open height, or undefined so the window falls back to the default card. */
const acceptedHeight = (payload: unknown): number | undefined => {
  if (typeof payload !== 'number' || !Number.isFinite(payload)) return undefined
  return Math.min(COACH_MAX_OPEN_HEIGHT, Math.max(COACH_MIN_OPEN_HEIGHT, payload))
}

export function registerCoachEdgeIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  /** Where the person asked Métis to show; without it the coach keeps its old display (primary, then where it is). */
  display?: {
    current(): Electron.Display
    displayFor(bounds: Electron.Rectangle): Electron.Display
    onChange(l: () => void): unknown
  }
  /** Moves on sign-out and sign-in. Absent in tests that do not cover session teardown. */
  sessionGeneration?: () => number
}): void {
  blockedEpoch = null
  readGeneration = deps.sessionGeneration ?? (() => 0)
  let overlay: WebContents | null = null
  let latest: unknown = null
  let lastOpen = false
  let lastHeightPx: number | undefined
  let firstShown = false
  let stopWatchingScreen: (() => void) | null = null
  let quietEcho: ReturnType<typeof setTimeout>[] = []

  const clearQuietEcho = (): void => {
    for (const id of quietEcho) clearTimeout(id)
    quietEcho = []
  }

  const close = (): void => {
    clearQuietEcho()
    if (coachWin && !coachWin.isDestroyed()) coachWin.destroy()
    coachWin = null
    latest = null
    lastOpen = false
    lastHeightPx = undefined
    firstShown = false
    stopWatchingScreen?.()
  }
  tearDown = close

  /** The edge rect for the display `bounds` is on, held wholly inside one display's work area (F11). */
  const edgeRectFor = (bounds: Electron.Rectangle, open: boolean): Electron.Rectangle => {
    const display = deps.display?.displayFor(bounds) ?? screen.getDisplayMatching(bounds)
    const rect = coachEdgeRect(display.workArea, open, open ? lastHeightPx : undefined)
    return clampToDisplays(rect, screen.getAllDisplays(), display)
  }

  const place = (open: boolean): void => {
    if (!coachWin || coachWin.isDestroyed()) return
    lastOpen = open
    placeWindowOn(coachWin, edgeRectFor(coachWin.getBounds(), open))
    // The first show is the window's own (ready-to-show, below); later placements keep it visible.
    if (firstShown && !coachWin.isVisible()) coachWin.showInactive()
  }

  const ensure = (): BrowserWindow | null => {
    if (sessionBlocked()) return null
    if (coachWin && !coachWin.isDestroyed()) return coachWin
    const devServer = devEnv('ELECTRON_RENDERER_URL')
    const display = deps.display?.current() ?? screen.getPrimaryDisplay()
    const rect = clampToDisplays(coachEdgeRect(display.workArea, false), screen.getAllDisplays(), display)
    const win = createCoachWindow({
      bounds: rect,
      preload: join(__dirname, '../preload/coach.js'),
      devUrl: devServer ? new URL('/coach.html', devServer).toString() : null,
      file: join(__dirname, '../renderer/coach.html'),
      contentProtection: coachCpOn()
    })
    // Click-through until the pointer is inside the coach chrome. The page still receives the move.
    win.setIgnoreMouseEvents(true, { forward: true })
    win.webContents.on('did-finish-load', () => {
      if (latest !== null && !win.isDestroyed()) win.webContents.send(COACH_EDGE_STATE, latest)
    })
    win.on('closed', () => {
      if (coachWin === win) {
        coachWin = null
        stopWatchingScreen?.()
      }
    })
    coachWin = win
    firstShown = false
    // Shown once, on ready-to-show (or its fallback), after its bounds are final; never before.
    scheduleFirstShow(
      win,
      () => {
        if (coachWin !== win) return
        firstShown = true
        win.showInactive()
      },
      { settleBounds: () => coachWin === win && place(lastOpen) }
    )
    // A display added, removed or resized under the coach (the pointer-mode case has no target change to follow).
    if (!stopWatchingScreen) {
      const follow = (): void => place(lastOpen)
      screen.on('display-added', follow)
      screen.on('display-removed', follow)
      screen.on('display-metrics-changed', follow)
      stopWatchingScreen = () => {
        screen.removeListener('display-added', follow)
        screen.removeListener('display-removed', follow)
        screen.removeListener('display-metrics-changed', follow)
        stopWatchingScreen = null
      }
    }
    return win
  }
  // "Show Métis on" changed, or the chosen display came or went: the edge handle follows to that display's right edge.
  deps.display?.onChange(() => place(lastOpen))

  deps.ipcMain.handle(COACH_EDGE_IPC, (event: IpcMainInvokeEvent, op: unknown, payload: unknown) => {
    if (op === 'state') {
      deps.authorizeSender(event as unknown as SenderEventLike, {
        surface: 'coach-edge.state',
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
      // Quiet closes the window. A recap or a live cue opens it. Anything else closes it.
      if (sessionBlocked()) return
      if (!getSettings().onboardingDone) return close()
      // A quiet coach draws nothing. The window opens for a pre-meeting recap or a live cue.
      if (isCoachEdgeQuiet(payload)) return close()
      if (isCoachEdgeRecap(payload)) {
        clearQuietEcho()
        overlay = event.sender
        latest = payload
        const win = ensure()
        if (!win) return
        win.setContentProtection(coachCpOn())
        place(true)
        const echo = (): void => {
          if (coachWin !== win || win.isDestroyed()) return
          if (!isCoachEdgeQuiet(latest) && !isCoachEdgeRecap(latest)) return
          if (!win.webContents.isLoading()) win.webContents.send(COACH_EDGE_STATE, latest)
        }
        echo()
        // The page subscribes after load. One later send covers that without a second channel.
        const later = setTimeout(echo, 250)
        later.unref?.()
        quietEcho = [later]
        return
      }
      if (!isCoachEdgeLive(payload)) return close()
      clearQuietEcho()
      overlay = event.sender
      latest = payload
      const win = ensure()
      if (!win) return
      // Every publish re-asserts capture protection, so the edge window follows the setting within a render.
      win.setContentProtection(coachCpOn())
      if (!win.webContents.isLoading()) win.webContents.send(COACH_EDGE_STATE, payload)
      return
    }
    const edge = coachWin
    if (!edge || edge.isDestroyed() || event.sender !== edge.webContents) return
    if (op === 'open') {
      lastHeightPx = acceptedHeight(payload)
      place(true)
    } else if (op === 'shut') {
      lastHeightPx = undefined
      place(false)
    } else if (op === 'hit') {
      edge.setIgnoreMouseEvents(payload !== true, { forward: true })
    } else if (isCoachEdgeAction(payload) && op === 'act' && overlay && !overlay.isDestroyed()) {
      overlay.send(COACH_EDGE_ACT, payload)
    }
  })
}
