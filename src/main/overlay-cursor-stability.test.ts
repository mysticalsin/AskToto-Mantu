import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { transformWithEsbuild } from 'vite'
import { describe, expect, it } from 'vitest'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { transitionOverlayChrome } from './features/overlay-state/overlay-state'
import { chromeFlagsForLift } from './overlay-cursor-stability.lift.test'
import * as cursorWatch from './island/cursor-watch'
import {
  CURSOR_LEAVE_GRACE_PX,
  RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS,
  TOP_CENTER_REVEAL_DWELL_MS
} from './island/cursor-watch'
import {
  clampHeight as islandClampHeight,
  hoverRestTop,
  hoverWatchRestRect,
  overlayRestSize,
  recenterXForWidth,
  rightEdgeSidecarBounds,
  hideParkWindowOpacity,
  shouldIgnoreResizeWhilePeekResting,
  topClamp,
  type DisplayMetrics,
  type Rect
} from './island/geometry'
import {
  circleRestActive,
  circleRestAt,
  createUserAnchor,
  isOrbFullyVisible,
  resizeTopY,
  resolveDragBounds
} from './island/orb-placement'
import {
  ASK_REVEAL_MIN_HEIGHT_PX,
  isIncompleteAskReveal,
  overlayRevealedContentHeight,
  overlayUsesHover,
  rememberBarContentHeight,
  BAR_IDLE_HEIGHT_PX
} from '@shared/overlay-chrome'
import { OVERLAY_REST_BACKGROUND } from '@shared/settings-bounds'
import { createOrbDrag } from './island/orb-drag'
import {
  CIRCLE_REST_SHADOW_PAD_PX,
  minimizedCircleRestBounds,
  overlayOrbRestIsCircle,
  overlayRestReportedHeight,
  parseOverlayOrbStyle
} from '@shared/overlay-orb'
import { createRightEdgeAnchors } from './island/right-edge-anchor'
import { createOrbPositionMemory, shouldParkHideLayoutOnBlur } from './island/orb-position-memory'
import { createPointerDisplayFollower, syncOverlayToPointerDisplay } from './display-pointer-follow'
import { createRightEdgeSession } from './island/right-edge-session'
import { RIGHT_EDGE_PINS, type RightEdgePin } from '@shared/right-edge-state'
import { readerRect } from '@shared/right-edge-geometry'
import { RE_BLUR_TOGGLE_GRACE_MS } from '@shared/right-edge-timing'
const source = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')
const DISPLAY: DisplayMetrics = {
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 39, width: 1800, height: 1130 },
  hasNotch: true,
  notchWidth: 200,
  menuBarHeight: 39,
  source: 'helper'
}

/** Execute the shipped native polling handler without booting Electron. Only the OS window/cursor,
 * IPC and timer side effects are substituted; hit testing and the watcher's state transitions are real.
 * The default fixture is the established top-edge Hide; `rightEdge` runs the same handler for a
 * right-edge Hide parked as its reveal band (or revealed as its drawer). */
