import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  WINDOW_USER_VISIBLE_CHANNEL,
  initialLifecycle,
  overlapArea,
  reduceLifecycle,
  type Observation,
  type Rect
} from '@shared/window-visibility'
import { pinWindowOnAllWorkspaces, reassertWindowOnAllWorkspaces, type WorkspacePinnedWindow } from '../overlay-workspace-pinning'

export { collapseMayProceed } from '@shared/window-visibility'

export interface PresentableWindow extends WorkspacePinnedWindow {
  isDestroyed?: () => boolean
  isMinimized?: () => boolean
  getOpacity?: () => number
  getBounds: () => Rect
  setAlwaysOnTop: (on: boolean, level: 'screen-saver') => void
  setContentProtection?: (on: boolean) => void
  setBounds?: (bounds: Rect) => void
  moveTop?: () => void
  webContents?: {
    send?: (channel: string, payload: boolean) => void
    on?: (event: 'did-finish-load', listener: () => void) => void
  }
}

export interface PresentScreen {
  getCursorScreenPoint(): { x: number; y: number }
  getDisplayNearestPoint(point: { x: number; y: number }): { bounds: Rect }
}

export interface PresentContext {
  platform: NodeJS.Platform
  screen: PresentScreen
  userData: string
  contentProtected: boolean
  /** OS on-screen fact. Electron isVisible is not this. */
  osOnScreen?: boolean
  now?: () => number
}

const loadBound = new WeakSet<object>()

export function presentContextFrom(
  screen: PresentScreen,
  userData: string,
  platform: NodeJS.Platform,
  contentProtected: boolean,
  osOnScreen = false
): PresentContext {
  return { screen, userData, platform, contentProtected, osOnScreen }
}

function publish(win: PresentableWindow, userVisible: boolean): void {
  try {
    win.webContents?.send?.(WINDOW_USER_VISIBLE_CHANNEL, userVisible)
  } catch {
    /* the page is not ready yet; did-finish-load sends it again */
  }
}

export interface WindowVisibilityProbe {
  userVisible: boolean
  isVisible: boolean
  onCurrentSpace: boolean
  contentProtected: boolean
}

/** Claim the overlay on the active display. The disk record is bounds only; visibility stays in memory. */
export function presentOverlayWindow(win: PresentableWindow, ctx: PresentContext): WindowVisibilityProbe | undefined {
  if (win.isDestroyed?.()) return undefined
  const bounds = win.getBounds()
  const opacity = win.getOpacity?.() ?? 1
  const visible = win.isVisible?.() ?? true
  const hairline = bounds.width <= 8 && bounds.height <= 2 && opacity <= 0
  const observation: Observation = {
    hasWindow: true,
    isVisible: visible,
    opacity,
    bounds,
    activeDisplay: ctx.screen.getDisplayNearestPoint(ctx.screen.getCursorScreenPoint()).bounds,
    onCurrentSpace: false,
    contentProtected: ctx.contentProtected,
    intentionalHairline: hairline
  }
  const reduced = reduceLifecycle(initialLifecycle, {
    type: 'boot',
    at: ctx.now?.() ?? Date.now(),
    observation
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  if (reduced.commands.some((command) => command.type === 'keep-content-protection')) {
    win.setContentProtection?.(ctx.contentProtected)
  }
  // A hidden window must not be pinned yet. The helper applies the pin on show.
  if (visible) reassertWindowOnAllWorkspaces(win, ctx.platform)
  else pinWindowOnAllWorkspaces(win, ctx.platform)
  for (const command of reduced.commands) {
    if (command.type === 'place') win.setBounds?.(command.bounds)
  }
  try {
    win.moveTop?.()
  } catch {
    /* headless */
  }
  const isVisible = win.isVisible?.() === true
  const isMinimized = win.isMinimized?.() === true
  const osOnScreen = ctx.osOnScreen === true
  const onCurrentSpace = osOnScreen && isVisible && !isMinimized
  const userVisible =
    isVisible &&
    !isMinimized &&
    osOnScreen &&
    opacity > 0 &&
    !hairline &&
    overlapArea(bounds, observation.activeDisplay) > 0
  publish(win, userVisible)
  if (win.webContents && !loadBound.has(win.webContents)) {
    loadBound.add(win.webContents)
    win.webContents.on?.('did-finish-load', () => publish(win, userVisible))
  }
  try {
    const dir = join(ctx.userData, 'logs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'window-visibility.json'), `${JSON.stringify({ bounds })}\n`)
  } catch {
    /* the probe is best-effort and must not block showing the window */
  }
  return { userVisible, isVisible, onCurrentSpace, contentProtected: ctx.contentProtected }
}
