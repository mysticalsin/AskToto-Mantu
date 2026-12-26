import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../scripts/lib/read-app-css.mjs'
import { describe, it, expect } from 'vitest'
import ts from 'typescript'
import {
  clampAxis,
  clampAxisMargin,
  clampHeight,
  clampWithMargin,
  hasNotchHeuristic,
  isReachable,
  recenterXForWidth,
  refitToDisplay,
  slideWithinMargin,
  topCenterPosition,
  topClamp,
  islandSafeTop,
  hoverRestTop,
  hoverRestHeight,
  hoverWatchRestRect,
  exclusiveMayUseSimpleFullScreen,
  exclusiveOsFullscreenAllowed,
  exclusiveOnboardingBounds,
  windowsOnboardingBounds,
  EXCLUSIVE_ONBOARDING_BACKGROUND,
  onboardingFitsWorkArea,
  overlayWindowChrome,
  OVERLAY_TRANSPARENT_BACKGROUND,
  parkAfterExclusiveOnboarding,
  overlayRestSize,
  isForbiddenMidFlowCard,
  shouldIgnoreResizeWhilePeekResting,
  shouldParkHoverRestAfterLeavingSurface,
  OVERLAY_HIDE_TARGET,
  OVERLAY_HIDE_PARK,
  OVERLAY_ISLAND_PEEK,
  hideParkRect,
  hideParkWindowOpacity,
  isForbiddenHideParkHairline,
  isVisibleHideSlab,
  parkedHoverReanchor,
  firstPaintOverlayBounds,
  ISLAND_NOTCH_STRUT_PX,
  resolveOverlayPlacement,
  rightEdgeClass,
  rightEdgePlacementFits,
  rightEdgeSurfaceState,
  type DisplayMetrics,
  type Rect
} from './geometry'
import {
  CURSOR_REVEAL_DWELL_MS,
  OVERLAY_LEAVE_PARK_MS,
  RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS,
  TOP_CENTER_REVEAL_DWELL_MS,
  cursorRevealDwellMs
} from './cursor-watch'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import { anchorY, islandMaxHeight, islandSlotMax, legacyTabRect, revealBand } from '@shared/right-edge-geometry'
import { RE_REVEAL_DWELL_MS, RE_UNHOVERED_REVEAL_GRACE_MS } from '@shared/right-edge-timing'
import { readModuleSource } from '../../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../../renderer/src/features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../../renderer/src/App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

/**
 * geometry.test.ts — MQA-275. Pins the pure positioning math extracted from src/main/index.ts (the
 * top-center anchor, the peek↔revealed footprint recenter, multi-display centering, and the notch-aware
 * top clamp) so it is verifiable without booting Electron. See docs/plans/metis-vibe-island-rebuild.plan.md
 * §3 Phase 1b.
 */

const RETINA_WORK_AREA: Rect = { x: 0, y: 0, width: 3840, height: 2112 }
const LAPTOP_WORK_AREA: Rect = { x: 0, y: 0, width: 1512, height: 944 } // 14"/16" MBP notch dims
const LAPTOP_RIGHT_WORK_AREA: Rect = { x: 3840, y: 0, width: 1512, height: 944 }

/** Follow the extracted welcome component, so an unused copy cannot satisfy the byline contract. */
function connectedWelcome(experience: string, welcome: string): boolean {
  // This parser label is synthetic; keep real source-read paths literal below.
  const fixtureExtension = '.' + 'tsx'
  const parse = (source: string) =>
    ts.createSourceFile('welcome' + fixtureExtension, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const find = <T extends ts.Node>(node: ts.Node, predicate: (item: ts.Node) => item is T): T | undefined => {
    if (predicate(node)) return node
    return ts.forEachChild(node, (child) => find(child, predicate))
  }
  const main = parse(experience)
  const component = parse(welcome)
  const importsWelcome = main.statements.some(
    (node) =>
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === './OnboardingWelcomeScene' &&
      !node.importClause?.isTypeOnly &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings) &&
      node.importClause.namedBindings.elements.some(
        (binding) => binding.name.text === 'HeroWelcome' && !binding.propertyName && !binding.isTypeOnly
      )
  )
  const hero = component.statements.find(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'HeroWelcome'
  )
  const screen = main.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && node.name?.text === 'OnboardingExperience'
  )
  if (
    !importsWelcome ||
    !hero?.body ||
    !hero.modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword) ||
    !screen?.body
  )
    return false
  const attribute = (node: ts.JsxAttributes, name: string) =>
    node.properties.find((item): item is ts.JsxAttribute => ts.isJsxAttribute(item) && item.name.getText() === name)
      ?.initializer
  const literal = (node: ts.JsxAttributes, name: string) => {
    const value = attribute(node, name)
    return value && ts.isStringLiteral(value) ? value.text : undefined
  }
  const anchor = find(
    hero.body,
    (node): node is ts.JsxElement =>
      ts.isJsxElement(node) &&
      node.openingElement.tagName.getText() === 'a' &&
      literal(node.openingElement.attributes, 'href') === 'https://www.linkedin.com/in/tonywalteur/' &&
      literal(node.openingElement.attributes, 'target') === '_blank' &&
      literal(node.openingElement.attributes, 'rel') === 'noopener noreferrer' &&
      node.children.some((child) => ts.isJsxText(child) && child.text.trim() === 'Metis Maintainers')
  )
  const next = find(hero.body, (node): node is ts.JsxElement => {
    if (!ts.isJsxElement(node) || node.openingElement.tagName.getText() !== 'button') return false
    const attrs = node.openingElement.attributes
    const click = attribute(attrs, 'onClick')
    return (
      literal(attrs, 'className') === 'onboard-cta no-drag focus-ring' &&
      !!click &&
      ts.isJsxExpression(click) &&
      click.expression?.getText() === 'onBegin' &&
      node.children.some((child) => ts.isJsxText(child) && child.text.trim() === 'Next')
    )
  })
  const render = find(screen.body, (node): node is ts.JsxSelfClosingElement => {
    if (!ts.isJsxSelfClosingElement(node) || node.tagName.getText() !== 'HeroWelcome') return false
    const begin = attribute(node.attributes, 'onBegin')
    if (!begin || !ts.isJsxExpression(begin) || !begin.expression || !ts.isArrowFunction(begin.expression)) return false
    const body = begin.expression.body
    if (!ts.isBlock(body) || body.statements[0]?.getText().replace(/\s/g, '') !== "setScene('problem')") return false
    for (let parent: ts.Node | undefined = node.parent; parent && parent !== screen; parent = parent.parent) {
      if (
        ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.left.getText().replace(/\s/g, '') === "scene==='hero'"
      )
        return true
    }
    return false
  })
  return !!anchor && !!next && !!render
}

function metrics(overrides: Partial<DisplayMetrics> & { workArea: Rect }): DisplayMetrics {
  return {
    bounds: { x: overrides.workArea.x, y: 0, width: overrides.workArea.width, height: overrides.workArea.height + 37 },
    hasNotch: false,
    notchWidth: 0,
    menuBarHeight: 37,
    source: 'heuristic',
    ...overrides
  }
}

describe('MQA-275 — top-center anchor math', () => {
  it('centers a window horizontally on the work area and floors bar at workArea.y + topMargin (non-notch)', () => {
    const m = metrics({ workArea: RETINA_WORK_AREA, hasNotch: false })
    const { x, y } = topCenterPosition(880, 'bar', m, 8)
    expect(x).toBe(Math.round((RETINA_WORK_AREA.width - 880) / 2))
    expect(y).toBe(RETINA_WORK_AREA.y + 8)
  })

  it('hide/island rest parks at bounds.y; revealed topClamp is islandSafeTop; bar uses the margin', () => {
    const m = metrics({ workArea: RETINA_WORK_AREA })
    expect(hoverRestTop(m)).toBe(m.bounds.y)
    expect(topCenterPosition(880, 'island', m, 24).y).toBe(islandSafeTop(m))
    expect(topCenterPosition(880, 'hide', m, 8).y).toBe(islandSafeTop(m))
    expect(topCenterPosition(880, 'bar', m, 24).y).toBe(24)
    expect(topCenterPosition(880, 'bar', m, 8).y).toBe(8)
  })

  it('clamps x into the work area when the width exceeds it (never inverts min/max)', () => {
    const narrow: Rect = { x: 100, y: 0, width: 200, height: 200 }
    const m = metrics({ workArea: narrow })
    const { x } = topCenterPosition(500, 'island', m, 8)
    expect(x).toBe(narrow.x) // pinned to the area's left edge, not pushed negative or off the right
  })
})

