import { describe, expect, it } from 'vitest'
import { anchorY, holdRegion, revealBand } from '@shared/right-edge-geometry'
import {
  CURSOR_LEAVE_GRACE_PX,
  CURSOR_REVEAL_DWELL_MS,
  CURSOR_WATCH_INTERVAL_MS,
  OVERLAY_LEAVE_PARK_MS,
  RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS,
  TOP_CENTER_REVEAL_DWELL_MS,
  cursorRevealDwellMs,
  decideCursorWatch,
  overlayWatchNeedsRestore,
  overlayWatchShouldParkOnLeave,
  overlayWatchStep,
  overlayWatchTreatAsRevealed,
  pointInRect,
  shouldWatchOverlayCursor
} from './cursor-watch'
import {
  HOVER_ISLAND_HEIGHT_MAX_PX,
  TOP_CENTER_HOVER_HALF_WIDTH_PX,
  hoverWatchRestRect,
  islandSafeTop,
  rightEdgeSidecarBounds,
  type DisplayMetrics
} from './geometry'

const tonyMac: DisplayMetrics = {
  bounds: { x: 0, y: 0, width: 1800, height: 1169 },
  workArea: { x: 0, y: 39, width: 1800, height: 1130 },
  hasNotch: true,
  notchWidth: 200,
  menuBarHeight: 39,
  source: 'helper'
}

