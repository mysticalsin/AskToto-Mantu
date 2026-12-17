import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { orbCanvasDpr, resolveVisualQualityTier } from './quality-tier'

describe('resolveVisualQualityTier', () => {
  it('selects low on <= 4 GB RAM or <= 2 core PCs', () => {
    expect(resolveVisualQualityTier({ hardwareConcurrency: 4, deviceMemory: 4, devicePixelRatio: 1 })).toBe('low')
    expect(resolveVisualQualityTier({ hardwareConcurrency: 2, deviceMemory: 8, devicePixelRatio: 2 })).toBe('low')
  })

  it('selects balanced on mid-range 4-core / 8 GB machines', () => {
    expect(resolveVisualQualityTier({ hardwareConcurrency: 4, deviceMemory: 8, devicePixelRatio: 1.5 })).toBe(
      'balanced'
    )
    expect(resolveVisualQualityTier({ hardwareConcurrency: 6, deviceMemory: 8, devicePixelRatio: 2 })).toBe('balanced')
  })

  it('selects luxury on 8+ core high-memory or Retina/4K workstations', () => {
    expect(resolveVisualQualityTier({ hardwareConcurrency: 10, deviceMemory: 8, devicePixelRatio: 2 })).toBe('luxury')
    expect(resolveVisualQualityTier({ hardwareConcurrency: 8, deviceMemory: 8, devicePixelRatio: 1 })).toBe('luxury')
  })

  it('004-US2-AS6: low-end and ultra-low-end device tiers are low even on strong navigator readings', () => {
    const strong = { hardwareConcurrency: 10, deviceMemory: 16, devicePixelRatio: 2 }
    expect(resolveVisualQualityTier({ ...strong, deviceTier: 'low-end' })).toBe('low')
    expect(resolveVisualQualityTier({ ...strong, deviceTier: 'ultra-low-end' })).toBe('low')
  })

  it('004-US2-AS6: mid-range and high-end tiers fall through to the navigator logic', () => {
    const mid = { hardwareConcurrency: 4, deviceMemory: 8, devicePixelRatio: 1 }
    expect(resolveVisualQualityTier({ ...mid, deviceTier: 'mid-range' })).toBe('balanced')
    expect(resolveVisualQualityTier({ ...mid, deviceTier: 'high-end' })).toBe('balanced')
  })

  it('004-US2-AS6: defaults the tier to window.metisPerf.deviceTier', () => {
    const host = globalThis as typeof globalThis & { metisPerf?: { deviceTier?: string } }
    try {
      host.metisPerf = { deviceTier: 'low-end' }
      expect(resolveVisualQualityTier({ hardwareConcurrency: 10, deviceMemory: 16, devicePixelRatio: 2 })).toBe('low')
    } finally {
      delete host.metisPerf
    }
  })

  it('scales orb canvas DPR cap by tier', () => {
    expect(orbCanvasDpr('low', 2)).toBe(1.25)
    expect(orbCanvasDpr('balanced', 3)).toBe(2)
    expect(orbCanvasDpr('luxury', 3)).toBe(3)
    expect(orbCanvasDpr('luxury', 2)).toBe(2)
  })
})

describe('low tier glass (004-US2-AS8)', () => {
  const tokens = readFileSync(join(__dirname, '../tokens.css'), 'utf8').replace(/\r\n/g, '\n')

  it('004-US2-AS8: the low tier turns every backdrop blur off, pseudo-elements included', () => {
    const start = tokens.indexOf(':root[data-quality-tier="low"] *,')
    expect(start).toBeGreaterThan(-1)
    const rule = tokens.slice(start, tokens.indexOf('}', start) + 1)
    expect(rule).toContain(':root[data-quality-tier="low"] *::before')
    expect(rule).toContain(':root[data-quality-tier="low"] *::after')
    expect(rule).toMatch(/-webkit-backdrop-filter: none !important;/)
    expect(rule).toMatch(/\n {2}backdrop-filter: none !important;/)
  })

  it('004-US2-AS8: other tiers keep their blur', () => {
    expect(tokens).not.toMatch(/:root\[data-quality-tier="(?:balanced|luxury)"\][^{]*\{[^}]*backdrop-filter: none/)
    const base = readFileSync(join(__dirname, '../styles/base.css'), 'utf8').replace(/\r\n/g, '\n')
    const glass = base.slice(base.indexOf('.glass {'), base.indexOf('}', base.indexOf('.glass {')) + 1)
    expect(glass).toMatch(/\n {2}backdrop-filter: blur\(var\(--blur-bar\)\)/)
  })

  it('004-US2-AS8: onboarding glass, which relies on blur alone, gets a dense fill on the low tier', () => {
    const scenes = readFileSync(join(__dirname, '../styles/onboarding-scenes.css'), 'utf8').replace(/\r\n/g, '\n')
    const start = scenes.indexOf(':root[data-quality-tier="low"] .onboard-glass {')
    expect(start).toBeGreaterThan(-1)
    expect(scenes.slice(start, scenes.indexOf('}', start))).toMatch(/background: var\(--glass-fill\);/)
  })
})
