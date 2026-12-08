import { describe, expect, it } from 'vitest'
import {
  HUD_BOTTOM_MARGIN,
  HUD_EDGE_INSET,
  HUD_WINDOW_SIZE,
  MEETING_NOTCH_EARS_SIZE,
  THROW_SNAP_HORIZON_SEC,
  THROW_SNAP_MAX_PX,
  hudPlacement,
  hudPlacementForStyle,
  hudSizeForStyle,
  hudWindowSpec,
  isPlausibleCaretRect,
  normalizeCaretRectToDip,
  projectThrowSnap,
  resolveCaretAnchor,
  snapPillToMagneticAnchor
} from './hud-geometry'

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

describe('caret rect validation, Windows DPI conversion, and 3-tier anchor fallback', () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 }

  it('converts Windows physical px caret rects into logical DIP coordinates', () => {
    const dip = normalizeCaretRectToDip({ x: 800, y: 400, width: 4, height: 32, unit: 'px' }, 2, 'win32')
    expect(dip).toEqual({ x: 400, y: 200, width: 2, height: 16 })
    // macOS DIP coordinates stay 1:1
    const mac = normalizeCaretRectToDip({ x: 400, y: 200, width: 2, height: 16, unit: 'dip' }, 2, 'darwin')
    expect(mac).toEqual({ x: 400, y: 200, width: 2, height: 16 })
  })

  it('rejects null, non-finite, zero-height, degenerate (0,0), oversized, and far off-screen caret rects', () => {
    expect(isPlausibleCaretRect(null, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: Number.NaN, y: 100, width: 2, height: 18 }, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: 100, y: 100, width: 2, height: 0 }, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: 0, y: 0, width: 0, height: 1 }, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: 100, y: 100, width: 2, height: 600 }, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: 5000, y: 100, width: 2, height: 18 }, workArea)).toBe(false)
    expect(isPlausibleCaretRect({ x: 320, y: 240, width: 2, height: 18, unit: 'dip' }, workArea)).toBe(true)
  })

  it('uses 3-tier fallback: caret -> focused field -> bottom-center fallback', () => {
    const size = hudSizeForStyle(workArea, { style: 'caret' })
    const tier1 = resolveCaretAnchor({
      workArea,
      size,
      caretRect: { x: 420, y: 300, width: 2, height: 18, unit: 'dip' },
      fieldRect: { x: 200, y: 260, width: 500, height: 120, unit: 'dip' },
      platform: 'darwin'
    })
    expect(tier1.tier).toBe('caret')
    expect(tier1.rect.x).toBeGreaterThanOrEqual(420)
    expect(tier1.rect.x + tier1.rect.width).toBeLessThanOrEqual(workArea.x + workArea.width)

    const tier2 = resolveCaretAnchor({
      workArea,
      size,
      caretRect: null,
      fieldRect: { x: 200, y: 260, width: 500, height: 120, unit: 'dip' },
      platform: 'darwin'
    })
    expect(tier2.tier).toBe('field')
    expect(tier2.rect.x).toBeGreaterThan(200)

    const tier3 = resolveCaretAnchor({
      workArea,
      size,
      caretRect: null,
      fieldRect: null,
      platform: 'darwin'
    })
    expect(tier3.tier).toBe('fallback')
    expect(tier3.rect.x).toBe(Math.round((workArea.width - size.width) / 2))
  })
})