describe('MQA-275 — multi-display centering', () => {
  it('centers correctly on the PRIMARY display work area', () => {
    const m = metrics({ workArea: RETINA_WORK_AREA })
    const { x } = topCenterPosition(880, 'island', m, 8)
    expect(x).toBe(Math.round(RETINA_WORK_AREA.x + (RETINA_WORK_AREA.width - 880) / 2))
  })

  it('centers correctly on a SECONDARY display offset to the right, not the primary one', () => {
    const m = metrics({ workArea: LAPTOP_RIGHT_WORK_AREA })
    const { x } = topCenterPosition(880, 'island', m, 8)
    // Must be centered WITHIN the laptop's own span (offset 3840..5352), not at the primary's origin.
    expect(x).toBe(Math.round(LAPTOP_RIGHT_WORK_AREA.x + (LAPTOP_RIGHT_WORK_AREA.width - 880) / 2))
    expect(x).toBeGreaterThan(RETINA_WORK_AREA.width)
  })

  it('a laptop display half the width of a 4K display still centers proportionally, not identically', () => {
    const laptop = topCenterPosition(880, 'island', metrics({ workArea: LAPTOP_WORK_AREA }), 8)
    const retina = topCenterPosition(880, 'island', metrics({ workArea: RETINA_WORK_AREA }), 8)
    expect(laptop.x).not.toBe(retina.x)
    expect(laptop.x).toBe(Math.round((LAPTOP_WORK_AREA.width - 880) / 2))
  })
})

