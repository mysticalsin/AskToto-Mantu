/**
 * The Métis Coach edge window. The overlay publishes the coach's view; only a coach that is switched on has a window
 * at all. The edge window may open or shut itself and send back the fixed set of taps, nothing else. Bounds come from
 * the display's right edge. Capture protection and desktop visibility follow Métis's own state.
 */
import { BrowserWindow, screen, type IpcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { join } from 'node:path'
import {
  COACH_EDGE_ACT,
  COACH_EDGE_IPC,
  COACH_EDGE_STATE,
  COACH_EDGE_SYNC_CP_EVENT,
  COACH_MAX_OPEN_HEIGHT,
  COACH_MIN_OPEN_HEIGHT,
  coachEdgeRect,
  isCoachEdgeAction,
  isCoachEdgeLive
} from '@shared/coach-edge'
import { devEnv } from '../dev-env'
import { getSettings } from '../store'
import { clampToDisplays } from '@shared/display-target'
import { rightAnchoredParkPosition } from '../island/geometry'
import { placeWindowOn } from '../display-target'
import { scheduleFirstShow } from '../lifecycle/first-show'
import { coachCaptureOn } from '../windows/coach-capture'
import { createCoachWindow, destroyCoachWindow } from '../windows/coach-window'
import { recordCoachFeedbackSignal } from '../features/live-coach/coach-dreaming'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

let coachWin: BrowserWindow | null = null
let overlayVisible = true
let coachFirstShown = false
/** Generation captured at revoke. Shut while signed out, and while that generation is still current. */
let blockedEpoch: number | null = null
let readGeneration: () => number = () => 0
/** Tests that omit `signedIn` stay open once the generation moves. Production passes the live profile. */
let readSignedIn: () => boolean = () => true
let tearDown: (() => void) | null = null
let syncProtection: (() => void) | null = null
let removeCpListener: (() => void) | null = null

export interface CoachEdgeIpcHandle {
  dispose(): void
  syncContentProtection(): void
}

/** Immediately sync native capture protection and the Private/Visible badge on the live coach edge window. */
export function syncCoachEdgeContentProtection(): void {
  syncProtection?.()
}

function sessionBlocked(): boolean {
  if (blockedEpoch === null) return false
  if (!readSignedIn()) return true
  return readGeneration() === blockedEpoch
}

/** End the coach with the session. A late publish cannot rebuild it until a later signed-in generation. */
export function revokeCoachSurface(): void {
  blockedEpoch = readGeneration()
  tearDown?.()
}

/** True when Settings explicitly switched Live Coach off. (Unit tests that omit `liveCoach` stay allowed.) */
const coachSwitchedOffInSettings = (): boolean => getSettings().liveCoach === false

/** Mirror Métis's desktop visibility on the coach window so hiding Métis hides Coach too. */
export function setCoachOverlayVisible(visible: boolean): void {
  overlayVisible = visible
  if (!coachWin || coachWin.isDestroyed()) return
  if (coachSwitchedOffInSettings()) {
    tearDown?.()
    return
  }
  if (!visible) {
    if (coachWin.isVisible()) coachWin.hide()
    return
  }
  if (coachFirstShown && !coachWin.isVisible()) coachWin.showInactive()
}

/** Follows Métis's Hide from screen capture setting, unless the dev hatch is set. */
const coachCpOn = (): boolean => coachCaptureOn()

/** A usable open height, or undefined so the window falls back to the default card. */
const acceptedHeight = (payload: unknown): number | undefined => {
  if (typeof payload !== 'number' || !Number.isFinite(payload)) return undefined
  return Math.min(COACH_MAX_OPEN_HEIGHT, Math.max(COACH_MIN_OPEN_HEIGHT, payload))
}

export function registerCoachEdgeIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'> & { removeHandler?: (channel: string) => void }
  authorizeSender: AuthorizeSender
  /** Where the person asked Métis to show; without it the coach keeps its old display (primary, then where it is). */
  display?: {
    current(): Electron.Display
    displayFor(bounds: Electron.Rectangle): Electron.Display
    onChange(l: () => void): unknown
  }
  /** Moves on sign-out and sign-in. Absent in tests that do not cover session teardown. */
  sessionGeneration?: () => number
  /** Live profile. Omitted tests stay signed in, so a moved generation opens the coach again. */
  signedIn?: () => boolean
}): CoachEdgeIpcHandle {
  blockedEpoch = null
  overlayVisible = true
  readGeneration = deps.sessionGeneration ?? (() => 0)
  readSignedIn = deps.signedIn ?? (() => true)
  let overlay: WebContents | null = null
  let latest: unknown = null
  let lastOpen = false
  let lastHeightPx: number | undefined
  let overlayOpenSeq = 0
  let lastFeedbackCueId: string | null = null
  let stopWatchingScreen: (() => void) | null = null

  const close = (): void => {
    destroyCoachWindow(coachWin)
    coachWin = null
    latest = null
    lastOpen = false
    lastHeightPx = undefined
    overlayOpenSeq = 0
    coachFirstShown = false
    stopWatchingScreen?.()
  }
  tearDown = close

  const syncContentProtection = (): void => {
    if (coachSwitchedOffInSettings()) {
      close()
      return
    }
    const on = coachCpOn()
    if (isCoachEdgeLive(latest)) {
      latest = { ...latest, contentProtection: on }
    }
    if (!coachWin || coachWin.isDestroyed()) return
    coachWin.setContentProtection(on)
    if (isCoachEdgeLive(latest) && !coachWin.webContents.isLoading()) {
      coachWin.webContents.send(COACH_EDGE_STATE, latest)
    }
  }
  syncProtection = syncContentProtection
  removeCpListener?.()
  const onSyncCp = (): void => syncContentProtection()
  process.on(COACH_EDGE_SYNC_CP_EVENT as never, onSyncCp)
  removeCpListener = () => {
    process.removeListener(COACH_EDGE_SYNC_CP_EVENT as never, onSyncCp)
    removeCpListener = null
  }

  /** The edge rect for the display `bounds` is on, held wholly inside one display's work area (F11). */
  const edgeRectFor = (bounds: Electron.Rectangle, open: boolean): Electron.Rectangle => {
    const display = deps.display?.displayFor(bounds) ?? screen.getDisplayMatching(bounds)
    const rect = coachEdgeRect(display.workArea, open, open ? lastHeightPx : undefined)
    return clampToDisplays(rect, screen.getAllDisplays(), display)
  }

  const place = (open: boolean): void => {
    if (!coachWin || coachWin.isDestroyed()) return
    lastOpen = open
    const rect = edgeRectFor(coachWin.getBounds(), open)
    placeWindowOn(coachWin, rect)
    if (!open) {
      const after = coachWin.getBounds()
      if (after.width > rect.width) {
        const anchored = rightAnchoredParkPosition(rect, after.width)
        coachWin.setPosition(anchored.x, rect.y)
      }
    }
    // The first show is the window's own (ready-to-show, below); later placements keep it visible while Métis is visible.
    if (coachFirstShown && overlayVisible && !coachWin.isVisible()) coachWin.showInactive()
  }

  const ensure = (): BrowserWindow | null => {
    if (sessionBlocked() || coachSwitchedOffInSettings()) return null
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
        coachFirstShown = false
        stopWatchingScreen?.()
      }
    })
    coachWin = win
    coachFirstShown = false
    // Shown once, on ready-to-show (or its fallback), after its bounds are final; never before, and never while hidden.
    scheduleFirstShow(
      win,
      () => {
        if (coachWin !== win) return
        if (coachSwitchedOffInSettings()) {
          close()
          return
        }
        coachFirstShown = true
        if (overlayVisible) {
          win.showInactive()
          if (process.platform === 'win32' && !win.isDestroyed()) place(lastOpen)
        }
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
  const stopWatchingDisplay = deps.display?.onChange(() => place(lastOpen))

  deps.ipcMain.removeHandler?.(COACH_EDGE_IPC)
  deps.ipcMain.handle(COACH_EDGE_IPC, (event: IpcMainInvokeEvent, op: unknown, payload: unknown) => {
    // Signed out, or still on the generation that revoked: no rebuild and no edge mutation.
    if (sessionBlocked()) return
    if (op === 'state') {
      deps.authorizeSender(event as unknown as SenderEventLike, {
        surface: 'coach-edge.state',
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
      // Off, or anything unreadable: no window, no cached state.
      if (!isCoachEdgeLive(payload) || !getSettings().onboardingDone || coachSwitchedOffInSettings()) return close()
      overlay = event.sender
      const cp = coachCpOn()
      const stampedBase = payload.contentProtection === cp ? payload : { ...payload, contentProtection: cp }
      const stamped = overlayOpenSeq > 0 ? { ...stampedBase, openRequestSeq: overlayOpenSeq } : stampedBase
      latest = stamped
      const win = ensure()
      if (!win) return
      // Every publish re-asserts capture protection so Coach mirrors Métis's Hide from screen capture setting.
      win.setContentProtection(cp)
      if (!overlayVisible && win.isVisible()) win.hide()
      if (!win.webContents.isLoading()) win.webContents.send(COACH_EDGE_STATE, stamped)
      return
    }
    if (coachSwitchedOffInSettings()) return close()
    const edge = coachWin
    if (!edge || edge.isDestroyed()) return
    const isEdge = event.sender === edge.webContents
    if (!isEdge) {
      if (op !== 'open' || !overlay || event.sender !== overlay) return
      deps.authorizeSender(event as unknown as SenderEventLike, {
        surface: 'coach-edge.open',
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
      lastHeightPx = acceptedHeight(payload)
      place(true)
      edge.setIgnoreMouseEvents(false)
      if (isCoachEdgeLive(latest)) {
        overlayOpenSeq += 1
        latest = { ...latest, openRequestSeq: overlayOpenSeq }
        if (!edge.webContents.isLoading()) {
          edge.webContents.send(COACH_EDGE_STATE, latest)
        }
      }
      return
    }
    if (op === 'open') {
      lastHeightPx = acceptedHeight(payload)
      place(true)
      edge.setIgnoreMouseEvents(false)
    } else if (op === 'shut') {
      lastHeightPx = undefined
      place(false)
      edge.setIgnoreMouseEvents(true, { forward: true })
    } else if (op === 'hit') {
      // Keep an open/locked Coach card interactive so fast mouse-leave/re-entry never drops clicks.
      edge.setIgnoreMouseEvents(lastOpen ? false : payload !== true, { forward: true })
    } else if (isCoachEdgeAction(payload) && op === 'act' && overlay && !overlay.isDestroyed()) {
      if ((payload === 'done' || payload === 'not-useful') && isCoachEdgeLive(latest) && !latest.harness) {
        const activeCue = latest.state?.arbiter?.visible
        if (activeCue?.type && activeCue.id && activeCue.id !== lastFeedbackCueId) {
          lastFeedbackCueId = activeCue.id
          void recordCoachFeedbackSignal(getSettings(), {
            cueType: activeCue.type,
            outcome: payload === 'done' ? 'used' : 'skipped'
          })
        }
      }
      overlay.send(COACH_EDGE_ACT, payload)
    }
  })

  const dispose = (): void => {
    close()
    if (typeof stopWatchingDisplay === 'function') stopWatchingDisplay()
    deps.ipcMain.removeHandler?.(COACH_EDGE_IPC)
    removeCpListener?.()
    if (tearDown === close) tearDown = null
    if (syncProtection === syncContentProtection) syncProtection = null
  }
  return { dispose, syncContentProtection }
}