function nativeHover(
  options: {
    rightEdge?: { resting: boolean; latched?: boolean; unhoveredRevealAt?: number | null }
    /** A top-center Bar the user dragged to `y` (the bar, or its Circle rest when `minimized`). */
    bar?: { y: number; minimized: boolean; anchorY?: number; anchorDisplayId?: number }
  } = {}
) {
  const display = DISPLAY
  const rightEdge = options.rightEdge
  const bar = options.bar
  const placement = rightEdge ? 'right-edge' : 'top-center'
  const band = hoverWatchRestRect('hide', display, 'right-edge')
  const parked = rightEdge ? band : { x: 896, y: 0, width: 8, height: 2 }
  const revealed = rightEdge
    ? rightEdgeSidecarBounds(display, { open: true })
    : { x: 460, y: 39, width: 880, height: 120 }
  let bounds: Rect = rightEdge && !rightEdge.resting ? revealed : parked
  if (bar)
    bounds = bar.minimized ? { x: 874, y: bar.y, width: 51, height: 51 } : { x: 460, y: bar.y, width: 880, height: 120 }
  let displayId = 1
  let orbStyle = 'jakub'
  let orbWork: Rect = DISPLAY.workArea
  const orbDragCalls: string[] = []
  let cursor = { x: 900, y: 600 }
  let now = 0
  let parkPending = false
  let restoreCount = 0
  const notifications: boolean[] = []
  /** Every reveal/park cause the lifted handlers report to noteOverlay (M2-0431). */
  const noted: string[] = []
  /** Every bounds write the lifted moveBy / resizeTo make. */
  const setBoundsCalls: Rect[] = []
  /** The reveal controller's reasons and the hotkey actions sent to the page (the lifted toggle, M2-0202 S3). */
  const reveals: string[] = []
  const hotkeys: string[] = []
  const win = {
    isDestroyed: () => false,
    isVisible: () => true,
    // Windows app mode (2026-11-18): the cursor watch stands down while the window is minimized.
    isMinimized: () => false,
    getBounds: () => bounds,
    setBounds: (next: Rect) => {
      bounds = { ...next }
      setBoundsCalls.push({ ...next })
    },
    setMinimumSize: () => {},
    showInactive: () => {},
    hide: () => {},
    webContents: {
      send: (_channel: string, action: string) => {
        hotkeys.push(action)
      }
    }
  }
  const deps = {
    ...cursorWatch,
    transitionOverlayChrome,
    win,
    screen: {
      getDisplayMatching: () => ({ ...display, id: displayId }),
      getAllDisplays: () => [{ ...display, id: displayId }],
      getCursorScreenPoint: () => cursor
    },
    performance: { now: () => now },
    overlayCursorWatchWanted: () => true,
    stopOverlayCursorWatch: () => {},
    healHideGhostSlab: () => false,
    getDisplayMetrics: () => display,
    liveOverlayLayout: () => (bar ? 'bar' : 'hide'),
    resolvedOverlayPlacementForDisplay: () => placement,
    // The lifted native handler delegates the rest rectangle to index.ts so it can honor the selected
    // physical placement.
    overlayHoverRestRect: (layout: 'hide') => hoverWatchRestRect(layout, display, placement),
    hoverWatchRestRect,
    isIncompleteAskReveal,
    cancelOverlayLeavePark: () => {
      parkPending = false
    },
    scheduleOverlayLeavePark: () => {
      parkPending = true
    },
    notifyOverlayCursorHover: (hovering: boolean) => {
      notifications.push(hovering)
    },
    // `next` is the lifted rightEdgeBounds('open') on the right edge: the legacy drawer (equal to `revealed`
    // at the default anchor), or readerRect while the page holds a Reader.
    restoreWindow: (next?: Rect) => {
      bounds = next ?? revealed
      restoreCount++
      return bounds.width
    },
    noteReveal: (reason: string) => {
      reveals.push(reason)
    },
    IPC: { hotkey: 'hotkey' },
    parkLayoutForDisplay: (layout: string) => layout,
    mainLog: { info: () => {} },
    // Reveal/park cause logging (M2-0431) has no OS side effect; overlay-reveal-log.test.ts covers the log itself.
    noteOverlay: (cause: string) => {
      noted.push(cause)
    },
    // The lifted moveBy / resizeTo (a drag and the renderer's content resize) substitute the same OS side
    // effects; their placement math is the shipped geometry.
    ensureWindow: () => win,
    clampHeight: (height: number, areaHeight: number) => islandClampHeight(height, areaHeight, 44),
    isReachable: () => true,
    refitToDisplay: (next: Rect) => next,
    queueRightEdgeYForDisplay: () => {},
    overlayRestSize,
    shouldIgnoreResizeWhilePeekResting,
    overlayRevealedContentHeight,
    ASK_REVEAL_MIN_HEIGHT_PX,
    rememberBarContentHeight,
    hoverRestTop,
    topClamp,
    resizeTopY,
    circleRestActive,
    circleRestAt,
    createUserAnchor,
    resolveDragBounds,
    DRAG_VISIBLE_MARGIN: 40,
    createOrbDrag,
    orbWorkArea: () => orbWork,
    orbDragCalls,
    BAR_IDLE_HEIGHT_PX,
    OVERLAY_REST_BACKGROUND,
    hideParkWindowOpacity,
    isOrbFullyVisible,
    CIRCLE_REST_SHADOW_PAD_PX,
    minimizedCircleRestBounds,
    overlayOrbRestIsCircle,
    overlayRestReportedHeight,
    parseOverlayOrbStyle,
    getSettings: () => ({ overlayOrbStyle: orbStyle }),
    getAllDisplaysForTest: () => [] as unknown[],
    recenterXForWidth,
    ISLAND_TOP_MARGIN: 8,
    RESIZE_EDGE_MARGIN: 8,
    // The lifted park handler (an explicit Hide) substitutes the same OS side effects.
    onboardingExclusiveLive: () => false,
    ssoGateExclusiveLive: () => false,
    exclusiveStageLive: () => false,
    isMeetingListening: () => false,
    orbPositionMemory: createOrbPositionMemory(),
    shouldParkHideLayoutOnBlur,
    syncOverlayToPointerDisplay,
    pointerDisplayFollower: createPointerDisplayFollower(),
    displayTarget: { pinned: () => null },
    overlayPositionForDisplay: () => ({ x: 0, y: 8 }),
    setCoachOverlayVisible: () => {},
    pointerInIslandOrBar: () => false,
    overlayUsesHover,
    parkedOverlayBounds: () => parked,
    applyOverlaySurfaceChrome: () => {},
    commitParkedOverlayBounds: (park: Rect) => {
      bounds = park
    },
    applyHideClickThrough: () => {},
    startOverlayCursorWatch: () => {},
    // The right-edge hold region (M2-0202) is the real anchor store at the default anchor, nothing persisted.
    rightEdgeAnchors: createRightEdgeAnchors({
      stored: () => ({ anchors: {}, legacy: {} }),
      saveAnchors: () => {},
      lockedKeys: () => [],
      rightEdgeLive: () => true,
      warn: () => {},
      later: () => {}
    }),
    // The park gate (M2-0202) is the real session; a refused leave-park retries through the real schedule.
    rightEdgeSession: createRightEdgeSession({
      surface: () => ({ surface: 'island', restKind: 'none', edgeClass: 'W', cardMaxHeight: 0, slotMax: 0 }),
      send: () => {},
      onPinsCleared: () => {
        parkPending = true
      }
    })
  }
  // Lifts one shipped function, dropping only its TypeScript parameter and return annotations.
  const lift = (signature: string, stop: string, jsSignature = signature.replace(/\): \w+ \{$/, ') {')): string => {
    const begin = sourceIndexOf(source, signature)
    const end = sourceIndexOf(source, stop, begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    return source.slice(begin, end).replace(signature, jsSignature)
  }
  const handler = lift('function tickOverlayCursorWatch(): void {', 'function notifyOverlayCursorHover')
  const parkHandler = lift(
    'function parkOverlayAfterHideSpring(force = false): boolean {',
    'function applyHideClickThrough'
  )
  const layoutChangeHandler = lift('function parkOverlayForLayoutChange(): void {', '/** Pin the overlay')
  const moveHandler = lift(
    'function moveBy(dx: number, dy: number, fromKeyboard = false): void {',
    '/**\n * Keep the overlay reachable',
    'function moveBy(dx, dy, fromKeyboard = false) {'
  )
  const resizeTopForHandler = lift(
    'function resizeTopFor(display: Electron.Display, layout: OverlayLayout, resting: boolean, height: number): number {',
    'function resizeTo(height: number): void {',
    'function resizeTopFor(display, layout, resting, height) {'
  )
  const resizeHandler = lift(
    'function resizeTo(height: number): void {',
    '/** Collapse to / expand',
    'function resizeTo(height) {'
  )
  const windowModeHandler = lift(
    'function setWindowMode(): void {',
    'const reveals = createRevealTrace',
    'function setWindowMode() {'
  )
  const pageRevealHandler = lift('function revealTopCenterHoverInPage(): void {', 'const revealController')
  // M2-0202 S3: the right-edge open rect (the Reader or the drawer), the show/hide toggle and the blur park.
  const boundsHandler = lift(
    "function rightEdgeBounds(\n  surface: 'open' | 'rest',\n  display: Electron.Display,\n  layout: OverlayLayout = liveOverlayLayout()\n): Electron.Rectangle {",
    '/** The only writer of right-edge window bounds',
    'function rightEdgeBounds(surface, display, layout = liveOverlayLayout()) {'
  )
  const toggleHandler = lift(
    "function toggleOverlayVisibility(reason: Extract<RevealReason, 'hotkey' | 'tray'>): void {",
    'const shortcutActions',
    'function toggleOverlayVisibility(reason) {'
  )
  const blurHandler = lift('function parkRightEdgeReaderOnBlur(): void {', 'function currentRightEdgeSurface')
  const chromeBoot = chromeFlagsForLift(
    bar?.minimized ?? false,
    bar ? false : rightEdge ? rightEdge.resting : true,
    rightEdge?.latched === true
  )
  const build = new Function(
    ...Object.keys(deps),
    `
    ${chromeBoot}
    let overlayCursorWatchHovering = false;
    let overlayCursorWatchHeldCursor = null;
    let overlayCursorWatchEnteredAt = null;
    let rightEdgeUnhoveredRevealAt = ${rightEdge?.unhoveredRevealAt ?? null};
    let currentWidth = ${bar ? bounds.width : 0};
    let lastBarHeight = 120; const moveSizeLatch = { hold: (b) => b, release: () => {} };
    const userAnchor = createUserAnchor(() => win, screen);
    userAnchor.restore({ y: ${bar ? (bar.anchorY ?? bar.y) : 0}, displayId: ${bar?.anchorDisplayId ?? 1} });
    ${resizeTopForHandler}
    let overlayCursorWatchTimer = 1;
    function restoreBarWidth() {
      applyOverlayChrome({ type: 'reveal' });
      currentWidth = restoreWindow(${rightEdge ? "rightEdgeBounds('open', screen.getDisplayMatching(win.getBounds()))" : ''});
    }
    ${handler}
    ${parkHandler}
    ${layoutChangeHandler}
    ${moveHandler}
    ${resizeHandler}
    ${windowModeHandler}
    const orbDrag = createOrbDrag({ window: () => win, pad: 5, onSettled: () => {},
      enabled: () => isMinimized() && overlayOrbRestIsCircle(liveOverlayLayout(),
        parseOverlayOrbStyle(getSettings().overlayOrbStyle)), workAreas: () => [orbWorkArea()] });
    for (const name of ['moved', 'resized', 'end']) { const real = orbDrag[name]; orbDrag[name] = () => { orbDragCalls.push(name); real() } }
    ${pageRevealHandler}
    ${boundsHandler}
    ${toggleHandler}
    ${blurHandler}
    // The reveal controller's restoreInteractiveLayout (a hotkey, tray or relaunch reveal) for this placement.
    function summon() { restoreBarWidth(); revealTopCenterHoverInPage(); }
    function reveal(reason) { noteReveal(reason); summon(); }
    function setMinimizedForTest(minimized, width) { minimizedFlag = minimized; currentWidth = width; }
    return { endDrag: () => orbDrag.end(), setWindowMode, setMinimizedForTest, tick: tickOverlayCursorWatch, park: parkOverlayAfterHideSpring, layoutChangePark: parkOverlayForLayoutChange, moveBy, resizeTo, summon, toggle: toggleOverlayVisibility, blur: parkRightEdgeReaderOnBlur };
  `
  ) as (...args: unknown[]) => {
    endDrag: () => void
    setWindowMode: () => void
    setMinimizedForTest: (minimized: boolean, width: number) => void
    tick: () => void
    park: (force?: boolean) => boolean
    layoutChangePark: () => void
    moveBy: (dx: number, dy: number) => void
    resizeTo: (height: number) => void
    summon: () => void
    toggle: (reason: 'hotkey' | 'tray') => void
    blur: () => void
  }
  const {
    endDrag,
    setWindowMode,
    setMinimizedForTest,
    tick,
    park,
    layoutChangePark,
    moveBy,
    resizeTo,
    summon,
    toggle,
    blur
  } = build(...Object.values(deps))
  return {
    tick(at: number, y: number): void {
      now = at
      cursor = { x: 900, y }
      tick()
    },
    tickAt(at: number, point: { x: number; y: number }): void {
      now = at
      cursor = point
      tick()
    },
    /** An explicit Hide (a forced park: the Hide control, Escape, the hotkey or tray) with the pointer at `point`. */
    hideAt(at: number, point: { x: number; y: number }): void {
      now = at
      cursor = point
      expect(park(true)).toBe(true)
    },
    /** A park request: `force` is an explicit Hide, otherwise the page's park after its exit spring. */
    parkAt(at: number, point: { x: number; y: number }, force: boolean): boolean {
      now = at
      cursor = point
      return park(force)
    },
    /** The page's IPC.rightEdgeState report with these pins. */
    pin(pins: RightEdgePin[]): void {
      deps.rightEdgeSession.report({ surface: 'island', contentHeight: 0, pins })
    },
    /** The page's IPC.rightEdgeState report of the surface it renders (M2-0202 S3). */
    report(surface: 'island' | 'reader' | 'rest', pins: RightEdgePin[] = []): void {
      deps.rightEdgeSession.report({ surface, contentHeight: 0, pins })
    },
    /** The window lost focus, with the pointer at `point`. */
    blurAt(at: number, point: { x: number; y: number }): void {
      now = at
      cursor = point
      blur()
    },
    /** The show/hide toggle from the hotkey or the tray. */
    toggleAt(at: number, reason: 'hotkey' | 'tray'): void {
      now = at
      toggle(reason)
    },
    readerPending: () => deps.rightEdgeSession.readerPending(),
    /** The settings-driven re-park after a layout switch (Hide ↔ Island), with the pointer at `point`. */
    layoutChangeAt(at: number, point: { x: number; y: number }): void {
      now = at
      cursor = point
      layoutChangePark()
    },
    /** A drag step (the renderer's windowMoveBy). */
    moveBy(dx: number, dy: number): void {
      moveBy(dx, dy)
    },
    /** A hotkey, tray or relaunch reveal through the reveal controller, with the pointer at `point`. */
    summonAt(at: number, point: { x: number; y: number }): void {
      now = at
      cursor = point
      summon()
    },
    /** The Settings surface closes onto the Bar (setWindowMode), from the window as `place`d. */
    setWindowMode,
    endDrag,
    /** Shrinks the work area the orb settles onto (a menu-bar strip or Dock reserve). */
    setOrbWorkArea(rect: Rect): void {
      orbWork = rect
    },
    orbDragCalls,
    setOrbStyle(style: string): void {
      orbStyle = style
    },
    place(rect: Rect): void {
      bounds = rect
    },
    setDisplay(id: number): void {
      displayId = id
    },
    /** What setMinimizedWidth sets before it calls resizeTo (the Circle rest or the full bar). */
    setMinimized: setMinimizedForTest,
    /** The renderer's content-height report (windowResize). */
    resizeTo(height: number): void {
      resizeTo(height)
    },
    band,
    revealed,
    state: () => ({
      bounds,
      parkPending,
      restoreCount,
      notifications: [...notifications],
      setBoundsCalls: [...setBoundsCalls],
      noted: [...noted],
      reveals: [...reveals],
      hotkeys: [...hotkeys]
    })
  }
}

describe('a dragged Bar and its Circle rest keep the y the user chose', () => {
  it('setMinimizedWidth(true/false) at y=600: collapse, the minimized height report and expand never move y', () => {
    const hover = nativeHover({ bar: { y: 600, minimized: false } })
    // collapse to the 51 circle (setMinimizedWidth: isMinimized, currentWidth = circle width, resizeTo(circle height))
    hover.setMinimized(true, 51)
    hover.resizeTo(51)
    // the minimized renderer then reports 41 + 12 padding + 2: the Circle stays a 51 square, no second setBounds
    hover.resizeTo(55)
    expect(hover.state().bounds).toMatchObject({ y: 600, width: 51, height: 51 })
    expect(hover.state().setBoundsCalls).toHaveLength(1)
    // expand back to the bar (setMinimizedWidth(false) then renderer settles)
    hover.setMinimized(false, 880)
    hover.resizeTo(120)
    hover.resizeTo(144)
    expect(hover.state().bounds).toMatchObject({ y: 600, width: 880, height: 144 })
    expect(hover.state().setBoundsCalls.every((b) => b.y === 600)).toBe(true)
  })
})

describe('toasts and prompts in the Circle rest keep their own height; the circle stays pinned otherwise', () => {
  it('a hugged 400x120 toast is 400x120, and the window is back to 51x51 when it closes', () => {
    const hover = nativeHover({ bar: { y: 600, minimized: true } })
    hover.setMinimized(true, 410) // IPC.windowResize: the toast's width report widens the minimized window
    hover.resizeTo(120)
    expect(hover.state().bounds).toMatchObject({ y: 600, width: 410, height: 120 })
    hover.setMinimized(true, 51) // the toast closed: the pill reports the circle width again
    hover.resizeTo(55)
    expect(hover.state().bounds).toMatchObject({ y: 600, width: 51, height: 51 })
  })
})

describe('the Circle rest settles from the real orbDrag, on drag end or a resize outside a drag', () => {
  // The work area starts at y=700, so an orb at y=600 is outside it and settling would move it.
  const BELOW = { x: 0, y: 700, width: 1800, height: 400 }

  it('a resize with no drag runs the real settle (resizeTo -> orbDrag.resized)', () => {
    const hover = nativeHover({ bar: { y: 600, minimized: true } })
    hover.setOrbWorkArea(BELOW)
    hover.place({ x: 874, y: 600, width: 51, height: 60 })
    hover.resizeTo(55)
    expect(hover.orbDragCalls).toContain('resized')
    expect(hover.state().bounds.y).toBeGreaterThanOrEqual(695)
  })

  it('a resize during an active drag does not settle; the drag end does', () => {
    const hover = nativeHover({ bar: { y: 600, minimized: true } })
    hover.setOrbWorkArea(BELOW)
    hover.moveBy(1, 0) // an active drag
    hover.place({ x: 875, y: 600, width: 51, height: 60 })
    hover.resizeTo(55)
    expect(hover.state().bounds.y).toBe(600)
    hover.endDrag()
    expect(hover.state().bounds.y).toBeGreaterThanOrEqual(695)
  })
})

describe('the drag-end settle is gated on the Circle style', () => {
  const BELOW = { x: 0, y: 700, width: 1800, height: 400 }
  for (const [style, settles] of [
    ['jakub', true],
    ['obsidian', true],
    ['bar', false]
  ] as const) {
    it(`style ${style}: the drag end ${settles ? 'settles' : 'leaves the window alone'}`, () => {
      const hover = nativeHover({ bar: { y: 600, minimized: true } })
      hover.setOrbStyle(style)
      hover.setOrbWorkArea(BELOW)
      hover.endDrag()
      if (settles) expect(hover.state().bounds.y).toBeGreaterThanOrEqual(695)
      else expect(hover.state().bounds.y).toBe(600)
    })
  }
})

describe('the y anchor has one source of truth', () => {
  it('Settings close from a Bar dragged to y=600 writes y=600 in its first setBounds', () => {
    const hover = nativeHover({ bar: { y: 600, minimized: false } })
    hover.place({ x: 460, y: 47, width: 880, height: 800 }) // the Settings sheet sits at the top
    hover.setMinimized(false, 880)
    hover.setWindowMode()
    expect(hover.state().setBoundsCalls[0]).toMatchObject({ y: 600 })
  })

  it('an anchor set on another display is ignored once the window is on a different one', () => {
    // anchor 1300 on a tall external (display 2); the reconciler moved the window to the laptop (display 1)
    const hover = nativeHover({ bar: { y: 300, minimized: false, anchorY: 1300, anchorDisplayId: 2 } })
    hover.resizeTo(144)
    expect(hover.state().bounds.y).not.toBe(1300)
    expect(hover.state().bounds.y).toBeLessThan(700)
    hover.setDisplay(2)
    hover.resizeTo(150)
    expect(hover.state().bounds.y).toBeGreaterThan(900) // on the display the anchor belongs to, it applies
  })
})

describe('MQA-298 native overlay hover stability', () => {
  it('a brief menu-bar crossing never reveals or notifies the renderer', () => {
    const hover = nativeHover()
    hover.tick(0, 12)
    hover.tick(24, 12)
    hover.tick(48, 600)
    hover.tick(192, 600)
    expect(hover.state().restoreCount).toBe(0)
    expect(hover.state().notifications).toEqual([])
    expect(hover.state().bounds).toEqual({ x: 896, y: 0, width: 8, height: 2 })
  })

  it('a continuous intentional hover reveals once after the dwell and stays settled', () => {
    const hover = nativeHover()
    for (let at = 0; at < 150; at += 24) hover.tick(at, 12)
    expect(hover.state().restoreCount).toBe(0)
    for (let at = 168; at < 600; at += 24) hover.tick(at, 12)
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().notifications).toEqual([true])
  })

  // Dwell times follow the top-center notch-zone dwell (owner decision OD-23: 250 ms).
  it('leaving before reveal restarts the dwell on the next approach', () => {
    const hover = nativeHover()
    hover.tick(0, 12)
    hover.tick(120, 12)
    hover.tick(144, 600)
    hover.tick(168, 12)
    hover.tick(288, 12)
    expect(hover.state().restoreCount).toBe(0)
    hover.tick(336, 12)
    expect(hover.state().restoreCount).toBe(0)
    hover.tick(168 + TOP_CENTER_REVEAL_DWELL_MS, 12)
    expect(hover.state().restoreCount).toBe(1)
  })

  it('returning to the menu-bar strip during leave grace cancels collapse immediately', () => {
    const hover = nativeHover()
    const at = TOP_CENTER_REVEAL_DWELL_MS
    hover.tick(0, 12)
    hover.tick(at, 12)
    hover.tick(at + 24, 600)
    expect(hover.state().parkPending).toBe(true)
    expect(hover.state().notifications).toEqual([true, false])
    hover.tick(at + 48, 12)
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().notifications).toEqual([true, false, true])
    expect(hover.state().restoreCount).toBe(1)
    hover.tick(at + 72, 12)
    expect(hover.state().notifications).toEqual([true, false, true])
  })
})

