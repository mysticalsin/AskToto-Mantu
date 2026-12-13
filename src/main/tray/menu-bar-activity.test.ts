import { describe, expect, it } from 'vitest'
import { createMenuBarActivityController, menuBarTemplateSvg, type MenuBarGlyphRenderUpdate } from './menu-bar-activity'

describe('menu-bar-activity controller (R6)', () => {
  it('throttles animated template frames on macOS and avoids redundant native image churn', () => {
    let clock = 1_000
    const updates: MenuBarGlyphRenderUpdate[] = []
    const ctrl = createMenuBarActivityController({
      platform: 'darwin',
      enabled: true,
      reducedMotion: false,
      minFrameIntervalMs: 120,
      now: () => clock,
      target: { apply: (u) => updates.push(u) }
    })

    ctrl.setState('listening')
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ state: 'listening', useTemplateGlyph: true })

    // Calls inside the throttle window must not churn the native button image
    clock += 40
    ctrl.pushLevel(0.8)
    clock += 40
    ctrl.pushLevel(0.9)
    expect(updates).toHaveLength(1)

    // Past minFrameIntervalMs advances the frame once
    clock += 100
    ctrl.pushLevel(0.85)
    expect(updates).toHaveLength(2)
    expect(updates[1]!.frameKey).not.toBe(updates[0]!.frameKey)

    // Reset returns cleanly to idle and dedupes repeated resets
    ctrl.reset()
    ctrl.reset()
    expect(updates).toHaveLength(3)
    expect(updates[2]).toMatchObject({ state: 'idle', frameKey: 'idle', useTemplateGlyph: false })
  })

  it('holds a single static active frame under reduced motion', () => {
    let clock = 1_000
    const updates: MenuBarGlyphRenderUpdate[] = []
    const ctrl = createMenuBarActivityController({
      platform: 'darwin',
      enabled: true,
      reducedMotion: true,
      now: () => clock,
      target: { apply: (u) => updates.push(u) }
    })

    ctrl.setState('listening')
    clock += 500
    ctrl.pushLevel(0.95)
    clock += 500
    ctrl.pushLevel(0.4)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.frameKey).toBe('reduced-active')
  })

  it('never sets macOS template glyph churn on Windows while preserving tooltip state', () => {
    let clock = 1_000
    const updates: MenuBarGlyphRenderUpdate[] = []
    const ctrl = createMenuBarActivityController({
      platform: 'win32',
      enabled: true,
      now: () => clock,
      target: { apply: (u) => updates.push(u) }
    })

    ctrl.setState('meeting')
    clock += 500
    ctrl.pushLevel(0.9)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.useTemplateGlyph).toBe(false)
    expect(updates[0]!.tooltip).toContain('Recording meeting')
  })

  it('renders crisp 18x18 template SVG markup for every frame key', () => {
    for (const key of [
      'idle',
      'wave-0',
      'wave-1',
      'wave-2',
      'wave-3',
      'processing-0',
      'processing-1',
      'reduced-active',
      'error'
    ] as const) {
      const svg = menuBarTemplateSvg(key)
      expect(svg).toContain('width="18" height="18"')
      expect(svg).toContain('<rect')
    }
  })
})