describe('multi-style placement and magnetic pill snapping', () => {
  const workArea = { x: 0, y: 25, width: 1440, height: 875 }

  it('places Screen Edge on bottom bezel or left edge only, never right edge', () => {
    const bottom = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'edge', edgeSide: 'bottom' })
    expect(bottom.height).toBe(14)
    expect(bottom.y + bottom.height).toBe(workArea.y + workArea.height - 2)

    const left = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'edge', edgeSide: 'left' })
    expect(left.width).toBe(14)
    expect(left.x).toBe(workArea.x + 2)
  })

  it('sizes Glass Orb presets and Bezel Slit compactly inside the work area', () => {
    expect(hudSizeForStyle(workArea, { style: 'glass', glassSize: 'small' })).toEqual({ width: 56, height: 56 })
    expect(hudSizeForStyle(workArea, { style: 'glass', glassSize: 'medium' })).toEqual({ width: 72, height: 72 })
    expect(hudSizeForStyle(workArea, { style: 'glass', glassSize: 'large' })).toEqual({ width: 92, height: 92 })
    const slit = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'slit' })
    expect(slit.width).toBe(84)
    expect(slit.height).toBe(14)
  })

  it('magnetically snaps dragged pills to center, edges, and bottom margin', () => {
    const centerX = Math.round((workArea.width - HUD_WINDOW_SIZE.width) / 2)
    const bottomY = workArea.y + workArea.height - HUD_WINDOW_SIZE.height - HUD_BOTTOM_MARGIN
    const snappedCenter = snapPillToMagneticAnchor(
      { x: centerX + 12, y: bottomY - 10, width: HUD_WINDOW_SIZE.width, height: HUD_WINDOW_SIZE.height },
      workArea
    )
    expect(snappedCenter.x).toBe(centerX)
    expect(snappedCenter.y).toBe(bottomY)

    const snappedLeft = snapPillToMagneticAnchor(
      { x: HUD_EDGE_INSET + 8, y: 200, width: HUD_WINDOW_SIZE.width, height: HUD_WINDOW_SIZE.height },
      workArea
    )
    expect(snappedLeft.x).toBe(HUD_EDGE_INSET)
  })

  it('sizes and places circle (96x96), sliver (28x44 left edge), chamfer (36x36 bottom-left), and pip (32x32 top-right)', () => {
    expect(hudSizeForStyle(workArea, { style: 'circle' })).toEqual({ width: 96, height: 96 })

    const sliver = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'sliver' })
    expect(sliver.width).toBe(28)
    expect(sliver.height).toBe(44)
    expect(sliver.x).toBe(workArea.x)
    expect(sliver.y).toBe(Math.round(workArea.y + (workArea.height - 44) / 2))

    const chamfer = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'chamfer' })
    expect(chamfer).toEqual({
      x: workArea.x,
      y: workArea.y + workArea.height - 36,
      width: 36,
      height: 36
    })

    const pipField = hudPlacementForStyle(
      [workArea],
      { x: 300, y: 300 },
      { style: 'pip', fieldRect: { x: 200, y: 120, width: 600, height: 400, unit: 'dip' } }
    )
    expect(pipField.width).toBe(32)
    expect(pipField.height).toBe(32)
    expect(pipField.x + pipField.width / 2).toBe(200 + 600 - 24)
    expect(pipField.y).toBe(120 + 12)

    const pipFallback = hudPlacementForStyle([workArea], { x: 300, y: 300 }, { style: 'pip', fieldRect: null })
    expect(pipFallback.x + pipFallback.width / 2).toBe(workArea.x + workArea.width - 24)
    expect(pipFallback.y).toBe(workArea.y + 12)
  })

  it('projects circle throw-snap across all 9 anchors with 0.18s horizon and 240px max throw clamp', () => {
    expect(THROW_SNAP_HORIZON_SEC).toBe(0.18)
    expect(THROW_SNAP_MAX_PX).toBe(240)
    const size = { width: 96, height: 96 }
    const minX = workArea.x + HUD_EDGE_INSET
    const maxX = workArea.x + workArea.width - size.width - HUD_EDGE_INSET
    const midX = Math.round((minX + maxX) / 2)
    const minY = workArea.y + HUD_EDGE_INSET
    const maxY = workArea.y + workArea.height - size.height - HUD_EDGE_INSET
    const midY = Math.round((minY + maxY) / 2)

    // Center snap with zero velocity
    expect(projectThrowSnap({ x: midX + 5, y: midY - 5 }, { x: 0, y: 0 }, workArea, size)).toEqual({
      x: midX,
      y: midY,
      ...size
    })
    // Strong throw right from center-right snaps to right-middle anchor
    expect(projectThrowSnap({ x: midX + 220, y: midY }, { x: 3000, y: 0 }, workArea, size)).toEqual({
      x: maxX,
      y: midY,
      ...size
    })
    // Strong throw up-left from near top-left snaps to top-left corner and stays clamped
    expect(projectThrowSnap({ x: 180, y: 180 }, { x: -5000, y: -5000 }, workArea, size)).toEqual({
      x: minX,
      y: minY,
      ...size
    })
    // Max throw distance cap (240px): huge velocity from center cannot jump all the way to right edge
    const capped = projectThrowSnap({ x: midX, y: midY }, { x: 100_000, y: 0 }, workArea, size)
    expect(capped.x).toBe(midX)
    expect(capped.y).toBe(midY)
    // Bottom-right corner snap
    expect(projectThrowSnap({ x: maxX - 80, y: maxY - 80 }, { x: 900, y: 900 }, workArea, size)).toEqual({
      x: maxX,
      y: maxY,
      ...size
    })
  })

  it('places Top Notch Meeting Ears as a 420x36 top-center menu-bar strip that never drops below the menu bar', () => {
    const notchedBounds = { x: 0, y: 0, width: 1512, height: 982 }
    const notchedWork = { x: 0, y: 38, width: 1512, height: 944 }
    expect(hudSizeForStyle(notchedWork, { meetingNotchEarsActive: true })).toEqual(MEETING_NOTCH_EARS_SIZE)

    const notched = hudPlacementForStyle(
      [notchedWork],
      { x: 500, y: 400 },
      { meetingNotchEarsActive: true, displayBounds: notchedBounds }
    )
    expect(notched.width).toBe(420)
    expect(notched.height).toBe(36)
    expect(notched.x).toBe(Math.round((1512 - 420) / 2))
    expect(notched.y).toBe(0)
    expect(notched.y + notched.height).toBeLessThanOrEqual(notchedWork.y)

    // Standard 25px menu bar display: height clamps to menu bar band so it never drops below menu bar
    const stdBounds = { x: 0, y: 0, width: 1440, height: 900 }
    const stdWork = { x: 0, y: 25, width: 1440, height: 875 }
    const std = hudPlacementForStyle(
      [stdWork],
      { x: 500, y: 400 },
      { meetingNotchEarsActive: true, displayBounds: stdBounds }
    )
    expect(std.y).toBe(0)
    expect(std.y + std.height).toBeLessThanOrEqual(stdWork.y)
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
