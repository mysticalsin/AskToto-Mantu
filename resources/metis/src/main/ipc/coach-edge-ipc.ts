/**
 * The Métis Coach is the right-edge dock in the overlay. This channel still accepts the published view and taps.
 * It does not open a second window.
 */
import { BrowserWindow, screen, type IpcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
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
import { getSettings } from '../store'
import { clampToDisplays } from '@shared/display-target'
import { placeWindowOn } from '../display-target'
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

  const ensure = (): BrowserWindow | null => null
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
