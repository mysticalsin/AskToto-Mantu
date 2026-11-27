import { describe, expect, it } from 'vitest'
import { exclusiveOnboardingBounds } from './geometry'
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
})
