/**
 * Lane L2. The island's liquid shape stands still for as long as a meeting records: only the meter moves. It then
 * paints at the calm rate and leaves the WebGL layer alone; the shape moving gets the full rate.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiquidIslandRenderer, type LiquidIslandVisualState } from './liquid-island-morph'

/** A 120 Hz display, its timers and both canvases, on one fake clock. */
function island(state: LiquidIslandVisualState) {
  let now = 0
  let id = 0
  const frames = new Map<number, (t: number) => void>()
  const timers = new Map<number, { at: number; fn: () => void }>()
  const count = { meter: 0, shape: 0 }
  vi.stubGlobal('window', {
    devicePixelRatio: 1,
    requestAnimationFrame: (fn: (t: number) => void) => (frames.set(++id, fn), id),
    cancelAnimationFrame: (h: number) => void frames.delete(h)
  })
  vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => (timers.set(++id, { at: now + ms, fn }), id))
  vi.stubGlobal('clearTimeout', (h: number) => void timers.delete(h))
  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { hardwareConcurrency: 8, deviceMemory: 16 })

  const canvas = (context: unknown): HTMLCanvasElement =>
    ({
      width: 0,
      height: 0,
      isConnected: true,
      getContext: () => context,
      addEventListener() {},
      removeEventListener() {}
    }) as unknown as HTMLCanvasElement
  const anything = (hook: (name: string) => void): unknown =>
    new Proxy(
      {},
      {
        get: (_t, name: string) => () => {
          hook(name)
          return { addColorStop() {} }
        },
        set: () => true
      }
    )
  const gl = anything((name) => name === 'drawArrays' && (count.shape += 1))
  const ui = anything((name) => name === 'clearRect' && (count.meter += 1))
  const host = { getBoundingClientRect: () => ({ width: 216, height: 34 }) } as unknown as HTMLElement
  const renderer = createLiquidIslandRenderer(host, canvas(gl), canvas(ui), state, false, () => false)

  return {
    renderer,
    /** Advances the display and returns what was painted in that time. */
    run(ms: number): { meter: number; shape: number } {
      const before = { ...count }
      const end = now + ms
      while (now + 1000 / 120 <= end + 0.001) {
        now += 1000 / 120
        for (const [key, timer] of [...timers]) {
          if (timer.at <= now) {
            timers.delete(key)
            timer.fn()
          }
        }
        const due = [...frames.values()]
        frames.clear()
        for (const fn of due) fn(now)
      }
      return { meter: count.meter - before.meter, shape: count.shape - before.shape }
    }
  }
}

const recording: LiquidIslandVisualState = {
  label: 'LIVE',
  tone: 'live',
  eqEnergy: 1,
  morphSpeed: 1,
  satelliteBadge: null,
  stealth: false,
  recording: true
}
const resting: LiquidIslandVisualState = { ...recording, label: 'MÉTIS', tone: 'brand', recording: false }

describe('liquid island paint rate', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('while recording it paints the meter at the calm rate and leaves the settled shape alone', () => {
    const view = island(recording)
    view.run(2000) // the satellite glides open
    const painted = view.run(1000)
    expect(painted.meter).toBeGreaterThanOrEqual(12)
    expect(painted.meter).toBeLessThanOrEqual(21)
    expect(painted.shape).toBe(0)
    view.renderer.destroy()
  })

  it('at rest it takes the full rate only while the shape slides', () => {
    // The choreography starts at phase 0.24 of 8 s: the slide back runs from 4.3 s to 5.4 s, the hold from 5.4 s.
    const view = island(resting)
    view.run(4400)
    expect(view.run(800).meter).toBeGreaterThanOrEqual(80)
    view.run(500)
    expect(view.run(1000).meter).toBeLessThanOrEqual(21)
    view.renderer.destroy()
  })

  it('a hover opens the shape at the full rate, then calms down again', () => {
    const view = island(resting)
    view.run(5900) // held closed
    view.renderer.updateState({ ...resting, hovered: true })
    const opening = view.run(200)
    expect(opening.meter).toBeGreaterThanOrEqual(18)
    expect(opening.shape).toBeGreaterThanOrEqual(18)
    view.run(2000)
    expect(view.run(1000).meter).toBeLessThanOrEqual(21)
    view.renderer.destroy()
  })
})
