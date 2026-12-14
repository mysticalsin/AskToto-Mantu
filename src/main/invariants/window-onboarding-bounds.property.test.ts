import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  exclusiveOnboardingBounds,
  firstPaintOverlayBounds,
  overlayWindowChrome,
  rightEdgeSidecarBounds,
  settingsOpenRect,
  windowsOnboardingBounds,
  type DisplayMetrics,
  type Rect
} from '../island/geometry'
import { overlayAppWindow } from '../windows/overlay-app-window'

interface DisplayPair {
  bounds: Rect
  workArea: Rect
  metrics: DisplayMetrics
}

/**
 * Generates realistic single- and multi-monitor displays:
 * - Negative x/y offsets for secondary monitors left/above primary
 * - Sizes from compact laptops (1024x600, 1280x720) to 4K (3840x2160) and super-ultrawide (5120x1440)
 * - Arbitrary top/bottom/left/right OS chrome insets (macOS menu bar/notch/Dock, Windows taskbar on any edge)
 */
const displayPairArb: fc.Arbitrary<DisplayPair> = fc
  .record({
    x: fc.integer({ min: -7680, max: 7680 }),
    y: fc.integer({ min: -4320, max: 4320 }),
    width: fc.oneof(
      fc.constantFrom(1024, 1280, 1366, 1440, 1512, 1920, 2560, 3440, 3840, 5120),
      fc.integer({ min: 640, max: 5120 })
    ),
    height: fc.oneof(fc.constantFrom(600, 720, 768, 900, 982, 1080, 1440, 2160), fc.integer({ min: 480, max: 2880 })),
    topInset: fc.integer({ min: 0, max: 64 }),
    bottomInset: fc.integer({ min: 0, max: 120 }),
    leftInset: fc.integer({ min: 0, max: 100 }),
    rightInset: fc.integer({ min: 0, max: 100 })
  })
  .map(({ x, y, width, height, topInset, bottomInset, leftInset, rightInset }) => {
    const safeLeft = Math.min(leftInset, Math.floor(width / 4))
    const safeRight = Math.min(rightInset, Math.floor(width / 4))
    const safeTop = Math.min(topInset, Math.floor(height / 4))
    const safeBottom = Math.min(bottomInset, Math.floor(height / 4))
    const bounds: Rect = { x, y, width, height }
    const workArea: Rect = {
      x: x + safeLeft,
      y: y + safeTop,
      width: width - safeLeft - safeRight,
      height: height - safeTop - safeBottom
    }
    const hasNotch = safeTop >= 32
    const metrics: DisplayMetrics = {
      bounds,
      workArea,
      hasNotch,
      notchWidth: hasNotch ? 180 : 0,
      menuBarHeight: safeTop,
      source: 'heuristic'
    }
    return { bounds, workArea, metrics }
  })

function assertValidFiniteRect(r: Rect): void {
  expect(Number.isFinite(r.x)).toBe(true)
  expect(Number.isFinite(r.y)).toBe(true)
  expect(Number.isFinite(r.width)).toBe(true)
  expect(Number.isFinite(r.height)).toBe(true)
  expect(r.width).toBeGreaterThan(0)
  expect(r.height).toBeGreaterThan(0)
}

describe('window onboarding bounds and overlay geometry invariants (fast-check)', () => {
  it('on darwin, exclusiveOnboardingBounds equals exact full-screen display.bounds edge-to-edge', () => {
    fc.assert(
      fc.property(displayPairArb, ({ bounds, workArea, metrics }) => {
        const res = exclusiveOnboardingBounds(bounds, workArea, 'darwin')
        assertValidFiniteRect(res)
        expect(res).toEqual(bounds)

        const firstPaint = firstPaintOverlayBounds({
          onboardingDone: false,
          bounds,
          workArea,
          layout: 'island',
          metrics,
          topMargin: 8,
          platform: 'darwin'
        })
        expect(firstPaint).toEqual(bounds)
      }),
      { numRuns: 400 }
    )
  })

  it('on win32, exclusiveOnboardingBounds stays strictly inside workArea with positive dimensions', () => {
    fc.assert(
      fc.property(displayPairArb, ({ bounds, workArea, metrics }) => {
        const res = exclusiveOnboardingBounds(bounds, workArea, 'win32')
        assertValidFiniteRect(res)
        expect(res).toEqual(windowsOnboardingBounds(workArea))

        // Strictly inside workArea so Windows taskbar is never covered.
        expect(res.x).toBeGreaterThanOrEqual(workArea.x)
        expect(res.y).toBeGreaterThanOrEqual(workArea.y)
        expect(res.x + res.width).toBeLessThanOrEqual(workArea.x + workArea.width)
        expect(res.y + res.height).toBeLessThanOrEqual(workArea.y + workArea.height)

        const firstPaint = firstPaintOverlayBounds({
          onboardingDone: false,
          bounds,
          workArea,
          layout: 'island',
          metrics,
          topMargin: 8,
          platform: 'win32'
        })
        expect(firstPaint).toEqual(res)
      }),
      { numRuns: 400 }
    )
  })

  it('bounds and chrome helpers are deterministic, finite, and positive across all platforms and layouts', () => {
    fc.assert(
      fc.property(
        displayPairArb,
        fc.constantFrom<NodeJS.Platform>('darwin', 'win32', 'linux'),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        ({ bounds, workArea, metrics }, platform, onboardingLive, transparent, keepOnTop, anchor) => {
          const r1 = exclusiveOnboardingBounds(bounds, workArea, platform)
          const r2 = exclusiveOnboardingBounds(bounds, workArea, platform)
          assertValidFiniteRect(r1)
          expect(r1).toEqual(r2)

          const sidecarClosed = rightEdgeSidecarBounds(metrics, { open: false, anchor })
          const sidecarOpen = rightEdgeSidecarBounds(metrics, { open: true, anchor })
          assertValidFiniteRect(sidecarClosed)
          assertValidFiniteRect(sidecarOpen)
          expect(sidecarOpen.width).toBeGreaterThanOrEqual(sidecarClosed.width)

          const settingsRect = settingsOpenRect(metrics, 8)
          assertValidFiniteRect(settingsRect)

          const chrome = overlayWindowChrome(onboardingLive)
          expect(chrome.roundedCorners).toBe(false)
          expect(chrome.transparent).toBe(!onboardingLive)

          const appWin = overlayAppWindow({ platform, onboardingLive, transparent, keepOnTop })
          if (platform === 'darwin') {
            expect(appWin).toEqual({ skipTaskbar: true, minimizable: onboardingLive, pinnedOnTop: true })
          } else if (platform === 'win32') {
            expect(appWin.skipTaskbar).toBe(false)
            expect(appWin.minimizable).toBe(true)
            if (onboardingLive && !transparent) {
              expect(appWin.pinnedOnTop).toBe(false)
            } else {
              expect(appWin.pinnedOnTop).toBe(keepOnTop)
            }
          }
        }
      ),
      { numRuns: 350 }
    )
  })
})