describe('cursor-in-rect (Mac Dynamic Island hover)', () => {
  it('point in the notch strip is a hit; Y=200 is not', () => {
    const rest = hoverWatchRestRect('hide', tonyMac)
    expect(rest.y).toBe(0)
    expect(rest.height).toBe(tonyMac.workArea.y - tonyMac.bounds.y + 1)
    expect(rest.height).toBeLessThan(44)
    // Owner decision OD-23 (M2-0431): the notch area only, ±150 px around the bar's centre.
    expect(rest.width).toBe(2 * TOP_CENTER_HOVER_HALF_WIDTH_PX)
    expect(rest.x).toBe(900 - TOP_CENTER_HOVER_HALF_WIDTH_PX)
    expect(pointInRect({ x: 900, y: 12 }, rest)).toBe(true)
    expect(pointInRect({ x: 900, y: 200 }, rest)).toBe(false)
    expect(pointInRect({ x: 24, y: 12 }, rest)).toBe(false)
    expect(pointInRect({ x: 1770, y: 8 }, rest)).toBe(false)
  })

  it('revealed bar at y=39 stays open when the pointer is in the island (Y=12)', () => {
    const rest = { x: 620, y: 0, width: 560, height: 39 }
    const revealed = { x: 460, y: 39, width: 880, height: 84 }
    expect(islandSafeTop(tonyMac)).toBe(39)
    expect(
      decideCursorWatch({ cursor: { x: 900, y: 12 }, restRect: rest, revealedRect: revealed, revealed: false })
    ).toBe('reveal')
    expect(
      decideCursorWatch({ cursor: { x: 900, y: 12 }, restRect: rest, revealedRect: revealed, revealed: true })
    ).toBe('stay')
    expect(
      decideCursorWatch({
        cursor: { x: 900, y: 200 },
        restRect: rest,
        revealedRect: revealed,
        revealed: true,
        gracePx: CURSOR_LEAVE_GRACE_PX
      })
    ).toBe('hide')
  })

  it('after a display move, island hover at Y=12 still reveals (watch stays at bounds.y)', () => {
    const second: DisplayMetrics = {
      bounds: { x: 1800, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1800, y: 39, width: 1920, height: 1041 },
      hasNotch: true,
      notchWidth: 200,
      menuBarHeight: 39,
      source: 'helper'
    }
    const rest = hoverWatchRestRect('island', second)
    expect(rest.y).toBe(second.bounds.y)
    expect(rest.y).not.toBe(second.workArea.y)
    expect(
      decideCursorWatch({
        cursor: { x: 1800 + 960, y: 12 },
        restRect: rest,
        revealedRect: { x: 1800 + 520, y: 39, width: 880, height: 84 },
        revealed: false
      })
    ).toBe('reveal')
  })

  it('does not treat a cursor at Y=12 as having left a macOS-clamped bar', () => {
    const rest = hoverWatchRestRect('hide', tonyMac)
    const revealed = { x: 460, y: 39, width: 880, height: 84 }
    expect(pointInRect({ x: 900, y: 12 }, revealed)).toBe(false)
    expect(
      decideCursorWatch({ cursor: { x: 900, y: 12 }, restRect: rest, revealedRect: revealed, revealed: true })
    ).toBe('stay')
  })

  it('wires only on darwin/win32 when hide/island and onboardingDone', () => {
    expect(shouldWatchOverlayCursor('darwin', true, 'hide')).toBe(true)
    expect(shouldWatchOverlayCursor('win32', true, 'island')).toBe(true)
    expect(shouldWatchOverlayCursor('linux', true, 'hide')).toBe(false)
    expect(shouldWatchOverlayCursor('darwin', false, 'hide')).toBe(false)
    expect(shouldWatchOverlayCursor('darwin', true, 'bar')).toBe(false)
    expect(CURSOR_WATCH_INTERVAL_MS).toBeGreaterThanOrEqual(16)
    expect(CURSOR_WATCH_INTERVAL_MS).toBeLessThanOrEqual(32)
  })

  it('hidden LSUIElement is not revealed; stuck hovering latch still restores', () => {
    expect(overlayWatchTreatAsRevealed(true, true)).toBe(false)
    expect(overlayWatchTreatAsRevealed(false, true)).toBe(true)
    expect(overlayWatchTreatAsRevealed(false, false)).toBe(false)
    expect(overlayWatchTreatAsRevealed(true, false)).toBe(false)
    expect(
      overlayWatchNeedsRestore({
        decision: 'reveal',
        alreadyHovering: false,
        islandResting: true,
        windowVisible: true
      })
    ).toBe(true)
    expect(
      overlayWatchNeedsRestore({
        decision: 'reveal',
        alreadyHovering: true,
        islandResting: false,
        windowVisible: false
      })
    ).toBe(true)
    expect(
      overlayWatchNeedsRestore({
        decision: 'reveal',
        alreadyHovering: true,
        islandResting: true,
        windowVisible: true
      })
    ).toBe(true)
    expect(
      overlayWatchNeedsRestore({
        decision: 'reveal',
        alreadyHovering: true,
        islandResting: false,
        windowVisible: true
      })
    ).toBe(false)
    expect(
      overlayWatchNeedsRestore({
        decision: 'stay',
        alreadyHovering: false,
        islandResting: true,
        windowVisible: true
      })
    ).toBe(false)
    expect(
      overlayWatchNeedsRestore({
        decision: 'stay',
        alreadyHovering: true,
        islandResting: false,
        windowVisible: true,
        hugStub: true
      })
    ).toBe(true)
  })

  it('leave at ~(900,600) hides a revealed 880×120 Ask bar and parks within 1–2s', () => {
    const rest = hoverWatchRestRect('hide', tonyMac)
    const revealed = { x: 460, y: 39, width: 880, height: 120 }
    expect(
      decideCursorWatch({
        cursor: { x: 900, y: 600 },
        restRect: rest,
        revealedRect: revealed,
        revealed: true
      })
    ).toBe('hide')
    expect(overlayWatchShouldParkOnLeave({ decision: 'hide', islandResting: false, osHoverSeen: true })).toBe(true)
    expect(overlayWatchShouldParkOnLeave({ decision: 'hide', islandResting: true, osHoverSeen: true })).toBe(false)
    expect(overlayWatchShouldParkOnLeave({ decision: 'stay', islandResting: false, osHoverSeen: true })).toBe(false)
    // Never saw the OS cursor near the bar: the renderer owns this reveal, main must not park it.
    expect(overlayWatchShouldParkOnLeave({ decision: 'hide', islandResting: false, osHoverSeen: false })).toBe(false)
    expect(OVERLAY_LEAVE_PARK_MS).toBeGreaterThanOrEqual(400)
    expect(OVERLAY_LEAVE_PARK_MS).toBeLessThanOrEqual(2000)
    // M2-0431: the backstop outlasts the page's leave (AUTO_HIDE_GRACE_MS 500 + OVERLAY_HIDE_MS 280), so it
    // never cuts the fade-out short.
    expect(OVERLAY_LEAVE_PARK_MS).toBeGreaterThan(500 + 280)
    expect(pointInRect({ x: 900, y: 600 }, rest)).toBe(false)
    expect(pointInRect({ x: 900, y: 600 }, revealed)).toBe(false)
  })
})