describe('M2-0431 top-center Hide stability (owner decision OD-23: the notch area only)', () => {
  /** Rest `ms` at `point`, one 24 ms watch tick at a time, starting at `from`. Returns the next tick time. */
  const dwell = (
    hover: ReturnType<typeof nativeHover>,
    from: number,
    point: { x: number; y: number },
    ms: number
  ): number => {
    let at = from
    for (; at <= from + ms; at += 24) hover.tickAt(at, point)
    return at
  }
  /** Rest in the notch until the dwell has elapsed (ticks 0..264 ms); the bar is revealed. */
  const revealFromNotch = (hover: ReturnType<typeof nativeHover>): void => {
    for (let at = 0; at <= TOP_CENTER_REVEAL_DWELL_MS + 24; at += 24) hover.tickAt(at, { x: 900, y: 12 })
  }

  it('400 ms stops on menu-bar items outside the notch area never reveal, notify or move the window', () => {
    const hover = nativeHover()
    let at = 0
    for (const stop of [
      { x: 24, y: 12 },
      { x: 1253, y: 27 },
      { x: 1770, y: 8 },
      { x: 24, y: 38 },
      { x: 1770, y: 0 }
    ]) {
      at = dwell(hover, at, stop, 400)
      at = dwell(hover, at, { x: 900, y: 600 }, 48)
    }
    expect(hover.state().restoreCount).toBe(0)
    expect(hover.state().notifications).toEqual([])
    expect(hover.state().bounds).toEqual({ x: 896, y: 0, width: 8, height: 2 })
    expect(hover.state().setBoundsCalls).toEqual([])
  })

  it('the notch area reveals exactly once, only after the 250 ms dwell', () => {
    const hover = nativeHover()
    for (let at = 0; at < TOP_CENTER_REVEAL_DWELL_MS; at += 24) hover.tickAt(at, { x: 900, y: 12 })
    expect(hover.state().restoreCount).toBe(0)
    for (let at = TOP_CENTER_REVEAL_DWELL_MS; at <= 600; at += 24) hover.tickAt(at, { x: 900, y: 12 })
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().notifications).toEqual([true])
  })

  it('M2-0431: the cursor watch reports its reveal with cause cursor-watch, and a menu-bar stop reports nothing', () => {
    const hover = nativeHover()
    const next = dwell(hover, 0, { x: 1770, y: 8 }, 400)
    expect(hover.state().noted).toEqual([])
    dwell(hover, next, { x: 900, y: 12 }, TOP_CENTER_REVEAL_DWELL_MS + 48)
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().noted).toEqual(['cursor-watch'])
  })

  it('a height collapse under a still pointer does not park; the pointer moving off the bar does', () => {
    const hover = nativeHover()
    revealFromNotch(hover)
    expect(hover.state().restoreCount).toBe(1)
    hover.resizeTo(576)
    // The owner's 09-29 park: the pointer on a 576 px answer, which then shrank to 144 px under it.
    const onAnswer = { x: 524, y: 194 }
    hover.tickAt(300, onAnswer)
    expect(hover.state().parkPending).toBe(false)
    hover.resizeTo(144)
    expect(hover.state().bounds.height).toBe(144)
    hover.tickAt(324, onAnswer)
    hover.tickAt(348, onAnswer)
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().notifications).toEqual([true])
    hover.tickAt(372, { x: 524, y: 260 })
    expect(hover.state().parkPending).toBe(true)
    expect(hover.state().notifications).toEqual([true, false])
  })

  it('a drag while revealed does not move the bar, and the resize and tick after it do not park', () => {
    const hover = nativeHover()
    revealFromNotch(hover)
    const top = hover.state().bounds.y
    expect(top).toBe(39)
    hover.tickAt(300, { x: 900, y: top + 30 })
    hover.moveBy(0, 150)
    hover.resizeTo(144)
    hover.tickAt(324, { x: 900, y: top + 60 })
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().bounds.y).toBe(top)
    expect(hover.state().setBoundsCalls.map((b) => b.y)).toEqual([top])
  })

  it('a hotkey or tray reveal of the parked Hide tells the page it is revealed; the pointer staying away never parks it', () => {
    const hover = nativeHover()
    const away = { x: 900, y: 600 }
    hover.summonAt(0, away)
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().bounds).toEqual(hover.revealed)
    // Without this the page still believed it was parked and painted the restored bar at opacity 0.
    expect(hover.state().notifications).toEqual([true])
    const at = dwell(hover, 24, away, 2000)
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().notifications).toEqual([true])
    // A pointer that visits the bar and leaves parks it as usual.
    hover.tickAt(at, { x: 900, y: 80 })
    hover.tickAt(at + 24, away)
    expect(hover.state().parkPending).toBe(true)
    expect(hover.state().notifications).toEqual([true, true, false])
  })

  it('a hotkey or tray reveal leaves the right-edge dock to its own page reveal (M2-0428)', () => {
    const hover = nativeHover({ rightEdge: { resting: true } })
    hover.summonAt(0, { x: 900, y: 600 })
    expect(hover.state().notifications).toEqual([])
  })

  it('a drag never moves the parked Hide window away from the notch', () => {
    const hover = nativeHover()
    hover.moveBy(0, 150)
    hover.moveBy(-60, 0)
    expect(hover.state().bounds).toEqual({ x: 896, y: 0, width: 8, height: 2 })
    expect(hover.state().setBoundsCalls).toEqual([])
    revealFromNotch(hover)
    expect(hover.state().restoreCount).toBe(1)
  })
})

