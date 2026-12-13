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

  it('scales orb canvas DPR cap by tier', () => {
    expect(orbCanvasDpr('low', 2)).toBe(1.25)
    expect(orbCanvasDpr('balanced', 3)).toBe(2)
    expect(orbCanvasDpr('luxury', 3)).toBe(3)
    expect(orbCanvasDpr('luxury', 2)).toBe(2)
  })
})
