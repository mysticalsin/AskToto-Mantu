import { describe, expect, it } from 'vitest'
import { GLASS_ORB_TINTS } from '@shared/dictation-options'
import { readModuleSource } from '../../../test-helpers/module-source'
import { glassOrbPaletteTokens, glassOrbRingCount } from './GlassOrb'

const glassSource = readModuleSource(__dirname, './GlassOrb').text

describe('GlassOrb motion budget, reduced motion, and token discipline', () => {
  it('paints strictly through createFrameLoop + orbFrameBudget + createOrbLoopController with zero raw rAF', () => {
    expect(glassSource).toMatch(/createFrameLoop\(/)
    expect(glassSource).toMatch(/orbFrameBudget\(/)
    expect(glassSource).toMatch(/createOrbLoopController\(loop, policy\)/)
    expect(glassSource).toMatch(/createDeferredPaint\(paintNow, surfaceHidden\)/)
    expect(glassSource).not.toMatch(/requestAnimationFrame\(/)
  })

  it('stops animation cleanly under OS reduced motion and when hidden or off-screen', () => {
    expect(glassSource).toMatch(/shouldAnimateOrb\(prefersReducedMotion\(\)\)/)
    expect(glassSource).toMatch(/subscribeReducedMotion\(/)
    expect(glassSource).toMatch(/loop\.stop\(\)/)
    expect(glassSource).toMatch(/PACKAGE_REDUCED_POSE_T/)
    expect(glassSource).toMatch(/visibilitychange/)
    expect(glassSource).toMatch(/IntersectionObserver/)
    expect(glassSource).toMatch(/orbBackingDpr\(currentDevicePixelRatio\(\), minDpr\)/)
    expect(glassSource).toMatch(/subscribeDevicePixelRatio\(/)
  })

  it('contains zero raw hex color literals and maps every GlassOrbTint to CSS tokens', () => {
    expect(glassSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    for (const tint of GLASS_ORB_TINTS) {
      const tokens = glassOrbPaletteTokens(tint)
      expect(tokens.core).toBe(`--color-glass-orb-${tint}-core`)
      expect(tokens.rim).toBe(`--color-glass-orb-${tint}-rim`)
      expect(tokens.caustic).toBe(`--color-glass-orb-${tint}-caustic`)
      expect(tokens.shell).toBe('--color-glass-orb-shell')
      expect(tokens.specular).toBe('--color-glass-orb-specular')
    }
  })

  it('uses 0 rings idle, 1 ring when listening (hold), and 2 rings when hands-free locked', () => {
    expect(glassOrbRingCount(false, false)).toBe(0)
    expect(glassOrbRingCount(false, true)).toBe(0)
    expect(glassOrbRingCount(true, false)).toBe(1)
    expect(glassOrbRingCount(true, true)).toBe(2)
  })

  it('renders GlassOrb in both expanded Bar and minimized ControlPill when orbStyle is glass', () => {
    const barSource = readModuleSource(__dirname, './Bar').text
    const pillSource = readModuleSource(__dirname, './ControlPill').text
    expect(barSource).toMatch(/overlayUsesGlassOrb\('bar', props\.orbStyle\)/)
    expect(barSource).toMatch(/<GlassOrb\b/)
    expect(pillSource).toMatch(/overlayUsesGlassOrb\('bar', orbStyle\)/)
    expect(pillSource).toMatch(/<GlassOrb\b/)
  })
})