describe('MQA-275 — the notch clamp (topClamp)', () => {
  it('path A — islandSafeTop is workArea.y; hide/island rest at bounds.y so the island can hit', () => {
    const m = metrics({
      workArea: { x: 0, y: 39, width: 1512, height: 943 },
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      hasNotch: true,
      notchWidth: 200,
      menuBarHeight: 39,
      source: 'helper'
    })
    expect(islandSafeTop(m)).toBe(39)
    expect(islandSafeTop(m)).toBe(m.workArea.y)
    expect(hoverRestTop(m)).toBe(m.bounds.y)
    expect(topClamp('island', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('hide', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('hide', m, 8)).toBe(39)
    expect(hoverRestHeight(m)).toBe(m.workArea.y - m.bounds.y + 1)
    expect(hoverRestHeight(m)).toBeLessThan(44)
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(0)
  })

  it('path C — strut is the strip HEIGHT when workArea.y is 0; hide/island still rest at y=0', () => {
    const m = metrics({
      workArea: { x: 0, y: 0, width: 1512, height: 982 },
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      hasNotch: true,
      notchWidth: 200,
      menuBarHeight: 0,
      source: 'helper'
    })
    expect(islandSafeTop(m)).toBe(ISLAND_NOTCH_STRUT_PX)
    expect(topClamp('island', m, 8)).toBe(ISLAND_NOTCH_STRUT_PX)
    expect(topClamp('hide', m, 8)).toBe(ISLAND_NOTCH_STRUT_PX)
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(0)
    expect(hoverRestHeight(m)).toBeLessThan(ISLAND_NOTCH_STRUT_PX)
    expect(hoverRestHeight(m)).toBeLessThan(44)
  })

  it('path C uses menuBarHeight when it is larger than the default strut', () => {
    const m = metrics({
      workArea: { x: 0, y: 0, width: 1512, height: 982 },
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      hasNotch: true,
      menuBarHeight: 44,
      source: 'helper'
    })
    expect(islandSafeTop(m)).toBe(44)
    expect(hoverRestHeight(m)).toBeLessThan(44)
    expect(topClamp('hide', m, 8)).toBe(44)
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(0)
  })

  it('rest stays at bounds.y; revealed chrome sits at islandSafeTop (below the notch)', () => {
    const m = metrics({
      workArea: { x: 0, y: 39, width: 1512, height: 943 },
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      hasNotch: true,
      menuBarHeight: 39,
      source: 'helper'
    })
    const restY = parkAfterExclusiveOnboarding('hide', m, 8).y
    const revealedY = topClamp('hide', m, 8)
    expect(restY).toBe(0)
    expect(revealedY).toBe(39)
    expect(revealedY).toBe(islandSafeTop(m))
    expect(isForbiddenMidFlowCard({ width: 880, height: revealedY + 84 })).toBe(false)
  })

  it('hide/island rest at the display top on a NON-notch display; revealed uses islandSafeTop', () => {
    const m = metrics({ workArea: RETINA_WORK_AREA, hasNotch: false, source: 'helper' })
    expect(hoverRestTop(m)).toBe(m.bounds.y)
    expect(topClamp('island', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('hide', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('bar', m, 8)).toBe(RETINA_WORK_AREA.y + 8)
  })

  it('floats below the work-area top in BAR layout even when the display has a notch', () => {
    const m = metrics({
      workArea: LAPTOP_WORK_AREA,
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      hasNotch: true,
      notchWidth: 200,
      source: 'helper'
    })
    expect(topClamp('bar', m, 8)).toBe(LAPTOP_WORK_AREA.y + 8)
    expect(topClamp('hide', m, 8)).toBe(islandSafeTop(m))
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(hoverRestTop(m))
  })

  it('hide parks at bounds.y and island parks visibly at islandSafeTop + 4 even when heuristic notch guess is wrong', () => {
    const m = metrics({
      workArea: LAPTOP_WORK_AREA,
      bounds: { x: 0, y: -4, width: 1512, height: 982 },
      hasNotch: true,
      source: 'heuristic'
    })
    expect(hoverRestTop(m)).toBe(m.bounds.y)
    expect(topClamp('island', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('bar', m, 8)).toBe(m.workArea.y + 8)
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(m.bounds.y)
    expect(parkAfterExclusiveOnboarding('island', m, 8).y).toBe(islandSafeTop(m) + 4)
  })

  it('windows hide/island rest at the display top; bar keeps workArea + margin; no fake notch', () => {
    const m = metrics({ workArea: RETINA_WORK_AREA, hasNotch: false, source: 'heuristic' })
    expect(hoverRestTop(m)).toBe(m.bounds.y)
    expect(topClamp('hide', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('island', m, 8)).toBe(islandSafeTop(m))
    expect(topClamp('bar', m, 8)).toBe(RETINA_WORK_AREA.y + 8)
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(m.bounds.y)
    expect(topClamp('hide', m, 8)).not.toBe(ISLAND_NOTCH_STRUT_PX)
  })

  it('Windows top taskbar: hide rest at bounds.y covering the inset; no fake notch strut', () => {
    const m = metrics({
      workArea: { x: 0, y: 40, width: 1920, height: 1040 },
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      hasNotch: false,
      menuBarHeight: 0,
      source: 'heuristic'
    })
    expect(hasNotchHeuristic(40, 'win32')).toBe(false)
    expect(islandSafeTop(m)).toBe(40)
    expect(hoverRestTop(m)).toBe(0)
    expect(topClamp('hide', m, 8)).toBe(40)
    expect(topClamp('bar', m, 8)).toBe(40 + 8)
    expect(hoverRestHeight(m)).toBeLessThan(44)
    expect(hoverRestHeight(m)).toBe(Math.min(m.workArea.y - m.bounds.y + 1, 40))
    expect(parkAfterExclusiveOnboarding('hide', m, 8).y).toBe(0)
    expect(topClamp('hide', m, 8)).not.toBe(ISLAND_NOTCH_STRUT_PX)
  })
})

describe('MQA-275 — hasNotchHeuristic', () => {
  it('flags a notch-Mac-shaped menu bar (>= 32px) on darwin', () => {
    expect(hasNotchHeuristic(37, 'darwin')).toBe(true)
    expect(hasNotchHeuristic(44, 'darwin')).toBe(true)
  })

  it('does not flag a traditional ~24-25px menu bar on darwin', () => {
    expect(hasNotchHeuristic(24, 'darwin')).toBe(false)
    expect(hasNotchHeuristic(25, 'darwin')).toBe(false)
  })

  it('never flags a notch on a non-darwin platform, whatever the menu-bar math says', () => {
    expect(hasNotchHeuristic(40, 'win32')).toBe(false)
    expect(hasNotchHeuristic(40, 'linux')).toBe(false)
  })
})

describe('MQA-275 — peek vs revealed footprint (recenterXForWidth)', () => {
  it('reveal from the peek strip recenters the wider bar on the peek’s own midpoint', () => {
    const peekBounds = { x: 1000, width: 132 } // OverlayPeek's hugged width
    const x = recenterXForWidth(peekBounds.x, peekBounds.width, 880, RETINA_WORK_AREA, 8)
    const oldMid = peekBounds.x + peekBounds.width / 2
    const newMid = x + 880 / 2
    expect(newMid).toBeCloseTo(oldMid, 0)
  })

  it('is a no-op position when the width does not change', () => {
    const x = recenterXForWidth(500, 880, 880, RETINA_WORK_AREA, 8)
    expect(x).toBe(500)
  })

  it('collapsing to the mini-pill also recenters around the old midpoint', () => {
    const barBounds = { x: 1600, width: 880 }
    const x = recenterXForWidth(barBounds.x, barBounds.width, 220, RETINA_WORK_AREA, 8)
    const oldMid = barBounds.x + barBounds.width / 2
    const newMid = x + 220 / 2
    expect(newMid).toBeCloseTo(oldMid, 0)
  })

  it('clamps the recentered x into the work area with the given margin', () => {
    const x = recenterXForWidth(3700, 132, 880, RETINA_WORK_AREA, 8)
    expect(x).toBeLessThanOrEqual(RETINA_WORK_AREA.x + RETINA_WORK_AREA.width - 880 - 8)
  })
})

describe('MQA-275 — clamp primitives (moved verbatim from index.ts)', () => {
  it('clampAxis pins to areaPos instead of inverting when size >= areaSpan', () => {
    expect(clampAxis(50, 500, 0, 200)).toBe(0)
  })

  it('clampAxis is a straightforward min/max clamp otherwise', () => {
    expect(clampAxis(-50, 100, 0, 1000)).toBe(0)
    expect(clampAxis(950, 100, 0, 1000)).toBe(900)
    expect(clampAxis(400, 100, 0, 1000)).toBe(400)
  })

  it('clampWithMargin(..., 0) is exactly clampAxis', () => {
    expect(clampWithMargin(-50, 100, 0, 1000, 0)).toBe(clampAxis(-50, 100, 0, 1000))
  })

  it('clampHeight floors at minHeight and ceilings at areaHeight - 48', () => {
    expect(clampHeight(10, 1000, 44)).toBe(44)
    expect(clampHeight(2000, 1000, 44)).toBe(952)
    expect(clampHeight(500, 1000, 44)).toBe(500)
  })

  it('does not grow a hide hairline to BAR_MIN_HEIGHT 44 on a display move', () => {
    expect(OVERLAY_HIDE_PARK.height).toBeLessThanOrEqual(8)
    expect(clampHeight(OVERLAY_HIDE_PARK.height, 1080, 44)).toBe(OVERLAY_HIDE_PARK.height)
    expect(clampHeight(2, 943, 44)).toBe(2)
    expect(clampHeight(2, 943, 44)).toBeLessThanOrEqual(8)
    expect(clampHeight(10, 1080, 44)).toBe(44)
    const second: Rect = { x: 1800, y: 39, width: 1920, height: 1041 }
    const moved = refitToDisplay({ x: 2761, y: 39, width: 8, height: 2 }, 2, second, 1, 44, 40)
    expect(moved.height).toBe(2)
    expect(moved.height).toBeLessThanOrEqual(8)
    expect(moved.width).toBe(8)
  })

  it('parked hide reanchor stays 8×2 at bounds.y after a display move, even from Example 8×44 at Y=39', () => {
    const second: DisplayMetrics = {
      bounds: { x: 1800, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1800, y: 39, width: 1920, height: 1041 },
      hasNotch: true,
      notchWidth: 200,
      menuBarHeight: 39,
      source: 'helper'
    }
    expect(parkedHoverReanchor('bar', true, second, 8)).toBeNull()
    expect(parkedHoverReanchor('hide', false, second, 8)).toBeNull()
    const park = parkedHoverReanchor('hide', true, second, 8)
    expect(park).not.toBeNull()
    expect(park!.width).toBe(8)
    expect(park!.height).toBe(2)
    expect(park!.height).toBeLessThanOrEqual(8)
    expect(park!.y).toBe(second.bounds.y)
    expect(park!.y).not.toBe(second.workArea.y)
    expect(isVisibleHideSlab(park!)).toBe(false)
    const island = parkedHoverReanchor('island', true, second, 8)
    expect(island).not.toBeNull()
    expect(island!.height).toBeLessThan(44)
    expect(island!.y).toBe(islandSafeTop(second) + 4)
    const watch = hoverWatchRestRect('island', second)
    expect(watch.y).toBe(second.bounds.y)
    // Owner decision OD-23 (M2-0431): the notch area of the NEW display, centred on its bar.
    expect(watch.width).toBe(300)
    expect(watch.x + watch.width / 2).toBe(second.workArea.x + second.workArea.width / 2)
    expect(watch.height).toBeLessThan(44)
    expect(watch.height).toBe(second.workArea.y - second.bounds.y + 1)
  })

  it('slideWithinMargin keeps a tall window inside the work area with margin on both edges', () => {
    const y = slideWithinMargin(-100, 400, RETINA_WORK_AREA, 8)
    expect(y).toBe(RETINA_WORK_AREA.y + 8)
    const y2 = slideWithinMargin(RETINA_WORK_AREA.height, 400, RETINA_WORK_AREA, 8)
    expect(y2).toBe(RETINA_WORK_AREA.y + RETINA_WORK_AREA.height - 400 - 8)
  })

  it('isReachable requires only a margin of overlap on at least one display', () => {
    const displays = [RETINA_WORK_AREA, LAPTOP_RIGHT_WORK_AREA]
    // Hanging mostly off both displays but with 40px overlapping the seam.
    expect(isReachable(3820, 0, 200, 200, displays, 40)).toBe(true)
    // Fully off every display.
    expect(isReachable(-5000, -5000, 200, 200, displays, 40)).toBe(false)
  })

  it('clampAxisMargin lets most of the window hang off an edge, keeping only `margin` px inside', () => {
    const x = clampAxisMargin(-190, 200, 0, 1000, 40)
    expect(x).toBe(-160) // only 40px of the 200px-wide window stays inside [0, 1000)
  })

  it('refitToDisplay is a no-op when the matched display id has not changed', () => {
    const next: Rect = { x: 100, y: 100, width: 880, height: 2000 }
    const result = refitToDisplay(next, 1, RETINA_WORK_AREA, 1, 44, 40)
    expect(result).toBe(next)
  })

  it('refitToDisplay re-ceilings the height (and re-clamps y) when dragged onto a shorter display', () => {
    const tall: Rect = { x: 3900, y: 0, width: 880, height: RETINA_WORK_AREA.height - 48 }
    const result = refitToDisplay(tall, 2, LAPTOP_RIGHT_WORK_AREA, 1, 44, 40)
    expect(result.height).toBeLessThanOrEqual(LAPTOP_RIGHT_WORK_AREA.height - 48)
    expect(result.y + result.height).toBeLessThanOrEqual(LAPTOP_RIGHT_WORK_AREA.y + LAPTOP_RIGHT_WORK_AREA.height)
  })
})

describe('after exclusive exit — park peek/hide, never 880×816', () => {
  const tonyMac: DisplayMetrics = {
    bounds: { x: 0, y: 0, width: 1512, height: 982 },
    workArea: { x: 0, y: 39, width: 1512, height: 943 },
    hasNotch: true,
    notchWidth: 200,
    menuBarHeight: 39,
    source: 'helper'
  }

  it('8×2 at y=39 with opaque purple is FAIL; opacity 0 or bounds.y pass', () => {
    expect(
      isForbiddenHideParkHairline({
        width: 8,
        height: 2,
        y: 39,
        workAreaY: 39,
        boundsY: 0,
        background: EXCLUSIVE_ONBOARDING_BACKGROUND,
        opacity: 1
      })
    ).toBe(true)
    expect(hideParkWindowOpacity('hide', true)).toBe(0)
    expect(
      isForbiddenHideParkHairline({
        width: 8,
        height: 2,
        y: 39,
        workAreaY: 39,
        boundsY: 0,
        background: EXCLUSIVE_ONBOARDING_BACKGROUND,
        opacity: 0
      })
    ).toBe(false)
  })

  it('hide parks an invisible 1–8px hairline; watch rect still covers the island', () => {
    const park = parkAfterExclusiveOnboarding('hide', tonyMac, 8)
    const watch = hoverWatchRestRect('hide', tonyMac)
    expect(park).toEqual(hideParkRect(tonyMac))
    expect(park.y).toBe(tonyMac.bounds.y)
    expect(park.y).toBe(0)
    expect(park.height).toBeGreaterThanOrEqual(1)
    expect(park.height).toBeLessThanOrEqual(8)
    expect(park.width).toBeLessThanOrEqual(8)
    expect(park.height).toBe(OVERLAY_HIDE_PARK.height)
    expect(isVisibleHideSlab(park)).toBe(false)
    expect(isVisibleHideSlab({ width: 560, height: 44 })).toBe(true)
    expect(isVisibleHideSlab({ width: 560, height: 103 })).toBe(true)
    expect(isForbiddenMidFlowCard(park)).toBe(false)
    expect(isForbiddenMidFlowCard({ width: 880, height: 816 })).toBe(true)
    // Owner decision OD-23 (M2-0431): the notch area (±150 px), never the 560 slab or the full menu bar.
    expect(watch.width).toBe(300)
    expect(watch.width).toBeLessThan(OVERLAY_HIDE_TARGET.width)
    expect(watch.height).toBe(tonyMac.workArea.y - tonyMac.bounds.y + 1)
    expect(watch.height).toBeLessThan(44)
    expect(watch.y).toBe(0)
    expect(watch).not.toEqual(park)
    const islandX = tonyMac.bounds.x + Math.round(tonyMac.bounds.width / 2)
    expect(watch.x).toBeLessThanOrEqual(islandX)
    expect(watch.x + watch.width).toBeGreaterThan(islandX)
    expect(islandX >= watch.x && 12 >= watch.y && 12 < watch.y + watch.height).toBe(true)
  })

  it('island parks the peek capsule visibly below the notch; bar keeps the classic rest below the notch', () => {
    const island = parkAfterExclusiveOnboarding('island', tonyMac, 8)
    expect(island.y).toBe(islandSafeTop(tonyMac) + 4)
    expect(island.width).toBe(OVERLAY_ISLAND_PEEK.width + 10)
    expect(island.height).toBe(OVERLAY_ISLAND_PEEK.height + 4)
    expect(isForbiddenMidFlowCard(island)).toBe(false)
    const bar = parkAfterExclusiveOnboarding('bar', tonyMac, 8)
    expect(bar.width).toBe(880)
    expect(bar.height).toBe(84)
    expect(bar.y).toBe(tonyMac.workArea.y + 8)
    expect(isForbiddenMidFlowCard(bar)).toBe(false)
  })

  it('path C: workArea.y 0 on a notch Mac still parks hide at y=0 with a strut-tall strip', () => {
    const flush: DisplayMetrics = {
      ...tonyMac,
      workArea: { x: 0, y: 0, width: 1512, height: 982 },
      menuBarHeight: 0
    }
    const park = parkAfterExclusiveOnboarding('hide', flush, 8)
    const watch = hoverWatchRestRect('hide', flush)
    expect(park.y).toBe(0)
    expect(park.height).toBeLessThanOrEqual(8)
    expect(watch.height).toBeLessThan(ISLAND_NOTCH_STRUT_PX)
    expect(watch.height).toBeLessThan(44)
    // OD-23: the notch area, centred on the flush work area.
    expect(watch.width).toBe(300)
    expect(watch.x).toBe((flush.workArea.width - 300) / 2)
    expect(watch.y).toBe(0)
  })

  it('stale 816px measures are ignored while hide/island is resting', () => {
    const peek = overlayRestSize('hide').height
    expect(shouldIgnoreResizeWhilePeekResting(true, 816, peek)).toBe(true)
    expect(shouldIgnoreResizeWhilePeekResting(true, peek, peek)).toBe(false)
    expect(shouldIgnoreResizeWhilePeekResting(false, 816, peek)).toBe(false)
  })

  it('Example stub 103px and 44px slab are ignored while hide is resting at the hairline', () => {
    const hairline = OVERLAY_HIDE_PARK.height
    expect(shouldIgnoreResizeWhilePeekResting(true, 103, hairline)).toBe(true)
    expect(shouldIgnoreResizeWhilePeekResting(true, 44, hairline)).toBe(true)
    expect(shouldIgnoreResizeWhilePeekResting(true, hairline, hairline)).toBe(false)
  })

  it('leaving pill/Settings parks hide when the pointer is not in the island/bar', () => {
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'hide', pointerInIslandOrBar: false })).toBe(true)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'island', pointerInIslandOrBar: false })).toBe(true)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'hide', pointerInIslandOrBar: true })).toBe(false)
    expect(shouldParkHoverRestAfterLeavingSurface({ layout: 'bar', pointerInIslandOrBar: false })).toBe(false)
  })

  it('peek constants match the CSS hide-target and island capsule', () => {
    const css = readAppCss()
    const hide = css.slice(css.indexOf('.overlay-hide-target {'), css.indexOf('.overlay-peek {'))
    const peek = css.slice(css.indexOf('.overlay-peek {'), css.indexOf('.overlay-peek:hover'))
    expect(hide).toMatch(/width:\s*8px/)
    expect(hide).toMatch(/height:\s*2px/)
    expect(hide).toMatch(/background:\s*transparent/)
    expect(hide).toMatch(/pointer-events:\s*none/)
    expect(hide).not.toMatch(/rgba\(\s*8,\s*4,\s*16/)
    expect(hide).not.toMatch(/min-height:\s*28px/)
    expect(hide).not.toMatch(/min-width:\s*220px/)
    expect(peek).toMatch(new RegExp(`width:\\s*${OVERLAY_ISLAND_PEEK.width}px`))
    expect(peek).toMatch(new RegExp(`height:\\s*${OVERLAY_ISLAND_PEEK.height}px`))
  })
})

