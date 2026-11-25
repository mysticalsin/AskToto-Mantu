import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const brand = readFileSync(join(__dirname, './BrandThinkingOrb.tsx'), 'utf8')
const obsidian = readFileSync(join(__dirname, './ObsidianOrb.tsx'), 'utf8')
const button = readFileSync(join(__dirname, './JarvisOrbButton.tsx'), 'utf8')

describe('ObsidianOrb / Circle always animate; OS reduce slows them, never freezes them', () => {
  it('Jarvis live Bar forces reducedMotion:false; picker may freeze via animate=false', () => {
    const src = obsidian
    expect(src).toMatch(/reducedMotion:\s*!animate/)
    expect(src).not.toMatch(/reducedMotion:\s*reduced/)
    expect(src).not.toMatch(/matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)/)
  })

  it('Circle uses BrandThinkingOrb, which never reads the media query itself (orb-motion owns it)', () => {
    const btn = button
    expect(btn).toMatch(/BrandThinkingOrb/)
    expect(btn).not.toMatch(/from 'thinking-orbs'/)
    expect(brand).toMatch(/Always animates/)
    expect(brand).toMatch(/MODE_DRAWS/)
    expect(brand).toMatch(/resolvePreset/)
    expect(brand).toMatch(/visibilitychange|visibilityState/)
    expect(brand).not.toMatch(/prefers-reduced-motion/)
  })
})

describe('C30 contract: the resting Bar orb has no unconditional per-vsync loop', () => {
  const orb = brand

  it('BrandThinkingOrb paints through the budgeted frame loop, never its own requestAnimationFrame chain', () => {
    expect(orb).toMatch(/createFrameLoop\(/)
    expect(orb).toMatch(/orbFrameBudget\(\{ resting, engaged: engaged \|\| pointerInside \}\)/)
    expect(orb).toMatch(/const resting = state === ORB_STATE\.idle/)
    expect(orb).not.toMatch(/requestAnimationFrame\(/)
  })

  it('keeps pausing when hidden or off-screen, and tracks focus and pointer for the engaged cadence', () => {
    expect(orb).toMatch(/visibilitychange/)
    expect(orb).toMatch(/IntersectionObserver/)
    expect(orb).toMatch(/addEventListener\('focus', onFocus\)/)
    expect(orb).toMatch(/addEventListener\('blur', onBlur\)/)
    expect(orb).toMatch(/removeEventListener\('blur', onBlur\)/)
  })
})

describe('Orbs are not frozen by the decorative idle gate (round-7 QA)', () => {
  it('Circle runs through the shared loop controller: no decorative gate, no unfocused hard stop', () => {
    expect(brand).not.toMatch(/decorative-motion/)
    expect(brand).not.toMatch(/subscribeDecorativeMotion|decorativeLoopRuns/)
    expect(brand).not.toMatch(/quietRest/)
    expect(brand).toMatch(/createOrbLoopController\(loop, \{/)
    expect(brand).toMatch(/documentHidden: \(\) => document\.visibilityState === 'hidden'/)
  })

  it('Circle honours OS reduce as a slower clock, live; the Bar first frame uses the same clock', () => {
    expect(brand).toMatch(/createOrbClock\(rate, prefersReducedMotion\(\), performance\.now\(\)\)/)
    expect(brand).toMatch(/clock\.setReduced\(next, performance\.now\(\)\)/)
    expect(brand).toMatch(/subscribeReducedMotion\(/)
    expect(button).toMatch(/paintOrbFirstFrame\([^)]*'brand'\)/)
  })

  it('Jarvis honours OS reduce as a slower clock and follows live changes', () => {
    expect(obsidian).toMatch(/motionScale: orbMotionScale\(/)
    expect(obsidian).toMatch(/subscribeReducedMotion\(/)
    expect(obsidian).toMatch(/setMotionScale\(/)
    expect(obsidian).toMatch(/reducedMotion:\s*!animate/)
  })
})

describe('Circle backing store stays consistent (sharp on 1x and 2x, across display moves)', () => {
  it('BrandThinkingOrb sizes through orb-backing with the caller floor and follows DPR changes', () => {
    expect(brand).toMatch(/orbBackingDpr\(currentDevicePixelRatio\(\), minDpr\)/)
    expect(brand).toMatch(/sizeOrbCanvas\(canvas, size, dpr\)/)
    expect(brand).toMatch(/subscribeDevicePixelRatio\(/)
    expect(brand).not.toMatch(/Math\.min\(2, typeof devicePixelRatio/)
  })

  it('the Bar Circle passes the same 2x floor to its first frame and to the live loop', () => {
    expect(button).toMatch(/minDpr=\{BAR_PILL_BACKING_DPR\}/)
    expect(button).toMatch(
      /paintOrbFirstFrame\(canvas, orbState, BAR_PILL_SIZE_PX, true, BAR_PILL_BACKING_DPR, 'brand'\)/
    )
  })
})

describe('Circle one-off repaints wait while the overlay is hidden', () => {
  it('mount, state, DPR and reduced-motion repaints go through the deferred painter', () => {
    expect(brand).toMatch(/createDeferredPaint\(paintNow, surfaceHidden\)/)
    expect(brand).toMatch(
      /const surfaceHidden = \(\): boolean => document\.visibilityState === 'hidden' \|\| overlayHidden\(\)/
    )
    expect(brand.match(/deferred\.request\(\)/g)?.length).toBe(3)
    expect(brand).not.toMatch(/^\s*paintNow\(\)$/m)
  })

  it('the Bar first frame is skipped behind a hidden overlay (the deferred paint covers it on show)', () => {
    expect(button).toMatch(/if \(!canvas \|\| overlayHidden\(\)\) return/)
  })
})