/**
 * Main-process Hide hover as one scripted sequence. Every step is what tickOverlayCursorWatch
 * does with `overlayWatchStep`; the latch (`osHoverSeen`) is main's overlayCursorWatchHovering.
 */
describe('Hide top-edge hover: main-process step sequence (Ultron re-check)', () => {
  const rest = hoverWatchRestRect('hide', tonyMac)
  const PARK = { x: 896, y: 0, width: 8, height: 2 }
  const ASK = { x: 460, y: 39, width: 880, height: 120 }
  const AWAY = { x: 900, y: 600 }

  it('parked 8x2, cursor away: stay, latch off, nothing moves', () => {
    const s = overlayWatchStep({
      cursor: AWAY,
      restRect: rest,
      revealedRect: PARK,
      islandResting: true,
      windowVisible: true,
      osHoverSeen: false
    })
    expect(s).toEqual({ action: 'stay', osHoverSeen: false })
  })

  it('notch area left / camera / right / first work-area row reveals from park and latches', () => {
    for (const cursor of [
      { x: 760, y: 12 },
      { x: 900, y: 12 },
      { x: 1040, y: 8 },
      { x: 900, y: 0 },
      { x: 900, y: tonyMac.workArea.y }
    ]) {
      const s = overlayWatchStep({
        cursor,
        restRect: rest,
        revealedRect: PARK,
        islandResting: true,
        windowVisible: true,
        osHoverSeen: false
      })
      expect(s).toEqual({ action: 'restore', osHoverSeen: true })
    }
  })

  it('OD-23: menu-bar positions outside the notch area never reveal from park', () => {
    for (const cursor of [
      { x: 24, y: 12 },
      { x: 1770, y: 8 },
      { x: 1253, y: 27 },
      { x: 24, y: tonyMac.workArea.y }
    ]) {
      const s = overlayWatchStep({
        cursor,
        restRect: rest,
        revealedRect: PARK,
        islandResting: true,
        windowVisible: true,
        osHoverSeen: false
      })
      expect(s).toEqual({ action: 'stay', osHoverSeen: false })
    }
  })

  it('OD-23: a revealed bar parks once the pointer goes to a status menu outside the notch area', () => {
    const s = overlayWatchStep({
      cursor: { x: 1700, y: 10 },
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: true
    })
    expect(s).toEqual({ action: 'park', osHoverSeen: false })
  })

  it('M2-0431: a bar that collapses under a still pointer is not a leave; the pointer moving away is', () => {
    const tall = { ...ASK, height: 576 }
    const collapsed = { ...ASK, height: 144 }
    const pointer = { x: 524, y: 194 }
    const onTall = overlayWatchStep({
      cursor: pointer,
      restRect: rest,
      revealedRect: tall,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: true
    })
    expect(onTall).toEqual({ action: 'stay', osHoverSeen: true })
    const shrunk = {
      cursor: pointer,
      restRect: rest,
      revealedRect: collapsed,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: true
    }
    // Without the held pointer this is the owner's 09-29 park: 3 px past the 144 px bar plus its grace.
    expect(overlayWatchStep(shrunk).action).toBe('park')
    expect(overlayWatchStep({ ...shrunk, heldCursor: pointer })).toEqual({ action: 'stay', osHoverSeen: true })
    expect(overlayWatchStep({ ...shrunk, cursor: { x: 524, y: 260 }, heldCursor: pointer }).action).toBe('park')
    // Not latched (a reveal the pointer never visited): the held point never turns it into a main-owned stay.
    expect(overlayWatchStep({ ...shrunk, osHoverSeen: false, heldCursor: pointer }).action).toBe('leave-ignored')
  })

  it('tray-hidden window still reveals from the top edge (showInactive path)', () => {
    const s = overlayWatchStep({
      cursor: { x: 900, y: 12 },
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: false,
      osHoverSeen: true
    })
    expect(s.action).toBe('restore')
  })

  it('revealed: cursor in the strip or on the bar stays (no setBounds) and keeps the latch', () => {
    for (const cursor of [
      { x: 900, y: 12 },
      { x: 900, y: 39 },
      { x: 900, y: 100 },
      { x: 1339 + 4, y: 100 }
    ]) {
      const s = overlayWatchStep({
        cursor,
        restRect: rest,
        revealedRect: ASK,
        islandResting: false,
        windowVisible: true,
        osHoverSeen: true
      })
      expect(s).toEqual({ action: 'stay', osHoverSeen: true })
    }
  })

  it('c74e389: latched reveal + leave to ~(900,600) parks and drops the latch; next tick is quiet', () => {
    const first = overlayWatchStep({
      cursor: AWAY,
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: true
    })
    expect(first).toEqual({ action: 'park', osHoverSeen: false })
    // The 800ms timer is armed; ticks until it fires must not re-arm or re-notify.
    const next = overlayWatchStep({
      cursor: AWAY,
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: first.osHoverSeen
    })
    expect(next).toEqual({ action: 'leave-ignored', osHoverSeen: false })
    // After park (islandResting true, 8x2) the same cursor is a plain stay.
    const parked = overlayWatchStep({
      cursor: AWAY,
      restRect: rest,
      revealedRect: PARK,
      islandResting: true,
      windowVisible: true,
      osHoverSeen: false
    })
    expect(parked).toEqual({ action: 'stay', osHoverSeen: false })
  })

  it('renderer-owned reveal (toast / typed input / synthetic hover) with the OS cursor away is never parked by main', () => {
    let latch = false
    for (let tick = 0; tick < 100; tick++) {
      const s = overlayWatchStep({
        cursor: AWAY,
        restRect: rest,
        revealedRect: ASK,
        islandResting: false,
        windowVisible: true,
        osHoverSeen: latch
      })
      expect(s.action).toBe('leave-ignored')
      latch = s.osHoverSeen
    }
    expect(latch).toBe(false)
  })

  it('renderer-owned reveal becomes main-owned once the OS cursor visits the bar, then leave parks', () => {
    const visit = overlayWatchStep({
      cursor: { x: 900, y: 100 },
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: false
    })
    expect(visit).toEqual({ action: 'hover-enter', osHoverSeen: true })
    const leave = overlayWatchStep({
      cursor: AWAY,
      restRect: rest,
      revealedRect: ASK,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: visit.osHoverSeen
    })
    expect(leave.action).toBe('park')
  })

  it('full loop: park -> hover -> bar -> leave -> park -> re-hover reveals again', () => {
    let latch = false
    let resting = true
    let bounds = PARK
    const run = (cursor: { x: number; y: number }): ReturnType<typeof overlayWatchStep> => {
      const s = overlayWatchStep({
        cursor,
        restRect: rest,
        revealedRect: bounds,
        islandResting: resting,
        windowVisible: true,
        osHoverSeen: latch
      })
      latch = s.osHoverSeen
      if (s.action === 'restore') {
        resting = false
        bounds = ASK
      }
      return s
    }
    expect(run({ x: 900, y: 12 }).action).toBe('restore')
    expect(run({ x: 900, y: 12 }).action).toBe('stay')
    expect(run({ x: 900, y: 100 }).action).toBe('stay')
    expect(run(AWAY).action).toBe('park')
    // OVERLAY_LEAVE_PARK_MS timer fires in main: 8x2, resting.
    resting = true
    bounds = PARK
    expect(run(AWAY).action).toBe('stay')
    // OD-23: the menu bar outside the notch area is not a re-hover; the notch area is.
    expect(run({ x: 24, y: 12 }).action).toBe('stay')
    expect(run({ x: 1000, y: 12 }).action).toBe('restore')
    expect(bounds).toEqual(ASK)
    expect(resting).toBe(false)
  })

  it('a Settings-tall ghost or Show Metis stub under the cursor restores instead of counting as the bar', () => {
    const ghost = { x: 460, y: 39, width: 880, height: 1017 }
    // Parked flag still true on a leftover slab: top-edge hover must reveal (heal fell through).
    const s = overlayWatchStep({
      cursor: { x: 900, y: 12 },
      restRect: rest,
      revealedRect: ghost,
      islandResting: true,
      windowVisible: true,
      osHoverSeen: false
    })
    expect(s.action).toBe('restore')
    const stub = { x: 460, y: 39, width: 880, height: 44 }
    const t = overlayWatchStep({
      cursor: { x: 900, y: 12 },
      restRect: rest,
      revealedRect: stub,
      islandResting: false,
      windowVisible: true,
      osHoverSeen: true,
      hugStub: true
    })
    expect(t.action).toBe('restore')
  })
})