describe('right-edge Hide native watch', () => {
  const edge = DISPLAY.bounds.x + DISPLAY.bounds.width - 1

  it('RE-HIDE-1: the pointer resting at the physical right edge beside the drawer reveals it within 400 ms', () => {
    const hover = nativeHover({ rightEdge: { resting: true } })
    const y = hover.band.y + Math.round(hover.band.height / 2)
    let revealedAt: number | null = null
    for (let at = 0; at <= 400 && revealedAt === null; at += 24) {
      hover.tickAt(at, { x: edge, y })
      if (hover.state().restoreCount > 0) revealedAt = at
    }
    expect(revealedAt).not.toBeNull()
    expect(revealedAt!).toBeLessThanOrEqual(400)
    expect(hover.state().bounds).toEqual(hover.revealed)
    expect(hover.state().notifications).toEqual([true])
  })

  it('M2-0202 RE-G05: a reveal at wa.bottom−60 (f = 0.15) holds while the pointer moves diagonally into the drawer over 800 ms', () => {
    const hover = nativeHover({ rightEdge: { resting: true } })
    const reveal = { x: edge, y: DISPLAY.workArea.y + DISPLAY.workArea.height - 60 }
    // The drawer opens far above that point: the path to it leaves the band and runs below the drawer.
    expect(reveal.y).toBeGreaterThan(hover.revealed.y + hover.revealed.height + CURSOR_LEAVE_GRACE_PX)
    let at = 0
    for (; at <= 192 && hover.state().restoreCount === 0; at += 24) hover.tickAt(at, reveal)
    expect(hover.state().restoreCount).toBe(1)
    const target = { x: hover.revealed.x + hover.revealed.width / 2, y: hover.revealed.y + hover.revealed.height / 2 }
    for (let t = 24; t <= 800; t += 24, at += 24) {
      hover.tickAt(at, {
        x: Math.round(reveal.x + ((target.x - reveal.x) * t) / 800),
        y: Math.round(reveal.y + ((target.y - reveal.y) * t) / 800)
      })
    }
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().notifications).toEqual([true])
    // Once the pointer has entered the drawer the corridor is gone: the same spot below the drawer is a leave.
    hover.tickAt(at, { x: target.x + 60, y: reveal.y - 40 })
    expect(hover.state().parkPending).toBe(true)
    expect(hover.state().notifications).toEqual([true, false])
  })

  it('RE-HIDE-2: the pointer 40 px inside the work area at the old tab position never reveals', () => {
    const hover = nativeHover({ rightEdge: { resting: true } })
    const tab = rightEdgeSidecarBounds(DISPLAY, { open: false })
    for (let at = 0; at <= 600; at += 24) {
      hover.tickAt(at, { x: DISPLAY.workArea.x + DISPLAY.workArea.width - 40, y: tab.y + 20 })
    }
    expect(hover.state().restoreCount).toBe(0)
    expect(hover.state().bounds).toEqual(hover.band)
    expect(hover.state().notifications).toEqual([])
  })

  it('RE-HIDE-5: an explicit Hide stays parked under the pointer until it leaves the band, then the band works again', () => {
    const hover = nativeHover({ rightEdge: { resting: true, latched: true } })
    const inBand = { x: edge, y: hover.band.y + 40 }
    for (let at = 0; at <= 600; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(0)
    expect(hover.state().bounds).toEqual(hover.band)
    hover.tickAt(624, { x: 600, y: 500 })
    for (let at = 648; at <= 1000; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(1)
  })

  it('RE-HIDE-5: an explicit Hide issued with the pointer in the band latches the park until the pointer leaves', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    const inBand = { x: edge, y: hover.band.y + 40 }
    hover.hideAt(0, inBand)
    expect(hover.state().bounds).toEqual(hover.band)
    for (let at = 24; at <= 624; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(0)
    hover.tickAt(648, { x: 600, y: 500 })
    for (let at = 672; at <= 1000; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(1)
  })

  it('an explicit Hide issued with the pointer away from the band never latches: the next edge approach reveals', () => {
    // Windows packaged smoke: the pointer was already away at Hide time, then reached the edge before any
    // 24 ms tick sampled it away, so a latch armed regardless of the pointer blocked every later reveal.
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.hideAt(0, { x: 400, y: 500 })
    expect(hover.state().bounds).toEqual(hover.band)
    const inBand = { x: edge, y: hover.band.y + Math.round(hover.band.height / 2) }
    for (let at = 24; at <= 400; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().bounds).toEqual(hover.revealed)
  })

  it('a layout switch re-parks without an earlier Hide latch: the next edge approach reveals', () => {
    // Windows packaged smoke RE-HIDE-4: an explicit Hide during a meeting latched with the pointer in the
    // band; the switch to Island re-parked and the pointer returned to the edge before any tick sampled it
    // away, so the stale latch blocked every edge reveal of the Island.
    const hover = nativeHover({ rightEdge: { resting: false } })
    const inBand = { x: edge, y: hover.band.y + Math.round(hover.band.height / 2) }
    hover.hideAt(0, inBand)
    hover.layoutChangeAt(10, { x: 400, y: 500 })
    expect(hover.state().bounds).toEqual(hover.band)
    for (let at = 24; at <= 400; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(1)
    expect(hover.state().bounds).toEqual(hover.revealed)
  })

  it('RE-HIDE-6: a reveal the pointer never visited reports a leave once, after the right-edge grace', () => {
    const hover = nativeHover({ rightEdge: { resting: false, unhoveredRevealAt: 0 } })
    const away = { x: 400, y: 500 }
    for (let at = 0; at < RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS; at += 24) hover.tickAt(at, away)
    expect(hover.state().notifications).toEqual([])
    hover.tickAt(RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS, away)
    hover.tickAt(RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS + 24, away)
    expect(hover.state().notifications).toEqual([false])
    expect(hover.state().parkPending).toBe(false)
  })

  it('RE-P01: while a pin holds the dock, the pointer leaving is reported but never parks it; clearing the pins parks', () => {
    // The owner's D2 path: click into an empty composer (the typing pin), then move the pointer away.
    const hover = nativeHover({ rightEdge: { resting: true } })
    const inBand = { x: edge, y: hover.band.y + Math.round(hover.band.height / 2) }
    const away = { x: 400, y: 500 }
    let at = 0
    for (; at <= 400 && hover.state().restoreCount === 0; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().restoreCount).toBe(1)
    hover.pin(['typing'])
    hover.tickAt(at, away)
    expect(hover.state().notifications).toEqual([true, false])
    expect(hover.state().parkPending).toBe(false)
    // The page's own park after its exit spring is refused as well, and the window stays open.
    expect(hover.parkAt(at + 24, away, false)).toBe(false)
    for (let t = at + 48; t <= at + 8_000; t += 24) hover.tickAt(t, away)
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().bounds).toEqual(hover.revealed)
    // The pin expires (the page reports no pins): the refused leave-park runs.
    hover.pin([])
    expect(hover.state().parkPending).toBe(true)
  })

  it('RE-P01: the unhovered auto-park waits while a pin is set and fires once the pins clear', () => {
    const hover = nativeHover({ rightEdge: { resting: false, unhoveredRevealAt: 0 } })
    const away = { x: 400, y: 500 }
    hover.pin(['approval'])
    let at = 0
    for (; at <= RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS + 2_000; at += 24) hover.tickAt(at, away)
    expect(hover.state().notifications).toEqual([])
    hover.pin([])
    hover.tickAt(at, away)
    expect(hover.state().notifications).toEqual([false])
  })

  it('RE-P01: an explicit Hide parks under every pin except an IME composition', () => {
    for (const pin of RIGHT_EDGE_PINS) {
      const hover = nativeHover({ rightEdge: { resting: false } })
      hover.pin([pin])
      expect(hover.parkAt(0, { x: 400, y: 500 }, true), pin).toBe(pin !== 'ime')
      expect(hover.state().bounds, pin).toEqual(pin === 'ime' ? hover.revealed : hover.band)
    }
  })

  it('a pointer that visits the unhovered reveal hands it to the ordinary leave → park rule', () => {
    const hover = nativeHover({ rightEdge: { resting: false, unhoveredRevealAt: 0 } })
    hover.tickAt(24, { x: hover.revealed.x + 20, y: hover.revealed.y + 20 })
    expect(hover.state().notifications).toEqual([true])
    hover.tickAt(48, { x: 400, y: 500 })
    expect(hover.state().parkPending).toBe(true)
    for (let at = 72; at <= RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS + 100; at += 24) hover.tickAt(at, { x: 400, y: 500 })
    expect(hover.state().notifications).toEqual([true, false])
  })
})

describe('right-edge Reader (M2-0202 S3, RE-P01 Reader rows)', () => {
  const edge = DISPLAY.bounds.x + DISPLAY.bounds.width - 1
  const away = { x: 400, y: 500 }
  const READER = readerRect(DISPLAY.workArea)

  it('while the Reader is open the watch stands down: no leave, no unhovered auto-park, no dwell park', () => {
    const hover = nativeHover({ rightEdge: { resting: false, unhoveredRevealAt: 0 } })
    hover.report('reader')
    for (let at = 0; at <= RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS + 8_000; at += 24) hover.tickAt(at, away)
    expect(hover.state().notifications).toEqual([])
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().setBoundsCalls).toEqual([])
    // The page's own pointer park after its exit spring is refused too, and a pin clearing never parks it.
    expect(hover.parkAt(9_000, away, false)).toBe(false)
    hover.report('reader', ['typing'])
    hover.report('reader')
    expect(hover.state().parkPending).toBe(false)
    expect(hover.state().bounds).toEqual(hover.revealed)
  })

  it('the explicit Hide parks the Reader and the next hotkey toggle restores it, without the ask input', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.report('reader')
    hover.hideAt(0, away)
    expect(hover.state().bounds).toEqual(hover.band)
    hover.report('rest')
    hover.toggleAt(2_000, 'hotkey')
    expect(hover.state().reveals).toEqual(['hotkey'])
    expect(hover.state().bounds).toEqual(READER)
    expect(hover.state().hotkeys).toEqual([])
  })

  it('blur, then the hotkey within 500 ms → Reader restored', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.report('reader')
    hover.blurAt(1_000, away)
    expect(hover.state().bounds).toEqual(hover.band)
    hover.report('rest')
    expect(hover.readerPending()).toBe(true)
    hover.toggleAt(1_000 + RE_BLUR_TOGGLE_GRACE_MS - 100, 'hotkey')
    expect(hover.state().reveals).toEqual(['hotkey'])
    expect(hover.state().bounds).toEqual(READER)
  })

  it('blur, then a tray toggle within the grace is that same Hide; a later tray toggle restores the Reader', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.report('reader')
    hover.blurAt(1_000, away)
    hover.report('rest')
    hover.toggleAt(1_000 + RE_BLUR_TOGGLE_GRACE_MS - 100, 'tray')
    expect(hover.state().reveals).toEqual([])
    expect(hover.state().bounds).toEqual(hover.band)
    hover.toggleAt(1_000 + RE_BLUR_TOGGLE_GRACE_MS + 400, 'tray')
    expect(hover.state().reveals).toEqual(['tray'])
    expect(hover.state().bounds).toEqual(READER)
  })

  it('a blur with the island open (no Reader) parks nothing', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.report('island')
    hover.blurAt(1_000, away)
    expect(hover.state().bounds).toEqual(hover.revealed)
  })

  it('a pointer on the band reveals the island over a parked Reader, which then follows the ordinary leave rule', () => {
    const hover = nativeHover({ rightEdge: { resting: false } })
    hover.report('reader')
    hover.hideAt(0, away)
    hover.report('rest')
    const inBand = { x: edge, y: hover.band.y + Math.round(hover.band.height / 2) }
    let at = 1_000
    for (; at <= 1_400 && hover.state().restoreCount === 0; at += 24) hover.tickAt(at, inBand)
    expect(hover.state().bounds).toEqual(hover.revealed)
    expect(hover.readerPending()).toBe(false)
    hover.tickAt(at + 24, away)
    expect(hover.state().parkPending).toBe(true)
  })
})