describe('DESIGN.md overlay contract', () => {
  const design = readFileSync(join(__dirname, '../../../DESIGN.md'), 'utf8')

  it('lives at the repo root and names path A then path C; hide/island rest at bounds.y', () => {
    expect(design).toMatch(/workArea\.y/)
    expect(design).toMatch(/Path A/)
    expect(design).toMatch(/Path C/)
    expect(design).toMatch(/strut/i)
    expect(design).toMatch(/display\.bounds\.y/)
    expect(design).toMatch(/cursor watch/i)
    expect(design).toMatch(/getCursorScreenPoint/)
    expect(design).toMatch(/islandSafeTop/)
    expect(design).toMatch(/stay tick/i)
    expect(design).toMatch(/overlayParkAfterHide/)
    expect(design).toMatch(/cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
    expect(design).toMatch(/100px stub|~100px stub/)
    expect(design).toMatch(/1–8px|1-8px/)
    expect(design).toMatch(/hoverWatchRestRect/)
    expect(design).toMatch(/transparent/)
    expect(design).toMatch(/parkedHoverReanchor/)
    expect(design).toMatch(/registerScreenListeners/)
    expect(design).toMatch(/8×44/)
  })

  it('names hover-down, exclusive fullscreen, large CTA, and Métis demo', () => {
    expect(design).toMatch(/expands \*\*down\*\*/)
    expect(design).toMatch(/exclusive fullscreen/)
    expect(design).toMatch(/exclusiveOnboardingBounds/)
    expect(design).toMatch(/52×220|min 52/)
    expect(design).toMatch(/Métis/)
    expect(design).toMatch(/meeting \/ transcript \/ copilot \/ Intelligence/)
    expect(design).toMatch(/Mantu purple/)
    expect(design).toMatch(/#3A0B6B/)
    expect(design).toMatch(/#7F00DA/)
    expect(design).toMatch(/No auto-advance/)
    expect(design).toMatch(/never a solid black void/)
    expect(design).toMatch(/download\/install progress/)
    expect(design).toMatch(/MODE_RECAP_LAYOUTS/)
    expect(design).toMatch(/hardware-decoded/)
    expect(design).toMatch(/Goldberg Variations/)
    expect(design).toMatch(/CC0 1\.0/)
    expect(design).toMatch(/Mute control/)
    expect(design).toMatch(/No rotating purple stripe/)
    expect(design).toMatch(/KineticGrid/)
    expect(design).toMatch(/8×2 at y=39/)
    expect(design).toMatch(/window opacity 0/)
    expect(design).toMatch(/0\.30/)
    expect(design).toMatch(/em dash/)
    expect(design).toMatch(/Tell the room/)
    expect(design).toMatch(/primary window/)
    expect(design).toMatch(/Act 4 light/)
    expect(design).toMatch(/GDPR/)
    expect(design).toMatch(/Portal/)
    expect(design).toMatch(/No Skip/)
    expect(design).toMatch(/full-viewport muted looping video/)
    expect(design).toMatch(/liquid glass/)
    expect(design).toMatch(/Do not add or restyle overlay \/ onboarding UI unless it matches this document/)
    expect(design).toMatch(/\*\*hide\*\* \(default\)/)
    expect(design).toMatch(/Display move \(required\)/)
    expect(design).toMatch(/no fake notch/)
  })
})

describe('island reveal/collapse wiring (index.ts)', () => {
  it('restoreBarWidth grows height at the same topClamp Y; resizeTo pins that Y', () => {
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(index).toMatch(
      /askRevealHeight\(\{ currentHeight: b\.height, lastBarHeight, minReveal: ASK_REVEAL_MIN_HEIGHT_PX \}\)/
    )
    expect(index).toMatch(/rememberBarContentHeight\(Math\.max\(lastBarHeight, BAR_HEIGHT\), BAR_IDLE_HEIGHT_PX\)/)
    expect(index).toMatch(/notifyOverlayCursorHover\(true\)/)
    expect(index).toMatch(/scheduleOverlayLeavePark/)
    expect(index).toMatch(/OVERLAY_LEAVE_PARK_MS/)
    // restoreBarWidth's y is resizeTopFor (anchored Bar, else the same topClamp); see overlay-anchor.test.ts.
    expect(index).toMatch(/resizeTopFor\(display, liveOverlayLayout\(\), false, revealedHeight\)/)
    expect(index).toMatch(/function resizeTo/)
    expect(index).toMatch(/never setBounds on a stay tick/)
    // resizeTo's y (rest hoverRestTop, anchored Bar, else topClamp) is resizeTopY; see overlay-anchor.test.ts.
    expect(index).toMatch(/resizeTopY\(\{/)
    expect(index).toMatch(/overlayParkAfterHide/)
    expect(index).toMatch(/parkOverlayAfterHideSpring/)
    expect(index).toMatch(/shouldParkHoverRestAfterLeavingSurface/)
    expect(index).toMatch(/The pill itself is not the bar/)
    expect(index).toMatch(/setIgnoreMouseEvents/)
    expect(index).toMatch(/BAR_MIN_HEIGHT \(44\) must never grow it/)
    expect(index).toMatch(/applyHideClickThrough/)
    // One pure step per tick; the OS-hover latch decides leave -> park (cursor-watch.test.ts).
    expect(index).toMatch(/overlayWatchStep\(\{/)
    expect(index).toMatch(/osHoverSeen: overlayCursorWatchHovering/)
    expect(index).toMatch(/overlayCursorWatchHovering = step\.osHoverSeen/)
    expect(index).not.toMatch(/overlayWatchTreatAsRevealed\(islandResting/)
    // A refused ghost heal (pointer in the strip) must fall through to the reveal step.
    expect(index).toMatch(/return parkOverlayAfterHideSpring\(\)/)
    expect(index).toMatch(/function parkOverlayAfterHideSpring\(force = false\): boolean/)
    expect(index).toMatch(/\[overlay-watch\] reveal/)
    expect(index).toMatch(/\[overlay-watch\] leave/)
    expect(index).toMatch(/\[overlay-watch\] park/)
    expect(index).toMatch(/overlayAllowsHugWidth/)
    expect(index).toMatch(/isIncompleteAskReveal/)
    expect(index).toMatch(/overlayRevealedContentHeight/)
    expect(index).toMatch(/setMinimumSize\(1, 1\)/)
    expect(index).toMatch(/minWidth: 1/)
    expect(index).toMatch(/minHeight: 1/)
    expect(index).toMatch(/enableLargerThanScreen:\s*true/)
    expect(index).toMatch(/function applyOverlaySurfaceChrome/)
    expect(index).toMatch(/function commitParkedOverlayBounds/)
    expect(index).toMatch(/hideParkWindowOpacity/)
    expect(index).toMatch(/setOpacity\(/)
    expect(index).toMatch(/app\.setName\('Métis'\)/)
    expect(index).not.toMatch(/Metis Tip|Métis Tip/)
    const reanchor = index.slice(
      index.indexOf('function registerScreenListeners'),
      index.indexOf('function toggleVisible')
    )
    expect(reanchor).toMatch(/parkOverlayAfterHideSpring\(\)/)
    expect(reanchor).toMatch(/parkedHoverReanchor/)
    // A parked rest keeps its park rect: the app's re-anchor never clamps a height or slides into the work area.
    expect(reanchor).not.toMatch(/clampHeight|clampAxis/)
    const hideTick = index.slice(
      index.indexOf('function tickOverlayCursorWatch'),
      index.indexOf('function notifyOverlayCursorHover')
    )
    expect(hideTick).not.toMatch(/setBounds\(park/)
    expect(hideTick).not.toMatch(/parkAfterExclusiveOnboarding/)
  })

  it('main wires cursor-watch when layout is hide/island and onboardingDone', () => {
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(index).toMatch(/function startOverlayCursorWatch/)
    expect(index).toMatch(/function stopOverlayCursorWatch/)
    expect(index).toMatch(/function tickOverlayCursorWatch/)
    expect(index).toMatch(/shouldWatchOverlayCursor/)
    expect(index).toMatch(/getCursorScreenPoint/)
    expect(index).toMatch(/overlayCursorHover/)
    expect(index).toMatch(/CURSOR_WATCH_INTERVAL_MS/)
    expect(index).toMatch(/startOverlayCursorWatch\(\)/)
    expect(index).toMatch(/stopOverlayCursorWatch\(\)/)
    const create = index.slice(index.indexOf('function createWindow'), index.indexOf('function resizeTo'))
    expect(create).toMatch(/startOverlayCursorWatch/)
    const exit = index.slice(
      index.indexOf('function exitExclusiveOnboardingStage'),
      index.indexOf('function createWindow')
    )
    expect(exit).toMatch(/startOverlayCursorWatch/)
    const apply = index.slice(
      index.indexOf('function applyExclusiveOnboardingStage'),
      index.indexOf('function exitExclusiveOnboardingStage')
    )
    expect(apply).toMatch(/stopOverlayCursorWatch/)
  })
})

describe('exclusive onboarding stage (never a mid-flow card)', () => {
  const experience = readFileSync(join(__dirname, '../../renderer/src/components/OnboardingExperience.tsx'), 'utf8')
  const welcome = readFileSync(join(__dirname, '../../renderer/src/components/OnboardingWelcomeScene.tsx'), 'utf8')
  // Example live fail (Totos-Mac, 64c3967): Electron Métis Y=39 Width=880 Height=816 X=460.
  const tonyCard: Rect = { x: 460, y: 39, width: 880, height: 816 }
  const macbookBounds: Rect = { x: 0, y: 0, width: 1512, height: 982 }
  const macbookWorkArea: Rect = { x: 0, y: 39, width: 1512, height: 943 }

  it('exclusiveOnboardingBounds covers the display and is never smaller than the work area', () => {
    const stage = exclusiveOnboardingBounds(macbookBounds, macbookWorkArea)
    expect(stage.x).toBe(macbookBounds.x)
    expect(stage.y).toBe(macbookBounds.y)
    expect(stage.width).toBeGreaterThanOrEqual(macbookWorkArea.width)
    expect(stage.height).toBeGreaterThanOrEqual(macbookWorkArea.height)
    expect(onboardingFitsWorkArea(stage, macbookWorkArea)).toBe(true)
  })

  it('the 880×816 overlapping card fails the wiped-profile acceptance', () => {
    expect(onboardingFitsWorkArea(tonyCard, macbookWorkArea)).toBe(false)
  })

  it('a work-area-sized window passes; a smaller mid-flow window does not', () => {
    expect(onboardingFitsWorkArea(macbookWorkArea, macbookWorkArea)).toBe(true)
    expect(onboardingFitsWorkArea({ x: 0, y: 0, width: 1511, height: 943 }, macbookWorkArea)).toBe(false)
  })

  it('index.ts applies the stage until onboardingDone, then exits to the island (never Math.min(680))', () => {
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(index).toMatch(/function applyExclusiveOnboardingStage/)
    expect(index).toMatch(/function exitExclusiveOnboardingStage/)
    expect(index).toMatch(/exclusiveOnboardingBounds/)
    expect(index).toMatch(/exclusiveMayUseSimpleFullScreen\(overlayWindowTransparent\)/)
    expect(index).toMatch(/exclusiveOsFullscreenAllowed\(/)
    expect(index).toMatch(/setSimpleFullScreen\(true\)/)
    expect(index.indexOf('exclusiveOsFullscreenAllowed(')).toBeLessThan(index.indexOf('setSimpleFullScreen(true)'))
    const completionEvent = index.slice(
      index.indexOf('ipcMain.on(IPC.onboardingExit'),
      index.indexOf('ipcMain.handle(IPC.settingsSet')
    )
    expect(completionEvent).toMatch(/exitExclusiveOnboardingStage\(\)/)
    const finish = experience.slice(experience.indexOf('const finish = async'))
    expect(finish.indexOf('closeOnboardingPortal')).toBeGreaterThan(-1)
    expect(finish.indexOf('closeOnboardingPortal')).toBeLessThan(
      finish.indexOf('onDone({ mode: modeTouchedRef.current ? mode : undefined, recordingConsent: true, destination })')
    )
    expect(index).toMatch(
      /if \((?:onboardingExclusiveLive|exclusiveStageLive)\(\)\) \{\s*applyExclusiveOnboardingStage\(win\)/
    )
    expect(index).not.toMatch(/Math\.min\(680/)
    const exit = index.slice(
      index.indexOf('function exitExclusiveOnboardingStage'),
      index.indexOf('function createWindow')
    )
    expect(exit).toMatch(/parkAfterExclusiveOnboarding/)
    expect(exit).toMatch(/applyOverlayAlwaysOnTop/)
    expect(exit).toMatch(/setAlwaysOnTop\(true, 'screen-saver', windowPolicy\('overlay'\)\.relativeLevel/)
    expect(exit).not.toMatch(/width: BAR_WIDTH, height: BAR_HEIGHT/)
    expect(exit).not.toMatch(/currentWidth = BAR_WIDTH/)
    expect(index).toMatch(/shouldIgnoreResizeWhilePeekResting/)
    const create = index.slice(index.indexOf('function createWindow'), index.indexOf('function resizeTo'))
    expect(create).toMatch(/firstPaintOverlayBounds/)
    expect(create).toMatch(/width: firstPaint.width/)
    expect(create).toMatch(/islandResting: overlayUsesHover\(layout\)/)
    expect(create).not.toMatch(/width: onboardingLive \? stage.width : BAR_WIDTH/)
    expect(create).not.toMatch(/onboardingLive \? stage.width : restPark.width/)
    const live = index.slice(
      index.indexOf('function onboardingExclusiveLive'),
      index.indexOf('function overlayRendererUrl')
    )
    const catchBlock = live.slice(live.indexOf('catch'))
    expect(catchBlock).toMatch(/return true/)
    expect(catchBlock).not.toMatch(/return false/)
    if (/return false/.test(live)) {
      expect(live).toMatch(/devEnv\('ASKTOTO_DEMO'\)[\s\S]*return false/)
    }
  })

  it('App fills the stage — OnboardingV2 is not wrapped in the overlapping Panel card', () => {
    const app = readAppSurface()
    const gateStart = app.indexOf('onboardingBoot && DEMO == null')
    const block = app.slice(gateStart, app.indexOf('Post-onboarding only:', gateStart))
    expect(block).toMatch(/<OnboardingV2/)
    const render = block.slice(block.lastIndexOf('return (', block.indexOf('<OnboardingV2')))
    expect(render).not.toMatch(/<Panel>/)
    expect(block).toMatch(/onboard-stage/)
    expect(block).not.toMatch(/onboard-stripes/)
    expect(block).not.toMatch(/onboard-stripes--b/)
    expect(block).not.toMatch(/bg-\[#0c0c0e\]/)
    expect(block).toMatch(/h-full min-h-0 w-full/)
  })

  it('primary onboarding CTAs use onboard-cta (min 52×220) and Act 2 is full-bar Métis + Intelligence', () => {
    const demo = readFileSync(join(__dirname, '../../renderer/src/components/OnboardingDemoScene.tsx'), 'utf8')
    const css = readAppCss()
    const index = readFileSync(join(__dirname, '../index.ts'), 'utf8')
    expect(css).toMatch(/\.onboard-cta\s*\{/)
    expect(css).toMatch(/min-height:\s*52px/)
    expect(css).toMatch(/min-width:\s*220px/)
    expect(css).toMatch(/\.onboard-stage\s*\{/)
    const stageBlock = css.slice(css.indexOf('.onboard-stage {'), css.indexOf('}', css.indexOf('.onboard-stage {')))
    expect(stageBlock).toMatch(/#05010a|#05010A/)
    expect(stageBlock).not.toMatch(/#3a0b6b|#3A0B6B/)
    expect(stageBlock).not.toMatch(/#7f00da|#7F00DA/)
    expect(css).toMatch(/#3a0b6b|#3A0B6B/)
    expect(css).toMatch(/#7f00da|#7F00DA/)
    expect(css).toMatch(/#9a2bf0|#9A2BF0/)
    expect(css).not.toMatch(/#3a2416|#5a3218|#2c1810|#f4b060/)
    expect(css).not.toMatch(/\.onboard-stage\s*\{[^}]*#0c0c0e/)
    expect(css).not.toMatch(/\.onboard-stage\s*\{[^}]*#000(?:000)?\b/)
    expect(css).toMatch(/prefers-reduced-motion: reduce/)
    expect(experience).toMatch(/className="onboard-cta no-drag focus-ring"/)
    expect(experience.match(/className="onboard-cta no-drag focus-ring"/g)?.length).toBeGreaterThanOrEqual(3)
    const footer = readModuleSource(__dirname, '../../renderer/src/components/OnboardingDemoFooter').text
    expect(demo + footer).toMatch(/onboard-cta/)
    expect(demo).toMatch(/max-w-\[880px\]/)
    expect(demo).toMatch(/Mantu Intelligence/)
    expect(demo).toMatch(/demoRecapMarkdown/)
    expect(demo).toMatch(/ModeRecapView/)
    expect(demo).not.toMatch(/max-w-\[520px\]/)
    expect(demo).not.toMatch(/Recap · next steps/)
    expect(demo).toMatch(/<Bar/)
    expect(demo).toMatch(/<Copilot/)
    expect(demo).not.toMatch(/terminal|xterm|pty/i)
    expect(demo).not.toMatch(/setTimeout\(/)
    expect(demo).toMatch(/requestAnimationFrame\(/)
    expect(demo).toMatch(/useDemoPlayback/)
    expect(demo).toMatch(/demoPlaybackElapsed/)
    expect(demo).toMatch(/demoPlaybackAfterNext/)
    expect(demo).toMatch(/onPlayVideo\?\.\(\)/)
    expect(demo).toMatch(/setLocalMs\(next\.localMs\)/)
    expect(demo).toMatch(/Next/)
    expect(readModuleSource(__dirname, '../../renderer/src/lib/onboarding-demo-footer').text).toMatch(/Replay the step/)
    expect(demo).not.toMatch(/Set me up/)
    expect(demo).toMatch(/This clip plays on its own/)
    expect(demo).not.toMatch(/anywhere on the stage/)
    expect(connectedWelcome(experience, welcome)).toBe(true)
    expect(experience).toMatch(/createOnboardingMusicBed/)
    expect(experience).toMatch(/onboard-mute/)
    expect(experience).toMatch(/Mute music/)
    expect(experience).toMatch(/aria-pressed=\{music\.muted\}/)
    expect(css).toMatch(/\.onboard-mute\s*\{/)
    const stageCss = css.slice(css.indexOf('.onboard-stage {'))
    expect(stageCss).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?animation:\s*none/)
    expect(stageCss).not.toMatch(/#3a2416|#5a3218|#2c1810|#f4b060/)
    expect(overlayWindowChrome(true)).toEqual({
      transparent: false,
      backgroundColor: EXCLUSIVE_ONBOARDING_BACKGROUND,
      fullscreenable: true,
      roundedCorners: false
    })
    expect(overlayWindowChrome(false)).toEqual({
      transparent: true,
      backgroundColor: OVERLAY_TRANSPARENT_BACKGROUND,
      fullscreenable: false,
      roundedCorners: false
    })
    expect(exclusiveMayUseSimpleFullScreen(true)).toBe(false)
    expect(exclusiveMayUseSimpleFullScreen(false)).toBe(true)
    expect(exclusiveOsFullscreenAllowed({ electronVersion: '43.8.3', allowSfsEnv: '1' })).toBe(false)
    expect(exclusiveOsFullscreenAllowed({ electronVersion: '39.8.10', allowSfsEnv: '1' })).toBe(true)
    expect(exclusiveOsFullscreenAllowed({ electronVersion: '39.8.10' })).toBe(false)
    expect(index).toMatch(/overlayWindowChrome\(onboardingLive\)/)
    expect(index).toMatch(/transparent: chrome\.transparent/)
    expect(index).toMatch(/backgroundColor: chrome\.backgroundColor/)
    expect(index).not.toMatch(/transparent:\s*true/)
  })
  it('rejects a disconnected welcome, unsafe byline or disconnected Next action', () => {
    const mutations = [
      ['experience', "from './OnboardingWelcomeScene'", "from './UnusedWelcomeScene'"],
      [
        'experience',
        'import { HeroWelcome, OnboardingHeroVideo, prefersReducedMotion }',
        'import type { HeroWelcome, OnboardingHeroVideo, prefersReducedMotion }'
      ],
      [
        'experience',
        'import { HeroWelcome, OnboardingHeroVideo, prefersReducedMotion }',
        'import { type HeroWelcome, OnboardingHeroVideo, prefersReducedMotion }'
      ],
      ['experience', '<HeroWelcome', '<UnusedWelcome'],
      ['experience', "scene === 'hero' && (", "scene === 'unused' && ("],
      ['experience', "setScene('problem')", "setScene('hero')"],
      ['welcome', 'https://www.linkedin.com/in/tonywalteur/', 'https://example.test/'],
      ['welcome', 'Metis Maintainers', 'Unused Maintainers'],
      ['welcome', 'rel="noopener noreferrer"', 'rel="opener"'],
      ['welcome', 'target="_blank"', 'target="_self"'],
      ['welcome', 'onClick={onBegin}', 'onClick={() => undefined}'],
      ['welcome', 'className="onboard-cta no-drag focus-ring"', 'className="no-drag focus-ring"']
    ] as const
    for (const [file, before, after] of mutations) {
      const source = file === 'experience' ? experience : welcome
      expect(source, before).toContain(before)
      const changed = source.replace(before, after)
      expect(changed, before).not.toBe(source)
      expect(
        connectedWelcome(file === 'experience' ? changed : experience, file === 'welcome' ? changed : welcome),
        before
      ).toBe(false)
    }
    // Correct markup in an unused component cannot hide a broken real HeroWelcome anchor.
    const decoy =
      '\nexport function UnusedByline() { return <a href="https://www.linkedin.com/in/tonywalteur/" target="_blank" rel="noopener noreferrer">Metis Maintainers</a> }'
    expect(connectedWelcome(experience, welcome.replace('Metis Maintainers', 'Other') + decoy)).toBe(false)
  })
})
describe('overlay chrome modes resolve through placement', () => {
  it('default is hide; top-center supports Bar while right-edge normalizes it to Island', () => {
    const ipc = readFileSync(join(__dirname, '../../shared/ipc.ts'), 'utf8')
    const settings = readFileSync(join(__dirname, '../../renderer/src/features/settings/SettingsRoot.tsx'), 'utf8')
    const picker = readFileSync(join(__dirname, '../../renderer/src/components/OverlayChromePicker.tsx'), 'utf8')
    const app = readAppSurface()
    const peek = readFileSync(join(__dirname, '../../renderer/src/components/OverlayPeek.tsx'), 'utf8')
    const css = readAppCss()
    const autohide = readFileSync(join(__dirname, '../../renderer/src/lib/overlay-autohide.ts'), 'utf8')
    expect(ipc).toMatch(/overlayLayout: z\.enum\(\['hide', 'island', 'bar'\]\)\.default\('hide'\)/)
    expect(ipc).toMatch(/overlayLayout: 'hide'/)
    expect(ipc).toMatch(/overlayOrbStyle: z\.enum\(\['bar', 'jakub', 'obsidian', 'glass'\]\)\.default\('jakub'\)/)
    expect(settings).toMatch(/OverlayChromePicker/)
    expect(settings).toMatch(/resolveOverlayPresentation/)
    expect(picker).toMatch(/allowedOverlayLayouts\(placement\)/)
    expect(picker).toMatch(/resolveOverlayPresentation\(\{ layout: parsedLayout, placement \}\)/)
    expect(picker).toMatch(/aria-label="How Métis rests"/)
    expect(picker).toMatch(/Default/)
    expect(picker).toMatch(/data-chrome-diagram=\{id\}/)
    expect(picker).toMatch(/overlay-chrome-diagram--\$\{id\}/)
    expect(css).toMatch(/\.overlay-chrome-diagram--hide/)
    expect(css).toMatch(/\.overlay-chrome-diagram--island/)
    expect(css).toMatch(/\.overlay-chrome-diagram--bar/)
    expect(settings).not.toMatch(/label="Auto-hide overlay"/)
    expect(app).toMatch(/parseOverlayLayout/)
    expect(app).toMatch(/overlayShowPeek\(/)
    expect(app).toMatch(/overlayRestsHidden\(overlayLayout\)/)
    expect(app).toMatch(/overlayRestsHidden\(overlayLayout\) \? 'hide' : 'island'/)
    expect(app).toMatch(/reveal-now/)
    expect(app).toMatch(/pointer-leave/)
    expect(app).toMatch(/onOverlayCursorHover/)
    expect(app).toMatch(/dwell-elapsed/)
    expect(peek).toMatch(/rest === 'hide'/)
    expect(peek).toMatch(/data-hug-width/)
    expect(css).toMatch(/\.overlay-hide-target/)
    expect(css).toMatch(/background:\s*transparent/)
    expect(css).toMatch(/\.overlay-chrome-diagram--hide/)
    expect(autohide).toMatch(/case 'pointer-leave'/)
    expect(resolveOverlayPresentation({ placement: 'top-center', layout: 'bar' }).layout).toBe('bar')
    expect(resolveOverlayPresentation({ placement: 'right-edge', layout: 'bar' }).layout).toBe('island')
  })
})
/**
 * Invariant (issue #124 class): every park transition lands where its placement parks it. Top-center parks at
 * the display top (y = bounds.y, y = 0 on a display at the origin). At the right edge (M2-0202 DEV-RE-5) the
 * park lies inside the work area at the stored anchor: Hide on the reveal band, Island on the rail tab centred
 * on A. Launch, exclusive-onboarding exit and display reanchor all resolve to the same rect.
 */
describe('M2-0202 park invariant', () => {
  const displays: DisplayMetrics[] = [
    metrics({ workArea: LAPTOP_WORK_AREA }),
    metrics({
      workArea: { x: 0, y: 0, width: 853, height: 432 },
      bounds: { x: 0, y: 0, width: 853, height: 480 },
      hasNotch: false,
      menuBarHeight: 0
    }),
    metrics({
      workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
      bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
      hasNotch: false,
      menuBarHeight: 0
    }),
    metrics({ workArea: LAPTOP_RIGHT_WORK_AREA })
  ]
  it('top-center Hide parks at display top and Island parks visibly at islandSafeTop + 4', () => {
    for (const m of displays) {
      const hidePark = parkAfterExclusiveOnboarding('hide', m, 8, 'top-center')
      expect(hidePark.y).toBe(m.bounds.y)
      expect(parkedHoverReanchor('hide', true, m, 8, 'top-center')).toEqual(hidePark)
      const islandPark = parkAfterExclusiveOnboarding('island', m, 8, 'top-center')
      expect(islandPark.y).toBe(islandSafeTop(m) + 4)
      expect(parkedHoverReanchor('island', true, m, 8, 'top-center')).toEqual(islandPark)
    }
  })
  it('right-edge parks land inside the work area at the stored anchor, on every path', () => {
    for (const m of displays) {
      const wa = m.workArea
      for (const f of [undefined, 0, 0.15, 0.5, 0.9, 1]) {
        const a = anchorY(wa, f)
        const hide = parkAfterExclusiveOnboarding('hide', m, 8, 'right-edge', f)
        const island = parkAfterExclusiveOnboarding('island', m, 8, 'right-edge', f)
        expect(hide).toEqual(revealBand(wa, a))
        expect(island).toEqual(legacyTabRect(wa, a))
        for (const park of [hide, island]) {
          expect(park.y).toBeGreaterThanOrEqual(wa.y)
          expect(park.y + park.height).toBeLessThanOrEqual(wa.y + wa.height)
          expect(park.x + park.width).toBeLessThanOrEqual(wa.x + wa.width)
        }
        expect(island.y + island.height / 2).toBe(a)
        expect(parkedHoverReanchor('hide', true, m, 8, 'right-edge', f)).toEqual(hide)
        expect(parkedHoverReanchor('island', true, m, 8, 'right-edge', f)).toEqual(island)
        expect(
          firstPaintOverlayBounds({
            onboardingDone: true,
            bounds: m.bounds,
            workArea: wa,
            layout: 'island',
            metrics: m,
            topMargin: 8,
            placement: 'right-edge',
            anchor: f
          })
        ).toEqual(island)
      }
    }
  })
})
describe('M2-0202 S2 — the IPC.rightEdgeSurface main resolves', () => {
  const display = (width: number, height: number, x = 0, y = 0): DisplayMetrics => ({
    bounds: { x, y: 0, width, height: height + y },
    workArea: { x, y, width, height },
    hasNotch: false,
    notchWidth: 0,
    menuBarHeight: y,
    source: 'heuristic'
  })
  const surface = (
    m: DisplayMetrics,
    input: {
      layout?: 'hide' | 'island'
      resting?: boolean
      others?: Rect[]
      placement?: 'right-edge' | 'top-center'
    } = {}
  ) =>
    rightEdgeSurfaceState({
      placement: input.placement ?? 'right-edge',
      layout: input.layout ?? 'hide',
      resting: input.resting ?? true,
      metrics: m,
      otherDisplays: input.others ?? []
    })
  it('RE-G09: under 432 tall or 384 wide resolves to top-center in main; 853x432 stays right-edge', () => {
    // 1280x720 at Windows 150% with a 48 px taskbar leaves 853x432.
    for (const [width, height] of [
      [853, 432],
      [853, 440],
      [1024, 528],
      [384, 432]
    ] as const) {
      const m = display(width, height)
      expect(rightEdgePlacementFits(m), `${width}x${height}`).toBe(true)
      expect(resolveOverlayPlacement('right-edge', m)).toBe('right-edge')
      expect(surface(m).surface).toBe('rest')
    }
    for (const [width, height] of [
      [853, 431],
      [383, 900],
      [1280, 400]
    ] as const) {
      const m = display(width, height)
      expect(rightEdgePlacementFits(m), `${width}x${height}`).toBe(false)
      expect(resolveOverlayPlacement('right-edge', m)).toBe('top-center')
      // The renderer renders only what this payload says, so it falls back exactly where main does.
      expect(surface(m)).toEqual({
        surface: 'top-center',
        restKind: 'none',
        edgeClass: 'W',
        cardMaxHeight: 0,
        slotMax: 0
      })
      expect(hoverWatchRestRect('hide', m, 'right-edge')).toEqual(hoverWatchRestRect('hide', m, 'top-center'))
    }
  })
  it('reports the rest while parked and the island while revealed, with H_max and the slot from the authority', () => {
    const m = display(853, 432)
    expect(surface(m, { resting: true })).toEqual({
      surface: 'rest',
      restKind: 'none',
      edgeClass: 'W',
      cardMaxHeight: islandMaxHeight(m.workArea),
      slotMax: islandSlotMax(m.workArea)
    })
    expect(surface(m).cardMaxHeight).toBe(392)
    expect(surface(m, { resting: false }).surface).toBe('island')
    expect(surface(m, { layout: 'island' }).restKind).toBe('tab')
    expect(surface(m, { placement: 'top-center' }).surface).toBe('top-center')
  })
  it('classifies the edge: W at the display edge, D with a Dock or taskbar on it, S where a display continues', () => {
    const plain = display(1440, 875, 0, 25)
    expect(rightEdgeClass(plain, [])).toBe('W')
    const dock: DisplayMetrics = { ...plain, workArea: { ...plain.workArea, width: plain.workArea.width - 70 } }
    expect(rightEdgeClass(dock, [])).toBe('D')
    const neighbour: Rect = { x: plain.bounds.x + plain.bounds.width, y: 0, width: 1920, height: 1080 }
    expect(rightEdgeClass(plain, [neighbour])).toBe('S')
    // Where a display continues, Hide parks as the Island rail (rightEdgeParkLayout), so the rest is the tab.
    expect(surface(plain, { others: [neighbour] })).toMatchObject({ edgeClass: 'S', restKind: 'tab' })
  })
  it('RE-T01: the right-edge watch timings come from the timing module; the top-center ones are unchanged', () => {
    expect(CURSOR_REVEAL_DWELL_MS).toBe(RE_REVEAL_DWELL_MS)
    expect(RIGHT_EDGE_UNHOVERED_REVEAL_GRACE_MS).toBe(RE_UNHOVERED_REVEAL_GRACE_MS)
    expect(cursorRevealDwellMs('right-edge')).toBe(RE_REVEAL_DWELL_MS)
    expect(TOP_CENTER_REVEAL_DWELL_MS).toBe(250)
    expect(cursorRevealDwellMs('top-center')).toBe(250)
    expect(OVERLAY_LEAVE_PARK_MS).toBe(800)
  })
})

// Owner report 2026-11-19 (Windows): the first-run welcome covered the whole screen and the taskbar, so it could not
// be minimized or switched away from. On Windows it is a centred window inside the work area.
describe('windowsOnboardingBounds', () => {
  const workArea = { x: 0, y: 0, width: 1536, height: 824 }
  it('Windows: centred inside the work area, never over the taskbar', () => {
    const r = exclusiveOnboardingBounds({ x: 0, y: 0, width: 1536, height: 864 }, workArea, 'win32')
    expect(r).toEqual(windowsOnboardingBounds(workArea))
    expect(r.x).toBeGreaterThan(0)
    expect(r.y).toBeGreaterThan(0)
    expect(r.x + r.width).toBeLessThan(workArea.width)
    expect(r.y + r.height).toBeLessThanOrEqual(workArea.height)
    expect(Math.abs(r.x * 2 + r.width - workArea.width)).toBeLessThanOrEqual(1) // centred, to the pixel
  })
  it('a small screen still gets the whole work area, never more', () => {
    expect(windowsOnboardingBounds({ x: 10, y: 0, width: 900, height: 600 })).toEqual({
      x: 10,
      y: 0,
      width: 900,
      height: 600
    })
  })
  it('macOS (and no platform) keep the edge-to-edge stage', () => {
    const display = { x: 0, y: 0, width: 1512, height: 982 }
    const mac = { x: 0, y: 38, width: 1512, height: 944 }
    expect(exclusiveOnboardingBounds(display, mac, 'darwin')).toEqual(display)
    expect(exclusiveOnboardingBounds(display, mac)).toEqual(display)
  })
})
