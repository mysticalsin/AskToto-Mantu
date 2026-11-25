import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const brand = readFileSync(join(__dirname, './BrandThinkingOrb.tsx'), 'utf8')

describe('ObsidianOrb / Circle always animate; OS reduce slows them, never freezes them', () => {
  it('Jarvis live Bar forces reducedMotion:false; picker may freeze via animate=false', () => {
    const src = readFileSync(join(__dirname, './ObsidianOrb.tsx'), 'utf8')
    expect(src).toMatch(/reducedMotion:\s*!animate/)
    expect(src).not.toMatch(/reducedMotion:\s*reduced/)
    expect(src).not.toMatch(/matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)/)
  })

  it('Circle uses BrandThinkingOrb, which never reads the media query itself (orb-motion owns it)', () => {
    const btn = readFileSync(join(__dirname, './JarvisOrbButton.tsx'), 'utf8')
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

describe('Orbs are not frozen by the decorative idle gate (round-7 QA: "the orbs don\'t seem to have the animations")', () => {
  const engine = readFileSync(join(__dirname, '../lib/jarvis-orb.ts'), 'utf8')
  const obsidian = readFileSync(join(__dirname, './ObsidianOrb.tsx'), 'utf8')
  const firstFrame = readFileSync(join(__dirname, '../lib/orb-first-frame.ts'), 'utf8')

  it('Circle runs whenever visible and on screen: no decorative gate, no unfocused hard stop', () => {
    expect(brand).not.toMatch(/decorative-motion/)
    expect(brand).not.toMatch(/subscribeDecorativeMotion|decorativeLoopRuns/)
    expect(brand).not.toMatch(/quietRest/)
    expect(brand).toMatch(/orbLoopRuns\(\{ animate, hidden: document\.visibilityState === 'hidden', onScreen \}\)/)
  })

  it('Circle honours OS reduce as a slower clock, live, and the first frame uses the same clock', () => {
    expect(brand).toMatch(/orbClockSeconds\(/)
    expect(brand).toMatch(/subscribeReducedMotion\(/)
    expect(firstFrame).toMatch(/orbClockSeconds\(/)
    const circle = readFileSync(join(__dirname, './JarvisOrbButton.tsx'), 'utf8')
    expect(circle).toMatch(/paintOrbFirstFrame\([^)]*'brand'\)/)
  })

  it('Jarvis runs in every state on a 60 fps-capped loop, without the decorative gate', () => {
    expect(engine).not.toMatch(/decorative-motion/)
    expect(engine).not.toMatch(/subscribeDecorativeMotion|decorativeLoopRuns/)
    expect(engine).toMatch(/createFrameLoop\(/)
    expect(engine).toMatch(/ORB_FPS_MAX/)
    expect(engine).toMatch(/visibilitychange/)
    expect(engine).toMatch(/motionScale/)
  })

  it('Jarvis honours OS reduce as a slower clock and follows live changes', () => {
    expect(obsidian).toMatch(/motionScale: orbMotionScale\(/)
    expect(obsidian).toMatch(/subscribeReducedMotion\(/)
    expect(obsidian).toMatch(/setMotionScale\(/)
    expect(obsidian).toMatch(/reducedMotion:\s*!animate/)
  })
})