describe('the drag end rides the windowMoveBy channel and settles the orb only then', () => {
  /** The shipped handler, lifted and run: only the sender gate, the exclusive-onboarding check, the move and the settle are stubs. */
  async function windowMoveBy(onboardingLive = false) {
    const begin = sourceIndexOf(source, 'ipcMain.handle(IPC.windowMoveBy,')
    const stop = sourceIndexOf(source, 'ipcMain.handle(IPC.windowHide', begin + 1)
    expect(begin).toBeGreaterThan(-1)
    expect(stop).toBeGreaterThan(begin)
    const { code } = await transformWithEsbuild(source.slice(begin, stop), 'lifted', { loader: 'ts' })
    const calls: string[] = []
    const withLatch = `const moveSizeLatch={hold:(b)=>b,release(){}};${code}`
    let handler: ((e: unknown, d: unknown) => void) | undefined
    new Function(
      'ipcMain',
      'IPC',
      'assertMainWindow',
      'onboardingExclusiveLive',
      'ssoGateExclusiveLive',
      'moveBy',
      'orbDrag',
      withLatch
    )(
      { handle: (_channel: string, fn: typeof handler) => (handler = fn) },
      { windowMoveBy: 'window:moveBy' },
      (e: unknown) => calls.push(`gate:${String(e)}`),
      () => onboardingLive,
      () => false,
      (dx: number, dy: number) => calls.push(`move:${dx},${dy}`),
      { end: () => calls.push('end') }
    )
    return { send: (d: unknown) => handler?.('sender', d), calls }
  }

  it('a delta moves the window; the end flag settles instead of moving; both pass the sender gate first', async () => {
    const h = await windowMoveBy()
    h.send({ dx: 3, dy: -4 })
    h.send({ dx: 0, dy: 0, end: true })
    expect(h.calls).toEqual(['gate:sender', 'move:3,-4', 'gate:sender', 'end'])
  })

  it('a malformed payload does nothing, and nothing runs while the exclusive onboarding stage owns the display', async () => {
    const h = await windowMoveBy()
    h.send(undefined)
    h.send({ dx: 'x', dy: 1 })
    h.send({ dx: Infinity, dy: 1, end: true })
    expect(h.calls.filter((c) => !c.startsWith('gate'))).toEqual([])
    const locked = await windowMoveBy(true)
    locked.send({ dx: 1, dy: 1 })
    locked.send({ dx: 0, dy: 0, end: true })
    expect(locked.calls.filter((c) => !c.startsWith('gate'))).toEqual([])
  })
})

