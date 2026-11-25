import { afterEach, describe, expect, it, vi } from 'vitest'

const { draw } = vi.hoisted(() => ({ draw: vi.fn() }))

vi.mock('thinking-orbs', () => ({
  resolvePreset: () => ({ mode: 'probe', speed: 2, opts: {} }),
  MODE_DRAWS: { probe: (...args: unknown[]) => draw(...args) }
}))

import { paintOrbFirstFrame } from './orb-first-frame'

function canvas(): HTMLCanvasElement {
  const ctx = { setTransform: () => undefined, clearRect: () => undefined }
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement
}

function paintAt(nowMs: number, reduced: boolean, clock: 'package' | 'brand' = 'brand'): number {
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.spyOn(performance, 'now').mockReturnValue(nowMs)
  draw.mockClear()
  paintOrbFirstFrame(canvas(), 'solving', 64, true, 1, clock)
  return draw.mock.calls[0][2] as number
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('first orb frame hands off to the live clock (no frozen pose, no jump)', () => {
  it('without reduce, the first frame is the live wall-clock pose', () => {
    expect(paintAt(10_000, false)).toBeCloseTo(20)
  })

  it('under OS reduce, the first frame is on the slowed live clock, not a frozen static pose', () => {
    const first = paintAt(10_000, true)
    const later = paintAt(11_000, true)
    expect(first).not.toBe(0.6)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(20)
    expect(later).toBeGreaterThan(first)
  })

  it('stock package orbs (AgentStatus) keep matching the package: live clock, its static pose only under reduce', () => {
    expect(paintAt(10_000, false, 'package')).toBeCloseTo(20)
    expect(paintAt(10_000, true, 'package')).toBe(0.6)
  })
})
