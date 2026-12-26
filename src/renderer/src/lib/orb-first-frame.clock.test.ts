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

function paintAt(
  nowMs: number,
  reduced: boolean,
  clock: 'package' | 'brand' = 'brand',
  state: 'solving' | 'working' = 'solving'
): number {
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  vi.spyOn(performance, 'now').mockReturnValue(nowMs)
  draw.mockClear()
  paintOrbFirstFrame(canvas(), state, 64, true, 1, clock)
  return draw.mock.calls[0][2] as number
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('first orb frame holds the package still pose under reduced motion', () => {
  it('without reduce, the brand clock is the live wall-clock pose and it advances', () => {
    expect(paintAt(10_000, false, 'brand', 'working')).toBeCloseTo(20)
    expect(paintAt(11_000, false, 'brand', 'working')).toBeCloseTo(22)
  })

  // At 6 to 15 fps the full-speed clock turns a slice twist into one or two jumps.
  it('the resting Circle runs on a slower clock, from the first frame', () => {
    expect(paintAt(10_000, false, 'brand')).toBeCloseTo(6)
    expect(paintAt(11_000, false, 'brand')).toBeCloseTo(6.6)
  })

  it('under OS reduce, brand and package both hold t = 0.6 and do not advance', () => {
    expect(paintAt(10_000, true, 'brand')).toBe(0.6)
    expect(paintAt(11_000, true, 'brand')).toBe(0.6)
    expect(paintAt(10_000, true, 'package')).toBe(0.6)
    expect(paintAt(11_000, true, 'package')).toBe(0.6)
  })

  it('a throwing matchMedia stays on the live clock instead of the still pose', () => {
    vi.stubGlobal('matchMedia', () => {
      throw new Error('matchMedia unavailable')
    })
    vi.spyOn(performance, 'now').mockReturnValue(10_000)
    draw.mockClear()
    paintOrbFirstFrame(canvas(), 'solving', 64, true, 1, 'brand')
    expect(draw.mock.calls[0][2]).toBeCloseTo(6)
  })

  it('stock package orbs (AgentStatus) match the package: live clock, static pose under reduce', () => {
    expect(paintAt(10_000, false, 'package')).toBeCloseTo(20)
    expect(paintAt(10_000, true, 'package')).toBe(0.6)
  })
})