describe('right-edge reveal band (owner report: right-edge Hide never revealed from the screen edge)', () => {
  const display: DisplayMetrics = {
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 25, width: 1440, height: 875 },
    hasNotch: false,
    notchWidth: 0,
    menuBarHeight: 25,
    source: 'helper'
  }
  const band = hoverWatchRestRect('hide', display, 'right-edge')
  const drawer = rightEdgeSidecarBounds(display, { open: true })
  const tab = rightEdgeSidecarBounds(display, { open: false })
  const AWAY = { x: 600, y: 450 }

  it('does not clamp a right-edge zone to the 40 px top-edge strip', () => {
    const middle = { x: display.bounds.width - 1, y: band.y + Math.round(band.height / 2) }
    expect(band.height).toBeGreaterThan(HOVER_ISLAND_HEIGHT_MAX_PX)
    expect(
      decideCursorWatch({
        cursor: middle,
        restRect: band,
        revealedRect: band,
        revealed: false,
        placement: 'right-edge'
      })
    ).toBe('reveal')
    // The top-edge rule still caps a leftover top-center slab (Teams mute at Y=40 must miss).
    const slab = { x: 0, y: 0, width: 1440, height: 44 }
    expect(decideCursorWatch({ cursor: { x: 700, y: 41 }, restRect: slab, revealedRect: slab, revealed: false })).toBe(
      'stay'
    )
    expect(
      decideCursorWatch({
        cursor: { x: 700, y: 41 },
        restRect: slab,
        revealedRect: slab,
        revealed: false,
        placement: 'top-center'
      })
    ).toBe('stay')
  })

  it('RE-HIDE-1: a parked Hide restores when the pointer rests against the physical right edge beside the drawer', () => {
    for (const y of [drawer.y, drawer.y + Math.round(drawer.height / 2), drawer.y + drawer.height - 1]) {
      const step = overlayWatchStep({
        cursor: { x: display.bounds.x + display.bounds.width - 1, y },
        restRect: band,
        revealedRect: band,
        islandResting: true,
        windowVisible: true,
        osHoverSeen: false,
        placement: 'right-edge'
      })
      expect(step.action).toBe('restore')
    }
  })

  it('RE-HIDE-2: a parked Hide stays parked with the pointer 40 px inside the work area at the old tab position', () => {
    const step = overlayWatchStep({
      cursor: { x: display.workArea.x + display.workArea.width - 40, y: tab.y + 20 },
      restRect: band,
      revealedRect: band,
      islandResting: true,
      windowVisible: true,
      osHoverSeen: false,
      placement: 'right-edge'
    })
    expect(step.action).toBe('stay')
  })

  it('reveals only from the 4 px band when Windows widens the parked Hide window to its 32 px minimum', () => {
    const right = display.bounds.x + display.bounds.width
    const widened = { x: right - 32, y: band.y, width: 32, height: band.height }
    const run = (x: number): ReturnType<typeof overlayWatchStep> =>
      overlayWatchStep({
        cursor: { x, y: band.y + Math.round(band.height / 2) },
        restRect: band,
        revealedRect: widened,
        islandResting: true,
        windowVisible: true,
        osHoverSeen: false,
        placement: 'right-edge'
      })
    expect(band.width).toBe(4)
    expect(run(right - 1).action).toBe('restore')
    // The extra 28 px of the widened invisible window is not a reveal zone.
    for (let x = widened.x; x < band.x; x += 1) expect(run(x).action).toBe('stay')
  })

  it('keeps the revealed drawer open from the band through its inflated edge, and parks once the pointer leaves both', () => {
    const run = (cursor: { x: number; y: number }, osHoverSeen: boolean): ReturnType<typeof overlayWatchStep> =>
      overlayWatchStep({
        cursor,
        restRect: band,
        revealedRect: drawer,
        islandResting: false,
        windowVisible: true,
        osHoverSeen,
        placement: 'right-edge'
      })
    // Between the drawer's right side and the band there is no gap the leave rule can fall into.
    for (let x = drawer.x; x < display.bounds.width; x += 1) {
      expect(run({ x, y: drawer.y + 10 }, true).action).not.toBe('park')
    }
    expect(run({ x: drawer.x - 200, y: drawer.y + 10 }, true).action).toBe('park')
    // A reveal the pointer never visited (keyboard, tray) is not parked by the OS-hover latch.
    expect(run(AWAY, false).action).toBe('leave-ignored')
  })

  it('M2-0202: while revealed, the authority hold region decides the leave: band and drawer hold, elsewhere parks', () => {
    const area = display.workArea
    const a = anchorY(area)
    expect(band).toEqual(revealBand(area, a))
    const region = holdRegion(area, drawer, a, { gracePx: CURSOR_LEAVE_GRACE_PX })
    const run = (cursor: { x: number; y: number }): ReturnType<typeof overlayWatchStep> =>
      overlayWatchStep({
        cursor,
        restRect: band,
        revealedRect: drawer,
        islandResting: false,
        windowVisible: true,
        osHoverSeen: true,
        placement: 'right-edge',
        holdRegion: region
      })
    // Anywhere on the band, even far below the drawer, keeps the edge-revealed drawer open (no park/re-reveal loop).
    expect(run({ x: area.x + area.width - 1, y: band.y + band.height - 1 }).action).toBe('stay')
    expect(run({ x: drawer.x + 10, y: drawer.y + 10 }).action).toBe('stay')
    expect(run({ x: drawer.x - 4, y: drawer.y + 10 }).action).toBe('stay')
    expect(run({ x: drawer.x - 200, y: drawer.y + 10 }).action).toBe('park')
    expect(run({ x: drawer.x + 40, y: drawer.y + drawer.height + 200 }).action).toBe('park')
  })

  it('scopes right-edge timing to the right edge and leaves the top-center constants unchanged', () => {
    expect(OVERLAY_LEAVE_PARK_MS).toBe(800)
    expect(CURSOR_REVEAL_DWELL_MS).toBe(150)
    expect(RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS).toBeGreaterThan(OVERLAY_LEAVE_PARK_MS)
  })

  it('keeps a still pointer off the geometry tick unless the full-tick budget or a reveal dwell is open', async () => {
    const mod = await import('./cursor-watch')
    const schedule = mod.cursorWatchSchedule as
      | ((input: {
          cursor: { x: number; y: number }
          previous: { x: number; y: number } | null
          now: number
          lastGeometryAt: number
          dwellArmed: boolean
        }) => { geometry: boolean; delayMs: number })
      | undefined
    expect(typeof schedule).toBe('function')
    const fullTickMs = mod.CURSOR_WATCH_FULL_TICK_MS as number
    expect(fullTickMs).toBeGreaterThanOrEqual(400)
    expect(fullTickMs).toBeLessThanOrEqual(1_000)
    const point = { x: 10, y: 10 }
    const still = schedule!({
      cursor: point,
      previous: point,
      now: 1_000,
      lastGeometryAt: 1_000 - fullTickMs + 1,
      dwellArmed: false
    })
    const idleMs = mod.CURSOR_WATCH_IDLE_MS as number
    expect(idleMs).toBeGreaterThan(CURSOR_WATCH_INTERVAL_MS)
    expect(idleMs).toBeLessThanOrEqual(TOP_CENTER_REVEAL_DWELL_MS)
    expect(still).toEqual({ geometry: false, delayMs: idleMs })
    expect(
      schedule!({
        cursor: { x: point.x + 1, y: point.y },
        previous: point,
        now: 1_000,
        lastGeometryAt: 990,
        dwellArmed: false
      }).geometry
    ).toBe(true)
    expect(
      schedule!({
        cursor: point,
        previous: point,
        now: 1_000,
        lastGeometryAt: 1_000 - fullTickMs,
        dwellArmed: false
      }).geometry
    ).toBe(true)
    expect(
      schedule!({
        cursor: point,
        previous: point,
        now: 1_000,
        lastGeometryAt: 990,
        dwellArmed: true
      }).geometry
    ).toBe(true)
    expect(
      schedule!({
        cursor: point,
        previous: null,
        now: 1_000,
        lastGeometryAt: 990,
        dwellArmed: false
      }).geometry
    ).toBe(true)
  })

  it('OD-23: the top-center notch zone dwells 250 ms; the right-edge band keeps its 150 ms dwell', () => {
    expect(TOP_CENTER_REVEAL_DWELL_MS).toBe(250)
    expect(cursorRevealDwellMs('top-center')).toBe(TOP_CENTER_REVEAL_DWELL_MS)
    expect(cursorRevealDwellMs('right-edge')).toBe(CURSOR_REVEAL_DWELL_MS)
  })
})