describe('the orb drag is wired into index.ts (the lifted callers above stub orbDrag)', () => {
  const between = (from: string, to: string): string => {
    const begin = sourceIndexOf(source, from)
    expect(begin, from).toBeGreaterThan(-1)
    const stop = sourceIndexOf(source, to, begin + 1)
    expect(stop, to).toBeGreaterThan(begin)
    return source.slice(begin, stop)
  }

  it('createWindow settles the orb when its own renderer dies or wedges, and only while that window is current', () => {
    const create = between('function createWindow(', '\nfunction resizeTopFor(')
    expect(create).toContain('orbDrag.endOnRendererLoss(win.webContents, () => win === self)')
  })

  it('setMinimizedWidth clears a lost drag end before it collapses or expands', () => {
    expect(between('function setMinimizedWidth(', '\n}\n')).toContain('orbDrag.end()')
  })

  it('the drag is enabled only on the Circle rest', () => {
    expect(between('const orbDrag = createOrbDrag({', '\nfunction moveBy(')).toContain(
      'enabled: () => circleRestActive(isMinimized(), liveOverlayLayout(), getSettings().overlayOrbStyle)'
    )
  })

  it('no timer settles the orb: only the drag end, a resize, or renderer loss do', () => {
    expect(between('const orbDrag = createOrbDrag({', '\nfunction moveBy(')).not.toMatch(/setTimeout|setInterval/)
    expect(source).not.toMatch(/scheduleOrbSettle|ORB_SETTLE_MS/)
  })
})
