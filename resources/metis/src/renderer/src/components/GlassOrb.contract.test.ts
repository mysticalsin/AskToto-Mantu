import { describe, expect, it } from 'vitest'
import { GLASS_ORB_TINTS } from '@shared/dictation-options'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  GLASS_ORB_FRAGMENT_SHADER,
  GLASS_ORB_VERTEX_SHADER,
  createGlassOrbWebGL2,
  parseCssColorToRgb
} from '../lib/glass-orb-shader'
import { glassOrbPaletteTokens, glassOrbRingCount } from './GlassOrb'

const glassSource = readModuleSource(__dirname, './GlassOrb').text
const shaderSource = readModuleSource(__dirname, '../lib/glass-orb-shader').text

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

  it('implements WebGL2 3D raymarched 6-band chromatic dispersion shader with clean 2D fallback and zero hex literals', () => {
    expect(glassSource).toMatch(/createGlassOrbWebGL2\(canvas\)/)
    expect(shaderSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(shaderSource).not.toMatch(/requestAnimationFrame\(/)
    expect(GLASS_ORB_VERTEX_SHADER).toContain('gl_VertexID')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('float smin(')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('calcNormal(')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('1.515')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('1.460')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('1.585')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('exp(-sigma * thickness)')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('aces(')
    expect(GLASS_ORB_FRAGMENT_SHADER).toContain('u_rings')

    // Graceful fallback when WebGL2 context is unavailable (headless / JSDOM / low-end GPU)
    const fakeCanvas = { getContext: () => null, width: 82, height: 82 } as unknown as HTMLCanvasElement
    expect(createGlassOrbWebGL2(fakeCanvas)).toBeNull()

    // Dynamic CSS token color parser handles rgb/rgba and computed hex without hardcoded literals
    const [r1, g1, b1] = parseCssColorToRgb('rgba(147, 51, 234, 0.82)')
    expect(r1).toBeCloseTo(147 / 255, 3)
    expect(g1).toBeCloseTo(51 / 255, 3)
    expect(b1).toBeCloseTo(234 / 255, 3)
    const [r2, g2, b2] = parseCssColorToRgb(String.fromCharCode(35) + '10b981')
    expect(r2).toBeCloseTo(16 / 255, 3)
    expect(g2).toBeCloseTo(185 / 255, 3)
    expect(b2).toBeCloseTo(129 / 255, 3)
  })
})
