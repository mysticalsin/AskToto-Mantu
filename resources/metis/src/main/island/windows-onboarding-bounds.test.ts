import { describe, expect, it } from 'vitest'
import {
  clampOnboardingToWorkArea,
  exclusiveOnboardingBounds,
  ONBOARDING_WORK_AREA_MARGIN_PX,
  onboardingNativeBoundsCover
} from './geometry'
import { windowsOnboardingBounds } from './windows-onboarding-bounds'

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

  it('linux: a window taller than the work area is clamped so its bottom is within the work area', () => {
    // Panel at y=29 on a 1920×1200 desktop. Electron DIP (scale ~0.984375) reports the parked
    // frame as ~1953×1222, which is ~1922×1202 physical and hangs past the bottom of the screen.
    const screen = { x: 0, y: 0, width: 1951, height: 1220 }
    const workArea = { x: 0, y: 29, width: 1951, height: 1191 }
    const tooTall = { x: 0, y: 29, width: 1953, height: 1222 }
    expect(tooTall.y + tooTall.height).toBeGreaterThan(workArea.y + workArea.height)

    const fitted = clampOnboardingToWorkArea(tooTall, workArea)
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(workArea.y + workArea.height)
    expect(fitted.y).toBe(workArea.y + ONBOARDING_WORK_AREA_MARGIN_PX)
    expect(fitted.x).toBeGreaterThanOrEqual(workArea.x)
    expect(fitted.x + fitted.width).toBeLessThanOrEqual(workArea.x + workArea.width)
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(workArea.y + workArea.height - ONBOARDING_WORK_AREA_MARGIN_PX)

    const stage = exclusiveOnboardingBounds(screen, workArea, 'linux')
    expect(stage).toEqual(fitted)
    expect(onboardingNativeBoundsCover({ ...stage, x: stage.x - 1, y: stage.y - 1, width: stage.width + 2, height: stage.height + 2 }, stage, workArea, 'linux')).toBe(true)
    expect(onboardingNativeBoundsCover(tooTall, stage, workArea, 'linux')).toBe(false)

    expect(exclusiveOnboardingBounds(screen, workArea, 'win32')).toEqual(windowsOnboardingBounds(workArea))
    expect(exclusiveOnboardingBounds(screen, workArea, 'darwin')).toEqual(screen)
  })
})
