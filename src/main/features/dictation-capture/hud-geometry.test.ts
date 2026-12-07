import { describe, expect, it } from 'vitest'
import { HUD_BOTTOM_MARGIN, HUD_WINDOW_SIZE, hudPlacement, hudWindowSpec } from './hud-geometry'

describe('hudPlacement', () => {
  const primary = { x: 0, y: 25, width: 1440, height: 875 }
  const second = { x: 1440, y: 0, width: 1920, height: 1040 }

  it('sits at the bottom centre of the display the pointer is on', () => {
    const rect = hudPlacement([primary, second], { x: 200, y: 300 })
    expect(rect.width).toBe(HUD_WINDOW_SIZE.width)
    expect(rect.x).toBe(Math.round((1440 - HUD_WINDOW_SIZE.width) / 2))
    expect(rect.y).toBe(25 + 875 - HUD_WINDOW_SIZE.height - HUD_BOTTOM_MARGIN)
  })

  it('follows the pointer onto another display', () => {
    const rect = hudPlacement([primary, second], { x: 2000, y: 500 })
    expect(rect.x).toBe(Math.round(1440 + (1920 - HUD_WINDOW_SIZE.width) / 2))
    expect(rect.y).toBe(1040 - HUD_WINDOW_SIZE.height - HUD_BOTTOM_MARGIN)
  })

  it('falls back to the first display when the pointer is on none, and to a default when there is none', () => {
    expect(hudPlacement([primary, second], { x: -5000, y: -5000 }).x).toBe(Math.round((1440 - HUD_WINDOW_SIZE.width) / 2))
    expect(hudPlacement([], { x: 0, y: 0 }).width).toBe(HUD_WINDOW_SIZE.width)
  })

  it('never leaves the work area, even on a tiny one', () => {
    const rect = hudPlacement([{ x: 10, y: 10, width: 100, height: 40 }], { x: 20, y: 20 })
    expect(rect.x).toBeGreaterThanOrEqual(10)
    expect(rect.y).toBeGreaterThanOrEqual(10)
    expect(rect.x + rect.width).toBeLessThanOrEqual(110)
    expect(rect.y + rect.height).toBeLessThanOrEqual(50)
  })
})

describe('hudWindowSpec', () => {
  it.each(['darwin', 'win32'] as const)('is hidden, frameless, transparent, unfocusable and off the taskbar on %s', (platform) => {
    const spec = hudWindowSpec(platform)
    expect(spec).toMatchObject({
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false
    })
  })

  it('is a non-activating panel on macOS only', () => {
    expect(hudWindowSpec('darwin').type).toBe('panel')
    expect(hudWindowSpec('win32').type).toBeUndefined()
  })
})
